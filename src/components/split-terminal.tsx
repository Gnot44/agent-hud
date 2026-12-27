"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CornerUpRight,
  FolderOpen,
  Lock,
  Send,
  Terminal,
} from "lucide-react";
import type { AgentName, AgentTelemetry } from "@/lib/types";
import {
  buildCrossTeamHandoffBrief,
  extractCleanReplySummary,
  rewriteHandoffTarget,
} from "@/lib/handoff-brief";
import { fetchBotsCached } from "@/lib/bots-client-cache";
import {
  DEFAULT_LOCAL_MODEL,
  DIRECT_API_CAPABILITY_BADGE,
  extractProviderFromModel,
  isLocalModelId,
} from "@/lib/models-catalog";
import type { ProjectModelPolicy } from "@/lib/projects-registry";
import {
  chiefProcessTagForActivity,
  formatLocalTime,
  processTagClass,
  resolveRosterTeamMeta,
  ROLE_LABELS,
  type MissionSummary,
} from "@/lib/workshop-state";

/** Phase F: prefill payload passed from page.tsx after a view-mode switch. */
export interface DispatchPrefill {
  target?: string;
  prompt?: string;
  nonce: number;
  projectName?: string | null;
  workingDir?: string | null;
  sourceLabel?: string;
  featureTitle?: string;
  technicalSummary?: string | null;
  isPrivate?: boolean;
}

type PrefillDetail = Omit<DispatchPrefill, "nonce">;

/** Core role slugs — a handoff keeps the user's non-core custom bot selection. */
const CORE_DISPATCH_TARGETS = new Set([
  "builder",
  "qa",
  "critic",
  "aiva",
  "aiva_qa",
  "aiva_critic",
]);

interface SplitTerminalProps {
  telemetry: AgentTelemetry[];
  summary: MissionSummary;
  selectedAgent?: AgentName | null;
  prefill?: DispatchPrefill | null;
  onConsumePrefill?: () => void;
}

type LogTab = "feed" | "console";

const WORKDIR_STORAGE_KEY = "agent_hud_dispatch_workdir";

interface WorkspaceEntry {
  name: string;
  path: string;
  isPrivate: boolean;
  policy?: ProjectModelPolicy;
  metadataOnly?: boolean;
}

const FEED_EVENTS = new Set(["handoff", "dialogue", "rule_alert", "approval_req", "error"]);
const BOOKKEEPING_NOISE = new Set(["update_steps", "update_focus", "manage_task", "send_message"]);

/** Maps a core executor role to its bot-queue slug (for self-handoff fallback). */
const EXECUTOR_BOT_SLUG: Partial<Record<AgentTelemetry["source_agent"], string>> = {
  aiva: "builder",
  aiva_qa: "qa",
  aiva_critic: "critic",
};

function isTeamFeedEvent(item: AgentTelemetry): boolean {
  const summary = (item.speech_summary || "").trim();
  if (BOOKKEEPING_NOISE.has(summary)) return false;
  return FEED_EVENTS.has(item.event_type) || item.raw_payload.exit_code !== undefined;
}

function roleTextClass(agent: AgentTelemetry["source_agent"]): string {
  switch (agent) {
    case "aiva_chief":
      return "text-cyan-200";
    case "antigravity":
      return "text-cyan-300";
    case "aiva_qa":
      return "text-emerald-300";
    case "aiva_critic":
      return "text-violet-300";
    case "aiva":
      return "text-amber-300";
    case "guardrail":
      return "text-rose-400";
    default:
      return "text-emerald-300";
  }
}

function botTeamTextClass(team?: string): string {
  switch (team) {
    case "marketing":
      return "text-pink-200";
    case "office":
      return "text-emerald-200";
    case "command":
      return "text-sky-200";
    case "engineering":
      return "text-amber-200";
    default:
      return "text-indigo-200";
  }
}

function botTeamPillClass(team?: string | null): string {
  switch (team) {
    case "marketing":
      return "border border-pink-500/45 bg-pink-950/65 text-pink-200";
    case "office":
      return "border border-emerald-500/45 bg-emerald-950/65 text-emerald-200";
    case "command":
      return "border border-sky-500/45 bg-sky-950/65 text-sky-200";
    case "engineering":
      return "border border-amber-500/45 bg-amber-950/65 text-amber-200";
    default:
      return "border border-indigo-500/45 bg-indigo-950/65 text-indigo-200";
  }
}

function rolePillClass(agent?: AgentTelemetry["source_agent"] | null): string {
  switch (agent) {
    case "aiva_chief":
    case "antigravity":
      return "border border-cyan-500/45 bg-cyan-950/65 text-cyan-200";
    case "aiva_qa":
      return "border border-emerald-500/45 bg-emerald-950/65 text-emerald-200";
    case "aiva_critic":
      return "border border-violet-500/45 bg-violet-950/65 text-violet-200";
    case "aiva":
      return "border border-amber-500/45 bg-amber-950/65 text-amber-200";
    case "guardrail":
      return "border border-rose-500/50 bg-rose-950/70 text-rose-200";
    default:
      return "border border-slate-600 bg-slate-800/90 text-slate-200";
  }
}

function feedBubbleClass(
  agent: AgentTelemetry["source_agent"],
  isAlert: boolean,
  botTeam?: string | null
): string {
  if (isAlert) return "border-rose-500/50 bg-rose-950/30";
  if (botTeam && agent !== "user") {
    switch (botTeam) {
      case "marketing":
        return "border-pink-400/50 bg-pink-950/25";
      case "office":
        return "border-emerald-400/50 bg-emerald-950/25";
      case "command":
        return "border-sky-400/50 bg-sky-950/25";
      case "engineering":
        return "border-amber-400/50 bg-amber-950/25";
      default:
        return "border-indigo-400/50 bg-indigo-950/25";
    }
  }
  switch (agent) {
    case "aiva_chief":
      return "border-cyan-300/50 bg-cyan-950/30";
    case "antigravity":
      return "border-cyan-400/50 bg-cyan-950/20";
    case "aiva_qa":
      return "border-emerald-400/50 bg-emerald-950/25";
    case "aiva_critic":
      return "border-violet-400/50 bg-violet-950/25";
    case "aiva":
      return "border-amber-400/50 bg-amber-950/25";
    default:
      return "border-emerald-400/40 bg-slate-900/50";
  }
}

