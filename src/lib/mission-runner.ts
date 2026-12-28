import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb } from "./db";
import {
  prepareDispatchAttachmentsAndLinks,
  type DirectApiImagePart,
  type DispatchAttachmentRef,
  type ResolvedAttachmentBundle,
} from "./attachments";
import { extractGoogleSheetLinks } from "./google-sheets-url";
import {
  mergeBotSkillsWithExclusive,
  parseBotMarkdown,
  resolveBotsRoot,
} from "./bots";
import {
  DEFAULT_LOCAL_MODEL,
  isLocalModelId,
} from "./models-catalog";
import {
  detectOpenCodeCliInstalled,
  getProviderTrustSummary,
} from "./providers-registry";
import { resolveProjectPolicy } from "./projects-registry";
import {
  resolveDirectApiProvider,
  runDirectApiPromptTurn,
  storeEphemeralReply,
} from "./direct-api-runner";
import {
  SAVE_ADVICE_PROMPT_HINT,
  compileMissionMarkdownReport,
  formatSaveAdviceMarkdownCallout,
  hasFatalCliTransportError,
  parseConsultDirective,
  parseNextStepDirectives,
  parseSaveAdviceDirective,
  stripMissionDirectives,
} from "./mission-view";
import { recallWikiNotes } from "./wiki-recall";
import type { AgentName, MissionTrailStep } from "./types";

const MAX_CONSULT_HOPS = 3;
const INVOKE_SCRIPT = path.join(os.homedir(), ".gemini", "bin", "invoke-aiva.ps1");
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

export interface MissionTurnInput {
  taskId: string;
  targetSlug: string;
  botId: string | null;
  botName: string;
  botLocalOnly: boolean;
  botMemoryPolicy: string;
  botSkills: string[];
  botPersona: string;
  executor: AgentName;
  roleArg: "Builder" | "QA" | "Critic" | "Chief" | null;
  model: string;
  prompt: string;
  workDir: string;
  isPrivate: boolean;
  freshSession?: boolean;
  storeEphemeralOnComplete?: boolean;
  openCodeFilePaths?: string[];
  directApiImages?: DirectApiImagePart[];
}

export interface MissionTurnOutput {
  ok: boolean;
  replyText: string;
  exitCode: number | null;
  errorSummary?: string;
}

type TurnExecutorFn = (input: MissionTurnInput) => Promise<MissionTurnOutput>;

let customTurnExecutorForTest: TurnExecutorFn | null = null;
const abortedMissionIds = new Set<string>();
const taskToMissionMap = new Map<string, string>();
const activeMissionChildren = new Map<string, ChildProcess>();
const inflightMissionPromises = new Map<string, Promise<void>>();

/** Test hook for deterministic multi-hop consultation tests without spawning processes. */
export function setMissionTurnExecutorForTest(fn: TurnExecutorFn | null): void {
  customTurnExecutorForTest = fn;
}

export async function waitForMission(missionId: string): Promise<void> {
  const p = inflightMissionPromises.get(missionId);
  if (p) await p;
}

/** Terminates a spawned process AND its entire child tree (e.g. powershell.exe -> opencode-cli.exe). */
function killProcessTree(pid: number | undefined | null, child?: ChildProcess): void {
  if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
    if (process.platform === "win32") {
      try {
        const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.unref();
      } catch {
        // fall through to child.kill()
      }
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    }
  }
  if (child) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

/** Cancels a running multi-hop mission when the user kills the root or active child task. */
export function abortMissionByTaskOrMissionId(id: string): boolean {
  let missionId = abortedMissionIds.has(id)
    ? id
    : (taskToMissionMap.get(id) ?? id);

  let botIdToClear: string | null = null;
  let rootTaskIdToClear: string | null = null;
  const pidsToKill = new Set<number>();

  try {
    const db = getDb();
    const taskRow = db
      .prepare(`SELECT id, pid, bot_id, parent_task_id FROM agent_tasks WHERE id = ?`)
      .get(id) as
      | { id?: string; pid?: number | null; bot_id?: string | null; parent_task_id?: string | null }
      | undefined;
    if (taskRow) {
      if (typeof taskRow.pid === "number" && taskRow.pid > 0) {
        pidsToKill.add(taskRow.pid);
      }
      if (typeof taskRow.bot_id === "string" && taskRow.bot_id.trim()) {
        botIdToClear = taskRow.bot_id.trim();
      }
      rootTaskIdToClear = String(taskRow.parent_task_id || taskRow.id || id);
    }

    const missionRow = db
      .prepare(
        `SELECT id, root_task_id, lead_bot_id FROM agent_missions WHERE id = ? OR root_task_id = ? LIMIT 1`
      )
      .get(missionId, id) as
      | { id?: string; root_task_id?: string | null; lead_bot_id?: string | null }
      | undefined;
    if (missionRow?.id) {
      missionId = String(missionRow.id);
      if (missionRow.root_task_id) rootTaskIdToClear = String(missionRow.root_task_id);
      if (!botIdToClear && missionRow.lead_bot_id) {
        botIdToClear = String(missionRow.lead_bot_id).trim();
      }
    }

    const now = new Date().toISOString();

    // Mark mission killed immediately so UI reflects cancellation without waiting for child exit
    db.prepare(
      `UPDATE agent_missions
       SET status = 'killed', finished_at = COALESCE(finished_at, ?)
       WHERE id = ? AND status IN ('running', 'awaiting_approval')`
    ).run(now, missionId);

    // Collect PIDs of any active child tasks & mark them killed
    if (rootTaskIdToClear) {
      const childRows = db
        .prepare(
          `SELECT id, pid FROM agent_tasks
           WHERE (id = ? OR parent_task_id = ?) AND status IN ('running', 'awaiting_approval')`
        )
        .all(rootTaskIdToClear, rootTaskIdToClear) as Array<{
        id?: string;
        pid?: number | null;
      }>;
      for (const r of childRows) {
        if (typeof r.pid === "number" && r.pid > 0) pidsToKill.add(r.pid);
      }
      db.prepare(
        `UPDATE agent_tasks
         SET status = 'killed', finished_at = COALESCE(finished_at, ?)
         WHERE (id = ? OR parent_task_id = ?) AND status IN ('running', 'awaiting_approval')`
      ).run(now, rootTaskIdToClear, rootTaskIdToClear);
    }

    // Clear any OpenCode poller shadow row (`oc-%`) for this bot so 3D Stage & Active Worker clear immediately
    if (botIdToClear) {
      db.prepare(
        `UPDATE agent_tasks
         SET status = 'killed', finished_at = COALESCE(finished_at, ?)
         WHERE id LIKE 'oc-%' AND bot_id = ? AND status IN ('running', 'awaiting_approval')`
      ).run(now, botIdToClear);
    }
  } catch {
    // non-fatal DB lookup
  }

  abortedMissionIds.add(missionId);
  const child = activeMissionChildren.get(missionId);
  if (child) {
    if (child.pid) pidsToKill.delete(child.pid);
    killProcessTree(child.pid, child);
    activeMissionChildren.delete(missionId);
  }
  for (const pid of pidsToKill) {
    killProcessTree(pid);
  }
  return true;
}

