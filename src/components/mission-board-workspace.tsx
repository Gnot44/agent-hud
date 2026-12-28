"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  Paperclip,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  Square,
  WifiOff,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import {
  SavedNotesPanel,
  type KnowledgeSubTab,
  type MobileInboxItem,
  type WikiNoteItem,
  type WikiNoteStatus,
  type WikiNoteType,
  type WikiPrivacyTier,
} from "@/components/saved-notes-panel";
import type {
  AgentMission,
  AgentName,
  AgentTask,
  AgentTelemetry,
  HudSnapshot,
  MissionSourceChannel,
  TaskActionType,
} from "@/lib/types";
import {
  deriveUnifiedMissionItems,
  type UnifiedMissionCardItem,
} from "@/lib/mission-view";
import {
  buildCrossTeamHandoffBrief,
  rewriteHandoffTarget,
} from "@/lib/handoff-brief";
import { extractGoogleSheetLinks } from "@/lib/google-sheets-url";
import { fetchBotsCached } from "@/lib/bots-client-cache";
import {
  DEFAULT_LOCAL_MODEL,
  DIRECT_API_CAPABILITY_BADGE,
  extractProviderFromModel,
  isLocalModelId,
} from "@/lib/models-catalog";
import type { ProjectModelPolicy } from "@/lib/projects-registry";
import {
  formatLocalTime,
  resolveRosterTeamMeta,
  ROLE_LABELS,
} from "@/lib/workshop-state";
import { getDepartmentTheme } from "@/lib/department-blueprints";
import { ChangesUndoPanel } from "@/components/phase-a-panels";
import type { DispatchPrefill } from "@/components/split-terminal";

interface MissionBoardWorkspaceProps {
  rawSnapshot: HudSnapshot;
  tasks: AgentTask[];
  telemetry: AgentTelemetry[];
  selectedAgent?: AgentName | null;
  prefill?: DispatchPrefill | null;
  onConsumePrefill?: () => void;
  onTaskAction?: (
    taskId: string,
    action: TaskActionType,
    editedPayload?: string
  ) => Promise<void>;
  onRetryAiva?: () => Promise<void>;
}

type SourceFilter = "all" | MissionSourceChannel;
type ReaderSubView = "report" | "changes" | "raw" | "notes";

const WORKDIR_STORAGE_KEY = "agent_hud_dispatch_workdir";
const AUTO_CONSULT_STORAGE_KEY = "agent_hud_auto_consult";
const SEEN_MISSIONS_STORAGE_KEY = "orbit_studio_seen_missions_v1";
const MAX_SEEN_MISSION_KEYS = 200;

function missionSeenKey(m: UnifiedMissionCardItem): string {
  return `${m.id}::${m.finishedAt || m.startedAt}`;
}

const CORE_DISPATCH_TARGETS = new Set([
  "chief",
  "aiva_chief",
  "builder",
  "qa",
  "critic",
  "aiva",
  "aiva_qa",
  "aiva_critic",
]);

interface WorkspaceEntry {
  name: string;
  path: string;
  isPrivate: boolean;
  policy?: ProjectModelPolicy;
  metadataOnly?: boolean;
}

interface PendingAttachmentItem {
  id: string;
  original_name: string;
  mime_type: string;
  kind: "image" | "spreadsheet" | "text" | "pdf";
  size_bytes: number;
  working_dir: string;
  previewUrl?: string;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface AssigneeProfile {
  slug: string;
  shortLabel: string;
  fullName: string;
  description: string;
  placeholderHint: string;
  team: string;
  teamBadge: string;
  color: string;
  localOnly: boolean;
  readOnly: boolean;
  skills: string[];
  workingDir?: string;
}

const CORE_ASSIGNEE_PROFILES: Record<string, AssigneeProfile> = {
  chief: {
    slug: "chief",
    shortLabel: "AIVA Chief (PM)",
    fullName: "หัวหน้าทีมวางแผนและประสานงาน (AIVA Chief / OpenCode PM)",
    description:
      "ทำหน้าที่ PM/Chief บน Local — วางแผนงาน ตัดสินใจจากรายงาน QA/Critic แตก Task ให้ทีม และประสานงานข้ามแผนก",
    placeholderHint:
      "เช่น ช่วยวางแผนและแตกงานจากรายงาน QA/Critic หรือตัดสินใจลำดับงานถัดไป",
    team: "command",
    teamBadge: "🩵 Command & Strategy",
    color: "#38bdf8",
    localOnly: false,
    readOnly: false,
    skills: [],
  },
  builder: {
    slug: "builder",
    shortLabel: "Builder (สร้าง/แก้โค้ด)",
    fullName: "วิศวกรพัฒนาซอฟต์แวร์ (AIVA Builder)",
    description:
      "ลงมือเขียนโค้ด แก้ไขไฟล์ สร้างฟีเจอร์ใหม่ และปรับปรุงระบบในโฟลเดอร์โปรเจกต์ตามสเปก",
    placeholderHint: "เช่น เพิ่มฟีเจอร์ใหม่ แก้บั๊ก หรือปรับปรุงโค้ดในโปรเจกต์นี้",
    team: "engineering",
    teamBadge: "🧡 Engineering",
    color: "#fb923c",
    localOnly: false,
    readOnly: false,
    skills: [],
  },
  qa: {
    slug: "qa",
    shortLabel: "QA (ตรวจสเปก & เทสต์)",
    fullName: "ผู้ตรวจรับคุณภาพและค้นสเปกจริง (AIVA QA)",
    description:
      "ค้นข้อมูลฟีเจอร์ที่มีอยู่จริงจากโค้ด รันชุดทดสอบ และตรวจคุณภาพ/ความปลอดภัยแบบ Read-Only (ไม่แก้ไฟล์)",
    placeholderHint:
      "เช่น ช่วยค้นสเปกฟีเจอร์ที่สร้างเสร็จแล้วในโค้ด หรือรันตรวจคุณภาพระบบ",
    team: "engineering",
    teamBadge: "🛡️ Quality & QA",
    color: "#10b981",
    localOnly: false,
    readOnly: true,
    skills: [],
  },
  critic: {
    slug: "critic",
    shortLabel: "Critic (วิพากษ์แผน)",
    fullName: "ที่ปรึกษาวิพากษ์แผนและสถาปัตยกรรม (AIVA Critic)",
    description:
      "วิเคราะห์จุดอ่อน ความเสี่ยง ทางเลือกเชิงกลยุทธ์/สถาปัตยกรรม และให้มุมมองที่สองแบบไม่อวย (Read-Only)",
    placeholderHint:
      "เช่น ช่วยวิพากษ์แผนธุรกิจ/สถาปัตยกรรม หาจุดเสี่ยง และเสนอทางเลือกที่ดีกว่า",
    team: "command",
    teamBadge: "🩵 Command & Strategy",
    color: "#a78bfa",
    localOnly: false,
    readOnly: true,
    skills: [],
  },
};

function deriveShortBotTitle(rawName: string | undefined, slug: string): string {
  const clean = (rawName ?? "").trim();
  if (!clean) return `@${slug}`;
  // Strip trailing parenthetical English mirror, e.g. "เลขาส่วนตัว (Executive Secretary)" -> "เลขาส่วนตัว"
  const withoutParen = clean.replace(/\s*\([^)]*\)\s*$/, "").trim() || clean;
  if (withoutParen.length <= 34) return withoutParen;
  // Condense compound "A B & C" titles at clean space boundaries (never mid-Thai syllable!)
  const parts = withoutParen.split(/\s*&\s*/);
  if (parts.length === 2 && parts[1].length <= 16) {
    const firstWord = parts[0].trim().split(/\s+/)[0];
    if (firstWord && firstWord.length <= 22) {
      return `${firstWord} & ${parts[1].trim()}`;
    }
  }
  const spaceCut = withoutParen.lastIndexOf(" ", 32);
  if (spaceCut >= 10) return withoutParen.slice(0, spaceCut).trim();
  return `${withoutParen.slice(0, 32).trim()}…`;
}

function teamSortRank(team: string): number {
  if (team === "marketing") return 1;
  if (team !== "office" && team !== "engineering" && team !== "command") return 2;
  if (team === "office") return 3;
  if (team === "engineering") return 4;
  return 5;
}

/**
 * Safe, zero-dependency editorial Markdown renderer (pure React nodes, ZERO
 * dangerouslySetInnerHTML) so strategy reports read like clean documents.
 * Supports `code`, **bold**, [label](https://...), and bare http(s):// URLs.
 */
