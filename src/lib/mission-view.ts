/**
 * Client- & Server-Safe Mission Protocol Parser, Markdown Compiler, and
 * Multi-Source Session Roll-Up (zero node:* imports).
 */
import type {
  AgentHeartbeat,
  AgentMission,
  AgentName,
  AgentTask,
  AgentTelemetry,
  MissionLifecycleStatus,
  MissionNextHandoff,
  MissionSaveAdvice,
  MissionSourceChannel,
  MissionTrailStep,
  SaveAdviceDestination,
  WikiRecalledNoteMeta,
} from "./types";

export const SAVE_ADVICE_PROMPT_HINT =
  "[กติกาแนะนำการเก็บความรู้ท้ายคำตอบ (ใส่เฉพาะเมื่องานนี้ได้ข้อสรุป/สูตร/โครงสร้าง/วิธีทำที่มีประโยชน์ต่อโปรเจกต์; หากเป็นคำทักทายหรือเช็กสถานะทั่วไปไม่ต้องใส่): " +
  "ถ้าเป็น 'วิธีทำ/ขั้นตอน/โค้ดแม่แบบที่ใช้ซ้ำหลายงาน' ให้ต่อท้ายบรรทัดสุดท้ายด้วย [[SAVE_ADVICE: skill | <slug-ภาษาอังกฤษ> | <ชื่อ Skill> | <เหตุผลสั้นๆ>]] • " +
  "ถ้าเป็น 'ข้อมูลของโปรเจกต์นี้/ตัวเลขที่เคาะแล้ว/โครงสร้างไฟล์/การตัดสินใจทางธุรกิจ' ให้ต่อท้ายด้วย [[SAVE_ADVICE: wiki | <fact|decision|pricing|spec|competitor|playbook> | <หัวข้อที่ควรจำ> | <เหตุผลสั้นๆ>]]]";

export interface ParsedConsultDirective {
  target: string;
  question: string;
}

const CONSULT_RE =
  /\[\[\s*CONSULT\s*:\s*@?([a-zA-Z0-9][a-zA-Z0-9_-]{0,48})\s*\|\s*([\s\S]+?)\s*\]\]/i;
const NEXT_STEP_GLOBAL_RE =
  /\[\[\s*NEXT_STEP\s*:\s*@?([a-zA-Z0-9][a-zA-Z0-9_-]{0,48})\s*\|\s*([\s\S]+?)\s*\]\]/gi;
const SAVE_ADVICE_GLOBAL_RE =
  /\[\[\s*SAVE_ADVICE\s*:\s*([\s\S]+?)\s*\]\]/gi;

const VALID_ADVICE_WIKI_TYPES = new Set([
  "fact",
  "decision",
  "pricing",
  "spec",
  "competitor",
  "playbook",
]);

function inferAdviceWikiType(hintText: string): string {
  const s = hintText.toLowerCase();
  if (/ราคา|ต้นทุน|แพ็กเกจ|แพ็คเกจ|ส่วนลด|กำไร|bom|haas|capex|tco|gm|pricing/.test(s)) {
    return "pricing";
  }
  if (/มติ|ตัดสินใจ|อนุมัติ|เลือกแผน|ตกลง|decision/.test(s)) return "decision";
  if (/คู่แข่ง|เปรียบเทียบตลาด|competitor|benchmark/.test(s)) return "competitor";
  if (/โครงสร้าง|สถาปัตยกรรม|สเปก|schema|api|architecture|spec/.test(s)) return "spec";
  if (/ขั้นตอน|คู่มือ|แนวทาง|กฎ|playbook/.test(s)) return "playbook";
  return "fact";
}

function slugifySkillSuggestion(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned.length >= 3 ? cleaned : "reusable-workflow-skill";
}

/**
 * Extracts a structured `[[SAVE_ADVICE: wiki|skill|note | ...]]` recommendation
 * emitted at the end of a bot's reply.
 */