function roleLabelOf(agent: AgentTelemetry["source_agent"]): string {
  if (agent === "guardrail") return "GUARDRAIL";
  if (agent === "user") return "OPERATOR";
  return ROLE_LABELS[agent];
}

function processTagForTelemetry(item: AgentTelemetry): string {
  if (item.event_type === "handoff") return "HANDOFF =>";
  if (item.event_type === "rule_alert") return "APPROVAL";
  if (
    item.event_type === "error" ||
    item.raw_payload.stderr ||
    (item.raw_payload.exit_code !== undefined && item.raw_payload.exit_code !== 0)
  )
    return "ERROR";
  if (item.raw_payload.exit_code === 0) return "DONE";
  if (item.event_type === "log_stream") return "LOG";
  if (item.source_agent === "aiva_chief")
    return chiefProcessTagForActivity(item.raw_payload.activity_label);
  if (item.source_agent === "aiva_critic") return "BRAINSTORM";
  if (item.source_agent === "aiva_qa") return "QA AUDIT";
  if (item.source_agent === "aiva") return "BUILD";
  if (item.source_agent === "antigravity") return "PLAN";
  return "LOG";
}

function cleanCollectorNoise(text: string): string {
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

export function SplitTerminal({
  telemetry,
  prefill,
  onConsumePrefill,
}: SplitTerminalProps) {
  const [tab, setTab] = useState<LogTab>("feed");
  const [consoleAlertsOnly, setConsoleAlertsOnly] = useState(false);
  const [consoleRaw, setConsoleRaw] = useState(false);

  // @bot Quick Dispatch Bar state
  const [dispatchTarget, setDispatchTarget] = useState("builder");
  const [dispatchInput, setDispatchInput] = useState("");
  const [dispatchStatus, setDispatchStatus] = useState<string | null>(null);
  const [botChips, setBotChips] = useState<string[]>(["builder", "qa", "critic"]);
  const [preferredMarketingBot, setPreferredMarketingBot] = useState("marketing-strategist");
  const [workingDir, setWorkingDir] = useState("");
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [botLocalOnly, setBotLocalOnly] = useState<Record<string, boolean>>({});
  const [botModels, setBotModels] = useState<Record<string, string>>({});
  const [botTeams, setBotTeams] = useState<Record<string, string>>({});
  const [roleModels, setRoleModels] = useState<Record<string, string>>({});
  const [trustedLocalProviders, setTrustedLocalProviders] = useState<string[]>([]);
  const [untrustedLocalOverrides, setUntrustedLocalOverrides] = useState<string[]>([]);
  const [directApiProviders, setDirectApiProviders] = useState<string[]>([]);
  const [opencodeInstalled, setOpencodeInstalled] = useState<boolean>(true);
  const [ephemeralShown, setEphemeralShown] = useState<Record<string, string>>({});
  const [expandedReplies, setExpandedReplies] = useState<Record<string, boolean>>({});
  const [customPathMode, setCustomPathMode] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Phase F: persisted optional working dir for direct @bot dispatch
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(WORKDIR_STORAGE_KEY);
      if (saved) setWorkingDir(saved);
    } catch {
      // localStorage unavailable (private mode) — keep empty
    }
  }, []);

  const updateWorkingDir = (value: string) => {
    setWorkingDir(value);
    try {
      window.localStorage.setItem(WORKDIR_STORAGE_KEY, value);
    } catch {
      // ignore persistence failure
    }
  };

  // Phase G + I: Workspace Picker — load managed project policies (/api/projects,
  // falling back to /api/workspaces) and refresh live when projects or bots change.
  const loadWorkspacesAndPolicies = useCallback(() => {
    fetch("/api/projects", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (!data || typeof data !== "object") return;
        const list = (data as { projects?: unknown }).projects;
        if (!Array.isArray(list)) return;
        setWorkspaces(
          list
            .filter(
              (p): p is {
                name: string;
                path: string;
                policy?: ProjectModelPolicy;
                metadata_only?: boolean;
              } =>
                typeof p === "object" &&
                p !== null &&
                typeof (p as { path?: unknown }).path === "string" &&
                ((p as { path: string }).path.length > 0)
            )
            .map((p) => ({
              name: p.name,
              path: p.path,
              policy: p.policy ?? "standard",
              metadataOnly: Boolean(p.metadata_only),
              isPrivate: Boolean(p.metadata_only) || p.policy === "strict_local",
            }))
        );
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadWorkspacesAndPolicies();
    fetchBotsCached()
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data.bots) ? data.bots : [];
        const map: Record<string, boolean> = {};
        const modelMap: Record<string, string> = {};
        for (const b of list) {
          if (typeof b !== "object" || b === null) continue;
          const obj = b as {
            slug?: string;
            localOnly?: boolean;
            local_only?: boolean;
            model?: string;
          };
          if (typeof obj.slug !== "string" || !obj.slug) continue;
          const lo = obj.localOnly ?? obj.local_only;
          if (typeof lo === "boolean") map[obj.slug] = lo;
          if (typeof obj.model === "string" && obj.model) {
            modelMap[obj.slug] = obj.model;
          }
        }
        setBotLocalOnly(map);
        setBotModels(modelMap);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Fetch registered bots on mount AND whenever the roster changes (agent-hud:bots-updated)
  const loadBots = useCallback(() => {
    let cancelled = false;
    fetchBotsCached()
      .then((data: unknown) => {
        if (cancelled || !data) return;
        const list = Array.isArray(data)
          ? data
          : Array.isArray((data as { bots?: unknown[] }).bots)
            ? (data as { bots: unknown[] }).bots
            : [];
        const slugs = list
          .map((b) => {
            if (typeof b === "string") return b;
            const obj = b as { slug?: string; name?: string; id?: string };
            return obj?.slug ?? obj?.name ?? obj?.id;
          })
          .filter((s): s is string => typeof s === "string" && s.length > 0);
        const merged = ["builder", "qa", "critic"];
        for (const s of slugs) if (!merged.includes(s)) merged.push(s);
        // Prefer "marketing-strategist" when registered in the roster; otherwise
        // fall back to the first registered bot whose resolved team is "marketing".
        const marketingSlugs: string[] = [];
        const teamMap: Record<string, string> = {};
        const modelMap: Record<string, string> = {};
        const localMap: Record<string, boolean> = {};
        for (const b of list) {
          if (typeof b === "string") continue;
          const obj = b as {
            slug?: string;
            team?: string;
            color?: string;
            hat?: string;
            skills?: unknown;
            model?: string;
            localOnly?: boolean;
            local_only?: boolean;
          };
          const slug = typeof obj?.slug === "string" && obj.slug ? obj.slug : null;
          if (!slug) continue;
          const meta = resolveRosterTeamMeta({
            slug,
            team: typeof obj.team === "string" ? obj.team : undefined,
            color: typeof obj.color === "string" ? obj.color : undefined,
            hat: typeof obj.hat === "string" ? obj.hat : undefined,
            skills: Array.isArray(obj.skills) ? (obj.skills as string[]) : undefined,
          });
          teamMap[slug] = meta.team;
          if (typeof obj.model === "string" && obj.model) modelMap[slug] = obj.model;
          const lo = obj.localOnly ?? obj.local_only;
          if (typeof lo === "boolean") localMap[slug] = lo;
          if (meta.team === "marketing") {
            marketingSlugs.push(slug);
          }
        }
        setBotTeams(teamMap);
        if (Object.keys(modelMap).length > 0) {
          setBotModels((prev) => ({ ...prev, ...modelMap }));
        }
        if (Object.keys(localMap).length > 0) {
          setBotLocalOnly((prev) => ({ ...prev, ...localMap }));
        }
        const preferred = marketingSlugs.includes("marketing-strategist")
          ? "marketing-strategist"
          : (marketingSlugs[0] ?? null);
        const target = preferred ?? "marketing-strategist";
        if (!merged.includes(target)) merged.push(target);
        setBotChips(merged);
        setPreferredMarketingBot(target);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => loadBots(), [loadBots]);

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

  useEffect(() => {
    loadModelCapabilities();
  }, [loadModelCapabilities]);

  useEffect(() => {
    const onUpdate = () => {
      loadBots();
      loadModelCapabilities();
      loadWorkspacesAndPolicies();
    };
    const onProjectsUpdate = () => loadWorkspacesAndPolicies();
    window.addEventListener("agent-hud:bots-updated", onUpdate);
    window.addEventListener("agent-hud:projects-updated", onProjectsUpdate);
    return () => {
      window.removeEventListener("agent-hud:bots-updated", onUpdate);
      window.removeEventListener("agent-hud:projects-updated", onProjectsUpdate);
    };
  }, [loadBots, loadModelCapabilities, loadWorkspacesAndPolicies]);

  const applyPrefill = useCallback(
    (detail: PrefillDetail) => {
      const isHandoff = Boolean(detail.sourceLabel);
      // Smart target: a handoff keeps the user's non-core custom bot selection
      // (e.g. @content-copywriter); otherwise use the requested/preferred bot.
      let effectiveTarget = detail.target?.trim() || preferredMarketingBot;
      if (isHandoff && dispatchTarget && !CORE_DISPATCH_TARGETS.has(dispatchTarget)) {
        effectiveTarget = dispatchTarget;
      }

      // Workspace auto-select: match the -WorkingDirectory hint first (normalized
      // slashes, case-insensitive), then fall back to the project name.
      let matchedWs: WorkspaceEntry | null = null;
      if (detail.workingDir || detail.projectName) {
        const norm = (s: string) => s.trim().replace(/[\\/]+/g, "/").toLowerCase();
        matchedWs =
          (detail.workingDir
            ? workspaces.find((w) => norm(w.path) === norm(detail.workingDir!))
            : undefined) ??
          (detail.projectName
            ? workspaces.find((w) => w.name.toLowerCase() === detail.projectName!.toLowerCase())
            : undefined) ??
          null;
      }
      const isPrivateHandoff = detail.isPrivate === true;
      // Privacy defense-in-depth: private handoffs and metadata-only workspaces
      // never auto-populate a workspace path (regardless of target model locality).
      let effectiveWorkDir = workingDir;
      if (matchedWs && !isPrivateHandoff && !matchedWs.metadataOnly) {
        setCustomPathMode(false);
        updateWorkingDir(matchedWs.path);
        effectiveWorkDir = matchedWs.path;
      }

      // Prompt: rebuild the brief for the effective target; private sources and
      // metadata-only workspaces are forced to the Metadata-Only redacted brief.
      let prompt = detail.prompt ?? "";
      if (isHandoff) {
        prompt = detail.featureTitle
          ? buildCrossTeamHandoffBrief({
              sourceLabel: detail.sourceLabel ?? "AGENT",
              targetBotSlug: effectiveTarget,
              projectName: detail.projectName,
              featureTitle: detail.featureTitle,
              technicalSummary: detail.technicalSummary,
              isPrivate: detail.isPrivate,
            })
          : prompt.replace(/^@[\w-]+/, `@${effectiveTarget}`);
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
      setDispatchInput(prompt);
      const folderLabel = effectiveWorkDir.trim()
        ? effectiveWorkDir.trim().split(/[\\/]+/).filter(Boolean).pop() ?? effectiveWorkDir.trim()
        : "";
      setDispatchStatus(
        folderLabel
          ? `✓ เตรียมใบส่งมอบงานข้ามทีมแล้ว (โฟลเดอร์เป้าหมาย: 📁 ${folderLabel} — เปลี่ยนช่อง 📁 ด้านบนได้หากต้องการค้นโปรเจกต์อื่น)`
          : "✓ เตรียมใบส่งมอบงานข้ามทีมแล้ว (โฟลเดอร์: 📌 ค่าเริ่มต้นของบอท — เลือกช่อง 📁 ด้านบนหากต้องการระบุโปรเจกต์)"
      );
      inputRef.current?.focus();
    },
    [preferredMarketingBot, dispatchTarget, workspaces, workingDir]
  );

  // Cross-team handoff prefill from anywhere in the HUD (e.g. ChangesUndoPanel)
  useEffect(() => {
    const onPrefill = (ev: Event) => {
      const detail = (ev as CustomEvent<PrefillDetail>).detail;
      applyPrefill(detail ?? {});
    };
    window.addEventListener("agent-hud:prefill-dispatch", onPrefill);
    return () => window.removeEventListener("agent-hud:prefill-dispatch", onPrefill);
  }, [applyPrefill]);

  // Phase F Review Focus #5: consume the prefill prop passed from page.tsx when
  // this component remounts after a view-mode switch (zero lost handoff events).
  useEffect(() => {
    if (!prefill) return;
    applyPrefill(prefill);
    onConsumePrefill?.();
  }, [prefill, applyPrefill, onConsumePrefill]);

  const sendDispatch = async () => {
    const text = dispatchInput.trim();
    if (!text) return;
    let target = dispatchTarget;
    let prompt = text;
    const match = text.match(/^@([\w-]+)\s*([\s\S]*)$/);
    if (match) {
      target = match[1];
      prompt = match[2] || text;
    }
    setDispatchStatus(null);
    try {
      const res = await fetch("/api/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target,
          prompt,
          working_dir: workingDir.trim() || undefined,
        }),
      });
      const resJson = (await res.json().catch(() => ({}))) as {
        execution_mode?: string;
        error?: string;
      };
      if (!res.ok) {
        const errCode = resJson.error ?? "";
        const friendly =
          errCode === "hybrid_project_blocks_cloud_full_agent"
            ? `⛔ โปรเจกต์นี้เป็นโหมด 📐 Hybrid — บล็อกโมเดล Cloud แบบ Full-Agent (กรุณาสลับ @${target} เป็นโมเดล Local หรือใช้ค่าย 💬 Direct API เพื่อปรึกษาแผนข้อความ)`
            : errCode === "strict_local_project_requires_local_model"
              ? `⛔ โปรเจกต์นี้ล็อก 🔒 Local-Only 100% — กรุณาสลับโมเดลของ @${target} เป็น Local ก่อนสั่งงาน`
              : errCode === "private_keyword_requires_local_model"
                ? `⛔ คำสั่งอ้างอิงสคริปต์ข้อมูลความลับ — อนุญาตเฉพาะโมเดล Local เท่านั้น`
                : errCode === "local_only_requires_local_model"
                  ? `⛔ @${target} ล็อก 🔒 LOCAL-ONLY — ใช้ได้เฉพาะโมเดล Local เท่านั้น`
                  : `Dispatch to @${target} failed (${res.status}${errCode ? `: ${errCode}` : ""})`;
        setDispatchStatus(friendly);
        return;
      }
      setDispatchStatus(
        resJson.execution_mode === "direct_api"
          ? `Dispatched to @${target} (💬 Direct API — ตอบข้อความ/สรุปงาน)`
          : `Dispatched to @${target} (isolated session)`
      );
      setDispatchInput("");
    } catch {
      setDispatchStatus(`Dispatch to @${target} failed`);
    }
  };

  // Phase F + Round 10: clicking a @bot chip rewrites BOTH the leading @slug
  // AND Clause 4 ("4) โจทย์สำหรับทีมคุณ: ...") so reverse handoffs (e.g. Marketing -> @qa)
  // automatically receive the target department's exact Read-Only / Copy / Draft instructions.
  const onChipClick = (slug: string) => {
    setDispatchTarget(slug);
    setDispatchInput((prev) => rewriteHandoffTarget(prev, slug));
  };

  // Phase I: resolve active model, locality, and Direct API mode for BOTH Core Roles
  // (`builder`/`qa`/`critic`) and Custom Bots (`bot:<slug>`).
  const activeRoleKey =
    dispatchTarget === "builder" || dispatchTarget === "aiva"
      ? "aiva"
      : dispatchTarget === "qa" || dispatchTarget === "aiva_qa"
        ? "aiva_qa"
        : dispatchTarget === "critic" || dispatchTarget === "aiva_critic"
          ? "aiva_critic"
          : `bot:${dispatchTarget}`;
  const activeTargetModel =
    roleModels[activeRoleKey] ?? botModels[dispatchTarget] ?? DEFAULT_LOCAL_MODEL;
  const isTargetModelLocal = isLocalModelId(
    activeTargetModel,
    trustedLocalProviders,
    untrustedLocalOverrides
  );
  const { provider: activeTargetProvider } = extractProviderFromModel(activeTargetModel);
  const isTargetDirectApi =
    !opencodeInstalled ||
    directApiProviders.some((p) => p.toLowerCase() === activeTargetProvider);

  const selectedWorkspaceValue = useMemo(() => {
    const wd = workingDir.trim();
    if (!wd) return customPathMode ? "__custom__" : "";
    const match = workspaces.find((w) => w.path.toLowerCase() === wd.toLowerCase());
    return match ? match.path : "__custom__";
  }, [workingDir, workspaces, customPathMode]);

  const onWorkspaceSelect = (value: string) => {
    if (value === "__custom__") {
      setCustomPathMode(true);
      return;
    }
    setCustomPathMode(false);
    updateWorkingDir(value);
  };

  // Round 11: map task_id -> full non-private reply output (combining log_stream
  // fallback for terminal tasks with authoritative completion stdout for UI/Direct API tasks).
  const { fullReplyByTaskId, privateTaskIds } = useMemo(() => {
    const privIds = new Set<string>();
    const streamChunks = new Map<string, string[]>();
    const directOut = new Map<string, string>();
    for (const item of telemetry) {
      if (item.raw_payload?.is_private === true && item.task_id) {
        privIds.add(item.task_id);
      }
    }
    for (const item of telemetry) {
      if (!item.task_id || privIds.has(item.task_id) || item.raw_payload?.is_private === true) {
        continue;
      }
      if (item.source_agent === "user") continue;
      const raw = item.raw_payload as Record<string, unknown>;
      const out = typeof raw.stdout === "string" ? cleanCollectorNoise(raw.stdout).trim() : "";
      if (!out) continue;
      if (item.event_type === "log_stream") {
        const arr = streamChunks.get(item.task_id) ?? [];
        arr.push(out);
        streamChunks.set(item.task_id, arr);
      } else {
        directOut.set(item.task_id, out);
      }
    }
    const merged = new Map<string, string>();
    for (const [tid, chunks] of streamChunks.entries()) {
      merged.set(tid, chunks.join("\n").slice(-3500).trim());
    }
    for (const [tid, out] of directOut.entries()) {
      merged.set(tid, out);
    }
    return { fullReplyByTaskId: merged, privateTaskIds: privIds };
  }, [telemetry]);

  const resolveFullReplyForItem = useCallback(
    (item: AgentTelemetry): string => {
      if (item.raw_payload.is_private === true || item.source_agent === "user") return "";
      if (item.task_id && privateTaskIds.has(item.task_id)) return "";
      const raw = item.raw_payload as Record<string, unknown>;
      const direct =
        typeof raw.stdout === "string" ? cleanCollectorNoise(raw.stdout).trim() : "";
      if (direct) return direct;
      if (item.task_id) return fullReplyByTaskId.get(item.task_id) ?? "";
      return "";
    },
    [fullReplyByTaskId, privateTaskIds]
  );

  // 1-Click Cross-Team Handoff: turn a telemetry row into a Product Handoff Brief.
  // Targets the currently selected dispatchTarget — falling back to the preferred
  // marketing bot only when the selection points back at the source executor.
  const prefillHandoffFromTelemetry = useCallback(
    (item: AgentTelemetry) => {
      const isPrivateTel =
        item.raw_payload.is_private === true ||
        Boolean(item.task_id && privateTaskIds.has(item.task_id));
      const raw = item.raw_payload as Record<string, unknown>;
      const botId =
        typeof raw.bot_id === "string" && raw.bot_id.trim()
          ? raw.bot_id.trim()
          : null;
      const executorSlug = EXECUTOR_BOT_SLUG[item.source_agent] ?? null;
      let target = dispatchTarget;
      if (!botId && executorSlug && dispatchTarget === executorSlug) {
        target = preferredMarketingBot;
      } else if (botId && dispatchTarget === botId) {
        target =
          botId === preferredMarketingBot && botChips.includes("content-copywriter")
            ? "content-copywriter"
            : preferredMarketingBot;
      }
      const sourceLabel = botId ? `@${botId}` : roleLabelOf(item.source_agent);
      const projectName = typeof raw.project_name === "string" ? raw.project_name : null;
      const fullReply = !isPrivateTel ? resolveFullReplyForItem(item) : "";
      const cleanedOut = fullReply ? extractCleanReplySummary(fullReply, 520) : "";
      const brief = buildCrossTeamHandoffBrief({
        sourceLabel,
        targetBotSlug: target,
        projectName,
        featureTitle: item.speech_summary || item.event_type,
        technicalSummary: cleanedOut || item.speech_summary,
        isPrivate: isPrivateTel,
      });
      // Auto-select the project folder when the telemetry project matches a
      // registered workspace (never for private or metadata-only workspaces).
      let effectiveWorkDir = workingDir;
      if (projectName && !isPrivateTel) {
        const matchedWs = workspaces.find(
          (w) => w.name.toLowerCase() === projectName.toLowerCase()
        );
        if (matchedWs && !matchedWs.metadataOnly) {
          setCustomPathMode(false);
          updateWorkingDir(matchedWs.path);
          effectiveWorkDir = matchedWs.path;
        }
      }
      setBotChips((prev) => (prev.includes(target) ? prev : [...prev, target]));
      setDispatchTarget(target);
      setDispatchInput(brief);
      const folderLabel = effectiveWorkDir.trim()
        ? effectiveWorkDir.trim().split(/[\\/]+/).filter(Boolean).pop() ?? effectiveWorkDir.trim()
        : "";
      setDispatchStatus(
        folderLabel
          ? `✓ เตรียมใบส่งมอบงานข้ามทีมแล้ว (โฟลเดอร์เป้าหมาย: 📁 ${folderLabel} — เปลี่ยนช่อง 📁 ด้านบนได้หากต้องการค้นโปรเจกต์อื่น)`
          : "✓ เตรียมใบส่งมอบงานข้ามทีมแล้ว (โฟลเดอร์: 📌 ค่าเริ่มต้นของบอท — เลือกช่อง 📁 ด้านบนหากต้องการระบุโปรเจกต์)"
      );
      inputRef.current?.focus();
    },
    [
      dispatchTarget,
      preferredMarketingBot,
      workspaces,
      botChips,
      privateTaskIds,
      resolveFullReplyForItem,
      workingDir,
    ]
  );

  const resolveModelForRow = useCallback(
    (item: AgentTelemetry, botId: string | null): string | null => {
      const raw = item.raw_payload as Record<string, unknown>;
      if (typeof raw.model === "string" && raw.model.trim()) {
        return raw.model.trim();
      }
      if (botId) {
        return roleModels[`bot:${botId}`] ?? botModels[botId] ?? null;
      }
      const agentForModel =
        item.source_agent === "user" ? item.target_agent : item.source_agent;
      if (
        agentForModel === "aiva" ||
        agentForModel === "aiva_qa" ||
        agentForModel === "aiva_critic"
      ) {
        return roleModels[agentForModel] ?? DEFAULT_LOCAL_MODEL;
      }
      return null;
    },
    [roleModels, botModels]
  );

  const rows = useMemo(() => {
    const reversed = [...telemetry].reverse();
    if (tab === "feed") {
      return reversed.filter(isTeamFeedEvent);
    }
    if (consoleRaw) {
      return reversed;
    }
    if (consoleAlertsOnly) {
      return reversed.filter(
        (r) =>
          r.event_type === "rule_alert" ||
          r.event_type === "approval_req" ||
          r.event_type === "error" ||
          Boolean(r.raw_payload.stderr)
      );
    }
    return reversed.filter((r) => {
      const summary = (r.speech_summary || "").trim();
      if (
        summary.startsWith("[agent-hud] Watching transcript:") ||
        summary === "update_steps" ||
        summary === "update_focus" ||
        summary === "manage_task" ||
        summary === "send_message"
      ) {
        return false;
      }
      return true;
    });
  }, [telemetry, tab, consoleAlertsOnly, consoleRaw]);

  return (
    <div className="flex h-full flex-col rounded-xl border border-slate-700/80 bg-[#0B101B] p-3 shadow-lg">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <h2 className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-slate-200 uppercase">
          <Terminal className="h-4 w-4 text-emerald-400" />
          Live Console
        </h2>

        {/* Phase F: 2 clear tabs — summary feed vs raw console */}
        <div className="inline-flex items-center rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
          {(
            [
              ["feed", "💬 สรุปงาน & ส่งต่อ"],
              ["console", ">_ ดู Log จริง"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded px-2 py-0.5 font-semibold transition-colors ${
                tab === key
                  ? "bg-cyan-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
          {tab === "console" && (
            <span className="ml-1 inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setConsoleAlertsOnly((v) => !v)}
                className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 font-semibold transition-colors ${
                  consoleAlertsOnly
                    ? "border-rose-500/60 bg-rose-950/70 text-rose-300"
                    : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                }`}
                title="แสดงเฉพาะ Alert / Approval / Error"
              >
                <AlertTriangle className="h-2.5 w-2.5" />
                เฉพาะแจ้งเตือน/Error
              </button>
              <button
                type="button"
                onClick={() => setConsoleRaw((v) => !v)}
                className={`rounded border px-1.5 py-0.5 font-mono font-semibold transition-colors ${
                  consoleRaw
                    ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-300"
                    : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                }`}
                title="แสดงทุกเหตุการณ์แบบดิบ (รวม log_stream)"
              >
                Raw
              </button>
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto pr-1 font-mono text-[11px]">
        {rows.length === 0 ? (
          <div className="flex h-full items-center justify-center text-slate-500">
            {tab === "feed"
              ? "ยังไม่มี Team Handoff / Dialogue ในคิว"
              : consoleAlertsOnly
                ? "ไม่มี Error หรือ Alert ในคิว"
                : "รอรับเหตุการณ์แบบ Real-Time..."}
          </div>
        ) : tab === "feed" ? (
          rows.slice(0, 60).map((item) => {
            const hasErr =
              Boolean(item.raw_payload.stderr) ||
              item.event_type === "error" ||
              item.event_type === "rule_alert";
            const isPrivateTel = item.raw_payload.is_private === true;
            const ts = formatLocalTime(item.created_at);
            const rowTag = processTagForTelemetry(item);
            const raw = item.raw_payload as Record<string, unknown>;
            const botId =
              typeof raw.bot_id === "string" && raw.bot_id.trim()
                ? raw.bot_id.trim()
                : null;
            const botTeam = botId
              ? (botTeams[botId] ?? resolveRosterTeamMeta({ slug: botId }).team)
              : null;
            const rowModel = resolveModelForRow(item, botId);

            // Sender & Receiver attribution: when a custom department bot (botId) replies,
            // it IS the sender (@botId => OPERATOR) — never mislabel it as AIVA BUILDER.
            const explicitTarget =
              typeof raw.target === "string" && raw.target.trim()
                ? raw.target.trim()
                : typeof raw.to === "string" && raw.to.trim()
                  ? raw.to.trim()
                  : null;
            const senderLabel =
              item.source_agent === "user"
                ? "OPERATOR"
                : botId
                  ? `@${botId}`
                  : roleLabelOf(item.source_agent);
            const senderPillCls =
              item.source_agent === "user"
                ? rolePillClass("user")
                : botId
                  ? botTeamPillClass(botTeam)
                  : rolePillClass(item.source_agent);
            const receiverLabel =
              item.source_agent === "user"
                ? botId
                  ? `@${botId}`
                  : explicitTarget ??
                    (item.target_agent ? roleLabelOf(item.target_agent) : rowTag)
                : explicitTarget ??
                  (item.target_agent === "user"
                    ? "OPERATOR"
                    : item.target_agent
                      ? roleLabelOf(item.target_agent)
                      : rowTag);
            const receiverPillCls =
              item.source_agent === "user"
                ? botId
                  ? botTeamPillClass(botTeam)
                  : rolePillClass(item.target_agent)
                : rolePillClass(item.target_agent);
            const rawSummary = item.speech_summary || "";
            const displaySummary =
              item.source_agent === "user" && botId && rawSummary
                ? rawSummary.replace(
                    /^handoff\s*->\s*aiva(?:_qa|_critic)?:/i,
                    `handoff -> @${botId}:`
                  )
                : rawSummary;

            return (
              <div
                key={item.id}
                className={`rounded-lg border px-2.5 py-1.5 ${feedBubbleClass(item.source_agent, hasErr, botTeam)}`}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span
                    className={`rounded px-1.5 py-0.5 font-bold uppercase ${senderPillCls}`}
                  >
                    {senderLabel}
                  </span>
                  <span className="text-slate-500">=&gt;</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-bold uppercase ${receiverPillCls}`}
                  >
                    {receiverLabel}
                  </span>
                  {rowModel && (
                    <span
                      className="rounded border border-violet-500/35 bg-violet-950/55 px-1.5 py-0.2 font-mono text-[9px] font-semibold text-violet-200"
                      title={`โมเดลที่ประมวลผลคำสั่งนี้: ${rowModel}`}
                    >
                      {rowModel}
                    </span>
                  )}
                  {isPrivateTel && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 text-[9px] font-bold uppercase text-amber-300"
                      title="Metadata-Only: this session stores whitelisted metadata only"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      METADATA-ONLY
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => prefillHandoffFromTelemetry(item)}
                    title="ส่งต่อสรุปงานนี้เป็น Product Handoff Brief ไปยังช่อง @bot ด้านล่าง"
                    className="inline-flex items-center gap-0.5 rounded border border-pink-500/40 bg-pink-950/50 px-1 py-0.2 text-[9px] font-bold text-pink-200 hover:bg-pink-900/50"
                  >
                    <CornerUpRight className="h-2.5 w-2.5" />
                    ส่งต่อ
                  </button>
                  <span className="ml-auto text-slate-500">{ts}</span>
                </div>
                <div className="mt-1 rounded-md bg-slate-950/70 px-2 py-1 text-slate-100">
                  <div>
                    {displaySummary || (
                      <span className="text-slate-500">({item.event_type})</span>
                    )}
                  </div>
                  {(() => {
                    const fullReplyText = !isPrivateTel ? resolveFullReplyForItem(item) : "";
                    const summaryText = (item.speech_summary || "").trim();
                    const hasExpandableReply =
                      !isPrivateTel &&
                      fullReplyText.length > 0 &&
                      fullReplyText !== summaryText &&
                      (fullReplyText.includes("\n") ||
                        fullReplyText.length > summaryText.length + 12);
                    if (!hasExpandableReply) return null;
                    const rowKey = String(item.id);
                    const isOpen = Boolean(expandedReplies[rowKey]);
                    const lineCount = fullReplyText.split(/\r?\n/).filter((l) => l.trim()).length;
                    return (
                      <div className="mt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedReplies((prev) => ({
                              ...prev,
                              [rowKey]: !prev[rowKey],
                            }))
                          }
                          className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-950/50 px-2 py-0.5 text-[9px] font-bold text-cyan-200 transition-colors hover:bg-cyan-900/60"
                        >
                          {isOpen ? (
                            <>
                              <ChevronUp className="h-2.5 w-2.5" />
                              ย่อคำตอบ
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-2.5 w-2.5" />
                              กางอ่านคำตอบเต็ม{lineCount > 1 ? ` (${lineCount} บรรทัด)` : ""}
                            </>
                          )}
                        </button>
                        {isOpen && (
                          <pre className="mt-1.5 max-h-72 overflow-y-auto whitespace-pre-wrap rounded border border-cyan-500/25 bg-slate-950/95 p-2.5 font-sans text-[11px] leading-relaxed text-slate-100">
                            {fullReplyText}
                          </pre>
                        )}
                      </div>
                    );
                  })()}
                  {isPrivateTel &&
                    raw.ephemeral_available === true &&
                    item.task_id && (
                      <div className="mt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            const tid = String(item.task_id);
                            if (ephemeralShown[tid]) {
                              setEphemeralShown((prev) => {
                                const next = { ...prev };
                                delete next[tid];
                                return next;
                              });
                              return;
                            }
                            try {
                              const r = await fetch(
                                `/api/dispatch/ephemeral?task_id=${encodeURIComponent(tid)}`,
                                { cache: "no-store" }
                              );
                              if (!r.ok) return;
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
                              // ignore
                            }
                          }}
                          className="rounded border border-violet-500/50 bg-violet-950/60 px-2 py-0.5 text-[9px] font-bold text-violet-200 hover:bg-violet-900/60"
                        >
                          {ephemeralShown[String(item.task_id)]
                            ? "🙈 ซ่อนคำตอบชั่วคราว"
                            : "👁️ ดูคำตอบชั่วคราว (RAM Only — ไม่ลง SQLite)"}
                        </button>
                        {ephemeralShown[String(item.task_id)] && (
                          <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-violet-500/30 bg-slate-950/90 p-2 font-sans text-[10px] text-slate-100">
                            {ephemeralShown[String(item.task_id)]}
                          </pre>
                        )}
                      </div>
                    )}
                </div>
              </div>
            );
          })
        ) : (
          rows.slice(0, 60).map((item) => {
            const hasErr =
              Boolean(item.raw_payload.stderr) ||
              item.event_type === "error" ||
              item.event_type === "rule_alert";
            // Metadata-Only privacy: private rows never render stdout/stderr, only whitelisted metadata
            const isPrivateTel = item.raw_payload.is_private === true;
            const ts = formatLocalTime(item.created_at);
            const rowTag = processTagForTelemetry(item);
            const raw = item.raw_payload as Record<string, unknown>;
            const botId =
              typeof raw.bot_id === "string" && raw.bot_id.trim()
                ? raw.bot_id.trim()
                : null;
            const botTeam = botId
              ? (botTeams[botId] ?? resolveRosterTeamMeta({ slug: botId }).team)
              : null;
            const rowModel = resolveModelForRow(item, botId);
            const cleanedOut =
              !isPrivateTel && item.raw_payload.stdout
                ? consoleRaw
                  ? item.raw_payload.stdout
                  : cleanCollectorNoise(item.raw_payload.stdout)
                : "";

            const accentBorder = hasErr
              ? "border-l-rose-500 bg-rose-950/20"
              : botId && item.source_agent !== "user"
                ? botTeam === "marketing"
                  ? "border-l-pink-400 bg-slate-900/60"
                  : botTeam === "office"
                    ? "border-l-emerald-400 bg-slate-900/60"
                    : "border-l-cyan-400 bg-slate-900/60"
                : item.source_agent === "aiva_chief"
                  ? "border-l-cyan-300 bg-slate-900/60"
                  : item.source_agent === "antigravity"
                    ? "border-l-cyan-400 bg-slate-900/60"
                    : item.source_agent === "aiva_qa"
                      ? "border-l-emerald-400 bg-slate-900/60"
                      : item.source_agent === "aiva_critic"
                        ? "border-l-violet-400 bg-slate-900/60"
                        : item.source_agent === "aiva"
                          ? "border-l-amber-400 bg-slate-900/60"
                          : "border-l-emerald-400 bg-slate-900/60";

            return (
              <div
                key={item.id}
                className={`rounded-r-md border border-slate-800/80 border-l-2 px-2.5 py-1.5 ${accentBorder}`}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                  <span className="text-slate-500">{ts}</span>
                  <span
                    className={`font-bold uppercase ${
                      botId && item.source_agent !== "user"
                        ? botTeamTextClass(botTeam ?? undefined)
                        : roleTextClass(item.source_agent)
                    }`}
                  >
                    {botId && item.source_agent !== "user"
                      ? `@${botId}`
                      : roleLabelOf(item.source_agent)}
                  </span>
                  {rowModel && (
                    <span className="rounded border border-violet-500/35 bg-violet-950/55 px-1.5 py-0.2 font-mono text-[9px] font-semibold text-violet-200">
                      {rowModel}
                    </span>
                  )}
                  <span className="rounded bg-slate-800/90 px-1 py-0.2 text-[9px] uppercase text-slate-300">
                    {item.event_type}
                  </span>
                  <span
                    className={`rounded border px-1 py-0.2 text-[9px] font-bold uppercase ${processTagClass(rowTag)}`}
                  >
                    {rowTag}
                  </span>
                  {isPrivateTel && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 text-[9px] font-bold uppercase text-amber-300"
                      title="Metadata-Only: this OpenCode Desktop session stores whitelisted metadata only"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      METADATA-ONLY
                    </span>
                  )}
                  {item.raw_payload.exit_code === 0 && (
                    <button
                      type="button"
                      onClick={() => prefillHandoffFromTelemetry(item)}
                      title="ส่งต่อสรุปงานนี้เป็น Product Handoff Brief ไปยังช่อง @bot ด้านล่าง"
                      className="inline-flex items-center gap-0.5 rounded border border-pink-500/40 bg-pink-950/50 px-1 py-0.2 text-[9px] font-bold text-pink-200 hover:bg-pink-900/50"
                    >
                      <CornerUpRight className="h-2.5 w-2.5" />
                      ส่งต่อ
                    </button>
                  )}
                  {item.raw_payload.exit_code !== undefined && (
                    <span
                      className={`ml-auto font-bold ${
                        item.raw_payload.exit_code === 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    >
                      EXIT {item.raw_payload.exit_code}
                    </span>
                  )}
                </div>

                {item.speech_summary && (
                  <div className="mt-0.5 text-slate-100">
                    {item.speech_summary}
                  </div>
                )}
                {cleanedOut && (
                  <pre className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded bg-slate-950/80 p-1.5 text-[10px] text-emerald-300">
                    {cleanedOut}
                  </pre>
                )}
                {!isPrivateTel && item.raw_payload.stderr && (
                  <pre className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded bg-rose-950/50 p-1.5 text-[10px] text-rose-300">
                    {item.raw_payload.stderr}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* @bot Quick Dispatch Bar — pinned, visible on all tabs */}
      <div className="mt-2 shrink-0 border-t border-slate-800 pt-2">
        <div className="mb-1.5 flex flex-wrap items-center gap-1">
          <span className="text-[9px] font-bold uppercase text-slate-500">
            @bot quick dispatch:
          </span>
          {botChips.map((slug) => (
            <button
              key={slug}
              type="button"
              onClick={() => onChipClick(slug)}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                dispatchTarget === slug
                  ? "border-cyan-400 bg-cyan-600 text-white"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
              }`}
            >
              @{slug}
            </button>
          ))}
        </div>
        {(() => {
          const matchedWs = workspaces.find(
            (w) => w.path.toLowerCase() === workingDir.trim().toLowerCase()
          );
          const isHybridCloudConsult =
            !isTargetModelLocal &&
            isTargetDirectApi &&
            matchedWs?.policy === "hybrid_cloud_plan";
          return (
            <>
              {isTargetDirectApi && (
                <div className="mb-1.5 rounded border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 text-[9px] font-semibold text-amber-200">
                  @{dispatchTarget} ({activeTargetModel}) • {DIRECT_API_CAPABILITY_BADGE}
                </div>
              )}
              {isHybridCloudConsult && (
                <div className="mb-1.5 rounded border border-amber-500/50 bg-amber-950/55 px-2 py-1 text-[9px] font-semibold text-amber-200">
                  📐 ปรึกษาแผน Cloud (Direct API) บนโปรเจกต์ Hybrid ({matchedWs.name}): บอทเปิดไฟล์ในเครื่องไม่ได้ แต่ข้อความที่คุณพิมพ์ส่งในช่องนี้จะถูกส่งไปประมวลผลบน Cloud — ห้ามวางเนื้อหาอีเมลหรือข้อมูลลับจริง
                </div>
              )}
            </>
          );
        })()}
        <div className="flex items-center gap-1.5">
          <input
            ref={inputRef}
            name="quick-dispatch-prompt"
            aria-label="สั่งงานด่วนถึงบอท"
            value={dispatchInput}
            onChange={(e) => setDispatchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void sendDispatch();
            }}
            placeholder={`@secretary or @${dispatchTarget} command...`}
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void sendDispatch()}
            className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500"
          >
            <Send className="h-3 w-3" />
            Send
          </button>
        </div>
        {/* Task 2.2: Workspace Picker dropdown + validated custom path input */}
        <div className="mt-1 flex items-center gap-1.5">
          <FolderOpen className="h-3 w-3 shrink-0 text-slate-500" />
          <select
            aria-label="เลือกโฟลเดอร์โปรเจกต์ (Workspace)"
            value={selectedWorkspaceValue}
            onChange={(e) => onWorkspaceSelect(e.target.value)}
            className="min-w-0 max-w-[55%] shrink-0 rounded-md border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 focus:border-cyan-500 focus:outline-none"
          >
            <option value="">📌 ใช้ไดเรกทอรีประจำตัวของบอท (ค่าเริ่มต้น)</option>
            {workspaces.map((w) => {
              const pol = w.policy ?? (w.isPrivate ? "hybrid_cloud_plan" : "standard");
              const disabledForStrict = pol === "strict_local" && !isTargetModelLocal;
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
              const icon =
                pol === "strict_local"
                  ? "🔒"
                  : pol === "hybrid_cloud_plan"
                    ? "📐"
                    : "📁";
              const tag =
                pol === "strict_local"
                  ? " [Local 100%]"
                  : pol === "hybrid_cloud_plan"
                    ? " [Hybrid]"
                    : "";
              const reason = disabledForStrict
                ? "โปรเจกต์ล็อก 🔒 Local-Only 100% — กรุณาสลับโมเดลเป็น Local ก่อน"
                : disabledForHybrid
                  ? "โปรเจกต์ 📐 Hybrid — บล็อก Cloud Full-Agent (ใช้ได้เฉพาะโมเดล Local หรือปรึกษาแผนผ่าน 💬 Direct API)"
                  : undefined;
              return (
                <option
                  key={w.path}
                  value={w.path}
                  disabled={disabled}
                  title={reason}
                >
                  {icon} {w.name}
                  {tag} ({w.path})
                </option>
              );
            })}
            <option value="__custom__">✏️ พิมพ์ Path โปรเจกต์เอง...</option>
          </select>
          {selectedWorkspaceValue === "__custom__" && (
            <>
              <input
                name="quick-dispatch-workdir"
                aria-label="Working Dir (ไม่บังคับ)"
                value={workingDir}
                onChange={(e) => updateWorkingDir(e.target.value)}
                placeholder="✏️ พิมพ์ Path โปรเจกต์แบบเต็ม เช่น D:\workspace\my-project"
                className="min-w-0 flex-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-0.5 font-mono text-[10px] text-slate-300 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setCustomPathMode(false);
                  updateWorkingDir("");
                }}
                title="ล้าง Working Dir"
                className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-slate-400 hover:border-rose-500/60 hover:text-rose-300"
              >
                ×
              </button>
            </>
          )}
        </div>
        {dispatchStatus && (
          <div className="mt-1 truncate text-[10px] text-emerald-400">{dispatchStatus}</div>
        )}
      </div>
    </div>
  );
}