const TOOL_MARKER_RE = /^(?:→|✱|⚙|\$|←)\s/;
const WRAPPER_LINE_RE =
  /^(?:={5,}|Delegating Task to AIVA|\[AGENT HUD|\[MEMORY\]|>\s+\S+\s+·)/i;
const SINGLE_LINE_TOOL_NOISE_RE =
  /^(?:Columns auto-sized\.?|Row height updated\.?|Cells? updated\.?|Format applied\.?)$/i;

/**
 * Strips invoke-aiva wrapper banners, ANSI codes, intermediate OpenCode tool calls
 * (`$ ...`, `→ ...`, `← ...`, `⚙ ...`, `✱ ...`), and raw JSON tool stdout blocks
 * so the Mission Board displays only the bot's clean final answer while preserving
 * Markdown blank lines and fenced code blocks.
 */
export function cleanCliStdout(raw: string): string {
  const normalized = raw.replace(ANSI_RE, "").replace(/\r\n/g, "\n");
  const allLines = normalized
    .split("\n")
    .map((ln) => ln.trimEnd())
    .filter((ln) => !WRAPPER_LINE_RE.test(ln.trim()));

  // 1) If OpenCode tool markers exist, slice after the LAST tool marker whenever
  //    meaningful non-tool text follows it.
  let lastToolIdx = -1;
  let inFence = false;
  for (let i = 0; i < allLines.length; i++) {
    const t = allLines[i].trim();
    if (t.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && TOOL_MARKER_RE.test(t)) {
      lastToolIdx = i;
    }
  }

  let candidate = lastToolIdx >= 0 ? allLines.slice(lastToolIdx + 1) : [...allLines];

  // 2) Strip any bare JSON tool-output blocks (`{...}` / `[...]`) or truncated JSON
  //    tails that appear BEFORE the final assistant prose (never touch fenced ```json).
  const stripLeadingToolArtifacts = (lines: string[]): string[] => {
    let idx = 0;
    while (idx < lines.length) {
      const t = lines[idx].trim();
      if (!t || SINGLE_LINE_TOOL_NOISE_RE.test(t)) {
        idx += 1;
        continue;
      }
      // Single-line JSON object/array (e.g. `{"key":"...","subject":"..."}`)
      if (
        (t.startsWith("{") && t.endsWith("}")) ||
        (t.startsWith("[") && t.endsWith("]"))
      ) {
        idx += 1;
        continue;
      }
      // Multi-line JSON block starting at `{` or `[`
      if (t === "{" || t === "[") {
        const openCh = t;
        const closeCh = t === "{" ? "}" : "]";
        let depth = 0;
        let endIdx = -1;
        for (let j = idx; j < lines.length; j++) {
          const lt = lines[j].trim();
          if (lt.startsWith("```")) break;
          for (const ch of lt) {
            if (ch === openCh) depth += 1;
            else if (ch === closeCh) depth -= 1;
          }
          if (depth <= 0) {
            endIdx = j;
            break;
          }
        }
        if (endIdx >= idx) {
          idx = endIdx + 1;
          continue;
        }
      }
      break;
    }
    return lines.slice(idx);
  };

  candidate = stripLeadingToolArtifacts(candidate);

  // 3) Even if `$ ...` was sliced off by buffer truncation, there may still be a
  //    raw multi-line JSON tool response (`{\n"status": "OK", ... \n}`) followed by
  //    the final summary. Find the last bare top-level `}` outside fences and check
  //    if it closed a raw JSON tool dump preceding real prose.
  const scanAfterLastRawJsonDump = (lines: string[]): string[] => {
    let fence = false;
    let lastJsonEnd = -1;
    let i = 0;
    while (i < lines.length) {
      const t = lines[i].trim();
      if (t.startsWith("```")) {
        fence = !fence;
        i += 1;
        continue;
      }
      if (!fence && (t === "{" || t === "[")) {
        // Peek ahead: raw tool JSON has `"key":` on the next non-empty line
        const nextLine = (lines[i + 1] ?? "").trim();
        if (/^"[^"]+"\s*:/.test(nextLine) || nextLine === "{") {
          const openCh = t;
          const closeCh = t === "{" ? "}" : "]";
          let depth = 0;
          let j = i;
          for (; j < lines.length; j++) {
            const lt = lines[j].trim();
            if (lt.startsWith("```")) break;
            for (const ch of lt) {
              if (ch === openCh) depth += 1;
              else if (ch === closeCh) depth -= 1;
            }
            if (depth <= 0) {
              lastJsonEnd = j;
              break;
            }
          }
          i = lastJsonEnd >= i ? lastJsonEnd + 1 : i + 1;
          continue;
        }
      }
      i += 1;
    }
    if (lastJsonEnd >= 0) {
      const tail = lines.slice(lastJsonEnd + 1);
      const tailText = tail.join("\n").trim();
      if (tailText.length >= 20) {
        return stripLeadingToolArtifacts(tail);
      }
    }
    return lines;
  };

  candidate = scanAfterLastRawJsonDump(candidate);

  // Fallback: if slicing after the last tool marker yielded empty (e.g. bot stopped
  // right after a tool call), fall back to all non-tool-marker lines.
  const hasMeaningfulText = candidate.some((ln) => ln.trim().length > 0);
  const finalLines = hasMeaningfulText
    ? candidate
    : allLines.filter((ln) => !TOOL_MARKER_RE.test(ln.trim()));

  // Collapse 3+ consecutive blank lines into a single blank line while preserving
  // Markdown paragraph separation.
  const out: string[] = [];
  let blankRun = 0;
  for (const ln of finalLines) {
    if (ln.trim() === "") {
      blankRun += 1;
      if (blankRun <= 1 && out.length > 0) out.push("");
    } else {
      blankRun = 0;
      out.push(ln);
    }
  }
  return out.join("\n").trim();
}

async function defaultExecuteTurn(input: MissionTurnInput): Promise<MissionTurnOutput> {
  if (customTurnExecutorForTest) {
    return customTurnExecutorForTest(input);
  }

  const opencodeInstalled = detectOpenCodeCliInstalled();
  const directProvider = resolveDirectApiProvider(input.model, opencodeInstalled);
  if (directProvider) {
    try {
      const text = await runDirectApiPromptTurn({
        taskId: input.taskId,
        botId: input.botId,
        botName: input.botName,
        botMemoryPolicy: input.botMemoryPolicy,
        botSkills: input.botSkills,
        botPersona: input.botPersona,
        executor: input.executor,
        model: input.model,
        provider: directProvider,
        prompt: input.prompt,
        workDir: input.workDir,
        isPrivate: input.isPrivate,
        storeEphemeralOnComplete: input.storeEphemeralOnComplete,
        images: input.directApiImages,
      });
      return { ok: true, replyText: text, exitCode: 0 };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        replyText: "",
        exitCode: 1,
        errorSummary: `เรียกใช้ Direct API ไม่สำเร็จ (${msg.slice(0, 180)})`,
      };
    }
  }

  const hudUrl =
    process.env.AGENT_HUD_URL ||
    `http://127.0.0.1:${process.env.HUD_PORT || process.env.PORT || "3000"}`;
  const args = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    INVOKE_SCRIPT,
    "-CallerSource",
    "LocalHud",
    "-WorkingDirectory",
    input.workDir,
    "-Model",
    input.model,
    "-HudUrl",
    hudUrl,
    "-HudTaskId",
    input.taskId,
    "-SkipHudGuardrail",
  ];
  if (input.freshSession) args.push("-FreshSession");
  if (input.botId) args.push("-Bot", input.botId);
  else if (input.roleArg) args.push("-Role", input.roleArg);
  if (input.openCodeFilePaths && input.openCodeFilePaths.length > 0) {
    args.push("-AttachmentList", input.openCodeFilePaths.join("|"));
  }
  args.push("-TaskPromptStdin");

  const missionId = taskToMissionMap.get(input.taskId);

  return new Promise<MissionTurnOutput>((resolve) => {
    const child = spawn("powershell.exe", args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    if (missionId) activeMissionChildren.set(missionId, child);
    if (child.pid) {
      try {
        getDb()
          .prepare("UPDATE agent_tasks SET pid = ? WHERE id = ?")
          .run(child.pid, input.taskId);
      } catch {
        // non-fatal
      }
    }

    let rawOut = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      rawOut = (rawOut + chunk.toString("utf-8")).slice(-48000);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      rawOut = (rawOut + chunk.toString("utf-8")).slice(-48000);
    });

    let settled = false;
    let exitDrainTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      if (exitDrainTimer) {
        clearTimeout(exitDrainTimer);
        exitDrainTimer = null;
      }
      if (missionId) activeMissionChildren.delete(missionId);
      const cleaned = cleanCliStdout(rawOut);
      const fatalTransportErr = hasFatalCliTransportError(rawOut);
      const effectiveCode = code === 0 && fatalTransportErr ? 1 : code;
      if (effectiveCode === 0) {
        resolve({ ok: true, replyText: cleaned, exitCode: 0 });
      } else {
        resolve({
          ok: false,
          replyText: cleaned,
          exitCode: effectiveCode,
          errorSummary: fatalTransportErr
            ? "🔌 ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ของโมเดลได้ (ETIMEDOUT / Offline) — กรุณาตรวจสอบ VPN/LAN หรือสลับโมเดล"
            : `บอททำงานไม่สำเร็จ (exit ${effectiveCode ?? "error"})`,
        });
      }
    };

    try {
      child.stdin?.write(Buffer.from(input.prompt, "utf-8"));
      child.stdin?.end();
    } catch {
      // handled on close/error
    }

    child.on("exit", (code) => {
      if (!settled && !exitDrainTimer) {
        exitDrainTimer = setTimeout(() => {
          exitDrainTimer = null;
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(code);
        }, 350);
      }
    });
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(null));
  });
}