export function parseSaveAdviceDirective(
  text?: string | null
): MissionSaveAdvice | null {
  if (!text || typeof text !== "string") return null;
  let lastInner: string | null = null;
  let m: RegExpExecArray | null;
  SAVE_ADVICE_GLOBAL_RE.lastIndex = 0;
  while ((m = SAVE_ADVICE_GLOBAL_RE.exec(text)) !== null) {
    if (m[1]?.trim()) lastInner = m[1].trim();
  }
  if (!lastInner) return null;

  const parts = lastInner
    .split("|")
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  const rawDest = parts[0].toLowerCase().replace(/[\s_-]+/g, "");
  let destination: SaveAdviceDestination;
  if (
    rawDest === "skill" ||
    rawDest === "skills" ||
    rawDest.includes("สกิล")
  ) {
    destination = "skill";
  } else if (
    rawDest === "note" ||
    rawDest === "savednote" ||
    rawDest === "bookmark"
  ) {
    destination = "note";
  } else if (
    rawDest === "wiki" ||
    rawDest === "secondbrain" ||
    rawDest.includes("สมอง") ||
    rawDest.includes("ความรู้")
  ) {
    destination = "wiki";
  } else {
    return null;
  }

  if (destination === "wiki") {
    if (parts.length >= 4) {
      const sub = parts[1].toLowerCase();
      const title = parts[2];
      const reason = parts.slice(3).join(" · ");
      if (!title) return null;
      const wikiType = VALID_ADVICE_WIKI_TYPES.has(sub)
        ? sub
        : inferAdviceWikiType(`${parts[1]} ${title} ${reason}`);
      return {
        destination: "wiki",
        wiki_type: wikiType,
        title,
        reason: reason || "ข้อมูลสำคัญของโปรเจกต์เพื่อให้บอทจำและทำต่อได้ทันที",
      };
    }
    if (parts.length === 3) {
      const secondLow = parts[1].toLowerCase();
      if (VALID_ADVICE_WIKI_TYPES.has(secondLow)) {
        return {
          destination: "wiki",
          wiki_type: secondLow,
          title: parts[2],
          reason: "ข้อมูลสำคัญของโปรเจกต์เพื่อให้บอทจำและทำต่อได้ทันที",
        };
      }
      return {
        destination: "wiki",
        wiki_type: inferAdviceWikiType(`${parts[1]} ${parts[2]}`),
        title: parts[1],
        reason: parts[2],
      };
    }
    return {
      destination: "wiki",
      wiki_type: inferAdviceWikiType(parts[1]),
      title: parts[1],
      reason: "ข้อมูลสำคัญของโปรเจกต์เพื่อให้บอทจำและทำต่อได้ทันที",
    };
  }

  if (destination === "skill") {
    if (parts.length >= 4) {
      return {
        destination: "skill",
        skill_slug: slugifySkillSuggestion(parts[1]),
        title: parts[2],
        reason: parts.slice(3).join(" · "),
      };
    }
    if (parts.length === 3) {
      const looksLikeSlug = /^[a-z0-9][a-z0-9_-]{2,48}$/i.test(parts[1]);
      return {
        destination: "skill",
        skill_slug: slugifySkillSuggestion(parts[1]),
        title: looksLikeSlug ? parts[2] : parts[1],
        reason: looksLikeSlug
          ? "เป็นวิธีทำทีละขั้นหรือแม่แบบที่ใช้ซ้ำข้ามหลายงานได้"
          : parts[2],
      };
    }
    return {
      destination: "skill",
      skill_slug: slugifySkillSuggestion(parts[1]),
      title: parts[1],
      reason: "เป็นวิธีทำทีละขั้นหรือแม่แบบที่ใช้ซ้ำข้ามหลายงานได้",
    };
  }

  // destination === "note"
  const noteTitle = parts.length >= 4 ? parts[2] : parts[1];
  const noteReason =
    parts.length >= 4
      ? parts.slice(3).join(" · ")
      : parts[2] || "เก็บเป็นบทความไว้อ่านทบทวนบนมือถือ";
  return {
    destination: "note",
    title: noteTitle,
    reason: noteReason,
  };
}

/** Formats a 1-line human-readable Thai callout for RAM-only ephemeral views. */
export function formatSaveAdviceMarkdownCallout(
  advice?: MissionSaveAdvice | null
): string {
  if (!advice) return "";
  if (advice.destination === "skill") {
    const slugTag = advice.skill_slug ? ` (\`${advice.skill_slug}\`)` : "";
    return `> 💡 **บอทแนะนำให้บันทึกเป็น Skill ใช้ซ้ำ${slugTag}:** **${advice.title}** — ${advice.reason}`;
  }
  if (advice.destination === "note") {
    return `> 💡 **บอทแนะนำให้เก็บเป็น Note ไว้อ่านเอง:** **${advice.title}** — ${advice.reason}`;
  }
  const typeTag = advice.wiki_type ? ` (หมวด \`${advice.wiki_type}\`)` : "";
  return `> 💡 **บอทแนะนำให้บันทึกลงสมองที่ 2 Wiki${typeTag}:** **${advice.title}** — ${advice.reason}`;
}