function renderInlineSegments(text: string): React.ReactNode[] {
  const tokens = text.split(
    /(`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|https?:\/\/[^\s<>"'`]+)/g
  );
  return tokens.map((tok, i) => {
    if (!tok) return null;
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code
          key={i}
          className="rounded border border-slate-700/70 bg-slate-900/80 px-1.5 py-0.5 font-mono text-[12.5px] text-cyan-200"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    const mdLink = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (mdLink) {
      return (
        <a
          key={i}
          href={mdLink[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all font-medium text-cyan-400 underline decoration-cyan-500/50 underline-offset-2 hover:text-cyan-300"
        >
          {mdLink[1]}
        </a>
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-100">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (/^https?:\/\//.test(tok)) {
      const m = tok.match(/^(https?:\/\/[^\s<>"'`]+?)([).,;:!?]+)?$/);
      const href = m ? m[1] : tok;
      const trailing = m?.[2] ?? "";
      return (
        <React.Fragment key={i}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all font-medium text-cyan-400 underline decoration-cyan-500/50 underline-offset-2 hover:text-cyan-300"
          >
            {href}
          </a>
          {trailing}
        </React.Fragment>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

function EditorialMarkdown({ markdown }: { markdown: string }) {
  const blocks = useMemo(() => {
    const lines = markdown.replace(/\r\n/g, "\n").split("\n");
    const nodes: React.ReactNode[] = [];
    let i = 0;
    let keySeq = 0;

    while (i < lines.length) {
      const raw = lines[i];
      const trimmed = raw.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith("```")) {
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        nodes.push(
          <pre
            key={keySeq++}
            className="my-3 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/90 p-3.5 font-mono text-xs leading-relaxed text-slate-200"
          >
            {codeLines.join("\n")}
          </pre>
        );
        continue;
      }

      // Horizontal divider
      if (/^[-*_]{3,}$/.test(trimmed)) {
        nodes.push(<hr key={keySeq++} className="my-4 border-slate-800" />);
        i += 1;
        continue;
      }

      // Headings (h1–h6)
      const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const text = hMatch[2].trim();
        const cls =
          level === 1
            ? "mt-4 mb-2 text-[17px] font-semibold tracking-tight text-slate-100 first:mt-0"
            : level === 2
              ? "mt-4 mb-1.5 text-[15px] font-semibold tracking-tight text-slate-100 first:mt-0"
              : "mt-3 mb-1 text-sm font-semibold text-slate-200 first:mt-0";
        nodes.push(
          <div key={keySeq++} className={cls}>
            {renderInlineSegments(text)}
          </div>
        );
        i += 1;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith(">")) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i += 1;
        }
        nodes.push(
          <blockquote
            key={keySeq++}
            className="my-2.5 border-l-2 border-cyan-500/60 bg-slate-900/50 py-2 pr-3 pl-3.5 text-[13.5px] leading-relaxed text-slate-300"
          >
            {renderInlineSegments(qLines.join(" "))}
          </blockquote>
        );
        continue;
      }

      // GFM pipe table (`| col | col |` followed by `| --- | --- |`)
      if (
        trimmed.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*)?\|?\s*$/.test(
          lines[i + 1].trim()
        )
      ) {
        const parseCells = (rowLine: string): string[] =>
          rowLine
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
        const headers = parseCells(trimmed);
        i += 2; // skip header + separator
        const rows: string[][] = [];
        while (
          i < lines.length &&
          lines[i].trim() !== "" &&
          lines[i].trim().includes("|") &&
          !/^(?:#{1,4}\s|```|[-*_]{3,}$)/.test(lines[i].trim())
        ) {
          rows.push(parseCells(lines[i]));
          i += 1;
        }
        nodes.push(
          <div
            key={keySeq++}
            className="my-3 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/75"
          >
            <table className="min-w-full border-collapse text-left text-[13px] leading-snug text-slate-200">
              <thead className="border-b border-slate-800 bg-slate-900/90 text-xs font-semibold text-slate-100">
                <tr>
                  {headers.map((h, hIdx) => (
                    <th key={hIdx} className="px-3 py-2 align-top">
                      {renderInlineSegments(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {rows.map((r, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-900/40">
                    {headers.map((_, cIdx) => (
                      <td key={cIdx} className="px-3 py-2 align-top">
                        {renderInlineSegments(r[cIdx] ?? "")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }

      // Unordered / ordered list
      if (/^(?:[-*•]|\d+[.)])\s+/.test(trimmed)) {
        const isOrdered = /^\d+[.)]\s+/.test(trimmed);
        const items: string[] = [];
        while (i < lines.length && /^(?:[-*•]|\d+[.)])\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^(?:[-*•]|\d+[.)])\s+/, ""));
          i += 1;
        }
        const ListTag = isOrdered ? "ol" : "ul";
        nodes.push(
          <ListTag
            key={keySeq++}
            className={`my-2 space-y-1.5 pl-5 text-sm leading-[1.7] text-slate-200 ${
              isOrdered ? "list-decimal" : "list-disc"
            }`}
          >
            {items.map((it, idx) => (
              <li key={idx} className="pl-0.5">
                {renderInlineSegments(it)}
              </li>
            ))}
          </ListTag>
        );
        continue;
      }

      // Paragraph (uses exact same block-start guards + guaranteed forward progress)
      const pLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !/^#{1,6}\s+.+$/.test(lines[i].trim()) &&
        !lines[i].trim().startsWith("```") &&
        !lines[i].trim().startsWith(">") &&
        !/^[-*_]{3,}$/.test(lines[i].trim()) &&
        !/^(?:[-*•]|\d+[.)])\s+/.test(lines[i].trim()) &&
        !(
          lines[i].trim().includes("|") &&
          i + 1 < lines.length &&
          /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*)?\|?\s*$/.test(
            lines[i + 1].trim()
          )
        )
      ) {
        pLines.push(lines[i].trim());
        i += 1;
      }
      // Hard invariant: never stall on any unexpected line shape (prevents OOM infinite loop)
      if (pLines.length === 0 && i < lines.length) {
        pLines.push(lines[i].trim());
        i += 1;
      }
      nodes.push(
        <p
          key={keySeq++}
          className="my-2 text-sm leading-[1.75] text-slate-200 first:mt-0"
        >
          {pLines.map((ln, lnIdx) => (
            <React.Fragment key={lnIdx}>
              {lnIdx > 0 && <br />}
              {renderInlineSegments(ln)}
            </React.Fragment>
          ))}
        </p>
      );
    }
    return nodes;
  }, [markdown]);

  return <div className="w-full max-w-none">{blocks}</div>;
}

function cleanRawNoise(text: string): string {
  return text
    .split(/\r?\n/)
    .filter(
      (line) =>
        !line.includes("[agent-hud] Watching transcript:") &&
        !line.includes("DEP0190") &&
        !line.includes("trace-deprecation")
    )
    .join("\n")
    .trim();
}

function inferDefaultSkillCategory(
  projectName?: string | null,
  botSlug?: string | null
): string {
  const proj = (projectName || "").toLowerCase();
  const bot = (botSlug || "").toLowerCase();
  if (/rut956|rutos|ford|rfid|mqtt|wireguard/.test(`${proj} ${bot}`)) {
    return "3-Ford-IoT-RutOS";
  }
  if (/office-ops|secretary|outlook|canva/.test(`${proj} ${bot}`)) {
    return "2-Office-Mail-Canva";
  }
  if (/agent-hud|orbit|vault/.test(proj)) {
    return "4-Agent-HUD";
  }
  if (/cost|price|pricing|deal|scout/.test(bot)) {
    return "6-Commercial-Pricing";
  }
  if (/market|content|copy|creative|visual/.test(bot)) {
    return "5-Marketing-Growth";
  }
  return "1-Orchestration-QA";
}

function slugifyAsciiSkillName(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44);
  return ascii && /^[a-z0-9]/.test(ascii) ? ascii : "reusable-workflow-skill";
}

export function MissionBoardWorkspace({
  rawSnapshot,
  tasks,
  telemetry,
  selectedAgent,
  prefill,
  onConsumePrefill,
  onTaskAction,
  onRetryAiva,
}: MissionBoardWorkspaceProps) {
  const [retryingAiva, setRetryingAiva] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [readerView, setReaderView] = useState<ReaderSubView>("report");
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [expandedPrompts, setExpandedPrompts] = useState<Record<string, boolean>>({});
  const [expandedTrails, setExpandedTrails] = useState<Record<string, boolean>>({});
  const [expandedRecalls, setExpandedRecalls] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);
  const [rawAlertsOnly, setRawAlertsOnly] = useState(false);

  // Composer & workspace state
  const [dispatchTarget, setDispatchTarget] = useState("marketing-strategist");
  const [dispatchInput, setDispatchInput] = useState("");
  const [dispatchNotice, setDispatchNotice] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);
  const [autoConsult, setAutoConsult] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const isSendingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<
    PendingAttachmentItem[]
  >([]);
  const [uploadingAttach, setUploadingAttach] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const [botChips, setBotChips] = useState<string[]>([
    "chief",
    "builder",
    "qa",
    "critic",
  ]);
  const [assigneeProfiles, setAssigneeProfiles] = useState<
    Record<string, AssigneeProfile>
  >(CORE_ASSIGNEE_PROFILES);
  const [hoveredAssignee, setHoveredAssignee] = useState<string | null>(null);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [preferredMarketingBot, setPreferredMarketingBot] = useState(
    "marketing-strategist"
  );
  const [workingDir, setWorkingDir] = useState("");
  const [customPathMode, setCustomPathMode] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [botLocalOnly, setBotLocalOnly] = useState<Record<string, boolean>>({});
  const [botModels, setBotModels] = useState<Record<string, string>>({});
  const [roleModels, setRoleModels] = useState<Record<string, string>>({});
  const [trustedLocalProviders, setTrustedLocalProviders] = useState<string[]>([]);
  const [untrustedLocalOverrides, setUntrustedLocalOverrides] = useState<string[]>(
    []
  );
  const [directApiProviders, setDirectApiProviders] = useState<string[]>([]);
  const [opencodeInstalled, setOpencodeInstalled] = useState(true);
  const [ephemeralShown, setEphemeralShown] = useState<Record<string, string>>({});
  const [ephemeralError, setEphemeralError] = useState<Record<string, string>>({});
  const [seenMissionKeys, setSeenMissionKeys] = useState<string[]>([]);
  // Tracks which recommended next-step targets on a mission have already been dispatched
  // so multi-department recommendations stay visible until all desired departments are sent.
  const [dispatchedHandoffs, setDispatchedHandoffs] = useState<
    Record<string, string[]>
  >({});
  const activeHandoffRef = useRef<{
    missionId: string;
    target: string;
    allTargets: string[];
  } | null>(null);
  const [copiedPmId, setCopiedPmId] = useState<string | null>(null);
  const [copiedSkillAdviceId, setCopiedSkillAdviceId] = useState<string | null>(
    null
  );
  const [saveNoteOpen, setSaveNoteOpen] = useState(false);
  const [captureMode, setCaptureMode] = useState<"note" | "wiki" | "skill">(
    "note"
  );
  const [noteTitle, setNoteTitle] = useState("");
  const [noteTags, setNoteTags] = useState("");
  const [wikiProject, setWikiProject] = useState("fleet-pm");
  const [wikiType, setWikiType] = useState<WikiNoteType>("fact");
  const [wikiAliases, setWikiAliases] = useState("");
  const [wikiPrivacy, setWikiPrivacy] = useState<WikiPrivacyTier>("local_only");
  const [wikiConfirmCloud, setWikiConfirmCloud] = useState(false);
  const [wikiStatus, setWikiStatus] = useState<WikiNoteStatus>("verified");
  const [skillSlug, setSkillSlug] = useState("");
  const [skillScope, setSkillScope] = useState<"custom" | "shared">("custom");
  const [skillCategory, setSkillCategory] = useState("1-Orchestration-QA");
  const [skillDescription, setSkillDescription] = useState("");
  const [noteSelectionText, setNoteSelectionText] = useState("");
  const [noteUseSelection, setNoteUseSelection] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [syncingNote, setSyncingNote] = useState(false);
  const [notesSubTab, setNotesSubTab] = useState<KnowledgeSubTab>("wiki");
  const [lastSavedNoteId, setLastSavedNoteId] = useState<string | null>(null);
  const [lastSavedWikiId, setLastSavedWikiId] = useState<string | null>(null);
  const [lastSavedSkillId, setLastSavedSkillId] = useState<string | null>(null);
  const [savedNoteBanner, setSavedNoteBanner] = useState<{
    ok: boolean;
    text: string;
    noteId?: string;
    wikiId?: string;
    skillId?: string;
    vaultConfigured?: boolean;
  } | null>(null);

  // Second Brain Composer Picker & Mobile Inbox state
  const [verifiedWikiCatalog, setVerifiedWikiCatalog] = useState<WikiNoteItem[]>([]);
  const [mobileInboxItems, setMobileInboxItems] = useState<MobileInboxItem[]>([]);
  const [pinnedWikiIds, setPinnedWikiIds] = useState<string[]>([]);
  const [wikiPickerOpen, setWikiPickerOpen] = useState(false);
  const [wikiPickerQuery, setWikiPickerQuery] = useState("");

  useEffect(() => {
    try {
      const savedDir = window.localStorage.getItem(WORKDIR_STORAGE_KEY);
      if (savedDir) {
        lastGeneralWorkDirRef.current = savedDir;
        if (!autoPinnedByBotRef.current) setWorkingDir(savedDir);
      }
      const savedAuto = window.localStorage.getItem(AUTO_CONSULT_STORAGE_KEY);
      if (savedAuto === "0") {
        lastGeneralAutoConsultRef.current = false;
        setAutoConsult(false);
      }
      const savedSeen = window.localStorage.getItem(SEEN_MISSIONS_STORAGE_KEY);
      if (savedSeen) {
        const parsed = JSON.parse(savedSeen) as unknown;
        if (Array.isArray(parsed)) {
          setSeenMissionKeys(
            parsed.filter((k): k is string => typeof k === "string").slice(-MAX_SEEN_MISSION_KEYS)
          );
        }
      }
    } catch {
      // ignore storage failure
    }
  }, []);

  const seenMissionSet = useMemo(
    () => new Set(seenMissionKeys),
    [seenMissionKeys]
  );

  const persistSeenKeys = useCallback((next: string[]) => {
    const trimmed = next.slice(-MAX_SEEN_MISSION_KEYS);
    try {
      window.localStorage.setItem(
        SEEN_MISSIONS_STORAGE_KEY,
        JSON.stringify(trimmed)
      );
    } catch {
      // ignore storage failure
    }
  }, []);

  const markMissionSeen = useCallback(
    (m: UnifiedMissionCardItem) => {
      if (m.status !== "completed" && m.status !== "failed") return;
      const key = missionSeenKey(m);
      setSeenMissionKeys((prev) => {
        if (prev.includes(key)) return prev;
        const next = [...prev, key].slice(-MAX_SEEN_MISSION_KEYS);
        persistSeenKeys(next);
        return next;
      });
    },
    [persistSeenKeys]
  );

  const isMissionUnread = useCallback(
    (m: UnifiedMissionCardItem): boolean =>
      (m.status === "completed" || m.status === "failed") &&
      !seenMissionSet.has(missionSeenKey(m)),
    [seenMissionSet]
  );

  const lastGeneralWorkDirRef = useRef<string>("");
  const autoPinnedByBotRef = useRef<boolean>(false);
  const lastGeneralAutoConsultRef = useRef<boolean>(true);
  const autoConsultPinnedOffRef = useRef<boolean>(false);
  const autoConsultRef = useRef<boolean>(autoConsult);
  autoConsultRef.current = autoConsult;
  const workingDirRef = useRef<string>("");
  workingDirRef.current = workingDir;
  const dispatchTargetRef = useRef<string>(dispatchTarget);
  dispatchTargetRef.current = dispatchTarget;
  const assigneeProfilesRef =
    useRef<Record<string, AssigneeProfile>>(assigneeProfiles);
  assigneeProfilesRef.current = assigneeProfiles;

  /**
   * Auto-switches `📁` to a bot's dedicated `working_dir` (e.g. `@executive-secretary`
   * -> `D:\Pro-manage\office-ops`) and auto-unticks `ประสานงานอัตโนมัติ` for personal
   * `office` bots (restoring both when switching back to another department bot).
   */
  const syncWorkspaceForBot = useCallback(
    (
      nextSlug: string,
      profilesMap: Record<string, AssigneeProfile> = assigneeProfilesRef.current
    ) => {
      const nextProf = profilesMap[nextSlug];
      const pinned = (nextProf?.workingDir ?? "").trim();
      if (pinned) {
        if (!autoPinnedByBotRef.current) {
          lastGeneralWorkDirRef.current = workingDirRef.current;
        }
        autoPinnedByBotRef.current = true;
        setCustomPathMode(false);
        setWorkingDir(pinned);
      } else if (autoPinnedByBotRef.current) {
        autoPinnedByBotRef.current = false;
        setCustomPathMode(false);
        setWorkingDir(lastGeneralWorkDirRef.current);
      }

      const isPersonalOfficeBot = nextProf?.team === "office";
      if (isPersonalOfficeBot) {
        if (!autoConsultPinnedOffRef.current) {
          lastGeneralAutoConsultRef.current = autoConsultRef.current;
        }
        autoConsultPinnedOffRef.current = true;
        setAutoConsult(false);
      } else if (autoConsultPinnedOffRef.current) {
        autoConsultPinnedOffRef.current = false;
        setAutoConsult(lastGeneralAutoConsultRef.current);
      }
    },
    []
  );

  const updateWorkingDir = (val: string) => {
    // Explicit manual override by the user in `📁`
    autoPinnedByBotRef.current = false;
    setWorkingDir(val);
    const activePinned = (
      assigneeProfilesRef.current[dispatchTargetRef.current]?.workingDir ?? ""
    ).trim();
    if (!activePinned) {
      lastGeneralWorkDirRef.current = val;
      try {
        window.localStorage.setItem(WORKDIR_STORAGE_KEY, val);
      } catch {
        // ignore
      }
    }
  };

  const toggleAutoConsult = (checked: boolean) => {
    autoConsultPinnedOffRef.current = false;
    setAutoConsult(checked);
    const activeTeam =
      assigneeProfilesRef.current[dispatchTargetRef.current]?.team;
    if (activeTeam !== "office") {
      lastGeneralAutoConsultRef.current = checked;
      try {
        window.localStorage.setItem(
          AUTO_CONSULT_STORAGE_KEY,
          checked ? "1" : "0"
        );
      } catch {
        // ignore
      }
    }
  };

  const loadWorkspaces = useCallback(() => {
    fetch("/api/projects", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        if (!data || typeof data !== "object") return;
        const list = (data as { projects?: unknown }).projects;
        if (!Array.isArray(list)) return;
        setWorkspaces(
          list
            .filter(
              (
                p
              ): p is {
                name: string;
                path: string;
                policy?: ProjectModelPolicy;
                metadata_only?: boolean;
              } =>
                typeof p === "object" &&
                p !== null &&
                typeof (p as { path?: unknown }).path === "string" &&
                (p as { path: string }).path.length > 0
            )
            .map((p) => ({
              name: p.name,
              path: p.path,
              policy: p.policy ?? "standard",
              metadataOnly: Boolean(p.metadata_only),
              isPrivate:
                Boolean(p.metadata_only) || p.policy === "strict_local",
            }))
        );
      })
      .catch(() => {});
  }, []);

  const loadBots = useCallback(() => {
    fetchBotsCached()
      .then((data) => {
        const list = Array.isArray(data?.bots) ? data.bots : [];
        const customProfiles: AssigneeProfile[] = [];
        const marketingSlugs: string[] = [];
        const localMap: Record<string, boolean> = {};
        const modelMap: Record<string, string> = {};

        for (const b of list) {
          if (!b || typeof b !== "object") continue;
          const obj = b as {
            slug?: string;
            name?: string;
            description?: string;
            team?: string;
            team_label?: string;
            teamLabel?: string;
            color?: string;
            hat?: string;
            skills?: unknown;
            model?: string;
            working_dir?: string;
            memory_policy?: string;
            localOnly?: boolean;
            local_only?: boolean;
          };
          if (typeof obj.slug !== "string" || !obj.slug) continue;
          const lo = obj.localOnly ?? obj.local_only;
          if (typeof lo === "boolean") localMap[obj.slug] = lo;
          if (typeof obj.model === "string" && obj.model) {
            modelMap[obj.slug] = obj.model;
          }
          const botWorkDir =
            typeof obj.working_dir === "string" && obj.working_dir.trim()
              ? obj.working_dir.trim()
              : undefined;
          const skillsArr = Array.isArray(obj.skills)
            ? obj.skills.filter((s): s is string => typeof s === "string")
            : [];
          const meta = resolveRosterTeamMeta({
            slug: obj.slug,
            name: obj.name,
            team: typeof obj.team === "string" ? obj.team : undefined,
            team_label:
              typeof obj.team_label === "string" ? obj.team_label : undefined,
            teamLabel:
              typeof obj.teamLabel === "string" ? obj.teamLabel : undefined,
            color: typeof obj.color === "string" ? obj.color : undefined,
            hat: typeof obj.hat === "string" ? obj.hat : undefined,
            skills: skillsArr,
          });
          if (meta.team === "marketing") marketingSlugs.push(obj.slug);

          const theme = getDepartmentTheme(meta.team, meta.color, meta.teamLabel);
          const fullName =
            typeof obj.name === "string" && obj.name.trim()
              ? obj.name.trim()
              : obj.slug;
          const desc =
            typeof obj.description === "string" && obj.description.trim()
              ? obj.description.trim()
              : skillsArr.length > 0
                ? `ผู้เชี่ยวชาญประจำทีม ${theme.badge} (สกิล: ${skillsArr.join(", ")})`
                : `ผู้ช่วยเฉพาะทางประจำทีม ${theme.badge}`;

          customProfiles.push({
            slug: obj.slug,
            shortLabel: deriveShortBotTitle(fullName, obj.slug),
            fullName,
            description: desc,
            placeholderHint: `เช่น ${desc.slice(0, 78)}${desc.length > 78 ? "…" : ""}`,
            team: meta.team,
            teamBadge:
              (typeof obj.team_label === "string" && obj.team_label.trim()) ||
              theme.badge,
            color: meta.color,
            localOnly: Boolean(lo),
            readOnly: obj.memory_policy === "zero_memory",
            skills: skillsArr,
            workingDir: botWorkDir,
          });
        }

        // Group bots by department (Marketing -> Custom Business Depts -> Office -> Core)
        // with lead strategists placed first inside their department.
        customProfiles.sort((a, b) => {
          const rDiff = teamSortRank(a.team) - teamSortRank(b.team);
          if (rDiff !== 0) return rDiff;
          if (a.team !== b.team) return a.team.localeCompare(b.team);
          const aLead = /strategist|analyst|lead|secretary/.test(a.slug) ? 0 : 1;
          const bLead = /strategist|analyst|lead|secretary/.test(b.slug) ? 0 : 1;
          if (aLead !== bLead) return aLead - bLead;
          return a.slug.localeCompare(b.slug);
        });

        const nextProfiles: Record<string, AssigneeProfile> = {
          ...CORE_ASSIGNEE_PROFILES,
        };
        for (const p of customProfiles) nextProfiles[p.slug] = p;

        const slugs = customProfiles.map((p) => p.slug);
        const preferred = marketingSlugs.includes("marketing-strategist")
          ? "marketing-strategist"
          : (marketingSlugs[0] ?? "marketing-strategist");
        const ordered = [...slugs];
        for (const core of ["chief", "builder", "qa", "critic"]) {
          if (!ordered.includes(core)) ordered.push(core);
        }
        setAssigneeProfiles(nextProfiles);
        assigneeProfilesRef.current = nextProfiles;
        setBotChips(ordered);
        setBotLocalOnly(localMap);
        setBotModels(modelMap);
        setPreferredMarketingBot(preferred);
        const resolvedTarget = ordered.includes(dispatchTargetRef.current)
          ? dispatchTargetRef.current
          : (slugs[0] ?? "builder");
        setDispatchTarget(resolvedTarget);
        if (nextProfiles[resolvedTarget]?.workingDir) {
          syncWorkspaceForBot(resolvedTarget, nextProfiles);
        }
      })
      .catch(() => {});
  }, [syncWorkspaceForBot]);

  const loadModelCapabilities = useCallback(() => {
    fetch("/api/models", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        if (!data || typeof data !== "object") return;
        const d = data as {
          saved?: Record<string, string>;
          trusted_local_providers?: unknown;
          untrusted_local_overrides?: unknown;
          direct_api_providers?: unknown;
          opencode_installed?: boolean;
        };
        if (d.saved && typeof d.saved === "object") setRoleModels(d.saved);
        if (Array.isArray(d.trusted_local_providers)) {
          setTrustedLocalProviders(
            d.trusted_local_providers.filter(
              (p): p is string => typeof p === "string" && p.length > 0
            )
          );
        }
        if (Array.isArray(d.untrusted_local_overrides)) {
          setUntrustedLocalOverrides(
            d.untrusted_local_overrides.filter(
              (p): p is string => typeof p === "string" && p.length > 0
            )
          );
        }
        if (Array.isArray(d.direct_api_providers)) {
          setDirectApiProviders(
            d.direct_api_providers.filter(
              (p): p is string => typeof p === "string" && p.length > 0
            )
          );
        }
        if (typeof d.opencode_installed === "boolean") {
          setOpencodeInstalled(d.opencode_installed);
        }
      })
      .catch(() => {});
  }, []);

  const loadWikiCatalog = useCallback(() => {
    fetch("/api/wiki?status=verified&include_inbox=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        if (!data || typeof data !== "object") return;
        const d = data as {
          notes?: WikiNoteItem[];
          inbox?: MobileInboxItem[];
        };
        if (Array.isArray(d.notes)) setVerifiedWikiCatalog(d.notes);
        if (Array.isArray(d.inbox)) setMobileInboxItems(d.inbox);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadWorkspaces();
    loadBots();
    loadModelCapabilities();
    loadWikiCatalog();
    const onBots = () => {
      loadBots();
      loadModelCapabilities();
      loadWorkspaces();
    };
    const onProjects = () => loadWorkspaces();
    window.addEventListener("agent-hud:bots-updated", onBots);
    window.addEventListener("agent-hud:projects-updated", onProjects);
    return () => {
      window.removeEventListener("agent-hud:bots-updated", onBots);
      window.removeEventListener("agent-hud:projects-updated", onProjects);
    };
  }, [loadWorkspaces, loadBots, loadModelCapabilities, loadWikiCatalog]);

  // Build unified mission items (UI missions + rolled-up Antigravity & OpenCode sessions)
  const allMissions = useMemo(() => {
    const items = deriveUnifiedMissionItems({
      missions: rawSnapshot.missions as AgentMission[] | undefined,
      tasks,
      telemetry: rawSnapshot.telemetry,
      heartbeats: rawSnapshot.heartbeats,
      roleConfigs: rawSnapshot.roleConfigs,
    });
    if (!selectedAgent) return items;
    return items.filter((m) => m.leadExecutor === selectedAgent);
  }, [rawSnapshot, tasks, selectedAgent]);

  const counts = useMemo(() => {
    const c = { all: allMissions.length, orbit_ui: 0, antigravity: 0, opencode: 0 };
    for (const m of allMissions) c[m.sourceChannel] += 1;
    return c;
  }, [allMissions]);

  const unreadByChannel = useMemo(() => {
    const u = { all: 0, orbit_ui: 0, antigravity: 0, opencode: 0 };
    for (const m of allMissions) {
      if (isMissionUnread(m)) {
        u.all += 1;
        u[m.sourceChannel] += 1;
      }
    }
    return u;
  }, [allMissions, isMissionUnread]);

  const filteredMissions = useMemo(
    () =>
      sourceFilter === "all"
        ? allMissions
        : allMissions.filter((m) => m.sourceChannel === sourceFilter),
    [allMissions, sourceFilter]
  );

  const activeMissions = useMemo(
    () =>
      filteredMissions.filter(
        (m) => m.status === "running" || m.status === "awaiting_approval"
      ),
    [filteredMissions]
  );
  const finishedMissions = useMemo(
    () =>
      filteredMissions.filter(
        (m) => m.status !== "running" && m.status !== "awaiting_approval"
      ),
    [filteredMissions]
  );

  const unreadFinishedCount = useMemo(
    () => finishedMissions.filter((m) => isMissionUnread(m)).length,
    [finishedMissions, isMissionUnread]
  );

  const markAllFinishedSeen = useCallback(() => {
    const keysToAdd = finishedMissions
      .filter((m) => m.status === "completed" || m.status === "failed")
      .map(missionSeenKey);
    if (keysToAdd.length === 0) return;
    setSeenMissionKeys((prev) => {
      const merged = Array.from(new Set([...prev, ...keysToAdd])).slice(
        -MAX_SEEN_MISSION_KEYS
      );
      persistSeenKeys(merged);
      return merged;
    });
  }, [finishedMissions, persistSeenKeys]);

  const selectedMission: UnifiedMissionCardItem | null = useMemo(() => {
    if (selectedMissionId) {
      const exact = allMissions.find((m) => m.id === selectedMissionId);
      if (exact) return exact;
    }
    // Prefer newest Orbit UI mission if available, else first item in filtered list
    const firstUi = filteredMissions.find((m) => m.sourceChannel === "orbit_ui");
    return firstUi ?? filteredMissions[0] ?? allMissions[0] ?? null;
  }, [selectedMissionId, allMissions, filteredMissions]);

  // Prefill consumption (from Changes & Undo, Department Architect, or Next-Step buttons)
  const isSlugModelLocal = useCallback(
    (slug: string): boolean => {
      const rKey =
        slug === "builder" || slug === "aiva"
          ? "aiva"
          : slug === "qa" || slug === "aiva_qa"
            ? "aiva_qa"
            : slug === "critic" || slug === "aiva_critic"
              ? "aiva_critic"
              : slug === "chief" || slug === "aiva_chief"
                ? "aiva_chief"
                : `bot:${slug}`;
      const mdl = roleModels[rKey] ?? botModels[slug] ?? DEFAULT_LOCAL_MODEL;
      return isLocalModelId(
        mdl,
        trustedLocalProviders,
        untrustedLocalOverrides
      );
    },
    [roleModels, botModels, trustedLocalProviders, untrustedLocalOverrides]
  );

  const applyPrefill = useCallback(
    (
      detail: Omit<DispatchPrefill, "nonce"> & { isLocalTainted?: boolean }
    ) => {
      const isHandoff = Boolean(detail.sourceLabel);
      let effectiveTarget = detail.target?.trim() || preferredMarketingBot;
      if (isHandoff && dispatchTarget && !CORE_DISPATCH_TARGETS.has(dispatchTarget)) {
        effectiveTarget = detail.target?.trim() || dispatchTarget;
      }
      const targetLocal = isSlugModelLocal(effectiveTarget);

      let matchedWs: WorkspaceEntry | null = null;
      if (detail.workingDir || detail.projectName) {
        const norm = (s: string) => s.trim().replace(/[\\/]+/g, "/").toLowerCase();
        matchedWs =
          (detail.workingDir
            ? workspaces.find((w) => norm(w.path) === norm(detail.workingDir!))
            : undefined) ??
          (detail.projectName
            ? workspaces.find(
                (w) => w.name.toLowerCase() === detail.projectName!.toLowerCase()
              )
            : undefined) ??
          null;
      }

      const isPrivateHandoff = detail.isPrivate === true;
      const targetPinnedDir = (
        assigneeProfilesRef.current[effectiveTarget]?.workingDir ?? ""
      ).trim();
      let effectiveWorkDir = workingDir;
      if (targetPinnedDir) {
        // Dedicated bot working_dir (e.g. executive-secretary -> office-ops) always wins by default
        syncWorkspaceForBot(effectiveTarget);
        effectiveWorkDir = targetPinnedDir;
      } else {
        syncWorkspaceForBot(effectiveTarget);
        if (matchedWs && !isPrivateHandoff && !matchedWs.metadataOnly) {
          setCustomPathMode(false);
          updateWorkingDir(matchedWs.path);
          effectiveWorkDir = matchedWs.path;
        }
      }

      let prompt = detail.prompt ?? "";
      if (isHandoff && detail.featureTitle) {
        prompt = buildCrossTeamHandoffBrief({
          sourceLabel: detail.sourceLabel ?? "AGENT",
          targetBotSlug: effectiveTarget,
          projectName: detail.projectName,
          featureTitle: detail.featureTitle,
          technicalSummary: detail.technicalSummary,
          isPrivate: detail.isPrivate,
          isLocalTainted: detail.isLocalTainted,
          targetModelIsLocal: targetLocal,
        });
      }
      if (isPrivateHandoff || matchedWs?.metadataOnly === true) {
        prompt = buildCrossTeamHandoffBrief({
          sourceLabel: detail.sourceLabel ?? "AGENT",
          targetBotSlug: effectiveTarget,
          featureTitle: "",
          isPrivate: true,
        });
      }

      setBotChips((prev) =>
        prev.includes(effectiveTarget) ? prev : [...prev, effectiveTarget]
      );
      setDispatchTarget(effectiveTarget);
      setDispatchInput(prompt.replace(/^@[\w-]+\s+/, ""));
      const folderLabel = effectiveWorkDir.trim()
        ? effectiveWorkDir.trim().split(/[\\/]+/).filter(Boolean).pop() ??
          effectiveWorkDir.trim()
        : "";
      const blockedByTaint =
        detail.isLocalTainted === true && !targetLocal;
      setDispatchNotice({
        tone: blockedByTaint ? "warn" : "ok",
        text: blockedByTaint
          ? `@${effectiveTarget} ใช้โมเดล Cloud — ระบบจึงตัดเนื้อหาที่อ้างอิงความรู้ 🔒 Local-Only Wiki ออกอัตโนมัติ (สลับเป็นบอท Local หากต้องการส่งต่อข้อมูลภายใน)`
          : folderLabel
            ? `เตรียมคำสั่งส่งต่อให้ @${effectiveTarget} แล้ว (โฟลเดอร์เป้าหมาย: ${folderLabel})`
            : `เตรียมคำสั่งส่งต่อให้ @${effectiveTarget} แล้ว`,
      });
      textareaRef.current?.focus();
    },
    [
      preferredMarketingBot,
      dispatchTarget,
      workspaces,
      workingDir,
      isSlugModelLocal,
      syncWorkspaceForBot,
    ]
  );

  useEffect(() => {
    const onEv = (ev: Event) => {
      const detail = (ev as CustomEvent<Omit<DispatchPrefill, "nonce">>).detail;
      if (detail) applyPrefill(detail);
    };
    window.addEventListener("agent-hud:prefill-dispatch", onEv);
    return () => window.removeEventListener("agent-hud:prefill-dispatch", onEv);
  }, [applyPrefill]);

  useEffect(() => {
    if (!prefill) return;
    applyPrefill(prefill);
    onConsumePrefill?.();
  }, [prefill, applyPrefill, onConsumePrefill]);

  // Active model & policy state for the composer
  const aivaHb = rawSnapshot?.heartbeats?.aiva;
  const isAivaServerOffline =
    aivaHb?.status === "offline" &&
    aivaHb?.metrics?.fallback_mode !== "antigravity_solo" &&
    aivaHb?.metrics?.server_reachable === false;

  const getEffectiveModelForSlug = useCallback(
    (slug: string): string => {
      const rKey =
        slug === "builder" || slug === "aiva"
          ? "aiva"
          : slug === "qa" || slug === "aiva_qa"
            ? "aiva_qa"
            : slug === "critic" || slug === "aiva_critic"
              ? "aiva_critic"
              : slug === "chief" || slug === "aiva_chief"
                ? "aiva_chief"
                : `bot:${slug}`;
      return (
        roleModels[rKey] ??
        rawSnapshot?.roleConfigs?.[rKey] ??
        botModels[slug] ??
        DEFAULT_LOCAL_MODEL
      ).trim();
    },
    [roleModels, rawSnapshot?.roleConfigs, botModels]
  );

  const isSlugOffline = useCallback(
    (slug: string): boolean =>
      isAivaServerOffline &&
      getEffectiveModelForSlug(slug).toLowerCase().startsWith("aiva/"),
    [isAivaServerOffline, getEffectiveModelForSlug]
  );

  const activeTargetModel = getEffectiveModelForSlug(dispatchTarget);
  const isActiveTargetOffline = isSlugOffline(dispatchTarget);
  const isTargetModelLocal = isLocalModelId(
    activeTargetModel,
    trustedLocalProviders,
    untrustedLocalOverrides
  );
  const { provider: activeTargetProvider } =
    extractProviderFromModel(activeTargetModel);
  const isTargetDirectApi =
    !opencodeInstalled ||
    directApiProviders.some((p) => p.toLowerCase() === activeTargetProvider);
  const isLeafTarget = dispatchTarget === "qa" || dispatchTarget === "critic";

  const handleCheckAivaNow = async () => {
    setRetryingAiva(true);
    try {
      if (onRetryAiva) {
        await onRetryAiva();
      } else {
        await fetch("/api/aiva/health", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "check" }),
        });
      }
    } catch {
      // SSE stream will reconcile heartbeat status
    } finally {
      setRetryingAiva(false);
    }
  };

  const activeBotPinnedDir = (
    assigneeProfiles[dispatchTarget]?.workingDir ?? ""
  ).trim();

  const selectedWorkspaceValue = useMemo(() => {
    const wd = workingDir.trim();
    if (!wd) return customPathMode ? "__custom__" : "";
    const match = workspaces.find((w) => w.path.toLowerCase() === wd.toLowerCase());
    if (match) return match.path;
    if (activeBotPinnedDir && activeBotPinnedDir.toLowerCase() === wd.toLowerCase()) {
      return activeBotPinnedDir;
    }
    return "__custom__";
  }, [workingDir, workspaces, customPathMode, activeBotPinnedDir]);

  const detectedSheetLinks = useMemo(
    () => extractGoogleSheetLinks(dispatchInput, 3),
    [dispatchInput]
  );

  const revokeAttachmentPreviews = useCallback((items: PendingAttachmentItem[]) => {
    for (const item of items) {
      if (item.previewUrl) {
        try {
          URL.revokeObjectURL(item.previewUrl);
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const pendingAttachRef = useRef<PendingAttachmentItem[]>([]);
  pendingAttachRef.current = pendingAttachments;
  useEffect(() => {
    return () => {
      revokeAttachmentPreviews(pendingAttachRef.current);
    };
  }, [revokeAttachmentPreviews]);

  const uploadAttachmentFiles = useCallback(
    async (filesInput: File[]) => {
      if (filesInput.length === 0) return;
      const remainingSlots = Math.max(0, 5 - pendingAttachRef.current.length);
      if (remainingSlots === 0) {
        setDispatchNotice({
          tone: "warn",
          text: "แนบไฟล์ได้สูงสุด 5 ไฟล์ต่อ 1 คำสั่ง — ลบไฟล์เดิมบางรายการออกก่อนหากต้องการเพิ่มใหม่",
        });
        return;
      }
      const selected = filesInput.slice(0, remainingSlots);
      const localPreviews = new Map<number, string>();
      const form = new FormData();
      if (workingDir.trim()) form.set("working_dir", workingDir.trim());

      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

      selected.forEach((f, idx) => {
        const isImg = f.type.startsWith("image/");
        const fallbackExt =
          f.type === "image/jpeg"
            ? ".jpg"
            : f.type === "image/webp"
              ? ".webp"
              : ".png";
        const effectiveName =
          f.name && f.name !== "image.png" && f.name !== "blob"
            ? f.name
            : isImg
              ? `screenshot-${stamp}-${idx + 1}${fallbackExt}`
              : f.name || `attachment-${stamp}`;
        const namedFile =
          effectiveName === f.name
            ? f
            : new File([f], effectiveName, { type: f.type });
        if (isImg) {
          try {
            localPreviews.set(idx, URL.createObjectURL(namedFile));
          } catch {
            // ignore preview failure
          }
        }
        form.append("files", namedFile);
      });

      setUploadingAttach(true);
      setDispatchNotice(null);
      try {
        const res = await fetch("/api/attachments", {
          method: "POST",
          headers: { "x-orbit-upload": "1" },
          body: form,
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          attachments?: PendingAttachmentItem[];
          error?: string;
          name?: string;
        };
        if (!res.ok || !Array.isArray(data.attachments)) {
          for (const url of localPreviews.values()) URL.revokeObjectURL(url);
          const errCode = data.error ?? "";
          const msg =
            errCode === "unsupported_file_type"
              ? `ไม่รองรับชนิดไฟล์ "${data.name ?? ""}" (รองรับรูปภาพ PNG/JPG/WebP, Excel .xlsx/.csv, PDF, Markdown, JSON, TXT)`
              : errCode === "file_too_large"
                ? `ไฟล์ "${data.name ?? ""}" มีขนาดเกิน 10 MB`
                : `อัปโหลดไฟล์แนบไม่สำเร็จ (${errCode || res.status})`;
          setDispatchNotice({ tone: "err", text: msg });
          return;
        }

        const withPreviews: PendingAttachmentItem[] = data.attachments.map(
          (att, idx) => ({
            ...att,
            previewUrl: localPreviews.get(idx),
          })
        );
        setPendingAttachments((prev) => [...prev, ...withPreviews]);
        setDispatchNotice({
          tone: "ok",
          text: `แนบไฟล์เรียบร้อย (${withPreviews.map((a) => a.original_name).join(", ")}) — พิมพ์คำสั่งเพิ่มเติมหรือกดสั่งงานได้เลย`,
        });
      } catch {
        for (const url of localPreviews.values()) URL.revokeObjectURL(url);
        setDispatchNotice({
          tone: "err",
          text: "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่ออัปโหลดไฟล์แนบได้",
        });
      } finally {
        setUploadingAttach(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [workingDir]
  );

  const removePendingAttachment = (id: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target) revokeAttachmentPreviews([target]);
      return prev.filter((x) => x.id !== id);
    });
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "file") {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void uploadAttachmentFiles(files);
    }
  };

  const sendMission = async () => {
    const rawText = dispatchInput.trim();
    if (!rawText && pendingAttachments.length === 0) return;
    if (isSendingRef.current || uploadingAttach) {
      setDispatchNotice({
        tone: "warn",
        text: uploadingAttach
          ? "กำลังอัปโหลดไฟล์แนบอยู่ กรุณารอสักครู่..."
          : "ระบบกำลังส่งคำสั่งก่อนหน้าอยู่ — ป้องกันการกดซ้ำเรียบร้อย",
      });
      return;
    }

    let target = dispatchTarget;
    let prompt = rawText;
    const mention = rawText.match(/^@([\w-]+)\s+([\s\S]+)$/);
    let effectiveSendWorkDir = workingDir.trim();
    let effectiveAutoConsult = autoConsult;
    if (mention) {
      target = mention[1];
      prompt = mention[2].trim();
      const mentionProf = assigneeProfilesRef.current[target];
      const mentionPinned = (mentionProf?.workingDir ?? "").trim();
      if (target !== dispatchTarget) {
        if (mentionPinned) effectiveSendWorkDir = mentionPinned;
        if (mentionProf?.team === "office") effectiveAutoConsult = false;
        setDispatchTarget(target);
        syncWorkspaceForBot(target);
      }
    }
    if (!prompt && pendingAttachments.length > 0) {
      prompt = `ช่วยตรวจสอบและวิเคราะห์ไฟล์ที่แนบมานี้ (${pendingAttachments.map((a) => a.original_name).join(", ")})`;
    }

    if (isSlugOffline(target)) {
      const prof = assigneeProfilesRef.current[target];
      const lockedLocal = prof?.localOnly || botLocalOnly[target];
      setDispatchNotice({
        tone: "err",
        text: lockedLocal
          ? `โมเดล Local AIVA ออฟไลน์อยู่ — @${target} ล็อก 🔒 Local-Only เพื่อปกป้องข้อมูลลับ จึงหยุดรับงานชั่วคราว (กรุณาต่อเครือข่ายภายใน/VPN แล้วกด เช็กสัญญาณ AIVA)`
          : `โมเดล Local AIVA ออฟไลน์อยู่ — @${target} หยุดรับงานชั่วคราว (กรุณาต่อ VPN/LAN หรือสลับโมเดลของบอทในหน้า Team & Bots ไปใช้ Cloud AI)`,
      });
      return;
    }

    isSendingRef.current = true;
    setIsSending(true);
    setDispatchNotice(null);

    const allowedPinnedWikiIds = pinnedWikiIds.filter((wid) => {
      if (isTargetModelLocal) return true;
      const item = verifiedWikiCatalog.find((w) => w.id === wid);
      return item?.privacy_tier === "cloud_safe";
    });

    try {
      const res = await fetch("/api/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target,
          prompt,
          working_dir: effectiveSendWorkDir || undefined,
          auto_consult:
            effectiveAutoConsult && target !== "qa" && target !== "critic",
          ...(allowedPinnedWikiIds.length > 0
            ? { pinned_wiki_ids: allowedPinnedWikiIds }
            : {}),
          ...(pendingAttachments.length > 0
            ? {
                attachments: pendingAttachments.map((a) => ({
                  id: a.id,
                  original_name: a.original_name,
                  working_dir: a.working_dir,
                })),
              }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        mission_id?: string;
        task_id?: string;
        execution_mode?: string;
        auto_consult?: boolean;
        error?: string;
      };

      if (!res.ok) {
        const code = data.error ?? "";
        const msg =
          code === "duplicate_dispatch_debounced"
            ? "คำสั่งนี้เพิ่งถูกส่งไปแล้วเมื่อสักครู่ — ระบบบล็อกการส่งซ้ำให้อัตโนมัติ"
            : code === "aiva_model_offline"
              ? botLocalOnly[target] || assigneeProfilesRef.current[target]?.localOnly
                ? `โมเดล Local AIVA ออฟไลน์อยู่ — @${target} ล็อก 🔒 Local-Only เพื่อปกป้องข้อมูลลับ จึงหยุดรับงานชั่วคราว (กรุณาต่อ VPN/LAN แล้วกด เช็กสัญญาณ AIVA)`
                : `โมเดล Local AIVA ออฟไลน์อยู่ — @${target} หยุดรับงานชั่วคราว (กรุณาต่อ VPN/LAN หรือสลับโมเดลของบอทไปใช้ Cloud AI)`
              : code === "hybrid_project_blocks_cloud_full_agent"
                ? `โปรเจกต์โหมด Hybrid บล็อกโมเดล Cloud แบบ Full-Agent — กรุณาสลับ @${target} เป็นโมเดล Local หรือใช้โหมด Direct API`
                : code === "strict_local_project_requires_local_model"
                  ? `โปรเจกต์นี้ล็อก Local-Only 100% — กรุณาสลับโมเดลของ @${target} เป็น Local ก่อนสั่งงาน`
                  : code === "local_only_requires_local_model"
                    ? `@${target} ล็อก LOCAL-ONLY — ใช้ได้เฉพาะโมเดล Local เท่านั้น`
                    : `ส่งคำสั่งไปที่ @${target} ไม่สำเร็จ (${res.status}${code ? `: ${code}` : ""})`;
        setDispatchNotice({
          tone: code === "duplicate_dispatch_debounced" ? "warn" : "err",
          text: msg,
        });
        return;
      }

      setDispatchInput("");
      revokeAttachmentPreviews(pendingAttachments);
      setPendingAttachments([]);
      setPinnedWikiIds([]);
      setWikiPickerOpen(false);
      setReaderView("report");

      const handoffCtx = activeHandoffRef.current;
      activeHandoffRef.current = null;
      let stayOnSourceReport = false;
      let remainingCount = 0;

      if (handoffCtx && handoffCtx.target === target) {
        const prevSent = dispatchedHandoffs[handoffCtx.missionId] ?? [];
        const nextSent = prevSent.includes(target)
          ? prevSent
          : [...prevSent, target];
        setDispatchedHandoffs((prev) => ({
          ...prev,
          [handoffCtx.missionId]: nextSent,
        }));
        remainingCount = handoffCtx.allTargets.filter(
          (t) => !nextSent.includes(t)
        ).length;
        if (remainingCount > 0) {
          stayOnSourceReport = true;
        }
      }

      if (data.mission_id && !stayOnSourceReport) {
        setSelectedMissionId(data.mission_id);
        setSourceFilter("all");
      }
      setDispatchNotice({
        tone: "ok",
        text: stayOnSourceReport
          ? `ส่งคำสั่งให้ @${target} แล้ว — ยังเหลืออีก ${remainingCount} แผนกที่แนะนำด้านบน (กดสั่งทำต่อได้เลยโดยไม่หลุดจากหน้านี้)`
          : data.auto_consult
            ? `รับภารกิจให้ @${target} แล้ว — ระบบจะประสานงานข้ามทีมและสรุปรายงานให้โดยอัตโนมัติ`
            : `ส่งคำสั่งให้ @${target} เรียบร้อยแล้ว`,
      });
    } catch {
      setDispatchNotice({
        tone: "err",
        text: `ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อส่งคำสั่งให้ @${target} ได้`,
      });
    } finally {
      setTimeout(() => {
        isSendingRef.current = false;
        setIsSending(false);
      }, 1200);
    }
  };

  const downloadMissionMarkdown = (m: UnifiedMissionCardItem) => {
    if (!m.reportMd || m.isPrivate) return;
    const blob = new Blob(["\uFEFF" + m.reportMd], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const safeProj = (m.projectName || "mission")
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .toLowerCase();
    const safeLead = m.leadDisplay.replace(/[^a-zA-Z0-9_-]+/g, "");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeProj}-${safeLead}-${stamp}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyMissionMarkdown = async (m: UnifiedMissionCardItem) => {
    const text = m.reportMd || m.cleanBody;
    if (!text || m.isPrivate) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(m.id);
      setTimeout(() => setCopiedId((prev) => (prev === m.id ? null : prev)), 2000);
    } catch {
      // clipboard blocked
    }
  };

  const copyOriginalPrompt = async (m: UnifiedMissionCardItem) => {
    const text = (m.userPrompt || m.title || "").trim();
    if (!text || m.isPrivate) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPromptId(m.id);
      setTimeout(
        () => setCopiedPromptId((prev) => (prev === m.id ? null : prev)),
        2000
      );
    } catch {
      // clipboard blocked
    }
  };

  const loadPromptForRetry = (m: UnifiedMissionCardItem) => {
    if (m.isPrivate) return;
    const text = (m.userPrompt || m.title || "").trim();
    if (!text) return;
    const slug =
      m.leadBotId ||
      (m.leadExecutor === "aiva_qa"
        ? "qa"
        : m.leadExecutor === "aiva_critic"
          ? "critic"
          : "builder");
    setBotChips((prev) => (prev.includes(slug) ? prev : [...prev, slug]));
    setDispatchTarget(slug);
    const retryPinned = (assigneeProfilesRef.current[slug]?.workingDir ?? "").trim();
    if (retryPinned) {
      syncWorkspaceForBot(slug);
    } else if (m.workingDir) {
      setCustomPathMode(false);
      updateWorkingDir(m.workingDir);
    } else if (m.projectName) {
      const matched = workspaces.find(
        (w) => w.name.toLowerCase() === m.projectName!.toLowerCase()
      );
      if (matched && !matched.metadataOnly) {
        setCustomPathMode(false);
        updateWorkingDir(matched.path);
      }
    }
    setDispatchInput(text);
    setDispatchNotice({
      tone: "ok",
      text: `ดึงคำถามเดิมกลับมาใส่ช่องสั่งงานของ @${slug} แล้ว — แก้ไขหรือสลับโมเดลแล้วกดสั่งงานได้เลย`,
    });
    textareaRef.current?.focus();
  };

  const rawConsoleRows = useMemo(() => {
    const rev = [...telemetry].reverse();
    if (rawAlertsOnly) {
      return rev.filter(
        (r) =>
          r.event_type === "rule_alert" ||
          r.event_type === "approval_req" ||
          r.event_type === "error" ||
          Boolean(r.raw_payload.stderr)
      );
    }
    return rev.filter((r) => {
      const s = (r.speech_summary || "").trim();
      return (
        !s.startsWith("[agent-hud] Watching transcript:") &&
        s !== "update_steps" &&
        s !== "update_focus" &&
        s !== "manage_task" &&
        s !== "send_message"
      );
    });
  }, [telemetry, rawAlertsOnly]);

  const renderMissionRow = (m: UnifiedMissionCardItem) => {
    const isSelected = selectedMission?.id === m.id;
    const isRunning =
      m.status === "running" || m.status === "awaiting_approval";
    const isFailed = m.status === "failed" || m.status === "killed";
    const unread = isMissionUnread(m);
    const railDotCls = isRunning
      ? "bg-amber-400"
      : isFailed
        ? "bg-rose-500"
        : unread
          ? "bg-cyan-500"
          : "bg-emerald-500";
    const consultCount = m.steps.filter((s) => s.kind === "consult").length;

    return (
      <button
        key={m.id}
        type="button"
        onClick={() => {
          setSelectedMissionId(m.id);
          setReaderView("report");
          markMissionSeen(m);
        }}
        className={`group relative w-full rounded-lg border py-2.5 pr-3 pl-3.5 text-left transition-colors ${
          isSelected
            ? "border-cyan-500/75 bg-slate-900/95 shadow-xs"
            : unread
              ? "border-cyan-500/50 bg-cyan-950/25 hover:border-cyan-500/70 hover:bg-cyan-950/35"
              : "border-slate-800/80 bg-slate-950/45 hover:border-slate-700 hover:bg-slate-900/55"
        }`}
      >
        <span
          aria-hidden="true"
          className={`absolute inset-y-2 left-0 w-[2.5px] rounded-r-full ${railDotCls}`}
        />
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-400">
          <div className="flex min-w-0 items-center gap-1.5 truncate">
            {unread && (
              <span
                aria-label="งานเสร็จแล้ว ยังไม่ได้เปิดดู"
                className="h-2 w-2 shrink-0 rounded-full bg-cyan-500"
              />
            )}
            <span className="font-medium text-slate-300">{m.sourceLabel}</span>
            {m.leadDisplay.toLowerCase() !== m.sourceLabel.toLowerCase() && (
              <>
                <span className="text-slate-600">/</span>
                <span className="font-semibold text-cyan-300">{m.leadDisplay}</span>
              </>
            )}
            {m.projectName && (
              <span className="truncate rounded bg-slate-900/80 px-1.5 py-0.2 font-mono text-[10.5px] text-slate-400">
                {m.projectName}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {unread && (
              <span className="rounded-full bg-cyan-600 px-1.5 py-0.2 text-[10px] font-semibold text-white">
                ใหม่
              </span>
            )}
            <span className="font-mono text-[11px] tabular-nums text-slate-500">
              {formatLocalTime(m.startedAt)}
            </span>
          </div>
        </div>

        <div className="mt-0.5 line-clamp-2 text-[13.5px] font-semibold leading-snug text-slate-100">
          {m.title}
        </div>

        <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px]">
          <span
            className={`inline-flex min-w-0 items-center gap-1.5 truncate font-medium ${
              isRunning
                ? "text-amber-300"
                : isFailed
                  ? "text-rose-300"
                  : "text-emerald-300"
            }`}
          >
            {isRunning && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
            <span className="truncate">{m.stepLabel}</span>
          </span>
          {consultCount > 0 && (
            <span className="shrink-0 text-[11px] text-slate-400">
              ปรึกษา {consultCount} รอบ
            </span>
          )}
        </div>
      </button>
    );
  };

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
      {/* LEFT PANEL (4 cols): Compact Editorial Mission Ledger */}
      <div className="flex h-[540px] flex-col rounded-xl border border-slate-700/75 bg-[#0F1624] p-3.5 shadow-sm lg:col-span-4 lg:h-[680px] xl:h-[740px]">
        <div className="flex items-baseline justify-between gap-2 pb-2.5">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-100">
            รายการภารกิจ
          </h2>
          <div className="text-[11.5px] font-medium tabular-nums text-slate-400">
            {activeMissions.length > 0 ? (
              <span className="text-amber-300">
                กำลังทำ {activeMissions.length}
              </span>
            ) : (
              <span className="text-emerald-300">พร้อมงานใหม่</span>
            )}
            <span className="mx-1.5 text-slate-600">/</span>
            <span>เสร็จ {finishedMissions.length}</span>
          </div>
        </div>

        {/* Segmented Source Channel Filter */}
        <div className="mb-2.5 flex flex-wrap gap-1 border-b border-slate-800/80 pb-2.5">
          {(
            [
              ["all", "ทั้งหมด", counts.all, unreadByChannel.all],
              ["orbit_ui", "หน้าเว็บ", counts.orbit_ui, unreadByChannel.orbit_ui],
              [
                "antigravity",
                "Antigravity",
                counts.antigravity,
                unreadByChannel.antigravity,
              ],
              ["opencode", "OpenCode", counts.opencode, unreadByChannel.opencode],
            ] as const
          ).map(([key, label, cnt, unreadCnt]) => {
            const active = sourceFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSourceFilter(key)}
                className={`inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium transition-colors ${
                  active
                    ? "bg-cyan-600 text-white"
                    : "border border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                }`}
              >
                {unreadCnt > 0 && (
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${
                      active ? "bg-white" : "bg-cyan-500"
                    }`}
                  />
                )}
                <span>{label}</span>
                <span
                  className={`font-mono text-[10.5px] tabular-nums ${
                    active
                      ? "text-white/90"
                      : cnt > 0
                        ? "font-semibold text-cyan-300"
                        : "text-slate-500"
                  }`}
                >
                  {cnt}
                </span>
              </button>
            );
          })}
        </div>

        {/* Mission Lists: Active pinned on top, Completed below */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {activeMissions.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                <span>กำลังดำเนินการ ({activeMissions.length})</span>
              </div>
              <div className="space-y-1.5">{activeMissions.map(renderMissionRow)}</div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-slate-400">
              <div className="flex items-center gap-1.5">
                <span>จบแล้ว ({finishedMissions.length})</span>
                {unreadFinishedCount > 0 && (
                  <span className="rounded-full bg-cyan-600 px-1.5 py-0.2 text-[10px] font-semibold text-white">
                    ยังไม่ได้เปิดดู {unreadFinishedCount}
                  </span>
                )}
              </div>
              {unreadFinishedCount > 0 && (
                <button
                  type="button"
                  onClick={markAllFinishedSeen}
                  className="text-[11px] font-medium text-cyan-400 hover:underline"
                >
                  อ่านทั้งหมด
                </button>
              )}
            </div>
            {finishedMissions.length === 0 ? (
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/40 px-3.5 py-6 text-center text-xs text-slate-400">
                ยังไม่มีภารกิจที่เสร็จในหมวดนี้ — เลือกผู้รับผิดชอบทางขวาเพื่อสั่งงานได้เลย
              </div>
            ) : (
              <div className="space-y-1.5">
                {finishedMissions.map(renderMissionRow)}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT PANEL (8 cols): Full-Height Editorial Document Surface + Slim Integrated Composer */}
      <div className="flex h-[620px] flex-col rounded-xl border border-slate-700/75 bg-[#0B101B] p-3.5 shadow-sm lg:col-span-8 lg:h-[680px] xl:h-[740px]">
        {/* Top Sub-View Bar & Compact Document Actions */}
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
          <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950/90 p-0.5 text-xs">
            {(
              [
                ["report", "รายงานผลลัพธ์"],
                ["notes", "คลังความรู้ & Note"],
                ["changes", "ไฟล์ที่แก้ & Undo"],
                ["raw", "บันทึกเทคนิค"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setReaderView(key)}
                className={`h-6 rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                  readerView === key
                    ? "bg-cyan-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {readerView === "report" && selectedMission && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(selectedMission.status === "running" ||
                selectedMission.status === "awaiting_approval") &&
                selectedMission.rootTaskId &&
                onTaskAction &&
                selectedMission.sourceChannel === "orbit_ui" && (
                  <button
                    type="button"
                    onClick={() =>
                      void onTaskAction(selectedMission.rootTaskId!, "kill")
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-950/60 px-2.5 text-[11.5px] font-semibold text-rose-200 hover:bg-rose-900/60"
                  >
                    <Square className="h-3 w-3" />
                    หยุดภารกิจ
                  </button>
                )}

              {!selectedMission.isPrivate &&
                (selectedMission.cleanBody || selectedMission.reportMd) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const sel =
                          typeof window !== "undefined"
                            ? (window.getSelection()?.toString() ?? "").trim()
                            : "";
                        setNoteTitle(selectedMission.title.slice(0, 100));
                        const defaultTags = [
                          selectedMission.projectName || "",
                          selectedMission.leadBotId || "",
                        ]
                          .filter(Boolean)
                          .join(", ");
                        setNoteTags(defaultTags);
                        setWikiProject(
                          (selectedMission.projectName || "fleet-pm").toLowerCase()
                        );
                        setWikiType(
                          /cost|price|deal|ราคา|ต้นทุน/i.test(
                            `${selectedMission.leadBotId || ""} ${selectedMission.title}`
                          )
                            ? "pricing"
                            : "fact"
                        );
                        setWikiAliases("");
                        setWikiPrivacy("local_only");
                        setWikiConfirmCloud(false);
                        setWikiStatus("verified");
                        setSkillSlug(
                          selectedMission.saveAdvice?.skill_slug ||
                            slugifyAsciiSkillName(selectedMission.title)
                        );
                        setSkillScope("custom");
                        setSkillCategory(
                          inferDefaultSkillCategory(
                            selectedMission.projectName,
                            selectedMission.leadBotId
                          )
                        );
                        setSkillDescription(
                          selectedMission.title.slice(0, 180)
                        );
                        setNoteSelectionText(sel);
                        setNoteUseSelection(sel.length >= 12);
                        setSavedNoteBanner(null);
                        setSaveNoteOpen((v) => !v);
                      }}
                      className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors ${
                        saveNoteOpen
                          ? "border-violet-500/70 bg-violet-600 text-white"
                          : "border-violet-500/40 bg-violet-950/50 text-violet-200 hover:bg-violet-900/50"
                      }`}
                      title="เก็บเป็น Note อ่านเอง, บันทึกความรู้ลงสมองที่ 2 (Wiki) หรือสกัดเป็น Skill ใช้ซ้ำ"
                    >
                      <Bookmark className="h-3 w-3" />
                      บันทึกความรู้ / Note
                    </button>
                    {selectedMission.reportMd && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void copyMissionMarkdown(selectedMission)
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-[11.5px] font-medium text-slate-200 hover:border-slate-600"
                        >
                          {copiedId === selectedMission.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" />
                              คัดลอกแล้ว
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              คัดลอก
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadMissionMarkdown(selectedMission)
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-emerald-500"
                        >
                          <Download className="h-3 w-3" />
                          ดาวน์โหลด .md
                        </button>
                      </>
                    )}
                  </>
                )}
            </div>
          )}

          {readerView === "raw" && (
            <button
              type="button"
              onClick={() => setRawAlertsOnly((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-medium ${
                rawAlertsOnly
                  ? "border-rose-500/60 bg-rose-950/70 text-rose-200"
                  : "border-slate-700 bg-slate-900 text-slate-300"
              }`}
            >
              <AlertTriangle className="h-3 w-3" />
              เฉพาะแจ้งเตือน / Error
            </button>
          )}
        </div>

        {/* Unified Inline Capture Drawer (Saved Note vs Second Brain Wiki vs Reusable Skill) */}
        {readerView === "report" && saveNoteOpen && selectedMission && !selectedMission.isPrivate && (
          <div className="mb-2.5 space-y-2.5 rounded-lg border border-violet-500/40 bg-slate-900/85 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap items-center rounded-lg border border-slate-700/80 bg-slate-950/85 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCaptureMode("note")}
                  className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-semibold transition-colors ${
                    captureMode === "note"
                      ? "bg-violet-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Bookmark className="h-3 w-3" />
                  เก็บเป็น Note ไว้อ่านเอง
                </button>
                <button
                  type="button"
                  onClick={() => setCaptureMode("wiki")}
                  className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-semibold transition-colors ${
                    captureMode === "wiki"
                      ? "bg-cyan-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Brain className="h-3 w-3" />
                  บันทึกเป็นความรู้บอท (Wiki)
                </button>
                <button
                  type="button"
                  onClick={() => setCaptureMode("skill")}
                  className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-semibold transition-colors ${
                    captureMode === "skill"
                      ? "bg-amber-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Wrench className="h-3 w-3" />
                  สกัดเป็น Skill ใช้ซ้ำ
                </button>
              </div>
              <button
                type="button"
                onClick={() => setSaveNoteOpen(false)}
                className="text-xs text-slate-400 hover:text-slate-100"
              >
                ปิด
              </button>
            </div>

            {captureMode === "note" ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="หัวข้อ Note..."
                  className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <input
                  type="text"
                  value={noteTags}
                  onChange={(e) => setNoteTags(e.target.value)}
                  placeholder="แท็ก คั่นด้วย , (เช่น fleet-pm, pricing)"
                  className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            ) : captureMode === "skill" ? (
              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    value={skillSlug}
                    onChange={(e) =>
                      setSkillSlug(
                        e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9_-]+/g, "-")
                      )
                    }
                    placeholder="รหัส Skill (เช่น rutos-vlan-check)"
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                  />
                  <select
                    aria-label="ประเภท Skill"
                    value={skillScope}
                    onChange={(e) =>
                      setSkillScope(e.target.value as "custom" | "shared")
                    }
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 text-xs text-slate-100"
                  >
                    <option value="custom">Custom Skill (เฉพาะทางองค์กร)</option>
                    <option value="shared">Shared Skill (มาตรฐานกลาง)</option>
                  </select>
                  <select
                    aria-label="หมวดหมู่ Skill"
                    disabled={skillScope !== "custom"}
                    value={skillScope === "custom" ? skillCategory : "Shared"}
                    onChange={(e) => setSkillCategory(e.target.value)}
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 text-xs text-slate-100 disabled:opacity-60"
                  >
                    {skillScope !== "custom" ? (
                      <option value="Shared">03-Shared-Skills</option>
                    ) : (
                      <>
                        <option value="1-Orchestration-QA">
                          1 · ระบบคุมทีม AI & QA
                        </option>
                        <option value="2-Office-Mail-Canva">
                          2 · งานออฟฟิศ อีเมล & สไลด์
                        </option>
                        <option value="3-Ford-IoT-RutOS">
                          3 · IoT, RFID & Teltonika RutOS
                        </option>
                        <option value="4-Agent-HUD">
                          4 · Orbit Studio & สมองที่ 2
                        </option>
                        <option value="5-Marketing-Growth">
                          5 · การตลาด คอนเทนต์ & ครีเอทีฟ
                        </option>
                        <option value="6-Commercial-Pricing">
                          6 · ต้นทุน ราคาแพ็กเกจ & Deal Desk
                        </option>
                      </>
                    )}
                  </select>
                </div>
                <input
                  type="text"
                  value={skillDescription}
                  onChange={(e) => setSkillDescription(e.target.value)}
                  placeholder="เงื่อนไขเรียกใช้ (บอก AI ว่าต้องหยิบ Skill นี้ขึ้นมาใช้เมื่อสั่งงานเรื่องอะไร)..."
                  className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                    placeholder="หัวข้อความรู้ที่จะให้บอทจำ..."
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none sm:col-span-2"
                  />
                  <select
                    aria-label="โฟลเดอร์โปรเจกต์ของ Wiki"
                    value={wikiProject}
                    onChange={(e) => setWikiProject(e.target.value)}
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  >
                    {Array.from(
                      new Set([
                        "shared",
                        "fleet-pm",
                        "agent-hud",
                        wikiProject,
                        ...workspaces.map((w) => w.name.toLowerCase()),
                      ].filter(Boolean))
                    ).map((p) => (
                      <option key={p} value={p}>
                        โปรเจกต์: {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <select
                    aria-label="หมวดความรู้ Wiki"
                    value={wikiType}
                    onChange={(e) => setWikiType(e.target.value as WikiNoteType)}
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 text-xs text-slate-100"
                  >
                    <option value="pricing">หมวด: ราคา & ต้นทุน</option>
                    <option value="fact">หมวด: ข้อเท็จจริงสินค้า</option>
                    <option value="decision">หมวด: มติการตัดสินใจ</option>
                    <option value="spec">หมวด: สเปกเทคนิค</option>
                    <option value="competitor">หมวด: ข้อมูลคู่แข่ง</option>
                    <option value="playbook">หมวด: แนวทางปฏิบัติ</option>
                  </select>

                  <input
                    type="text"
                    value={wikiAliases}
                    onChange={(e) => setWikiAliases(e.target.value)}
                    placeholder="คำพ้องค้นหา (เช่น HaaS, GM 40%)"
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-100 placeholder:text-slate-500"
                  />

                  <select
                    aria-label="สถานะความรู้ Wiki"
                    value={wikiStatus}
                    onChange={(e) =>
                      setWikiStatus(e.target.value as WikiNoteStatus)
                    }
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 text-xs text-slate-100"
                  >
                    <option value="verified">รับรองทันที (บอทใช้ได้เลย)</option>
                    <option value="draft">เก็บเป็นร่างก่อน (Draft)</option>
                  </select>

                  <select
                    aria-label="ชั้นความลับ Wiki"
                    value={wikiPrivacy}
                    onChange={(e) => {
                      setWikiPrivacy(e.target.value as WikiPrivacyTier);
                      setWikiConfirmCloud(false);
                    }}
                    className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 text-xs text-slate-100"
                  >
                    <option value="local_only">🔒 ล็อกเฉพาะบอท Local</option>
                    <option value="cloud_safe">🌐 อนุญาตบอท Cloud อ่านได้</option>
                  </select>
                </div>

                {wikiPrivacy === "cloud_safe" && (
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-950/40 px-2.5 py-1.5 text-[11.5px] text-amber-200">
                    <input
                      type="checkbox"
                      checked={wikiConfirmCloud}
                      onChange={(e) => setWikiConfirmCloud(e.target.checked)}
                      className="rounded accent-amber-500"
                    />
                    <span>
                      ยืนยันว่าข้อความนี้ไม่มีตัวเลขต้นทุนลับหรือข้อมูลภายใน (อนุญาตให้บอทโมเดล Cloud ดึงไปใช้อ้างอิงได้)
                    </span>
                  </label>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              {noteSelectionText.length >= 12 ? (
                <div className="inline-flex items-center gap-3 text-xs text-slate-300">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="note-scope"
                      checked={!noteUseSelection}
                      onChange={() => setNoteUseSelection(false)}
                    />
                    บันทึกทั้งรายงาน
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="note-scope"
                      checked={noteUseSelection}
                      onChange={() => setNoteUseSelection(true)}
                    />
                    เฉพาะข้อความที่ลากคลุม ({noteSelectionText.length} ตัวอักษร)
                  </label>
                </div>
              ) : (
                <span className="text-[11px] text-slate-400">
                  {captureMode === "skill"
                    ? "ทิป: ใช้สำหรับวิธีทำทีละขั้นหรือโค้ดแม่แบบที่ใช้ซ้ำข้ามหลายงาน (ซิงก์เข้า AI ทั้ง 4 ตัวและอัปเดต 00-Home ให้อัตโนมัติ)"
                    : captureMode === "wiki"
                      ? "ทิป: ลากคลุมเฉพาะข้อสรุปหรือตารางที่ยืนยันแล้วก่อนกดปุ่มนี้ เพื่อสกัดเข้าสมองที่ 2 ให้กระชับแม่นยำ"
                      : "ทิป: ลากคลุมข้อความก่อนกดปุ่มนี้ เพื่อเลือกเก็บเฉพาะท่อนที่ชอบได้"}
                </span>
              )}
              <button
                type="button"
                disabled={
                  savingNote ||
                  (captureMode === "skill"
                    ? !skillSlug.trim() || !skillDescription.trim()
                    : !noteTitle.trim()) ||
                  (captureMode === "wiki" &&
                    wikiPrivacy === "cloud_safe" &&
                    !wikiConfirmCloud)
                }
                onClick={async () => {
                  setSavingNote(true);
                  setSavedNoteBanner(null);
                  try {
                    const bodyContent =
                      noteUseSelection && noteSelectionText
                        ? noteSelectionText
                        : (selectedMission.cleanBody || selectedMission.reportMd || "").trim();
                    const parsedTags = noteTags
                      .split(",")
                      .map((t) => t.trim())
                      .filter(Boolean);

                    if (captureMode === "skill") {
                      const res = await fetch("/api/skills", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "save",
                          create_only: true,
                          slug: skillSlug.trim().toLowerCase(),
                          scope: skillScope,
                          category:
                            skillScope === "custom" ? skillCategory : undefined,
                          description: skillDescription.trim(),
                          content: bodyContent,
                        }),
                      });
                      const data = (await res.json().catch(() => ({}))) as {
                        ok?: boolean;
                        skill?: { id?: string; slug?: string };
                        vault_configured?: boolean;
                        error?: string;
                      };
                      if (res.ok && data.ok) {
                        const sid = data.skill?.id;
                        if (sid) setLastSavedSkillId(sid);
                        setNotesSubTab("skills");
                        setSaveNoteOpen(false);
                        window.dispatchEvent(
                          new Event("agent-hud:bots-updated")
                        );
                        setSavedNoteBanner({
                          ok: true,
                          text: `สร้าง Skill "${data.skill?.slug ?? skillSlug}" และซิงก์เข้า AI ทั้ง 4 ตัวเรียบร้อยแล้ว`,
                          skillId: sid,
                          vaultConfigured: Boolean(data.vault_configured),
                        });
                      } else {
                        setSavedNoteBanner({
                          ok: false,
                          text:
                            data.error === "skill_already_exists"
                              ? `มีรหัส Skill "${skillSlug.trim()}" อยู่แล้ว กรุณาเปลี่ยนชื่อรหัสหรือเข้าไปแก้ไขในแท็บ Skills`
                              : data.error === "secret_detected_in_skill"
                                ? "ตรวจพบข้อมูลคล้าย API Key / Token ในข้อความ จึงบล็อกการบันทึก"
                                : `บันทึก Skill ไม่สำเร็จ (${data.error || res.status})`,
                        });
                      }
                    } else if (captureMode === "wiki") {
                      const res = await fetch("/api/wiki", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "save",
                          project: wikiProject,
                          title: noteTitle.trim(),
                          type: wikiType,
                          privacy_tier: wikiPrivacy,
                          status: wikiStatus,
                          aliases: wikiAliases
                            .split(",")
                            .map((a) => a.trim())
                            .filter(Boolean),
                          tags: parsedTags,
                          content: bodyContent,
                        }),
                      });
                      const data = (await res.json().catch(() => ({}))) as {
                        ok?: boolean;
                        note?: { id?: string; privacy_tier?: string };
                        vault_configured?: boolean;
                        error?: string;
                      };
                      if (res.ok && data.ok) {
                        const wid = data.note?.id;
                        if (wid) setLastSavedWikiId(wid);
                        setNotesSubTab("wiki");
                        setSaveNoteOpen(false);
                        loadWikiCatalog();
                        setSavedNoteBanner({
                          ok: true,
                          text: `บันทึกเข้าสมองที่ 2 (${wid ?? wikiProject}) เรียบร้อยแล้ว`,
                          wikiId: wid,
                          vaultConfigured: Boolean(data.vault_configured),
                        });
                      } else {
                        setSavedNoteBanner({
                          ok: false,
                          text:
                            data.error === "secret_detected_in_wiki"
                              ? "ตรวจพบข้อมูลคล้าย API Key / Token ในข้อความ จึงบล็อกการบันทึก"
                              : `บันทึกความรู้ Wiki ไม่สำเร็จ (${data.error || res.status})`,
                        });
                      }
                    } else {
                      const res = await fetch("/api/notes", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "save",
                          title: noteTitle.trim(),
                          content: bodyContent,
                          tags: parsedTags,
                          source_bot:
                            selectedMission.leadBotId ||
                            selectedMission.leadExecutor ||
                            "",
                          project: selectedMission.projectName || "",
                        }),
                      });
                      const data = (await res.json().catch(() => ({}))) as {
                        ok?: boolean;
                        note?: { id?: string };
                        vault_configured?: boolean;
                        error?: string;
                      };
                      if (res.ok && data.ok) {
                        const nid = data.note?.id;
                        if (nid) setLastSavedNoteId(nid);
                        setNotesSubTab("notes");
                        setSaveNoteOpen(false);
                        setSavedNoteBanner({
                          ok: true,
                          text: data.vault_configured
                            ? "บันทึก Note ลง Vault (07-Saved-Notes) เรียบร้อยแล้ว"
                            : "บันทึก Note ลงเครื่อง (~/.gemini/notes) เรียบร้อยแล้ว",
                          noteId: nid,
                          vaultConfigured: Boolean(data.vault_configured),
                        });
                      } else {
                        setSavedNoteBanner({
                          ok: false,
                          text:
                            data.error === "secret_detected_in_note"
                              ? "ตรวจพบข้อมูลคล้าย API Key / Token ในข้อความ จึงบล็อกไม่ให้บันทึกขึ้น Vault"
                              : `บันทึก Note ไม่สำเร็จ (${data.error || res.status})`,
                        });
                      }
                    }
                  } finally {
                    setSavingNote(false);
                  }
                }}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-semibold text-white disabled:opacity-40 ${
                  captureMode === "skill"
                    ? "bg-amber-600 hover:bg-amber-500"
                    : "bg-cyan-600 hover:bg-cyan-500"
                }`}
              >
                {savingNote ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : captureMode === "skill" ? (
                  <Wrench className="h-3.5 w-3.5" />
                ) : captureMode === "wiki" ? (
                  <Brain className="h-3.5 w-3.5" />
                ) : (
                  <Bookmark className="h-3.5 w-3.5" />
                )}
                {captureMode === "skill"
                  ? "บันทึกเข้าคลัง Skills"
                  : captureMode === "wiki"
                    ? "บันทึกเข้าสมองที่ 2"
                    : "บันทึกเข้าคลัง Note"}
              </button>
            </div>
          </div>
        )}

        {readerView === "report" && savedNoteBanner && (
          <div
            className={`mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
              savedNoteBanner.ok
                ? "border-emerald-500/40 bg-emerald-950/35 text-emerald-300"
                : "border-rose-500/40 bg-rose-950/35 text-rose-300"
            }`}
          >
            <span>{savedNoteBanner.text}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {savedNoteBanner.ok && savedNoteBanner.vaultConfigured && (
                <button
                  type="button"
                  disabled={syncingNote}
                  onClick={async () => {
                    setSyncingNote(true);
                    try {
                      const r = await fetch("/api/wiki", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "sync_vault" }),
                      });
                      const j = (await r.json().catch(() => ({}))) as {
                        ok?: boolean;
                        message?: string;
                      };
                      setSavedNoteBanner({
                        ok: Boolean(r.ok && j.ok),
                        text: j.message || "ซิงก์ขึ้น Vault แล้ว",
                        noteId: savedNoteBanner.noteId,
                        wikiId: savedNoteBanner.wikiId,
                        skillId: savedNoteBanner.skillId,
                        vaultConfigured: savedNoteBanner.vaultConfigured,
                      });
                    } finally {
                      setSyncingNote(false);
                    }
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-violet-600 px-2.5 text-[11px] font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
                >
                  {syncingNote ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <CloudUpload className="h-3 w-3" />
                  )}
                  ซิงก์ขึ้น Obsidian มือถือ
                </button>
              )}
              {savedNoteBanner.ok && (
                <button
                  type="button"
                  onClick={() => {
                    setNotesSubTab(
                      savedNoteBanner.skillId
                        ? "skills"
                        : savedNoteBanner.wikiId
                          ? "wiki"
                          : "notes"
                    );
                    setReaderView("notes");
                  }}
                  className="inline-flex h-6 items-center rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60"
                >
                  {savedNoteBanner.skillId
                    ? "เปิดดูในคลัง Skills"
                    : savedNoteBanner.wikiId
                      ? "เปิดดูในคลัง Wiki"
                      : "เปิดดูในคลัง Note"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setSavedNoteBanner(null)}
                className="opacity-70 hover:opacity-100"
                aria-label="ปิดการแจ้งเตือน"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Center Reader Surface — Independent flex-locked scroll for Knowledge/Notes tab */}
        <div
          className={
            readerView === "notes"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-y-auto pr-1.5"
          }
        >
          {readerView === "notes" ? (
            <SavedNotesPanel
              initialSubTab={notesSubTab}
              initialSelectedId={lastSavedNoteId}
              initialSelectedWikiId={lastSavedWikiId}
              initialSelectedSkillId={lastSavedSkillId}
              knownProjects={workspaces.map((w) => w.name)}
              onWikiChanged={() => loadWikiCatalog()}
              onSkillsChanged={() =>
                window.dispatchEvent(new Event("agent-hud:bots-updated"))
              }
              onLoadInboxToComposer={(item) => {
                setDispatchInput(item.content);
                setReaderView("report");
                setDispatchNotice({
                  tone: "ok",
                  text: `ดึงโจทย์จากมือถือ (${item.filename}) เข้าช่องสั่งงานเรียบร้อยแล้ว — เลือกผู้รับผิดชอบแล้วกดสั่งงานได้เลย`,
                });
                textareaRef.current?.focus();
              }}
              renderMarkdown={(md) => <EditorialMarkdown markdown={md} />}
            />
          ) : readerView === "changes" ? (
            <ChangesUndoPanel selectedAgent={selectedAgent} />
          ) : readerView === "raw" ? (
            <div className="space-y-2 font-mono text-xs">
              {rawConsoleRows.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-500">
                  ไม่มีรายการบันทึกในมุมมองนี้
                </div>
              ) : (
                rawConsoleRows.slice(0, 60).map((item) => {
                  const isPriv = item.raw_payload.is_private === true;
                  const raw = item.raw_payload as Record<string, unknown>;
                  const botId =
                    typeof raw.bot_id === "string" && raw.bot_id
                      ? `@${raw.bot_id}`
                      : ROLE_LABELS[item.source_agent as AgentName] ??
                        item.source_agent;
                  const out =
                    !isPriv && item.raw_payload.stdout
                      ? cleanRawNoise(item.raw_payload.stdout)
                      : "";
                  return (
                    <div
                      key={item.id}
                      className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="tabular-nums text-slate-500">
                          {formatLocalTime(item.created_at)}
                        </span>
                        <span className="font-semibold text-cyan-300">
                          {botId}
                        </span>
                        <span className="text-slate-500">{item.event_type}</span>
                      </div>
                      {item.speech_summary && (
                        <div className="mt-1 text-slate-200">
                          {item.speech_summary}
                        </div>
                      )}
                      {out && (
                        <pre className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap rounded bg-slate-950/90 p-2 text-xs text-slate-300">
                          {out}
                        </pre>
                      )}
                      {!isPriv && item.raw_payload.stderr && (
                        <pre className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap rounded bg-rose-950/50 p-2 text-xs text-rose-200">
                          {item.raw_payload.stderr}
                        </pre>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : !selectedMission ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <p className="text-base font-medium text-slate-300">
                เลือกภารกิจทางซ้ายมือเพื่อเปิดอ่านรายงาน
              </p>
              <p className="mt-1 max-w-md text-sm text-slate-500">
                หรือสั่งหัวหน้างานเพียงตัวเดียวจากช่องด้านล่าง บอทจะประสานงานถามข้อมูลข้ามทีมและสรุปรายงาน .md กลับมาให้ที่นี่
              </p>
            </div>
          ) : (
            <div className="space-y-3.5 pb-2">
              {/* Compact Document Header + Inline Disclosure Pills (Prompt & Process Trail) */}
              {(() => {
                const hasPrompt =
                  !selectedMission.isPrivate &&
                  selectedMission.sourceChannel === "orbit_ui" &&
                  Boolean(selectedMission.userPrompt?.trim());
                const hasTrail =
                  selectedMission.steps.length > 0 &&
                  selectedMission.sourceChannel === "orbit_ui";
                const recallTotal = selectedMission.recalledCount ?? 0;
                const hasRecall = recallTotal > 0;
                const isRecallOpen = Boolean(
                  expandedRecalls[selectedMission.id]
                );
                const defaultPromptOpen =
                  selectedMission.status === "killed" ||
                  selectedMission.status === "failed";
                const isPromptOpen =
                  expandedPrompts[selectedMission.id] ?? defaultPromptOpen;
                const defaultTrailOpen =
                  selectedMission.status === "running" ||
                  selectedMission.status === "awaiting_approval";
                const isTrailOpen =
                  expandedTrails[selectedMission.id] ?? defaultTrailOpen;

                return (
                  <div className="space-y-2 border-b border-slate-800/80 pb-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-slate-400">
                        <span className="font-medium text-slate-300">
                          {selectedMission.sourceLabel}
                        </span>
                        {selectedMission.leadDisplay.toLowerCase() !==
                          selectedMission.sourceLabel.toLowerCase() && (
                          <span className="rounded border border-cyan-500/35 bg-cyan-950/45 px-1.5 py-0.2 font-semibold text-cyan-300">
                            {selectedMission.leadDisplay}
                          </span>
                        )}
                        {selectedMission.projectName && (
                          <span className="rounded border border-slate-800 bg-slate-900/70 px-1.5 py-0.2 font-mono text-[11px] text-slate-300">
                            {selectedMission.projectName}
                          </span>
                        )}
                        {selectedMission.leadModel && (
                          <span className="font-mono text-[11px] text-slate-500">
                            {selectedMission.leadModel}
                          </span>
                        )}
                        {selectedMission.durationMs != null && (
                          <span className="tabular-nums text-slate-500">
                            {Math.max(
                              1,
                              Math.round(selectedMission.durationMs / 1000)
                            )}
                            s
                          </span>
                        )}
                        {selectedMission.isPrivate && (
                          <span className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-950/50 px-1.5 py-0.2 text-[10.5px] font-semibold text-amber-200">
                            <Lock className="h-2.5 w-2.5" />
                            Metadata-Only
                          </span>
                        )}
                      </div>

                      {(hasPrompt || hasTrail || hasRecall) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {hasRecall && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedRecalls((prev) => ({
                                  ...prev,
                                  [selectedMission.id]: !isRecallOpen,
                                }))
                              }
                              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                                isRecallOpen
                                  ? "border-violet-500/60 bg-violet-950/60 text-violet-200"
                                  : "border-slate-800 bg-slate-900/65 text-cyan-300 hover:border-cyan-500/50"
                              }`}
                            >
                              <Brain className="h-3 w-3" />
                              อ้างอิง Wiki ({recallTotal})
                            </button>
                          )}
                          {hasPrompt && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPrompts((prev) => ({
                                  ...prev,
                                  [selectedMission.id]: !isPromptOpen,
                                }))
                              }
                              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                                isPromptOpen
                                  ? "border-cyan-500/55 bg-cyan-950/55 text-cyan-200"
                                  : "border-slate-800 bg-slate-900/65 text-slate-300 hover:border-slate-700"
                              }`}
                            >
                              {isPromptOpen ? (
                                <ChevronDown className="h-3 w-3" />
                              ) : (
                                <ChevronRight className="h-3 w-3" />
                              )}
                              โจทย์ตั้งต้น
                            </button>
                          )}
                          {hasTrail && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTrails((prev) => ({
                                  ...prev,
                                  [selectedMission.id]: !isTrailOpen,
                                }))
                              }
                              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                                isTrailOpen
                                  ? "border-cyan-500/55 bg-cyan-950/55 text-cyan-200"
                                  : "border-slate-800 bg-slate-900/65 text-slate-300 hover:border-slate-700"
                              }`}
                            >
                              {isTrailOpen ? (
                                <ChevronDown className="h-3 w-3" />
                              ) : (
                                <ChevronRight className="h-3 w-3" />
                              )}
                              เส้นทางประสานงาน ({selectedMission.steps.length})
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <h3 className="text-[17px] font-semibold tracking-tight leading-snug text-slate-100">
                      {selectedMission.title}
                    </h3>

                    {hasRecall && isRecallOpen && (
                      <div className="rounded-lg border border-slate-800 bg-slate-900/55 p-2.5 text-xs">
                        <div className="mb-1.5 font-semibold text-slate-200">
                          ความรู้จากสมองที่ 2 (Knowledge Wiki) ที่บอทใช้อ้างอิงในภารกิจนี้
                        </div>
                        {selectedMission.isPrivate ? (
                          <p className="text-slate-400">
                            ภารกิจชั้นความลับ — ดึงความรู้ภายในมาใช้อ้างอิง {recallTotal} รายการ (ซ่อนชื่อโน้ตตามนโยบาย Metadata-Only)
                          </p>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {(selectedMission.recalledNotes ?? []).map((rn) => (
                              <button
                                key={rn.id}
                                type="button"
                                onClick={() => {
                                  setLastSavedWikiId(rn.id);
                                  setNotesSubTab("wiki");
                                  setReaderView("notes");
                                }}
                                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-950/85 px-2.5 py-1 text-left text-xs text-slate-200 hover:border-cyan-500/60"
                              >
                                {rn.privacy_tier === "local_only" ? (
                                  <Lock className="h-3 w-3 shrink-0 text-violet-300" />
                                ) : (
                                  <Globe className="h-3 w-3 shrink-0 text-sky-300" />
                                )}
                                <span className="font-medium">{rn.title}</span>
                                <span className="font-mono text-[10.5px] text-slate-400">
                                  ({rn.id}
                                  {rn.hop === 1 ? " · ลิงก์ 1-Hop" : ""})
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {hasPrompt && isPromptOpen && (
                      <div className="rounded-lg border border-slate-800 bg-slate-900/55 p-2.5">
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11.5px] font-semibold text-slate-300">
                            คำถาม / โจทย์ตั้งต้นของคุณ
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void copyOriginalPrompt(selectedMission)
                              }
                              className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-slate-600"
                            >
                              {copiedPromptId === selectedMission.id ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-400" />
                                  คัดลอกแล้ว
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  คัดลอกคำถาม
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                loadPromptForRetry(selectedMission)
                              }
                              className="inline-flex h-6 items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/60 px-2 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-900/60"
                            >
                              <RotateCcw className="h-3 w-3" />
                              นำกลับไปถามใหม่
                            </button>
                          </div>
                        </div>
                        <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded border border-slate-800/80 bg-slate-950/85 p-2.5 font-sans text-[13px] leading-relaxed text-slate-200">
                          {selectedMission.userPrompt}
                        </pre>
                      </div>
                    )}

                    {hasTrail && isTrailOpen && (
                      <div className="rounded-lg border border-slate-800 bg-slate-900/45 p-2.5">
                        <div className="space-y-2">
                          {selectedMission.steps.map((st, idx) => {
                            const stepKey = `${selectedMission.id}:${st.step}`;
                            const hasDetail =
                              !selectedMission.isPrivate &&
                              Boolean(st.question || st.answer);
                            const isOpen = Boolean(expandedSteps[stepKey]);
                            const isLast =
                              idx === selectedMission.steps.length - 1;
                            const missionActive =
                              selectedMission.status === "running" ||
                              selectedMission.status === "awaiting_approval";
                            const effStatus =
                              st.status === "running" && !missionActive
                                ? selectedMission.status === "completed"
                                  ? "done"
                                  : "failed"
                                : st.status;
                            const effSummary =
                              st.status === "running" &&
                              selectedMission.status === "killed"
                                ? "หยุดการทำงานตามคำสั่งยกเลิกของผู้ใช้"
                                : st.status === "running" &&
                                    selectedMission.status === "failed"
                                  ? selectedMission.stepLabel || st.summary
                                  : st.summary;
                            const nodeCls =
                              effStatus === "done"
                                ? "border-emerald-500/60 bg-emerald-950/80 text-emerald-200"
                                : effStatus === "running"
                                  ? "border-amber-400 bg-amber-950/80 text-amber-200"
                                  : "border-rose-500/60 bg-rose-950/80 text-rose-200";

                            return (
                              <div key={stepKey} className="relative flex gap-2.5">
                                {!isLast && (
                                  <span
                                    aria-hidden="true"
                                    className="absolute top-5 bottom-[-8px] left-[9px] w-px bg-slate-800"
                                  />
                                )}
                                <span
                                  className={`relative z-10 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono text-[10.5px] font-semibold tabular-nums ${nodeCls}`}
                                >
                                  {effStatus === "running" ? (
                                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                  ) : effStatus === "failed" ? (
                                    <XCircle className="h-3 w-3" />
                                  ) : (
                                    st.step
                                  )}
                                </span>

                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-baseline gap-x-2">
                                    <span className="text-xs font-semibold text-slate-200">
                                      {st.actor}
                                    </span>
                                    {st.model && (
                                      <span className="font-mono text-[10.5px] text-slate-500">
                                        {st.model}
                                      </span>
                                    )}
                                    <span className="text-xs text-slate-300">
                                      — {effSummary}
                                    </span>
                                  </div>

                                  {hasDetail && (
                                    <div className="mt-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedSteps((prev) => ({
                                            ...prev,
                                            [stepKey]: !prev[stepKey],
                                          }))
                                        }
                                        className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300 hover:underline"
                                      >
                                        {isOpen ? (
                                          <ChevronDown className="h-3 w-3" />
                                        ) : (
                                          <ChevronRight className="h-3 w-3" />
                                        )}
                                        {isOpen
                                          ? "ซ่อนรายละเอียดคำถาม-คำตอบ"
                                          : "ดูคำถามและข้อมูลที่ได้กลับมา"}
                                      </button>
                                      {isOpen && (
                                        <div className="mt-1.5 space-y-1.5 rounded-md border border-slate-800 bg-slate-950/80 p-2.5 text-xs leading-relaxed">
                                          {st.question && (
                                            <div>
                                              <div className="font-semibold text-slate-300">
                                                คำถามที่ส่งถาม:
                                              </div>
                                              <div className="mt-0.5 text-slate-200">
                                                {st.question}
                                              </div>
                                            </div>
                                          )}
                                          {st.answer && (
                                            <div className="border-t border-slate-800/80 pt-1.5">
                                              <div className="font-semibold text-emerald-300">
                                                ข้อมูลที่ได้รับกลับมา:
                                              </div>
                                              <div className="mt-0.5 whitespace-pre-wrap text-slate-200">
                                                {st.answer}
                                              </div>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Main Deliverable Document Surface */}
              {selectedMission.isPrivate ? (
                <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 text-sm leading-relaxed text-amber-200">
                  <div>
                    ภารกิจนี้เป็นข้อมูลชั้นความลับ (Metadata-Only) ระบบจึงไม่บันทึกเนื้อหาคำตอบลงฐานข้อมูล SQLite และปิดการดาวน์โหลดไฟล์ .md อัตโนมัติ
                  </div>
                  {selectedMission.ephemeralAvailable &&
                    selectedMission.rootTaskId && (
                      <div className="mt-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              const tid = selectedMission.rootTaskId!;
                              if (ephemeralShown[tid]) {
                                setEphemeralShown((prev) => {
                                  const next = { ...prev };
                                  delete next[tid];
                                  return next;
                                });
                                return;
                              }
                              setEphemeralError((prev) => {
                                const next = { ...prev };
                                delete next[tid];
                                return next;
                              });
                              try {
                                const r = await fetch(
                                  `/api/dispatch/ephemeral?task_id=${encodeURIComponent(tid)}`,
                                  { cache: "no-store" }
                                );
                                if (!r.ok) {
                                  setEphemeralError((prev) => ({
                                    ...prev,
                                    [tid]:
                                      r.status === 404
                                        ? "คำตอบชั่วคราวใน RAM หมดอายุหรือเซิร์ฟเวอร์ถูกรีสตาร์ทแล้ว — กดสั่งงานใหม่เพื่อเปิดอ่านและดาวน์โหลดทันทีหลังจบงาน"
                                        : `ไม่สามารถดึงคำตอบจาก RAM ได้ (HTTP ${r.status})`,
                                  }));
                                  return;
                                }
                                const j = (await r.json()) as {
                                  reply?: { text?: string };
                                };
                                if (j.reply?.text) {
                                  setEphemeralShown((prev) => ({
                                    ...prev,
                                    [tid]: String(j.reply?.text ?? ""),
                                  }));
                                }
                              } catch {
                                setEphemeralError((prev) => ({
                                  ...prev,
                                  [tid]: "เชื่อมต่อเซิร์ฟเวอร์เพื่อดึงคำตอบจาก RAM ไม่สำเร็จ",
                                }));
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/50 bg-violet-950/60 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-900/60"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            {ephemeralShown[selectedMission.rootTaskId]
                              ? "ซ่อนคำตอบชั่วคราว"
                              : "เปิดอ่านคำตอบชั่วคราวจาก RAM"}
                          </button>

                          {ephemeralShown[selectedMission.rootTaskId] && (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  const txt =
                                    ephemeralShown[selectedMission.rootTaskId!];
                                  if (!txt) return;
                                  try {
                                    await navigator.clipboard.writeText(txt);
                                    setCopiedId(selectedMission.id);
                                    setTimeout(
                                      () =>
                                        setCopiedId((prev) =>
                                          prev === selectedMission.id
                                            ? null
                                            : prev
                                        ),
                                      2000
                                    );
                                  } catch {
                                    // clipboard blocked
                                  }
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600"
                              >
                                {copiedId === selectedMission.id ? (
                                  <>
                                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                                    คัดลอกแล้ว
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3.5 w-3.5" />
                                    คัดลอกคำตอบ
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const txt =
                                    ephemeralShown[selectedMission.rootTaskId!];
                                  if (!txt) return;
                                  const md = `# รายงานวิเคราะห์ข้อมูลภายใน (${selectedMission.leadDisplay})\n\n- **โมเดล:** \`${selectedMission.leadModel || "local"}\`\n- **โหมดความปลอดภัย:** 🔒 Local-Only Ephemeral RAM (ไม่บันทึกลง SQLite)\n\n---\n\n${txt.trim()}\n`;
                                  const blob = new Blob(["\uFEFF" + md], {
                                    type: "text/markdown;charset=utf-8",
                                  });
                                  const url = URL.createObjectURL(blob);
                                  const safeLead =
                                    selectedMission.leadDisplay.replace(
                                      /[^a-zA-Z0-9_-]+/g,
                                      ""
                                    ) || "local-bot";
                                  const stamp = new Date()
                                    .toISOString()
                                    .slice(0, 16)
                                    .replace(/[:T]/g, "-");
                                  const a = document.createElement("a");
                                  a.href = url;
                                  a.download = `ram-${safeLead}-${stamp}.md`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                              >
                                <Download className="h-3.5 w-3.5" />
                                ดาวน์โหลด .md (จาก RAM)
                              </button>
                            </>
                          )}
                        </div>

                        {ephemeralError[selectedMission.rootTaskId] && (
                          <div className="mt-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                            {ephemeralError[selectedMission.rootTaskId]}
                          </div>
                        )}

                        {ephemeralShown[selectedMission.rootTaskId] && (
                          <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/90 p-4 text-slate-100">
                            <EditorialMarkdown
                              markdown={
                                ephemeralShown[selectedMission.rootTaskId]
                              }
                            />
                          </div>
                        )}
                      </div>
                    )}
                </div>
              ) : selectedMission.status === "running" ||
                selectedMission.status === "awaiting_approval" ? (
                <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5">
                  <div className="flex items-center gap-2.5 text-sm font-medium text-amber-300">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{selectedMission.stepLabel}</span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
                    เมื่อบอทประสานงานและรวบรวมข้อมูลครบถ้วนแล้ว รายงานฉบับเต็มพร้อมปุ่มดาวน์โหลด .md จะแสดงในหน้านี้โดยอัตโนมัติ
                  </p>
                </div>
              ) : (selectedMission.status === "killed" ||
                  selectedMission.status === "failed") &&
                !selectedMission.cleanBody ? (
                <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 p-4 text-sm leading-relaxed text-slate-200">
                  <div className="font-semibold text-rose-300">
                    {selectedMission.status === "killed"
                      ? "ภารกิจนี้ถูกยกเลิกก่อนสรุปรายงาน"
                      : `ภารกิจทำงานไม่สำเร็จ (${selectedMission.stepLabel})`}
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    คำถามตั้งต้นของคุณถูกกางแสดงไว้ในกล่องด้านบนเรียบร้อยแล้ว สามารถกด &ldquo;คัดลอกคำถาม&rdquo; หรือกด &ldquo;นำกลับไปถามใหม่&rdquo; เพื่อปรับโจทย์/สลับโมเดลแล้วสั่งอีกครั้งได้ทันที
                  </p>
                </div>
              ) : (
                <article className="px-1 pt-0.5 pb-1">
                  <EditorialMarkdown
                    markdown={
                      selectedMission.cleanBody ||
                      selectedMission.title ||
                      "(ไม่มีรายละเอียดเพิ่มเติม)"
                    }
                  />
                </article>
              )}

              {/* Smart Knowledge Capture Advisor (Skill vs Second Brain Wiki vs Note) */}
              {!selectedMission.isPrivate &&
                selectedMission.status === "completed" &&
                selectedMission.saveAdvice && (() => {
                  const adv = selectedMission.saveAdvice;
                  const wikiTypeLabels: Record<string, string> = {
                    pricing: "ราคา & ต้นทุน",
                    fact: "ข้อเท็จจริงสินค้า",
                    decision: "มติการตัดสินใจ",
                    spec: "โครงสร้าง & สเปกเทคนิค",
                    competitor: "ข้อมูลคู่แข่ง",
                    playbook: "แนวทางปฏิบัติ",
                  };
                  const validWikiTypes = new Set<WikiNoteType>([
                    "fact",
                    "decision",
                    "pricing",
                    "spec",
                    "competitor",
                    "playbook",
                  ]);
                  const resolvedWikiType: WikiNoteType =
                    adv.wiki_type &&
                    validWikiTypes.has(adv.wiki_type as WikiNoteType)
                      ? (adv.wiki_type as WikiNoteType)
                      : "fact";
                  const targetProj = (
                    selectedMission.projectName ||
                    (workingDir
                      ? workingDir.split(/[\\/]+/).filter(Boolean).pop()
                      : "") ||
                    "shared"
                  )
                    .trim()
                    .toLowerCase();

                  return (
                    <div
                      className={`mt-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs ${
                        adv.destination === "skill"
                          ? "border-amber-500/40 bg-amber-950/25 text-amber-100"
                          : adv.destination === "note"
                            ? "border-violet-500/40 bg-violet-950/25 text-violet-100"
                            : "border-cyan-500/40 bg-cyan-950/25 text-cyan-100"
                      }`}
                    >
                      <div className="min-w-0 flex-1 leading-relaxed">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {adv.destination === "skill" ? (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                          ) : adv.destination === "note" ? (
                            <Bookmark className="h-3.5 w-3.5 shrink-0 text-violet-300" />
                          ) : (
                            <Brain className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                          )}
                          <span className="font-semibold">
                            {adv.destination === "skill"
                              ? `คำแนะนำจากบอท: ควรสกัดเป็น Skill ใช้ซ้ำ${adv.skill_slug ? ` (${adv.skill_slug})` : ""}`
                              : adv.destination === "note"
                                ? "คำแนะนำจากบอท: ควรเก็บเป็น Note ไว้อ่านทบทวน"
                                : `คำแนะนำจากบอท: ควรบันทึกลงสมองที่ 2 (Wiki · ${wikiTypeLabels[resolvedWikiType] ?? resolvedWikiType})`}
                          </span>
                        </div>
                        <div className="mt-0.5 text-slate-200">
                          <span className="font-medium">{adv.title}</span>
                          {adv.reason ? (
                            <span className="text-slate-400">
                              {" "}
                              — {adv.reason}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {adv.destination === "skill" ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setCaptureMode("skill");
                                setSkillSlug(
                                  adv.skill_slug ||
                                    slugifyAsciiSkillName(adv.title)
                                );
                                setSkillScope("custom");
                                setSkillCategory(
                                  inferDefaultSkillCategory(
                                    selectedMission.projectName,
                                    selectedMission.leadBotId
                                  )
                                );
                                setSkillDescription(
                                  [adv.title, adv.reason]
                                    .filter(Boolean)
                                    .join(" — ")
                                    .slice(0, 320)
                                );
                                setSavedNoteBanner(null);
                                setSaveNoteOpen(true);
                              }}
                              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-amber-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-amber-500"
                            >
                              <Wrench className="h-3 w-3" />
                              เปิดบันทึกเป็น Skill 1 คลิก
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const slug =
                                  adv.skill_slug || "reusable-workflow-skill";
                                const promptForPm = [
                                  `ช่วยสกัดวิธีทำและขั้นตอนจากผลลัพธ์นี้เป็น Skill ถาวรชื่อ "${slug}" (${adv.title}) ลงใน ai-knowledge-vault พร้อมอัปเดตหน้า 00-Home และซิงก์เข้าทั้ง 4 AI ตาม Global Rule 4:`,
                                  "",
                                  selectedMission.cleanBody.trim(),
                                ].join("\n");
                                try {
                                  await navigator.clipboard.writeText(
                                    promptForPm
                                  );
                                  setCopiedSkillAdviceId(selectedMission.id);
                                  setTimeout(
                                    () =>
                                      setCopiedSkillAdviceId((prev) =>
                                        prev === selectedMission.id
                                          ? null
                                          : prev
                                      ),
                                    2500
                                  );
                                } catch {
                                  // clipboard blocked
                                }
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/55 bg-amber-950/60 px-2.5 text-[11.5px] font-semibold text-amber-200 hover:bg-amber-900/60"
                              title="คัดลอกคำสั่งพร้อมเนื้อหาไปวางให้ Antigravity (PM/Chief) สร้างเป็น Skill ถาวรใน Vault"
                            >
                              {copiedSkillAdviceId === selectedMission.id ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-400" />
                                  คัดลอกคำสั่งสร้าง Skill แล้ว
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  คัดลอกส่ง Anti สร้าง Skill
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const slug =
                                  adv.skill_slug || "reusable-workflow-skill";
                                setDispatchTarget("chief");
                                syncWorkspaceForBot("chief");
                                setDispatchInput(
                                  `ช่วยร่างโครงสร้าง Skill ถาวรชื่อ "${slug}" (${adv.title}) จากผลลัพธ์ของ ${selectedMission.leadDisplay}:\n\n${selectedMission.cleanBody.slice(0, 900)}`
                                );
                                textareaRef.current?.focus();
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900/90 px-2.5 text-[11.5px] font-medium text-slate-200 hover:border-amber-500/50"
                            >
                              ส่งต่อ AIVA Chief
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              const nextMode =
                                adv.destination === "note" ? "note" : "wiki";
                              setCaptureMode(nextMode);
                              setNoteTitle(adv.title);
                              setNoteTags(
                                [targetProj, resolvedWikiType]
                                  .filter((x) => x && x !== "shared")
                                  .join(", ")
                              );
                              if (nextMode === "wiki") {
                                setWikiProject(targetProj || "shared");
                                setWikiType(resolvedWikiType);
                                setWikiStatus("verified");
                                setWikiPrivacy("local_only");
                                setWikiConfirmCloud(false);
                              }
                              setSaveNoteOpen(true);
                            }}
                            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-semibold text-white transition-colors ${
                              adv.destination === "note"
                                ? "bg-violet-600 hover:bg-violet-500"
                                : "bg-cyan-600 hover:bg-cyan-500"
                            }`}
                          >
                            {adv.destination === "note" ? (
                              <>
                                <Bookmark className="h-3 w-3" />
                                เปิดบันทึกเป็น Note
                              </>
                            ) : (
                              <>
                                <Brain className="h-3 w-3" />
                                เปิดบันทึกลง Wiki 1 คลิก
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}

              {/* Recommended Next Steps (Multi-Department Human-Gated Handoff + PM/Chief Copy) */}
              {!selectedMission.isPrivate &&
                selectedMission.status === "completed" && (() => {
                  const sentList = dispatchedHandoffs[selectedMission.id] ?? [];
                  const allHandoffTargets = selectedMission.nextHandoffs.map(
                    (x) => x.target
                  );
                  const isAuditReport =
                    selectedMission.leadExecutor === "aiva_qa" ||
                    selectedMission.leadExecutor === "aiva_critic" ||
                    /\bbuilder\b|pm\/chief/i.test(selectedMission.cleanBody);
                  const smartDefaultTarget = isAuditReport
                    ? "builder"
                    : selectedMission.leadBotId === preferredMarketingBot &&
                        botChips.includes("creative-visual-producer")
                      ? "creative-visual-producer"
                      : preferredMarketingBot;
                  const smartDefaultLabel =
                    assigneeProfiles[smartDefaultTarget]?.shortLabel ??
                    `@${smartDefaultTarget}`;

                  const copyForPmChief = async () => {
                    const summaryText = [
                      `[ส่งต่อให้ PM/Chief (Antigravity) จาก ${selectedMission.leadDisplay}${selectedMission.projectName ? ` · โปรเจกต์ ${selectedMission.projectName}` : ""}]`,
                      `หัวข้อ: ${selectedMission.title}`,
                      "",
                      selectedMission.cleanBody.trim(),
                    ].join("\n");
                    try {
                      await navigator.clipboard.writeText(summaryText);
                      setCopiedPmId(selectedMission.id);
                      setTimeout(
                        () =>
                          setCopiedPmId((prev) =>
                            prev === selectedMission.id ? null : prev
                          ),
                        2500
                      );
                    } catch {
                      // clipboard blocked
                    }
                  };

                  return (
                    <div className="mt-3 border-t border-slate-800/80 pt-2.5">
                      {selectedMission.nextHandoffs.length > 0 ? (
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11.5px] font-semibold text-slate-400">
                              ขั้นตอนถัดไปที่แนะนำให้ส่งต่อ (
                              {selectedMission.nextHandoffs.length} แผนก
                              {sentList.length > 0
                                ? ` · ส่งแล้ว ${sentList.length}`
                                : ""}
                              )
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  applyPrefill({
                                    target: "chief",
                                    sourceLabel: selectedMission.leadDisplay,
                                    projectName: selectedMission.projectName,
                                    workingDir:
                                      selectedMission.workingDir || null,
                                    featureTitle: selectedMission.title,
                                    technicalSummary:
                                      selectedMission.cleanBody.slice(0, 520),
                                    isPrivate: selectedMission.isPrivate,
                                    isLocalTainted: selectedMission.localTainted,
                                  })
                                }
                                className="inline-flex h-6 items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/50 px-2 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-900/50"
                                title="ส่งต่อให้ AIVA Chief (PM) บน Local วางแผนและตัดสินใจต่อ"
                              >
                                ส่งต่อ AIVA Chief
                                <ArrowUpRight className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void copyForPmChief()}
                                className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/90 px-2 text-[11px] font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
                                title="คัดลอกสรุปนี้ไปวางในแชต Antigravity (PM/Chief)"
                              >
                                {copiedPmId === selectedMission.id ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-400" />
                                    คัดลอกแล้ว — วางในแชต Anti ได้เลย
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    คัดลอกส่ง Anti
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                          {selectedMission.nextHandoffs.map((nh) => {
                            const alreadySent = sentList.includes(nh.target);
                            const nhName =
                              assigneeProfiles[nh.target]?.shortLabel ??
                              `@${nh.target}`;
                            return (
                              <div
                                key={nh.target}
                                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 ${
                                  alreadySent
                                    ? "border-emerald-500/40 bg-emerald-950/20"
                                    : "border-slate-800 bg-slate-950/60"
                                }`}
                              >
                                <div className="min-w-0 flex-1 text-xs leading-relaxed text-slate-300">
                                  <span className="font-semibold text-cyan-300">
                                    {nhName}
                                  </span>{" "}
                                  <span className="font-mono text-[10.5px] text-slate-500">
                                    @{nh.target}
                                  </span>{" "}
                                  — {nh.reason}
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {alreadySent && (
                                    <span className="rounded-full border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                                      ✓ ส่งแล้ว
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      activeHandoffRef.current = {
                                        missionId: selectedMission.id,
                                        target: nh.target,
                                        allTargets: allHandoffTargets,
                                      };
                                      setBotChips((prev) =>
                                        prev.includes(nh.target)
                                          ? prev
                                          : [...prev, nh.target]
                                      );
                                      setDispatchTarget(nh.target);
                                      const nhPinned = (
                                        assigneeProfilesRef.current[nh.target]
                                          ?.workingDir ?? ""
                                      ).trim();
                                      if (nhPinned) {
                                        syncWorkspaceForBot(nh.target);
                                      } else if (selectedMission.workingDir) {
                                        setCustomPathMode(false);
                                        updateWorkingDir(
                                          selectedMission.workingDir
                                        );
                                      }
                                      const nhLocal = isSlugModelLocal(nh.target);
                                      if (
                                        selectedMission.localTainted &&
                                        !nhLocal
                                      ) {
                                        setDispatchInput("");
                                        setDispatchNotice({
                                          tone: "warn",
                                          text: `@${nh.target} ใช้โมเดล Cloud — ระบบจึงไม่ส่งเนื้อหาจากภารกิจที่อ้างอิงความรู้ 🔒 Local-Only Wiki อัตโนมัติ`,
                                        });
                                      } else {
                                        setDispatchInput(
                                          `อ้างอิงผลวิเคราะห์ภารกิจ "${selectedMission.title}": ${nh.reason}\n\nสรุปข้อมูลสำคัญ:\n${selectedMission.cleanBody.slice(0, 520)}`
                                        );
                                      }
                                      textareaRef.current?.focus();
                                    }}
                                    className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-[11.5px] font-semibold ${
                                      alreadySent
                                        ? "border border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-500/60"
                                        : "bg-cyan-600 text-white hover:bg-cyan-500"
                                    }`}
                                  >
                                    {alreadySent
                                      ? `สั่ง @${nh.target} อีกครั้ง`
                                      : `สั่ง @${nh.target} ทำต่อ`}
                                    <ArrowUpRight className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs text-slate-400">
                            ต้องการส่งผลลัพธ์นี้ต่อให้ทีมอื่น หรือส่งให้ PM/Chief (Anti) ตัดสินใจหรือไม่?
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void copyForPmChief()}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/90 px-2.5 text-[11.5px] font-medium text-slate-200 hover:border-cyan-500/60"
                              title="คัดลอกสรุปนี้ไปวางในแชต Antigravity (PM/Chief)"
                            >
                              {copiedPmId === selectedMission.id ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-400" />
                                  คัดลอกแล้ว — วางใน Anti ได้เลย
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  คัดลอกส่ง Anti
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                applyPrefill({
                                  target: "chief",
                                  sourceLabel: selectedMission.leadDisplay,
                                  projectName: selectedMission.projectName,
                                  workingDir: selectedMission.workingDir || null,
                                  featureTitle: selectedMission.title,
                                  technicalSummary:
                                    selectedMission.cleanBody.slice(0, 520),
                                  isPrivate: selectedMission.isPrivate,
                                  isLocalTainted: selectedMission.localTainted,
                                })
                              }
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/60 px-2.5 text-[11.5px] font-semibold text-cyan-200 hover:bg-cyan-900/60"
                            >
                              ส่งต่อให้ AIVA Chief
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                applyPrefill({
                                  target: smartDefaultTarget,
                                  sourceLabel: selectedMission.leadDisplay,
                                  projectName: selectedMission.projectName,
                                  workingDir: selectedMission.workingDir || null,
                                  featureTitle: selectedMission.title,
                                  technicalSummary:
                                    selectedMission.cleanBody.slice(0, 520),
                                  isPrivate: selectedMission.isPrivate,
                                  isLocalTainted: selectedMission.localTainted,
                                })
                              }
                              className="inline-flex h-7 items-center gap-1 rounded-md bg-cyan-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-cyan-500"
                            >
                              ส่งต่อให้ {smartDefaultLabel}
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
            </div>
          )}
        </div>

        {/* Bottom Command Dock — Zero permanent explanation banner + Floating hover tooltip + Slim unified composer */}
        <div className="relative mt-2.5 shrink-0 border-t border-slate-800/85 pt-2">
          {(() => {
            const getProfile = (slug: string): AssigneeProfile =>
              assigneeProfiles[slug] ?? {
                slug,
                shortLabel: `@${slug}`,
                fullName: `@${slug}`,
                description: "ผู้ช่วยปฏิบัติงานเฉพาะทาง",
                placeholderHint: "พิมพ์เป้าหมายหรือโจทย์ที่ต้องการสั่งงาน",
                team: "command",
                teamBadge: "🤖 Bot",
                color: "#38bdf8",
                localOnly: Boolean(botLocalOnly[slug]),
                readOnly: false,
                skills: [],
              };
            const selectedProfile = getProfile(dispatchTarget);
            const hoveredProfile =
              hoveredAssignee && botChips.includes(hoveredAssignee)
                ? getProfile(hoveredAssignee)
                : null;

            const selectAssignee = (slug: string) => {
              setDispatchTarget(slug);
              syncWorkspaceForBot(slug);
              setDirectoryOpen(false);
              setDispatchInput((prev) =>
                prev.includes("[ใบส่งมอบงานข้ามทีมจาก")
                  ? rewriteHandoffTarget(`@${dispatchTarget} ${prev}`, slug).replace(
                      /^@[\w-]+\s+/,
                      ""
                    )
                  : prev
              );
            };

            // Group assignees by department badge for the expandable directory popover
            const directoryGroups: Array<{
              badge: string;
              color: string;
              items: AssigneeProfile[];
            }> = [];
            for (const slug of botChips) {
              const prof = getProfile(slug);
              const groupBadge =
                CORE_DISPATCH_TARGETS.has(slug)
                  ? "🛠️ หุ่นวิศวกรรม & ที่ปรึกษาหลัก (Core System)"
                  : prof.teamBadge;
              let grp = directoryGroups.find((g) => g.badge === groupBadge);
              if (!grp) {
                grp = { badge: groupBadge, color: prof.color, items: [] };
                directoryGroups.push(grp);
              }
              grp.items.push(prof);
            }

            return (
              <>
                {/* Floating Full Team Role Directory Popover */}
                {directoryOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setDirectoryOpen(false)}
                    />
                    <div className="absolute right-0 bottom-full left-0 z-30 mb-2 max-h-80 overflow-y-auto rounded-xl border border-slate-700 bg-[#0F1624] p-3 shadow-2xl">
                      <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-2">
                        <div>
                          <div className="text-xs font-semibold text-slate-100">
                            คู่มือเลือกผู้รับผิดชอบตามแผนกและหน้าที่
                          </div>
                          <div className="text-[11px] text-slate-400">
                            คลิกเลือกคนที่ตรงกับโจทย์ (หากเปิด &ldquo;ประสานงานข้ามทีมอัตโนมัติ&rdquo; บอทจะไปถามข้อมูลสเปกจากทีมอื่นต่อให้เอง)
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setDirectoryOpen(false)}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-300 hover:text-slate-100"
                        >
                          ปิด
                        </button>
                      </div>

                      <div className="space-y-3">
                        {directoryGroups.map((grp) => (
                          <div key={grp.badge}>
                            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: grp.color }}
                              />
                              <span>{grp.badge}</span>
                            </div>
                            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                              {grp.items.map((prof) => {
                                const active = dispatchTarget === prof.slug;
                                return (
                                  <button
                                    key={prof.slug}
                                    type="button"
                                    onClick={() => {
                                      selectAssignee(prof.slug);
                                      textareaRef.current?.focus();
                                    }}
                                    className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors ${
                                      active
                                        ? "border-cyan-500 bg-cyan-950/60"
                                        : "border-slate-800 bg-slate-950/75 hover:border-slate-700 hover:bg-slate-900/80"
                                    }`}
                                  >
                                    <div className="flex w-full items-center justify-between gap-1.5">
                                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                                        <span
                                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                                          style={{ backgroundColor: prof.color }}
                                        />
                                        <span>
                                          {prof.fullName
                                            .replace(/\s*\([^)]*\)\s*$/, "")
                                            .trim() || prof.shortLabel}
                                        </span>
                                      </span>
                                      <span className="shrink-0 font-mono text-[10px] text-slate-400">
                                        @{prof.slug}
                                      </span>
                                    </div>
                                    <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-slate-300">
                                      {prof.description}
                                    </p>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {/* Compact Single-Flow Assignee Chips + Zero-Footprint Floating Hover Tooltip */}
                <div className="relative mb-1.5">
                  {hoveredProfile && !directoryOpen && (
                    <div
                      role="tooltip"
                      className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 max-w-lg rounded-lg border border-slate-700/90 bg-[#0F1624] px-3 py-2 shadow-xl"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: hoveredProfile.color }}
                        />
                        <span className="font-semibold text-slate-100">
                          {hoveredProfile.fullName
                            .replace(/\s*\([^)]*\)\s*$/, "")
                            .trim() || hoveredProfile.shortLabel}
                        </span>
                        <span className="font-mono text-[11px] text-cyan-300">
                          @{hoveredProfile.slug}
                        </span>
                        <span className="rounded border border-slate-700/80 bg-slate-950/70 px-1.5 py-0.2 text-[10.5px] text-slate-300">
                          {hoveredProfile.teamBadge}
                        </span>
                        {hoveredProfile.localOnly && (
                          <span className="inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-950/50 px-1.5 py-0.2 text-[10px] font-semibold text-violet-200">
                            <Lock className="h-2.5 w-2.5" />
                            Local-Only
                          </span>
                        )}
                        {hoveredProfile.readOnly && (
                          <span className="rounded border border-emerald-500/40 bg-emerald-950/40 px-1.5 py-0.2 text-[10px] font-medium text-emerald-200">
                            Read-Only
                          </span>
                        )}
                        {isSlugOffline(hoveredProfile.slug) && (
                          <span className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-950/60 px-1.5 py-0.2 text-[10px] font-semibold text-rose-200">
                            <WifiOff className="h-2.5 w-2.5" />
                            AIVA Offline (หยุดรับงาน)
                          </span>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-slate-300">
                        {hoveredProfile.description}
                      </p>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-1">
                    <span className="mr-0.5 text-[11.5px] font-semibold text-slate-400">
                      สั่งงาน:
                    </span>
                    {botChips.map((slug) => {
                      const prof = getProfile(slug);
                      const isSelected = dispatchTarget === slug;
                      const chipOffline = isSlugOffline(slug);
                      return (
                        <button
                          key={slug}
                          type="button"
                          data-bot-slug={slug}
                          data-bot-offline={chipOffline ? "true" : undefined}
                          title={`${prof.fullName} (@${slug})${chipOffline ? " [AIVA OFFLINE — หยุดรับงานชั่วคราว]" : ""} — ${prof.description}`}
                          onMouseEnter={() => setHoveredAssignee(slug)}
                          onMouseLeave={() =>
                            setHoveredAssignee((prev) =>
                              prev === slug ? null : prev
                            )
                          }
                          onClick={() => selectAssignee(slug)}
                          className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
                            isSelected
                              ? chipOffline
                                ? "border-rose-500/80 bg-rose-950/75 text-rose-100"
                                : "border-cyan-500 bg-cyan-600 text-white"
                              : chipOffline
                                ? "border-dashed border-slate-700/80 bg-slate-950/60 text-slate-400 opacity-75 hover:border-slate-600"
                                : "border-slate-800 bg-slate-900/75 text-slate-200 hover:border-slate-600 hover:bg-slate-800/85"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              isSelected ? "ring-1 ring-white/90" : ""
                            }`}
                            style={{
                              backgroundColor: chipOffline ? "#64748b" : prof.color,
                            }}
                          />
                          <span>{prof.shortLabel}</span>
                          {prof.localOnly && (
                            <Lock className="h-2.5 w-2.5 shrink-0 opacity-75" />
                          )}
                          {chipOffline && (
                            <WifiOff
                              aria-label="ออฟไลน์"
                              className="h-2.5 w-2.5 shrink-0 text-rose-300"
                            />
                          )}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setDirectoryOpen((v) => !v)}
                      className="inline-flex h-6 items-center gap-0.5 rounded-md border border-slate-700/75 bg-slate-900/60 px-2 text-[11px] font-medium text-cyan-300 hover:border-cyan-500/60"
                      title="เปิดคู่มือหน้าที่ของทุกแผนก"
                    >
                      <span>คู่มือ ({botChips.length})</span>
                      <ChevronDown
                        className={`h-3 w-3 transition-transform ${
                          directoryOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {isActiveTargetOffline && (
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/45 bg-rose-950/40 px-2.5 py-1.5 text-xs text-rose-200">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <WifiOff className="h-3.5 w-3.5 shrink-0 text-rose-300" />
                      <span>
                        {selectedProfile.localOnly || botLocalOnly[dispatchTarget]
                          ? `โมเดล Local AIVA ออฟไลน์อยู่ — ${selectedProfile.shortLabel} (@${dispatchTarget}) ล็อก 🔒 Local-Only เพื่อปกป้องข้อมูลลับ จึงหยุดรับงานชั่วคราว กรุณาต่อเครือข่ายภายใน/VPN แล้วกดเช็กสัญญาณ`
                          : `โมเดล Local AIVA ออฟไลน์อยู่ — ${selectedProfile.shortLabel} (@${dispatchTarget} · ${activeTargetModel}) หยุดรับงานชั่วคราว กรุณาต่อ VPN/LAN หรือสลับโมเดลไปใช้ Cloud AI ในหน้า Team & Bots`}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={retryingAiva}
                      onClick={() => void handleCheckAivaNow()}
                      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-rose-400/50 bg-rose-950/80 px-2 text-[11px] font-semibold text-rose-100 hover:border-rose-300 hover:bg-rose-900/70 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${retryingAiva ? "animate-spin" : ""}`}
                      />
                      <span>เช็กสัญญาณ AIVA</span>
                    </button>
                  </div>
                )}

                {isTargetDirectApi && !isActiveTargetOffline && (
                  <div className="mb-2 rounded-lg border border-amber-500/40 bg-amber-950/35 px-2.5 py-1 text-xs text-amber-200">
                    {selectedProfile.shortLabel} (@{dispatchTarget} ·{" "}
                    {activeTargetModel}) · {DIRECT_API_CAPABILITY_BADGE}
                  </div>
                )}

                <input
                  ref={fileInputRef}
                  id="mission-file-attachment-input"
                  type="file"
                  multiple
                  accept=".png,.jpg,.jpeg,.webp,.gif,.csv,.tsv,.xlsx,.pdf,.md,.txt,.json,.yaml,.yml,.xml,.log"
                  className="hidden"
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    if (list.length > 0) void uploadAttachmentFiles(list);
                  }}
                />

                {/* Unified Single-Shell Command Composer (Clean Textarea + Slim 28px Footer Toolbar) */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!isDragOver) setIsDragOver(true);
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOver(false);
                    const dropped = e.dataTransfer?.files
                      ? Array.from(e.dataTransfer.files)
                      : [];
                    if (dropped.length > 0) void uploadAttachmentFiles(dropped);
                  }}
                  className={`rounded-xl border bg-slate-950/90 transition-colors focus-within:border-cyan-500 ${
                    isDragOver
                      ? "border-cyan-500 ring-2 ring-cyan-500/40"
                      : "border-slate-700/85"
                  }`}
                >
                  {(pendingAttachments.length > 0 ||
                    detectedSheetLinks.length > 0 ||
                    pinnedWikiIds.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/70 px-2.5 py-1.5">
                      {pinnedWikiIds.map((wid) => {
                        const wObj = verifiedWikiCatalog.find(
                          (x) => x.id === wid
                        );
                        const lockedForCloud =
                          !isTargetModelLocal &&
                          wObj?.privacy_tier !== "cloud_safe";
                        return (
                          <div
                            key={wid}
                            title={
                              lockedForCloud
                                ? "โน้ตนี้ล็อก Local-Only จึงจะไม่ถูกส่งไปยังบอทโมเดล Cloud"
                                : `แนบความรู้ Wiki: ${wObj?.title ?? wid}`
                            }
                            className={`inline-flex max-w-[260px] items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] ${
                              lockedForCloud
                                ? "border-amber-500/45 bg-amber-950/45 text-amber-200 line-through opacity-75"
                                : "border-violet-500/45 bg-violet-950/45 text-violet-100"
                            }`}
                          >
                            <Brain className="h-3 w-3 shrink-0" />
                            <span className="truncate font-medium">
                              {wObj?.title ?? wid}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setPinnedWikiIds((prev) =>
                                  prev.filter((x) => x !== wid)
                                )
                              }
                              aria-label={`เอาโน้ต ${wid} ออก`}
                              className="rounded p-0.5 text-slate-300 hover:bg-rose-900/60 hover:text-rose-200"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        );
                      })}
                      {pendingAttachments.map((att) => (
                        <div
                          key={att.id}
                          className="inline-flex max-w-[240px] items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-950/45 px-2 py-0.5 text-[11.5px] text-cyan-100"
                        >
                          {att.previewUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={att.previewUrl}
                              alt={att.original_name}
                              className="h-4 w-4 shrink-0 rounded-xs border border-cyan-500/40 object-cover"
                            />
                          ) : att.kind === "spreadsheet" ? (
                            <FileSpreadsheet className="h-3 w-3 shrink-0 text-emerald-300" />
                          ) : att.kind === "image" ? (
                            <ImageIcon className="h-3 w-3 shrink-0 text-cyan-300" />
                          ) : (
                            <FileText className="h-3 w-3 shrink-0 text-cyan-300" />
                          )}
                          <span
                            className="truncate font-medium"
                            title={`${att.original_name} (${formatByteSize(att.size_bytes)})`}
                          >
                            {att.original_name}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-400">
                            {formatByteSize(att.size_bytes)}
                          </span>
                          <button
                            type="button"
                            onClick={() => removePendingAttachment(att.id)}
                            aria-label={`ลบไฟล์แนบ ${att.original_name}`}
                            className="rounded p-0.5 text-slate-300 hover:bg-rose-900/60 hover:text-rose-200"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}

                      {detectedSheetLinks.map((sh) => (
                        <div
                          key={`${sh.sheetId}:${sh.gid}`}
                          title={`ระบบจะดึงข้อมูลตารางจาก Google Sheets (gid=${sh.gid}) ให้อัตโนมัติ`}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/45 px-2 py-0.5 text-[11.5px] font-medium text-emerald-200"
                        >
                          <FileSpreadsheet className="h-3 w-3 shrink-0" />
                          <span>Google Sheets (gid={sh.gid})</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <textarea
                    id="mission-composer-prompt"
                    name="mission_prompt"
                    ref={textareaRef}
                    rows={2}
                    aria-label="สั่งงานหัวหน้าภารกิจ"
                    disabled={isSending}
                    value={dispatchInput}
                    onPaste={handleComposerPaste}
                    onChange={(e) => setDispatchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void sendMission();
                      }
                    }}
                    placeholder={`สั่งงาน ${selectedProfile.shortLabel} (@${dispatchTarget}) — พิมพ์โจทย์, วางลิงก์ Google Sheets หรือกด Ctrl+V วางรูป...`}
                    className="block w-full resize-none border-0 bg-transparent px-3 pt-2 pb-1 text-[13.5px] leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-60"
                  />

                  <div className="relative flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-800/65 px-2 py-1.5">
                    {wikiPickerOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-20"
                          onClick={() => setWikiPickerOpen(false)}
                        />
                        <div className="absolute bottom-full left-2 z-30 mb-2 w-80 max-w-[92vw] rounded-xl border border-slate-700 bg-[#0F1624] p-2.5 shadow-2xl sm:w-96">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-100">
                              เลือกแนบความรู้จากสมองที่ 2 (สูงสุด 3 รายการ)
                            </span>
                            <button
                              type="button"
                              onClick={() => setWikiPickerOpen(false)}
                              className="text-[11px] text-slate-400 hover:text-slate-100"
                            >
                              ปิด
                            </button>
                          </div>
                          <div className="relative mb-2">
                            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3 w-3 -translate-y-1/2 text-slate-500" />
                            <input
                              type="text"
                              value={wikiPickerQuery}
                              onChange={(e) => setWikiPickerQuery(e.target.value)}
                              placeholder="ค้นหาชื่อโน้ต หรือโปรเจกต์..."
                              className="h-7 w-full rounded-md border border-slate-700/80 bg-slate-950/90 pr-2.5 pl-7 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                            />
                          </div>
                          <div className="max-h-52 space-y-1 overflow-y-auto">
                            {(() => {
                              const activeFolderName = workingDir.trim()
                                ? (workingDir
                                    .trim()
                                    .split(/[\\/]+/)
                                    .filter(Boolean)
                                    .pop() ?? ""
                                  ).toLowerCase()
                                : "";
                              const qLow = wikiPickerQuery.trim().toLowerCase();
                              const candidates = verifiedWikiCatalog.filter(
                                (w) => {
                                  if (
                                    activeFolderName &&
                                    w.project !== activeFolderName &&
                                    w.project !== "shared"
                                  ) {
                                    return false;
                                  }
                                  if (!qLow) return true;
                                  return (
                                    w.title.toLowerCase().includes(qLow) ||
                                    w.project.toLowerCase().includes(qLow) ||
                                    w.aliases.some((a) =>
                                      a.toLowerCase().includes(qLow)
                                    )
                                  );
                                }
                              );
                              if (candidates.length === 0) {
                                return (
                                  <div className="py-4 text-center text-xs text-slate-400">
                                    ยังไม่มีโน้ตที่รับรองแล้วสำหรับโฟลเดอร์นี้
                                  </div>
                                );
                              }
                              return candidates.map((w) => {
                                const locked =
                                  !isTargetModelLocal &&
                                  w.privacy_tier === "local_only";
                                const checked = pinnedWikiIds.includes(w.id);
                                return (
                                  <button
                                    key={w.id}
                                    type="button"
                                    disabled={locked}
                                    onClick={() => {
                                      setPinnedWikiIds((prev) =>
                                        prev.includes(w.id)
                                          ? prev.filter((x) => x !== w.id)
                                          : prev.length >= 3
                                            ? prev
                                            : [...prev, w.id]
                                      );
                                    }}
                                    className={`flex w-full items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                                      locked
                                        ? "cursor-not-allowed border-slate-800/60 bg-slate-950/40 opacity-55"
                                        : checked
                                          ? "border-cyan-500/70 bg-cyan-950/50 text-cyan-100"
                                          : "border-slate-800 bg-slate-950/75 text-slate-200 hover:border-slate-700"
                                    }`}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate font-semibold">
                                        {w.title}
                                      </div>
                                      <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                                        <span className="font-mono">
                                          {w.project}
                                        </span>
                                        {locked && (
                                          <span className="text-amber-300">
                                            ล็อกเฉพาะบอท Local
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <span className="mt-0.5 shrink-0">
                                      {w.privacy_tier === "local_only" ? (
                                        <Lock className="h-3 w-3 text-violet-300" />
                                      ) : (
                                        <Globe className="h-3 w-3 text-sky-300" />
                                      )}
                                    </span>
                                  </button>
                                );
                              });
                            })()}
                          </div>
                        </div>
                      </>
                    )}

                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isSending || uploadingAttach}
                        onClick={() => fileInputRef.current?.click()}
                        title="แนบรูปภาพ (หรือกด Ctrl+V วางภาพแคปหน้าจอ) / Excel (.xlsx, .csv) / PDF / Markdown (สูงสุด 10 MB)"
                        aria-label="แนบไฟล์หรือรูปภาพ"
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/85 px-2 text-[11.5px] font-medium text-slate-200 transition-colors hover:border-cyan-500/60 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {uploadingAttach ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                        ) : (
                          <Paperclip className="h-3.5 w-3.5 text-cyan-400" />
                        )}
                        <span>แนบไฟล์</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSending}
                        onClick={() => {
                          loadWikiCatalog();
                          setWikiPickerOpen((v) => !v);
                        }}
                        title="เลือกแนบโน้ตความรู้ที่รับรองแล้วจากสมองที่ 2 (ระบบยังดึงอัตโนมัติจากคำถามให้ด้วย)"
                        className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
                          pinnedWikiIds.length > 0
                            ? "border-violet-500/60 bg-violet-950/60 text-violet-200"
                            : "border-slate-700/80 bg-slate-900/85 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-200"
                        }`}
                      >
                        <Pin className="h-3 w-3 text-violet-300" />
                        <span>
                          แนบ Wiki
                          {pinnedWikiIds.length > 0
                            ? ` (${pinnedWikiIds.length})`
                            : ""}
                        </span>
                      </button>

                      {mobileInboxItems.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setNotesSubTab("inbox");
                            setReaderView("notes");
                          }}
                          title="มีโน้ตสั่งงานที่ซิงก์มาจาก Obsidian มือถือ รอกดดึงเข้าช่องสั่งงาน"
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-amber-500/50 bg-amber-950/55 px-2 text-[11.5px] font-semibold text-amber-200 hover:bg-amber-900/55"
                        >
                          <Smartphone className="h-3 w-3" />
                          <span>งานมือถือ ({mobileInboxItems.length})</span>
                        </button>
                      )}

                      <div className="inline-flex min-w-0 items-center gap-1 rounded-md border border-slate-800 bg-slate-900/60 px-1.5">
                        <Folder className="h-3 w-3 shrink-0 text-slate-500" />
                        <select
                          id="mission-workspace-select"
                          name="mission_workspace"
                          aria-label="เลือกโฟลเดอร์โปรเจกต์"
                          value={selectedWorkspaceValue}
                          onChange={(e) => {
                            if (e.target.value === "__custom__") {
                              setCustomPathMode(true);
                              return;
                            }
                            setCustomPathMode(false);
                            updateWorkingDir(e.target.value);
                          }}
                          className="h-7 min-w-0 max-w-[200px] bg-transparent pr-1 text-[11.5px] text-slate-300 focus:outline-none"
                        >
                          <option value="">โฟลเดอร์ประจำตัวบอท</option>
                          {activeBotPinnedDir &&
                            !workspaces.some(
                              (w) =>
                                w.path.toLowerCase() ===
                                activeBotPinnedDir.toLowerCase()
                            ) && (
                              <option value={activeBotPinnedDir}>
                                {activeBotPinnedDir
                                  .split(/[\\/]+/)
                                  .filter(Boolean)
                                  .pop() || activeBotPinnedDir}{" "}
                                (ประจำตัวบอท)
                              </option>
                            )}
                          {workspaces.map((w) => {
                            const pol =
                              w.policy ??
                              (w.isPrivate ? "hybrid_cloud_plan" : "standard");
                            const disabledForStrict =
                              pol === "strict_local" && !isTargetModelLocal;
                            const disabledForHybrid =
                              pol === "hybrid_cloud_plan" &&
                              !isTargetModelLocal &&
                              !isTargetDirectApi;
                            const disabled =
                              disabledForStrict ||
                              disabledForHybrid ||
                              (botLocalOnly[dispatchTarget] === false &&
                                !isTargetModelLocal &&
                                pol === "strict_local");
                            const suffix =
                              pol === "strict_local"
                                ? " [Local]"
                                : pol === "hybrid_cloud_plan"
                                  ? " [Hybrid]"
                                  : "";
                            return (
                              <option
                                key={w.path}
                                value={w.path}
                                disabled={disabled}
                              >
                                {w.name}
                                {suffix}
                              </option>
                            );
                          })}
                          <option value="__custom__">ระบุ Path เอง...</option>
                        </select>
                      </div>

                      {selectedWorkspaceValue === "__custom__" && (
                        <input
                          id="mission-custom-workdir"
                          name="mission_custom_workdir"
                          value={workingDir}
                          onChange={(e) => updateWorkingDir(e.target.value)}
                          placeholder="D:\Pro-manage\my-project"
                          className="h-7 w-44 rounded-md border border-slate-800 bg-slate-900/80 px-2 font-mono text-[11.5px] text-slate-200 focus:border-cyan-500 focus:outline-none"
                        />
                      )}

                      <label
                        className={`inline-flex items-center gap-1 px-1 text-[11.5px] font-medium ${
                          isLeafTarget
                            ? "cursor-not-allowed text-slate-500"
                            : "cursor-pointer text-slate-400 hover:text-slate-200"
                        }`}
                        title="อนุญาตให้บอทหัวหน้าสอบถามข้อมูล Read-Only จาก @qa / @critic อัตโนมัติสูงสุด 3 รอบก่อนสรุปรายงาน"
                      >
                        <input
                          type="checkbox"
                          checked={autoConsult && !isLeafTarget}
                          disabled={isLeafTarget}
                          onChange={(e) => toggleAutoConsult(e.target.checked)}
                          className="h-3 w-3 rounded accent-cyan-600"
                        />
                        <span className="hidden sm:inline">ประสานงานอัตโนมัติ</span>
                      </label>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className="hidden max-w-[170px] truncate font-mono text-[10.5px] text-slate-500 xl:inline"
                        title={`โมเดลปัจจุบัน: ${activeTargetModel}`}
                      >
                        {activeTargetModel.split("/").pop() || activeTargetModel}
                      </span>

                      <button
                        type="button"
                        disabled={
                          isSending ||
                          uploadingAttach ||
                          isActiveTargetOffline ||
                          (!dispatchInput.trim() &&
                            pendingAttachments.length === 0)
                        }
                        onClick={() => void sendMission()}
                        title={
                          isActiveTargetOffline
                            ? `โมเดล Local AIVA ออฟไลน์อยู่ — ไม่สามารถส่งงานให้ @${dispatchTarget} ได้ในขณะนี้`
                            : undefined
                        }
                        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                          isSending ||
                          uploadingAttach ||
                          isActiveTargetOffline ||
                          (!dispatchInput.trim() &&
                            pendingAttachments.length === 0)
                            ? "cursor-not-allowed border border-slate-700/80 bg-slate-800/80 text-slate-400"
                            : "bg-cyan-600 text-white hover:bg-cyan-500"
                        }`}
                      >
                        {isSending ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>ส่ง...</span>
                          </>
                        ) : isActiveTargetOffline ? (
                          <>
                            <WifiOff className="h-3.5 w-3.5 text-rose-300" />
                            <span>ออฟไลน์</span>
                          </>
                        ) : (
                          <>
                            <Send className="h-3.5 w-3.5" />
                            <span>สั่งงาน</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            );
          })()}

          {dispatchNotice && (
            <div
              className={`mt-1.5 text-[11.5px] font-medium ${
                dispatchNotice.tone === "err"
                  ? "text-rose-300"
                  : dispatchNotice.tone === "warn"
                    ? "text-amber-300"
                    : "text-emerald-300"
              }`}
            >
              {dispatchNotice.text}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