interface ConsultantSpec {
  slug: string;
  displayName: string;
  description: string;
  botId: string | null;
  executor: AgentName;
  roleArg: "QA" | "Critic" | null;
  model: string;
  localOnly: boolean;
  memoryPolicy: string;
  skills: string[];
  persona: string;
}

/**
 * Discovers Read-Only specialists that the Lead Bot is allowed to consult on `workDir`,
 * enforcing `[PROJECT-POLICY GUARD]` and `[LOCAL-ONLY GUARD]` so a Cloud Lead Bot
 * can NEVER pull output from a `local_only` specialist or a `strict_local`/`metadata_only` project.
 */
function resolveAllowedConsultants(params: {
  leadSlug: string;
  leadModelIsLocal: boolean;
  leadRequiresLocalOnly: boolean;
  isPrivate: boolean;
  workDir: string;
}): Map<string, ConsultantSpec> {
  const db = getDb();
  const trust = getProviderTrustSummary();
  const projPol = resolveProjectPolicy(params.workDir, "");

  // Security Gate: if the project is strict_local, hybrid_cloud_plan, or metadata_only,
  // a Cloud Lead Bot is forbidden from pulling local file-inspection answers to the Cloud.
  if (
    !params.leadModelIsLocal &&
    (projPol.metadataOnly || projPol.policy !== "standard")
  ) {
    return new Map();
  }

  const mustStayLocal =
    params.leadRequiresLocalOnly ||
    params.isPrivate ||
    projPol.metadataOnly ||
    projPol.policy !== "standard";

  const roleRow = (key: string) =>
    db
      .prepare(`SELECT model, local_only FROM agent_role_configs WHERE role_key = ?`)
      .get(key) as { model?: string; local_only?: number } | undefined;

  const out = new Map<string, ConsultantSpec>();

  const qaCfg = roleRow("aiva_qa");
  const qaLocalOnly = Number(qaCfg?.local_only ?? 0) === 1;
  const qaModel = (qaCfg?.model || DEFAULT_LOCAL_MODEL).trim();
  const qaModelIsLocal = isLocalModelId(
    qaModel,
    trust.trustedLocalProviders,
    trust.untrustedOverrides
  );
  if (
    params.leadSlug !== "qa" &&
    params.leadSlug !== "aiva_qa" &&
    !(qaLocalOnly && !params.leadModelIsLocal) &&
    !(mustStayLocal && !qaModelIsLocal)
  ) {
    out.set("qa", {
      slug: "qa",
      displayName: "@qa",
      description:
        "ค้นหาข้อเท็จจริง สเปกสินค้า ฟีเจอร์ที่มีอยู่จริง เอกสาร README/AGENTS และโค้ดในโฟลเดอร์โปรเจกต์แบบ Read-Only",
      botId: null,
      executor: "aiva_qa",
      roleArg: "QA",
      model: qaModel,
      localOnly: qaLocalOnly,
      memoryPolicy: "zero_memory",
      skills: [],
      persona: "",
    });
  }

  const criticCfg = roleRow("aiva_critic");
  const criticLocalOnly = Number(criticCfg?.local_only ?? 0) === 1;
  const criticModel = (criticCfg?.model || DEFAULT_LOCAL_MODEL).trim();
  const criticModelIsLocal = isLocalModelId(
    criticModel,
    trust.trustedLocalProviders,
    trust.untrustedOverrides
  );
  if (
    params.leadSlug !== "critic" &&
    params.leadSlug !== "aiva_critic" &&
    !(criticLocalOnly && !params.leadModelIsLocal) &&
    !(mustStayLocal && !criticModelIsLocal)
  ) {
    out.set("critic", {
      slug: "critic",
      displayName: "@critic",
      description:
        "ช่วยวิจารณ์แผน ตรวจจุดอ่อน ความเสี่ยง หรือมุมมองที่สอง (Devil's Advocate) แบบ Read-Only",
      botId: null,
      executor: "aiva_critic",
      roleArg: "Critic",
      model: criticModel,
      localOnly: criticLocalOnly,
      memoryPolicy: "zero_memory",
      skills: [],
      persona: "",
    });
  }

  // Also include registered Read-Only / research custom bots (zero_memory or QA/Critic engine_role or researcher)
  try {
    const botsRoot = resolveBotsRoot().root;
    if (fs.existsSync(botsRoot)) {
      for (const ent of fs.readdirSync(botsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name === params.leadSlug) continue;
        const botPath = path.join(botsRoot, ent.name, "bot.md");
        if (!fs.existsSync(botPath)) continue;
        const rawMd = fs.readFileSync(botPath, "utf-8");
        const parsed = parseBotMarkdown(rawMd);
        const eng = String(parsed.front.engine_role ?? "").trim().toLowerCase();
        const memPol = String(parsed.front.memory_policy ?? "persistent").trim();
        const isReadOnlySpecialist =
          eng === "qa" ||
          eng === "critic" ||
          memPol === "zero_memory" ||
          /researcher|auditor/.test(ent.name);
        if (!isReadOnlySpecialist) continue;
        const lo =
          String(parsed.front.local_only ?? "true").trim().toLowerCase() !== "false";
        if (lo && !params.leadModelIsLocal) continue;
        const cfg = roleRow(`bot:${ent.name}`);
        const bModel = (
          cfg?.model ||
          (typeof parsed.front.model === "string" ? parsed.front.model : "") ||
          DEFAULT_LOCAL_MODEL
        ).trim();
        const bModelLocal = isLocalModelId(
          bModel,
          trust.trustedLocalProviders,
          trust.untrustedOverrides
        );
        if (lo && !bModelLocal) continue;
        if (mustStayLocal && !bModelLocal) continue;
        if (params.isPrivate && !lo) continue;
        out.set(ent.name, {
          slug: ent.name,
          displayName: `@${ent.name}`,
          description:
            typeof parsed.front.description === "string" && parsed.front.description
              ? parsed.front.description
              : "ผู้เชี่ยวชาญค้นคว้าข้อมูลแบบ Read-Only",
          botId: ent.name,
          executor: eng === "critic" ? "aiva_critic" : "aiva_qa",
          roleArg: eng === "critic" ? "Critic" : "QA",
          model: bModel,
          localOnly: lo,
          memoryPolicy: "zero_memory",
          skills: mergeBotSkillsWithExclusive(
            path.join(botsRoot, ent.name),
            parsed.front.skills
          ),
          persona: parsed.body || "",
        });
      }
    }
  } catch {
    // ignore unreadable roster entries
  }

  return out;
}