/** Extracts the first `[[CONSULT: @<target> | <question>]]` block emitted by a Lead Bot. */
export function parseConsultDirective(text?: string | null): ParsedConsultDirective | null {
  if (!text || typeof text !== "string") return null;
  const m = text.match(CONSULT_RE);
  if (!m) return null;
  const target = m[1].trim().toLowerCase();
  const question = m[2].replace(/\s+/g, " ").trim();
  if (!target || !question) return null;
  return { target, question };
}

/** Extracts up to 3 `[[NEXT_STEP: @<target> | <reason>]]` recommendations from a final reply. */
export function parseNextStepDirectives(text?: string | null): MissionNextHandoff[] {
  if (!text || typeof text !== "string") return [];
  const out: MissionNextHandoff[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  NEXT_STEP_GLOBAL_RE.lastIndex = 0;
  while ((m = NEXT_STEP_GLOBAL_RE.exec(text)) !== null) {
    const target = m[1].trim().toLowerCase();
    const reason = m[2].replace(/\s+/g, " ").trim();
    if (!target || !reason || seen.has(target)) continue;
    seen.add(target);
    out.push({ target, reason });
    if (out.length >= 3) break;
  }
  return out;
}

/** Removes raw `[[CONSULT:...]]`, `[[NEXT_STEP:...]]`, and `[[SAVE_ADVICE:...]]` protocol tags from display prose. */
export function stripMissionDirectives(text?: string | null): string {
  if (!text || typeof text !== "string") return "";
  return text
    .replace(/\[\[\s*CONSULT\s*:[\s\S]*?\]\]/gi, "")
    .replace(/\[\[\s*NEXT_STEP\s*:[\s\S]*?\]\]/gi, "")
    .replace(/\[\[\s*SAVE_ADVICE\s*:[\s\S]*?\]\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Deterministically compiles the downloadable `.md` report combining the Lead Bot's
 * deliverable, the system-recorded Consultation & Execution Trail, and Recommended Next Steps.
 * Strictly returns `""` when `isPrivate === true` (Metadata-Only).
 */
export function compileMissionMarkdownReport(input: {
  title: string;
  userPrompt: string;
  leadDisplay: string;
  leadModel: string;
  projectName?: string | null;
  workingDir?: string | null;
  startedAt: string;
  finishedAt?: string | null;
  durationMs?: number | null;
  finalBody: string;
  steps: MissionTrailStep[];
  nextHandoffs: MissionNextHandoff[];
  saveAdvice?: MissionSaveAdvice | null;
  isPrivate?: boolean;
}): string {
  if (input.isPrivate) return "";

  const cleanBody =
    stripMissionDirectives(input.finalBody) || "(ไม่มีเนื้อหารายงานเพิ่มเติม)";
  const durSec =
    typeof input.durationMs === "number" && input.durationMs >= 0
      ? `${Math.max(1, Math.round(input.durationMs / 1000))} วินาที`
      : "-";
  const projLine = input.projectName
    ? input.workingDir
      ? `${input.projectName} (\`${input.workingDir}\`)`
      : input.projectName
    : input.workingDir
      ? `\`${input.workingDir}\``
      : "ค่าเริ่มต้นของบอท";

  const recalledFromSteps: WikiRecalledNoteMeta[] = [];
  const seenRecallIds = new Set<string>();
  for (const s of input.steps) {
    for (const rn of s.recalled_notes ?? []) {
      if (rn && rn.id && !seenRecallIds.has(rn.id)) {
        seenRecallIds.add(rn.id);
        recalledFromSteps.push(rn);
      }
    }
  }

  const lines: string[] = [
    `# ${input.title.trim() || "รายงานผลภารกิจ"}`,
    "",
    `- **ผู้รับผิดชอบหลัก:** ${input.leadDisplay} (\`${input.leadModel || "default"}\`)`,
    `- **โปรเจกต์:** ${projLine}`,
    `- **เวลาที่ใช้:** ${durSec}`,
    `- **คำสั่งตั้งต้น:** ${input.userPrompt.replace(/\s+/g, " ").trim()}`,
    ...(recalledFromSteps.length > 0
      ? [
          `- **อ้างอิงสมองที่ 2 (Knowledge Wiki):** ${recalledFromSteps
            .map(
              (r) =>
                `${r.title} (\`${r.id}\`${r.privacy_tier === "local_only" ? " · 🔒 Local-Only" : " · 🌐 Cloud-Safe"})`
            )
            .join(", ")}`,
        ]
      : []),
    "",
    "---",
    "",
    cleanBody,
    "",
    "---",
    "",
    "## บันทึกการทำงานและการประสานงานข้ามทีม (Execution & Consultation Trail)",
    "",
  ];

  if (input.steps.length === 0) {
    lines.push(`1. **${input.leadDisplay}** ดำเนินการและสรุปผลลัพธ์โดยตรง`);
  } else {
    for (const s of input.steps) {
      const modelNote = s.model ? ` (\`${s.model}\`)` : "";
      lines.push(`### ขั้นตอนที่ ${s.step} — ${s.actor}${modelNote}`);
      lines.push(`- **การดำเนินการ:** ${s.summary}`);
      if (s.question) {
        lines.push(`- **คำถามที่ส่งถาม:** ${s.question}`);
      }
      if (s.answer) {
        lines.push(`- **ข้อมูลที่ได้รับกลับมา:**\n\n${indentBlockquote(s.answer)}`);
      }
      lines.push("");
    }
  }

  if (input.nextHandoffs.length > 0) {
    lines.push("## ข้อเสนอแนะขั้นตอนถัดไป (Recommended Next Steps)", "");
    for (const nh of input.nextHandoffs) {
      lines.push(`- **@${nh.target}:** ${nh.reason}`);
    }
    lines.push("");
  }

  const resolvedAdvice =
    input.saveAdvice ??
    [...input.steps].reverse().find((s) => s.save_advice)?.save_advice ??
    parseSaveAdviceDirective(input.finalBody);
  if (resolvedAdvice) {
    lines.push("## คำแนะนำการบันทึกความรู้ (Knowledge Capture Recommendation)", "");
    if (resolvedAdvice.destination === "skill") {
      lines.push(
        `- **แนะนำสกัดเป็น Skill ใช้ซ้ำ${resolvedAdvice.skill_slug ? ` (\`${resolvedAdvice.skill_slug}\`)` : ""}:** ${resolvedAdvice.title} — ${resolvedAdvice.reason}`
      );
    } else if (resolvedAdvice.destination === "note") {
      lines.push(
        `- **แนะนำเก็บเป็น Note อ่านทบทวน:** ${resolvedAdvice.title} — ${resolvedAdvice.reason}`
      );
    } else {
      lines.push(
        `- **แนะนำบันทึกลงสมองที่ 2 (Wiki${resolvedAdvice.wiki_type ? ` · หมวด \`${resolvedAdvice.wiki_type}\`` : ""}):** ${resolvedAdvice.title} — ${resolvedAdvice.reason}`
      );
    }
    lines.push("");
  }

  return lines.join("\n").trim() + "\n";
}

function indentBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((ln) => `> ${ln}`)
    .join("\n");
}

export interface UnifiedMissionCardItem {
  id: string;
  sourceChannel: MissionSourceChannel;
  sourceLabel: string;
  title: string;
  userPrompt: string;
  leadDisplay: string;
  leadBotId: string | null;
  leadExecutor: AgentName;
  leadModel: string;
  projectName: string | null;
  workingDir: string;
  status: MissionLifecycleStatus;
  currentStep: number;
  totalSteps: number;
  stepLabel: string;
  steps: MissionTrailStep[];
  reportMd: string;
  cleanBody: string;
  nextHandoffs: MissionNextHandoff[];
  isPrivate: boolean;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  rootTaskId: string | null;
  subTaskCount: number;
  ephemeralAvailable?: boolean;
  recalledNotes?: WikiRecalledNoteMeta[];
  recalledCount?: number;
  localTainted?: boolean;
  saveAdvice?: MissionSaveAdvice | null;
}

const BOOKKEEPING_TITLES = new Set([
  "update_steps",
  "update_focus",
  "manage_task",
  "send_message",
]);

function extractBodyFromCompiledMd(md: string): string {
  if (!md) return "";
  const parts = md.split(/\r?\n---\r?\n/);
  if (parts.length >= 3) {
    return parts.slice(1, parts.length - 1).join("\n\n---\n\n").trim();
  }
  return md.trim();
}

function inferTaskProject(task: AgentTask): string | null {
  const bracket = task.title.match(/^\s*\[([^\]]+)\]/);
  if (bracket) {
    const tag = bracket[1].trim();
    if (tag.toLowerCase() !== "opencode") return tag;
  }
  const wd = task.command_payload?.match(/-WorkingDirectory\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  const raw = wd ? (wd[1] || wd[2] || wd[3] || "").trim() : "";
  if (raw) {
    return raw.split(/[\\/]+/).filter(Boolean).pop() ?? null;
  }
  return null;
}

/**
 * Combines structured `agent_missions` (from Orbit UI) with clean rolled-up
 * session cards for `Antigravity` and `OpenCode Desktop` (plus any legacy UI
 * tasks that predate `agent_missions`) so micro-tool calls never drown out user missions.
 */
export function deriveUnifiedMissionItems(input: {
  missions?: AgentMission[];
  tasks: AgentTask[];
  telemetry: AgentTelemetry[];
  heartbeats?: Record<AgentName, AgentHeartbeat>;
  roleConfigs?: Record<string, string>;
}): UnifiedMissionCardItem[] {
  const missions = input.missions ?? [];
  const coveredTaskIds = new Set<string>();
  const out: UnifiedMissionCardItem[] = [];

  // Map task_id -> latest reply / ephemeral flag for legacy task fallback
  const replyByTask = new Map<string, string>();
  const ephemeralTasks = new Set<string>();
  const modelByTask = new Map<string, string>();
  for (const tel of input.telemetry) {
    if (!tel.task_id) continue;
    const raw = tel.raw_payload as Record<string, unknown>;
    if (raw?.ephemeral_available === true) ephemeralTasks.add(tel.task_id);
    if (typeof raw?.model === "string" && raw.model.trim()) {
      modelByTask.set(tel.task_id, raw.model.trim());
    }
    if (tel.raw_payload?.is_private === true || tel.source_agent === "user") continue;
    if (typeof raw?.stdout === "string" && raw.stdout.trim()) {
      replyByTask.set(tel.task_id, raw.stdout.trim());
    } else if (tel.event_type === "dialogue" && tel.speech_summary?.trim() && !replyByTask.has(tel.task_id)) {
      replyByTask.set(tel.task_id, tel.speech_summary.trim());
    }
  }

  // 1. Authoritative Orbit UI missions from `agent_missions`
  for (const m of missions) {
    if (m.root_task_id) coveredTaskIds.add(m.root_task_id);
    for (const t of input.tasks) {
      if (t.parent_task_id && m.root_task_id && t.parent_task_id === m.root_task_id) {
        coveredTaskIds.add(t.id);
      }
    }
    const leadDisplay = m.lead_bot_id
      ? `@${m.lead_bot_id}`
      : m.lead_target.startsWith("@")
        ? m.lead_target
        : `@${m.lead_target}`;
    const recalledNotes: WikiRecalledNoteMeta[] = [];
    const seenRecalled = new Set<string>();
    let recalledCount = 0;
    let localTainted = false;
    let saveAdvice: MissionSaveAdvice | null = null;
    for (const s of m.steps) {
      if (s.local_tainted === true) localTainted = true;
      if (s.save_advice && !m.is_private) saveAdvice = s.save_advice;
      if (typeof s.recalled_count === "number" && s.recalled_count > recalledCount) {
        recalledCount = s.recalled_count;
      }
      for (const rn of s.recalled_notes ?? []) {
        if (!rn || !rn.id) continue;
        if (rn.privacy_tier === "local_only") localTainted = true;
        if (!seenRecalled.has(rn.id)) {
          seenRecalled.add(rn.id);
          recalledNotes.push(rn);
        }
      }
    }
    if (!saveAdvice && !m.is_private && m.report_md) {
      saveAdvice = parseSaveAdviceDirective(m.report_md);
    }
    if (recalledNotes.length > recalledCount) {
      recalledCount = recalledNotes.length;
    }

    out.push({
      id: m.id,
      sourceChannel: m.source_channel,
      sourceLabel:
        m.source_channel === "antigravity"
          ? "Antigravity"
          : m.source_channel === "opencode"
            ? "OpenCode"
            : "สั่งจากหน้าเว็บ",
      title: m.title,
      userPrompt: m.user_prompt || m.title,
      leadDisplay,
      leadBotId: m.lead_bot_id,
      leadExecutor: m.lead_executor,
      leadModel: m.lead_model,
      projectName: m.project_name,
      workingDir: m.working_dir,
      status: m.status,
      currentStep: m.current_step,
      totalSteps: m.total_steps,
      stepLabel: m.step_label,
      steps: m.steps,
      reportMd: m.report_md,
      cleanBody: extractBodyFromCompiledMd(m.report_md),
      nextHandoffs: m.next_handoffs,
      isPrivate: m.is_private,
      startedAt: m.started_at,
      finishedAt: m.finished_at,
      durationMs: m.duration_ms,
      rootTaskId: m.root_task_id,
      subTaskCount: Math.max(1, m.steps.length),
      ephemeralAvailable: Boolean(m.root_task_id && ephemeralTasks.has(m.root_task_id)),
      ...(recalledNotes.length > 0 ? { recalledNotes } : {}),
      ...(recalledCount > 0 ? { recalledCount } : {}),
      ...(localTainted ? { localTainted: true } : {}),
      ...(saveAdvice ? { saveAdvice } : {}),
    });
  }

  // 2. Roll up Antigravity IDE tasks into 1 clean session card, OpenCode Desktop
  //    `oc-*` tasks into 1 card per project/bot, and keep uncovered legacy UI tasks visible.
  const agTasks: AgentTask[] = [];
  const ocGroups = new Map<string, AgentTask[]>();
  const legacyUiTasks: AgentTask[] = [];

  for (const t of input.tasks) {
    if (coveredTaskIds.has(t.id)) continue;
    if (
      BOOKKEEPING_TITLES.has(t.title.trim().toLowerCase()) &&
      t.status !== "awaiting_approval"
    ) {
      continue;
    }
    // Skip internal mission sub-consult tasks tagged by mission-runner
    if (t.parent_task_id && coveredTaskIds.has(t.parent_task_id)) continue;
    if (/^\[ปรึกษาข้อมูลภายในภารกิจ/.test(t.title)) continue;

    if (t.executor === "antigravity") {
      agTasks.push(t);
    } else if (t.executor === "aiva_chief" || t.id.startsWith("oc-")) {
      // Suppress shadow `oc-*` OpenCode CLI poller rows spawned by an active or
      // matching `orbit_ui` mission so a single Web UI dispatch never appears twice.
      if (t.id.startsWith("oc-") && t.bot_id) {
        const tStartMs = Date.parse(t.started_at);
        const shadowedByUiMission = missions.some((m) => {
          if (m.source_channel !== "orbit_ui" || m.lead_bot_id !== t.bot_id) {
            return false;
          }
          if (m.status === "running" || m.status === "awaiting_approval") {
            return true;
          }
          const mStartMs = Date.parse(m.started_at);
          const mEndMs = m.finished_at ? Date.parse(m.finished_at) : mStartMs + 600_000;
          if (Number.isNaN(tStartMs) || Number.isNaN(mStartMs)) return false;
          return tStartMs >= mStartMs - 30_000 && tStartMs <= mEndMs + 60_000;
        });
        if (shadowedByUiMission) continue;
      }
      const proj = inferTaskProject(t) ?? "workspace";
      const key = `${t.bot_id ?? t.executor}:${proj.toLowerCase()}`;
      const list = ocGroups.get(key) ?? [];
      list.push(t);
      ocGroups.set(key, list);
    } else {
      legacyUiTasks.push(t);
    }
  }

  if (agTasks.length > 0) {
    const newest = agTasks[0];
    const active = agTasks.find(
      (t) => t.status === "running" || t.status === "awaiting_approval"
    );
    const agHb = input.heartbeats?.antigravity;
    const focus = agHb?.metrics?.mission_focus?.trim() || "";
    const agSteps = agHb?.metrics?.mission_steps ?? [];
    const status: MissionLifecycleStatus =
      agTasks.some((t) => t.status === "awaiting_approval")
        ? "awaiting_approval"
        : active || agHb?.status === "working"
          ? "running"
          : newest.status === "failed"
            ? "failed"
            : "completed";
    const trail: MissionTrailStep[] =
      agSteps.length > 0
        ? agSteps.map((s, idx) => ({
            step: idx + 1,
            kind: "ide_rollup",
            actor: "Antigravity IDE",
            status:
              s.status === "done" || s.status === "skipped"
                ? "done"
                : s.status === "failed"
                  ? "failed"
                  : "running",
            summary: s.title,
          }))
        : agTasks.slice(0, 8).reverse().map((t, idx) => ({
            step: idx + 1,
            kind: "ide_rollup",
            actor: "Antigravity IDE",
            status:
              t.status === "completed"
                ? "done"
                : t.status === "failed" || t.status === "killed"
                  ? "failed"
                  : "running",
            summary: t.title,
          }));

    const doneSteps = trail.filter((s) => s.status === "done").length;
    const headline = focus || (active ? active.title : newest.title);
    const stepCaption =
      status === "awaiting_approval"
        ? "รอกดอนุญาตคำสั่งในหน้าต่าง Antigravity IDE"
        : status === "running"
          ? `กำลังทำ: ${headline} (${agTasks.length} คำสั่งย่อยถูกยุบรวม)`
          : `ดำเนินการเสร็จแล้ว (ยุบรวม ${agTasks.length} คำสั่งย่อยของ IDE)`;

    const agBody = [
      `เซสชันการทำงานจากหน้าต่าง **Antigravity IDE** (ยุบรวมคำสั่งย่อย ${agTasks.length} รายการไว้ในการ์ดเดียวเพื่อไม่ให้ปะปนกับงานที่คุณสั่งบนหน้าเว็บ)`,
      "",
      ...trail.map(
        (s) =>
          `- ${s.status === "done" ? "[เสร็จ]" : s.status === "failed" ? "[ติดปัญหา]" : "[กำลังทำ]"} ${s.summary}`
      ),
    ].join("\n");

    out.push({
      id: "rollup-antigravity-session",
      sourceChannel: "antigravity",
      sourceLabel: "Antigravity",
      title: headline,
      userPrompt: headline,
      leadDisplay: "Antigravity",
      leadBotId: null,
      leadExecutor: "antigravity",
      leadModel: "IDE Orchestrator",
      projectName: inferTaskProject(newest),
      workingDir: "",
      status,
      currentStep: Math.max(1, doneSteps),
      totalSteps: Math.max(1, trail.length),
      stepLabel: stepCaption,
      steps: trail,
      reportMd: `# สรุปเซสชัน Antigravity IDE\n\n${agBody}\n`,
      cleanBody: agBody,
      nextHandoffs: [],
      isPrivate: false,
      startedAt: (active ?? newest).started_at,
      finishedAt: active ? null : newest.finished_at,
      durationMs: newest.duration_ms,
      rootTaskId: (active ?? newest).id,
      subTaskCount: agTasks.length,
    });
  }

  for (const [key, group] of ocGroups.entries()) {
    const newest = group[0];
    const active = group.find(
      (t) => t.status === "running" || t.status === "awaiting_approval"
    );
    const proj = inferTaskProject(newest);
    const isPriv =
      /\[office-ops\]|metadata-only/i.test(newest.title) ||
      (newest.executor === "aiva_chief" && !newest.command_payload && proj === "office-ops");
    const status: MissionLifecycleStatus = active
      ? "running"
      : newest.status === "failed"
        ? "failed"
        : "completed";
    const actor = newest.bot_id ? `@${newest.bot_id}` : "AIVA Chief";
    const trail: MissionTrailStep[] = group
      .slice(0, 8)
      .reverse()
      .map((t, idx) => ({
        step: idx + 1,
        kind: "ide_rollup",
        actor,
        status:
          t.status === "completed"
            ? "done"
            : t.status === "failed"
              ? "failed"
              : "running",
        summary: t.title,
      }));
    const ocBody = isPriv
      ? "เซสชันนี้ทำงานในโหมด Metadata-Only จึงไม่บันทึกเนื้อหาคำสั่งและผลลัพธ์ลงฐานข้อมูล"
      : [
          `เซสชันจาก **OpenCode Desktop** (${actor}${proj ? ` · โปรเจกต์ ${proj}` : ""}) — ยุบรวมกิจกรรมย่อย ${group.length} รายการไว้ในการ์ดเดียว`,
          "",
          ...trail.map(
            (s) => `- ${s.status === "done" ? "[เสร็จ]" : "[กำลังทำ]"} ${s.summary}`
          ),
        ].join("\n");

    out.push({
      id: `rollup-opencode-${key}`,
      sourceChannel: "opencode",
      sourceLabel: "OpenCode",
      title: (active ?? newest).title,
      userPrompt: (active ?? newest).title,
      leadDisplay: actor,
      leadBotId: newest.bot_id ?? null,
      leadExecutor: newest.executor,
      leadModel:
        (newest.bot_id
          ? input.roleConfigs?.[`bot:${newest.bot_id}`]
          : input.roleConfigs?.[newest.executor]) ?? "OpenCode Local",
      projectName: isPriv ? null : proj,
      workingDir: "",
      status,
      currentStep: trail.length,
      totalSteps: trail.length,
      stepLabel:
        status === "running"
          ? `กำลังทำงานบน OpenCode (${group.length} กิจกรรมย่อย)`
          : `เสร็จแล้ว (${group.length} กิจกรรมย่อย)`,
      steps: trail,
      reportMd: isPriv ? "" : `# สรุปเซสชัน OpenCode (${actor})\n\n${ocBody}\n`,
      cleanBody: ocBody,
      nextHandoffs: [],
      isPrivate: isPriv,
      startedAt: (active ?? newest).started_at,
      finishedAt: active ? null : newest.finished_at,
      durationMs: newest.duration_ms,
      rootTaskId: (active ?? newest).id,
      subTaskCount: group.length,
    });
  }

  // 3. Uncovered legacy UI/CLI tasks (predating `agent_missions`)
  for (const t of legacyUiTasks.slice(0, 15)) {
    const isPriv = /\[office-ops\]|\[redacted|metadata-only/i.test(
      `${t.title} ${t.command_payload}`
    );
    const reply = !isPriv ? (replyByTask.get(t.id) ?? "") : "";
    const actor = t.bot_id
      ? `@${t.bot_id}`
      : t.executor === "aiva_qa"
        ? "@qa"
        : t.executor === "aiva_critic"
          ? "@critic"
          : "@builder";
    const model =
      modelByTask.get(t.id) ??
      (t.bot_id
        ? input.roleConfigs?.[`bot:${t.bot_id}`]
        : input.roleConfigs?.[t.executor]) ??
      "";
    const status: MissionLifecycleStatus =
      t.status === "awaiting_approval"
        ? "awaiting_approval"
        : t.status === "running" || t.status === "pending"
          ? "running"
          : t.status === "killed"
            ? "killed"
            : t.status === "failed" || t.status === "rejected"
              ? "failed"
              : "completed";
    const proj = isPriv ? null : inferTaskProject(t);
    const step: MissionTrailStep = {
      step: 1,
      kind: "synthesize",
      actor,
      model,
      status: status === "completed" ? "done" : status === "running" ? "running" : "failed",
      summary:
        status === "completed"
          ? "ดำเนินการเสร็จสมบูรณ์"
          : status === "running"
            ? "กำลังประมวลผลคำสั่ง..."
            : `สถานะ: ${t.status}`,
    };
    const md = isPriv
      ? ""
      : compileMissionMarkdownReport({
          title: t.title,
          userPrompt: t.command_payload || t.title,
          leadDisplay: actor,
          leadModel: model,
          projectName: proj,
          startedAt: t.started_at,
          finishedAt: t.finished_at,
          durationMs: t.duration_ms,
          finalBody: reply || (status === "running" ? "กำลังประมวลผล..." : t.title),
          steps: [step],
          nextHandoffs: [],
          isPrivate: isPriv,
        });

    out.push({
      id: `task-${t.id}`,
      sourceChannel: "orbit_ui",
      sourceLabel: "สั่งจากหน้าเว็บ",
      title: t.title,
      userPrompt: isPriv ? "" : t.command_payload || t.title,
      leadDisplay: actor,
      leadBotId: t.bot_id ?? null,
      leadExecutor: t.executor,
      leadModel: model,
      projectName: proj,
      workingDir: "",
      status,
      currentStep: 1,
      totalSteps: 1,
      stepLabel: step.summary,
      steps: [step],
      reportMd: md,
      cleanBody: isPriv ? "" : reply || t.title,
      nextHandoffs: [],
      isPrivate: isPriv,
      startedAt: t.started_at,
      finishedAt: t.finished_at,
      durationMs: t.duration_ms,
      rootTaskId: t.id,
      subTaskCount: 1,
      ephemeralAvailable: ephemeralTasks.has(t.id),
    });
  }

  return out.sort((a, b) => {
    const aActive = a.status === "running" || a.status === "awaiting_approval" ? 1 : 0;
    const bActive = b.status === "running" || b.status === "awaiting_approval" ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0);
  });
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const FATAL_CLI_ERROR_LINE_RE =
  /^Error:\s*(?:ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|EAI_AGAIN|Unable to connect|Connection refused|socket hang up|fetch failed|ProviderModelNotFound|ModelNotFound|ServiceUnavailableError)/i;
const CLI_WRAPPER_OR_RETRY_LINE_RE =
  /^(?:!\s*retrying\s*\(attempt\s*\d+\):|={5,}|Delegating Task to AIVA|\[AGENT HUD|\[MEMORY\]|>\s+\S+\s+·)/i;

/**
 * Detects when an OpenCode / wrapper stdout+stderr capture actually terminated
 * with an unrecovered transport or provider connection failure (e.g. 11 retries
 * ending in `Error: ETIMEDOUT: Unable to connect...`) even if the wrapper exited 0.
 * Never triggers on normal Markdown prose unless the final non-noise line itself
 * is a raw `Error: <transport>` failure.
 */
export function hasFatalCliTransportError(rawOutput: string): boolean {
  const clean = (rawOutput ?? "").replace(ANSI_ESCAPE_RE, "").trim();
  if (!clean) return false;
  const nonEmpty = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !CLI_WRAPPER_OR_RETRY_LINE_RE.test(l));
  if (nonEmpty.length === 0) return false;
  const lastLine = nonEmpty[nonEmpty.length - 1];
  if (FATAL_CLI_ERROR_LINE_RE.test(lastLine)) return true;
  return nonEmpty.every((l) => FATAL_CLI_ERROR_LINE_RE.test(l));
}