function discoverRosterHandoffTargets(opts: {
  leadSlug: string;
  requireLocalModel: boolean;
  isPrivate: boolean;
}): string[] {
  // Confidential Metadata-Only missions strip next_handoffs_json anyway — never suggest cross-team handoff targets
  if (opts.isPrivate) return [];

  const db = getDb();
  const trust = getProviderTrustSummary();
  const roleRow = (key: string) =>
    db
      .prepare(`SELECT model FROM agent_role_configs WHERE role_key = ?`)
      .get(key) as { model?: string } | undefined;

  const targets = new Set<string>();
  try {
    const botsRoot = resolveBotsRoot().root;
    if (fs.existsSync(botsRoot)) {
      for (const ent of fs.readdirSync(botsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name === opts.leadSlug) continue;
        const botPath = path.join(botsRoot, ent.name, "bot.md");
        if (!fs.existsSync(botPath)) continue;
        if (opts.requireLocalModel) {
          const parsed = parseBotMarkdown(fs.readFileSync(botPath, "utf-8"));
          const cfg = roleRow(`bot:${ent.name}`);
          const bModel = (
            cfg?.model ||
            (typeof parsed.front.model === "string" ? parsed.front.model : "") ||
            DEFAULT_LOCAL_MODEL
          ).trim();
          const bLocal = isLocalModelId(
            bModel,
            trust.trustedLocalProviders,
            trust.untrustedOverrides
          );
          if (!bLocal) continue;
        }
        targets.add(`@${ent.name}`);
      }
    }
  } catch {
    // ignore
  }
  const coreRoleMap: Array<[string, string]> = [
    ["@builder", "aiva"],
    ["@qa", "aiva_qa"],
    ["@critic", "aiva_critic"],
  ];
  for (const [coreTag, roleKey] of coreRoleMap) {
    if (coreTag.slice(1) === opts.leadSlug) continue;
    if (opts.requireLocalModel) {
      const cModel = (roleRow(roleKey)?.model || DEFAULT_LOCAL_MODEL).trim();
      if (
        !isLocalModelId(
          cModel,
          trust.trustedLocalProviders,
          trust.untrustedOverrides
        )
      ) {
        continue;
      }
    }
    targets.add(coreTag);
  }
  return [...targets];
}

export interface StartAutonomousMissionParams {
  missionId: string;
  rootTaskId: string;
  title: string;
  userPrompt: string;
  targetSlug: string;
  botId: string | null;
  botName: string;
  botLocalOnly: boolean;
  botMemoryPolicy: string;
  botSkills: string[];
  botPersona: string;
  executor: AgentName;
  roleArg: "Builder" | "QA" | "Critic" | null;
  effectiveModel: string;
  modelIsLocal: boolean;
  workDir: string;
  projectName: string | null;
  isPrivate: boolean;
  attachments?: DispatchAttachmentRef[];
  pinnedWikiIds?: string[];
  useWiki?: boolean;
}

export function startAutonomousMission(params: StartAutonomousMissionParams): void {
  const db = getDb();
  const startedAtMs = Date.now();
  const startedAtIso = new Date().toISOString();
  const leadDisplay = params.botId ? `@${params.botId}` : `@${params.targetSlug}`;

  abortedMissionIds.delete(params.missionId);
  taskToMissionMap.set(params.rootTaskId, params.missionId);

  // Persist-First, Recall-Last + 4-Path Dynamic Taint Promotion:
  // Run recallWikiNotes UP-FRONT before resolving consultants or handoff targets!
  const wikiRecall =
    params.useWiki !== false
      ? recallWikiNotes({
          query: params.userPrompt,
          projectName: params.projectName,
          workDir: params.workDir,
          model: params.effectiveModel,
          botLocalOnly: params.botLocalOnly,
          pinnedIds: params.pinnedWikiIds,
        })
      : { promptBlock: "", notes: [], hasLocalOnlyRecall: false };

  const localTainted = wikiRecall.hasLocalOnlyRecall;
  const effectiveRequireLocal =
    params.botLocalOnly || params.isPrivate || localTainted;

  const consultants = resolveAllowedConsultants({
    leadSlug: params.targetSlug,
    leadModelIsLocal: params.modelIsLocal,
    leadRequiresLocalOnly: effectiveRequireLocal,
    isPrivate: params.isPrivate,
    workDir: params.workDir,
  });
  const nextTargets = discoverRosterHandoffTargets({
    leadSlug: params.targetSlug,
    requireLocalModel: effectiveRequireLocal,
    isPrivate: params.isPrivate,
  });

  const updateMissionState = (patch: {
    status?: string;
    currentStep?: number;
    totalSteps?: number;
    stepLabel?: string;
    steps?: MissionTrailStep[];
    reportMd?: string;
    nextHandoffs?: Array<{ target: string; reason: string }>;
    finished?: boolean;
  }) => {
    const curRow = db
      .prepare(`SELECT status, steps_json FROM agent_missions WHERE id = ?`)
      .get(params.missionId) as { status?: string; steps_json?: string } | undefined;
    if (!curRow) return;
    if (curRow.status === "killed" && patch.status !== "killed") return;

    const nowIso = new Date().toISOString();
    const stepsJson = patch.steps
      ? JSON.stringify(
          params.isPrivate
            ? patch.steps.map((s) => ({
                ...s,
                question: undefined,
                answer: undefined,
                recalled_notes: undefined,
              }))
            : patch.steps
        )
      : curRow.steps_json ?? "[]";

    db.prepare(
      `UPDATE agent_missions
       SET status = COALESCE(?, status),
           current_step = COALESCE(?, current_step),
           total_steps = COALESCE(?, total_steps),
           step_label = COALESCE(?, step_label),
           steps_json = ?,
           report_md = COALESCE(?, report_md),
           next_handoffs_json = COALESCE(?, next_handoffs_json),
           finished_at = CASE WHEN ? = 1 THEN ? ELSE finished_at END,
           duration_ms = CASE WHEN ? = 1 THEN ? ELSE duration_ms END
       WHERE id = ?`
    ).run(
      patch.status ?? null,
      patch.currentStep ?? null,
      patch.totalSteps ?? null,
      patch.stepLabel ?? null,
      stepsJson,
      params.isPrivate ? "" : (patch.reportMd ?? null),
      params.isPrivate
        ? "[]"
        : patch.nextHandoffs
          ? JSON.stringify(patch.nextHandoffs)
          : null,
      patch.finished ? 1 : 0,
      nowIso,
      patch.finished ? 1 : 0,
      Date.now() - startedAtMs,
      params.missionId
    );
  };

  const setHeartbeat = (agent: AgentName, status: "working" | "idle", taskId: string | null) => {
    db.prepare(
      `INSERT INTO agent_heartbeats (agent_name, status, current_task_id, last_seen_at)
       VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(agent_name) DO UPDATE
         SET status = excluded.status,
             current_task_id = excluded.current_task_id,
             last_seen_at = excluded.last_seen_at`
    ).run(agent, status, taskId);
  };

  const runLoop = (async () => {
    const steps: MissionTrailStep[] = [];
    const consultHistory: Array<{
      target: string;
      model: string;
      question: string;
      answer: string;
    }> = [];
    const askedKeys = new Set<string>();

    setHeartbeat(params.executor, "working", params.rootTaskId);

    const consultantShort = [...consultants.values()]
      .map((c) => c.displayName)
      .join(", ");
    const nextHint =
      nextTargets.length > 0
        ? `หากควรส่งต่อแผนกถัดไป (${nextTargets.join(", ")}) ระบุท้ายคำตอบ [[NEXT_STEP: @ชื่อบอท | โจทย์สั้นๆ]]`
        : "";
    const nextShort = nextHint ? ` | ${nextHint}` : "";

    const hasAttachOrSheets =
      (params.attachments && params.attachments.length > 0) ||
      extractGoogleSheetLinks(params.userPrompt).length > 0;
    const bundle: ResolvedAttachmentBundle = hasAttachOrSheets
      ? await prepareDispatchAttachmentsAndLinks({
          prompt: params.userPrompt,
          attachments: params.attachments,
          workDir: params.workDir,
          skipNetworkFetch: Boolean(customTurnExecutorForTest),
        })
      : {
          promptAugmentation: "",
          openCodeFilePaths: [],
          directApiImages: [],
          attachmentSummaryLabels: [],
        };
    const wikiAugment = wikiRecall.promptBlock
      ? `\n\n${wikiRecall.promptBlock}`
      : "";
    const effectiveUserPrompt =
      params.userPrompt + bundle.promptAugmentation + wikiAugment;

    let currentLeadPrompt: string;
    if (consultants.size > 0) {
      currentLeadPrompt = [
        effectiveUserPrompt,
        "",
        `[ระบบประสานงานอัตโนมัติ: หากต้องค้นข้อเท็จจริงจากโค้ด/เอกสารในโปรเจกต์ก่อนตอบ (ห้ามเดาเอง) ให้ตอบรอบนี้เฉพาะบรรทัด [[CONSULT: @qa | คำถาม]] (ปรึกษาได้: ${consultantShort})${nextShort}]`,
        SAVE_ADVICE_PROMPT_HINT,
      ].join("\n");
    } else {
      currentLeadPrompt = `${effectiveUserPrompt}\n\n${SAVE_ADVICE_PROMPT_HINT}`;
    }

    let finalReplyText = "";
    let stepCounter = 0;

    try {
      for (let hop = 0; hop <= MAX_CONSULT_HOPS; hop++) {
        if (abortedMissionIds.has(params.missionId)) {
          for (let i = 0; i < steps.length; i++) {
            if (steps[i].status === "running") {
              steps[i] = {
                ...steps[i],
                status: "failed",
                summary: "หยุดการทำงานตามคำสั่งยกเลิกของผู้ใช้",
                finished_at: new Date().toISOString(),
              };
            }
          }
          updateMissionState({
            status: "killed",
            stepLabel: "ยกเลิกภารกิจโดยผู้ใช้",
            steps,
            finished: true,
          });
          return;
        }

        stepCounter += 1;
        const isFirstTurn = hop === 0;
        const leadStepIdx = steps.length;
        steps.push({
          step: stepCounter,
          kind: isFirstTurn ? "lead_plan" : "synthesize",
          actor: leadDisplay,
          model: params.effectiveModel,
          status: "running",
          summary: isFirstTurn
            ? "วิเคราะห์โจทย์และประเมินข้อมูลที่ต้องใช้"
            : "วิจัยเพิ่มเติมและสังเคราะห์รายงานฉบับสมบูรณ์",
          ...(isFirstTurn && wikiRecall.notes.length > 0
            ? {
                recalled_count: wikiRecall.notes.length,
                ...(!params.isPrivate
                  ? { recalled_notes: wikiRecall.notes }
                  : {}),
              }
            : {}),
          ...(isFirstTurn && localTainted ? { local_tainted: true } : {}),
          started_at: new Date().toISOString(),
        });
        updateMissionState({
          currentStep: stepCounter,
          totalSteps: Math.max(stepCounter, steps.length),
          stepLabel: isFirstTurn
            ? `${leadDisplay} กำลังวิเคราะห์โจทย์...`
            : `${leadDisplay} กำลังสังเคราะห์รายงานจากข้อมูลจริง...`,
          steps,
        });

        setHeartbeat(params.executor, "working", params.rootTaskId);
        const leadTurn = await defaultExecuteTurn({
          taskId: params.rootTaskId,
          targetSlug: params.targetSlug,
          botId: params.botId,
          botName: params.botName,
          botLocalOnly: params.botLocalOnly,
          botMemoryPolicy: params.botMemoryPolicy,
          botSkills: params.botSkills,
          botPersona: params.botPersona,
          executor: params.executor,
          roleArg: params.roleArg,
          model: params.effectiveModel,
          prompt: currentLeadPrompt,
          workDir: params.workDir,
          isPrivate: params.isPrivate,
          storeEphemeralOnComplete: true,
          openCodeFilePaths: isFirstTurn ? bundle.openCodeFilePaths : undefined,
          directApiImages: isFirstTurn ? bundle.directApiImages : undefined,
        });

        if (abortedMissionIds.has(params.missionId)) {
          for (let i = 0; i < steps.length; i++) {
            if (steps[i].status === "running") {
              steps[i] = {
                ...steps[i],
                status: "failed",
                summary: "หยุดการทำงานตามคำสั่งยกเลิกของผู้ใช้",
                finished_at: new Date().toISOString(),
              };
            }
          }
          updateMissionState({
            status: "killed",
            stepLabel: "ยกเลิกภารกิจโดยผู้ใช้",
            steps,
            finished: true,
          });
          return;
        }

        if (!leadTurn.ok) {
          steps[leadStepIdx] = {
            ...steps[leadStepIdx],
            status: "failed",
            summary: leadTurn.errorSummary || "ประมวลผลไม่สำเร็จ",
            finished_at: new Date().toISOString(),
          };
          db.prepare(
            `UPDATE agent_tasks SET status = 'failed', finished_at = ?, duration_ms = ? WHERE id = ?`
          ).run(new Date().toISOString(), Date.now() - startedAtMs, params.rootTaskId);
          db.prepare(
            `INSERT INTO agent_telemetry
               (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
             VALUES (?, ?, 'user', 'error', ?, ?)`
          ).run(
            params.rootTaskId,
            params.executor,
            leadTurn.errorSummary || `ภารกิจ ${leadDisplay} ไม่สำเร็จ`,
            JSON.stringify({
              bot_id: params.botId,
              model: params.effectiveModel,
              is_private: params.isPrivate,
              exit_code: leadTurn.exitCode ?? 1,
            })
          );
          updateMissionState({
            status: "failed",
            stepLabel: leadTurn.errorSummary || "ภารกิจล้มเหลว",
            steps,
            finished: true,
          });
          return;
        }

        const consultReq =
          hop < MAX_CONSULT_HOPS ? parseConsultDirective(leadTurn.replyText) : null;
        const matchedConsultant = consultReq
          ? (consultants.get(consultReq.target) ??
            (consultReq.target === "aiva_qa"
              ? consultants.get("qa")
              : consultReq.target === "aiva_critic"
                ? consultants.get("critic")
                : undefined))
          : undefined;
        const dedupKey =
          consultReq && matchedConsultant
            ? `${matchedConsultant.slug}:${consultReq.question.toLowerCase()}`
            : "";

        if (!consultReq || !matchedConsultant || askedKeys.has(dedupKey)) {
          // Final synthesis completed!
          finalReplyText = leadTurn.replyText;
          steps[leadStepIdx] = {
            ...steps[leadStepIdx],
            kind: "synthesize",
            status: "done",
            summary:
              consultHistory.length > 0
                ? `นำข้อเท็จจริงจากการปรึกษา ${consultHistory.length} รอบ มาวิเคราะห์และสรุปรายงานฉบับสมบูรณ์`
                : "วิเคราะห์และเรียบเรียงรายงานฉบับสมบูรณ์",
            finished_at: new Date().toISOString(),
          };
          break;
        }

        // Record Lead Bot's decision to consult specialist
        askedKeys.add(dedupKey);
        steps[leadStepIdx] = {
          ...steps[leadStepIdx],
          status: "done",
          summary: `ตัดสินใจสอบถามข้อมูลเพิ่มเติมจาก ${matchedConsultant.displayName}`,
          question: consultReq.question,
          finished_at: new Date().toISOString(),
        };

        // Execute Read-Only Consultant Hop
        stepCounter += 1;
        const consultTaskId = randomUUID();
        taskToMissionMap.set(consultTaskId, params.missionId);
        const consultTitle = params.isPrivate
          ? `[redacted] Internal Read-Only Consultation`
          : `[ใบส่งมอบงานข้ามทีมจาก ${leadDisplay}] สอบถาม ${matchedConsultant.displayName}: ${consultReq.question.slice(0, 90)}`;

        db.prepare(
          `INSERT INTO agent_tasks
             (id, parent_task_id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, bot_id)
           VALUES (?, ?, ?, ?, 'plan', ?, 'running', 'low', '[]', ?)`
        ).run(
          consultTaskId,
          params.rootTaskId,
          consultTitle,
          matchedConsultant.executor,
          params.isPrivate ? "" : consultReq.question.slice(0, 1000),
          matchedConsultant.botId
        );

        const consultStepIdx = steps.length;
        steps.push({
          step: stepCounter,
          kind: "consult",
          actor: `${matchedConsultant.displayName} (Read-Only)`,
          model: matchedConsultant.model,
          status: "running",
          summary: `กำลังค้นข้อมูลในโปรเจกต์${params.projectName ? ` ${params.projectName}` : ""} เพื่อตอบ ${leadDisplay}...`,
          question: consultReq.question,
          started_at: new Date().toISOString(),
        });
        updateMissionState({
          currentStep: stepCounter,
          totalSteps: stepCounter + 1,
          stepLabel: `กำลังรอข้อมูลจาก ${matchedConsultant.displayName}...`,
          steps,
        });

        setHeartbeat(params.executor, "idle", null);
        setHeartbeat(matchedConsultant.executor, "working", consultTaskId);

        const consultPrompt = [
          `[คำถามประสานงานภายในภารกิจจาก ${leadDisplay}${params.projectName ? ` · โปรเจกต์ ${params.projectName}` : ""}]`,
          "บทบาทของคุณ: ทำงานแบบ Read-Only เท่านั้น (ห้ามแก้ไฟล์ ห้ามรันชุดทดสอบโค้ดทั้งระบบ)",
          "กรุณาค้นเอกสาร (เช่น README.md, AGENTS.md, PRODUCT-MARKETING-CONTEXT.md, เอกสารสเปก) และโค้ดในโฟลเดอร์โปรเจกต์นี้ เพื่อดึงเฉพาะข้อเท็จจริงที่ยืนยันได้มาตอบคำถามด้านล่างให้กระชับ ชัดเจน และตรงประเด็น:",
          "",
          `คำถาม: ${consultReq.question}`,
        ].join("\n");

        const consultStartedMs = Date.now();
        const consultOut = await defaultExecuteTurn({
          taskId: consultTaskId,
          targetSlug: matchedConsultant.slug,
          botId: matchedConsultant.botId,
          botName: matchedConsultant.displayName,
          botLocalOnly: matchedConsultant.localOnly,
          botMemoryPolicy: "zero_memory",
          botSkills: matchedConsultant.skills,
          botPersona: matchedConsultant.persona,
          executor: matchedConsultant.executor,
          roleArg: matchedConsultant.roleArg,
          model: matchedConsultant.model,
          prompt: consultPrompt,
          workDir: params.workDir,
          isPrivate: params.isPrivate,
          freshSession: true,
        });

        setHeartbeat(matchedConsultant.executor, "idle", null);
        db.prepare(
          `UPDATE agent_tasks SET status = ?, finished_at = ?, duration_ms = ? WHERE id = ?`
        ).run(
          consultOut.ok ? "completed" : "failed",
          new Date().toISOString(),
          Date.now() - consultStartedMs,
          consultTaskId
        );

        const answerText = consultOut.ok
          ? (stripMissionDirectives(consultOut.replyText) || "(ไม่พบข้อมูลเพิ่มเติม)")
          : `(ไม่สามารถดึงข้อมูลจาก ${matchedConsultant.displayName} ได้: ${consultOut.errorSummary ?? "error"})`;

        steps[consultStepIdx] = {
          ...steps[consultStepIdx],
          status: consultOut.ok ? "done" : "failed",
          summary: consultOut.ok
            ? `ค้นข้อเท็จจริงในโปรเจกต์ส่งกลับให้ ${leadDisplay} เรียบร้อย`
            : `ดึงข้อมูลไม่สำเร็จ (${consultOut.errorSummary ?? "error"})`,
          answer: answerText.slice(0, 2500),
          finished_at: new Date().toISOString(),
        };
        consultHistory.push({
          target: matchedConsultant.displayName,
          model: matchedConsultant.model,
          question: consultReq.question,
          answer: answerText.slice(0, 2500),
        });
        updateMissionState({
          currentStep: stepCounter,
          totalSteps: stepCounter + 1,
          stepLabel: `ได้รับข้อมูลจาก ${matchedConsultant.displayName} แล้ว — ส่งกลับให้ ${leadDisplay} สรุปผล...`,
          steps,
        });

        const historyBlock = consultHistory
          .map(
            (h, i) =>
              `--- ข้อมูลรอบที่ ${i + 1} จาก ${h.target} (${h.model}) ---\nคำถามที่คุณถาม: ${h.question}\nคำตอบข้อเท็จจริงที่ได้:\n${h.answer}`
          )
          .join("\n\n");

        const allowMoreHops = hop + 1 < MAX_CONSULT_HOPS && consultants.size > 0;
        currentLeadPrompt = [
          `[ข้อมูลตอบกลับจากการปรึกษาทีมผู้เชี่ยวชาญ — โปรเจกต์: ${params.projectName || "workspace"}]`,
          `โจทย์เดิมจากผู้ใช้: ${effectiveUserPrompt}`,
          "",
          historyBlock,
          "",
          allowMoreHops
            ? "หากข้อมูลข้อเท็จจริงด้านบนเพียงพอแล้ว กรุณาดำเนินการค้นคว้าตลาด/วิเคราะห์เพิ่มเติม (ผ่าน Web/MCP ถ้าจำเป็น) แล้วเขียนรายงานคำตอบฉบับสมบูรณ์เป็น Markdown ที่อ่านง่าย ชัดเจน แบ่งหัวข้อเป็นระบบ (ห้ามออก [[CONSULT:...]] ซ้ำคำถามเดิม)"
            : "ครบจำนวนรอบการปรึกษาข้อมูลแล้ว กรุณานำข้อเท็จจริงทั้งหมดด้านบนมาวิเคราะห์และเขียนรายงานคำตอบฉบับสมบูรณ์เป็น Markdown ทันที (ห้ามออก [[CONSULT:...]] เพิ่มอีก)",
          nextHint,
          SAVE_ADVICE_PROMPT_HINT,
        ]
          .filter(Boolean)
          .join("\n");
      }

      // Finalize root task + telemetry + compiled Markdown report
      const nowIso = new Date().toISOString();
      const totalDurationMs = Date.now() - startedAtMs;
      const parsedSaveAdvice = parseSaveAdviceDirective(finalReplyText);
      const cleanFinalBody = stripMissionDirectives(finalReplyText) || finalReplyText;
      if (!params.isPrivate && parsedSaveAdvice && steps.length > 0) {
        const lastIdx = steps.length - 1;
        steps[lastIdx] = {
          ...steps[lastIdx],
          save_advice: parsedSaveAdvice,
        };
      }
      if (params.isPrivate && cleanFinalBody.trim()) {
        const ramCallout = formatSaveAdviceMarkdownCallout(parsedSaveAdvice);
        const ramText = ramCallout
          ? `${cleanFinalBody}\n\n---\n\n${ramCallout}`
          : cleanFinalBody;
        storeEphemeralReply({
          taskId: params.rootTaskId,
          botId: params.botId,
          executor: params.executor,
          model: params.effectiveModel,
          text: ramText,
          capabilityNote:
            "🔒 Local-Only Ephemeral RAM Buffer (ไม่บันทึกลงฐานข้อมูล SQLite)",
        });
      }
      const rawNextHandoffs = params.isPrivate
        ? []
        : parseNextStepDirectives(finalReplyText);
      const allowedNextSet = new Set(
        nextTargets.map((t) => t.replace(/^@/, "").toLowerCase())
      );
      const nextHandoffs = effectiveRequireLocal
        ? rawNextHandoffs.filter((nh) =>
            allowedNextSet.has(nh.target.toLowerCase())
          )
        : rawNextHandoffs;
      const reportMd = params.isPrivate
        ? ""
        : compileMissionMarkdownReport({
            title: params.title,
            userPrompt: params.userPrompt,
            leadDisplay,
            leadModel: params.effectiveModel,
            projectName: params.projectName,
            workingDir: params.workDir,
            startedAt: startedAtIso,
            finishedAt: nowIso,
            durationMs: totalDurationMs,
            finalBody: cleanFinalBody,
            steps,
            nextHandoffs,
            saveAdvice: parsedSaveAdvice,
            isPrivate: params.isPrivate,
          });

      db.prepare(
        `UPDATE agent_tasks SET status = 'completed', finished_at = ?, duration_ms = ? WHERE id = ? AND status NOT IN ('killed', 'rejected')`
      ).run(nowIso, totalDurationMs, params.rootTaskId);

      const firstLine =
        cleanFinalBody
          .split(/\r?\n/)
          .map((l) => l.replace(/^#+\s*/, "").trim())
          .find((l) => l.length > 0) || `ภารกิจ ${leadDisplay} เสร็จสมบูรณ์`;

      db.prepare(
        `INSERT INTO agent_telemetry
           (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
         VALUES (?, ?, 'user', 'dialogue', ?, ?)`
      ).run(
        params.rootTaskId,
        params.executor,
        params.isPrivate
          ? `[redacted] ${leadDisplay} completed`
          : firstLine.slice(0, 180),
        JSON.stringify({
          bot_id: params.botId,
          model: params.effectiveModel,
          is_private: params.isPrivate,
          exit_code: 0,
          ...(params.isPrivate ? { ephemeral_available: true } : {}),
          ...(params.projectName && !params.isPrivate
            ? { project_name: params.projectName }
            : {}),
          ...(!params.isPrivate && cleanFinalBody
            ? { stdout: cleanFinalBody.slice(0, 6000) }
            : {}),
        })
      );

      updateMissionState({
        status: "completed",
        currentStep: steps.length,
        totalSteps: steps.length,
        stepLabel:
          consultHistory.length > 0
            ? `เสร็จสมบูรณ์ (ประสานงานข้ามทีม ${consultHistory.length} รอบ)`
            : "สรุปรายงานเสร็จสมบูรณ์",
        steps,
        reportMd,
        nextHandoffs,
        finished: true,
      });
    } finally {
      setHeartbeat(params.executor, "idle", null);
      inflightMissionPromises.delete(params.missionId);
    }
  })();

  inflightMissionPromises.set(params.missionId, runLoop);
}
