import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb } from "./db";
import { isPrivateTarget, redactTaskPayloadForDb } from "./privacy";
import { resolveProjectPolicy } from "./projects-registry";
import { parseBotMarkdown, resolveBotsRoot, scanForInjection } from "./bots";
import { scanCommandText } from "./guardrail";
import { isSafeWorkingDirectory } from "./workspaces";
import {
  DEFAULT_LOCAL_MODEL,
  DIRECT_API_CAPABILITY_BADGE,
  isLocalModelId,
} from "./models-catalog";
import {
  detectOpenCodeCliInstalled,
  getProviderTrustSummary,
} from "./providers-registry";
import {
  resolveDirectApiProvider,
  startDirectApiDispatch,
} from "./direct-api-runner";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;
const MENTION_RE = /^@([a-z0-9][a-z0-9_-]{0,48})(?:\s+|$)/;
const INVOKE_SCRIPT = path.join(os.homedir(), ".gemini", "bin", "invoke-aiva.ps1");

export interface DispatchBody {
  target?: string;
  prompt?: string;
  working_dir?: string;
  dry_run?: boolean;
}

export interface DispatchResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface BotFrontMatter {
  localOnly?: boolean;
  workingDir?: string;
  engineRole?: string;
  model?: string;
}

/** Minimal YAML-ish frontmatter parser for <botsRoot>/<slug>/bot.md (fail-closed localOnly=true when omitted). */
export function parseBotFrontMatter(md: string): BotFrontMatter {
  const out: BotFrontMatter = { localOnly: true };
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return out;
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const value = kv[2].trim().replace(/^["'](.*)["']$/, "$1").trim();
    if (key === "local_only") out.localOnly = !/^(false|no|0)$/i.test(value);
    else if (key === "working_dir") out.workingDir = value || undefined;
    else if (key === "engine_role") out.engineRole = value || undefined;
    else if (key === "model") out.model = value || undefined;
  }
  return out;
}

export interface DispatchFailureOptions {
  isPrivate: boolean;
  botLocalOnly: boolean;
  model?: string;
  target: string;
}

export interface DispatchFailureClassification {
  summary: string;
  detail: string;
}

const OFFLINE_RE =
  /ECONNREFUSED|ETIMEDOUT|ECONNRESET|unreachable|socket hang up|Unable to connect/i;
const API_AUTH_RE =
  /\b401\b|\b403\b|\b429\b|API key|api_key|Unauthorized|quota|insufficient|ProviderModelNotFound|model_not_found| authentication |billing/i;
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * Task 3.2 — pure failure classifier for the LIVE CONSOLE. Maps a dispatch
 * exit code + output tail to a clear Thai diagnostic so the operator instantly
 * knows whether the bot is offline (LAN/VPN), the model API key is missing /
 * quota-exhausted, or a safety guardrail blocked the run. Privacy: `detail`
 * is forced empty for private tasks (strict Metadata-Only); otherwise ANSI
 * codes are stripped and the tail is capped at 1200 chars.
 */
export function classifyDispatchFailure(
  code: number | null,
  outputTail: string,
  opts: DispatchFailureOptions
): DispatchFailureClassification {
  const tail = outputTail ?? "";
  let summary: string;

  if (code === 5 || /CLOUD-LEAK AIRLOCK/i.test(tail)) {
    summary = `🛑 @${opts.target} ถูกบล็อกโดย [CLOUD-LEAK AIRLOCK] — ห้ามเรียกบอทนี้ผ่าน Cloud AI เด็ดขาด (ใช้ OpenCode Desktop หรือ Agent-HUD UI แทน)`;
  } else if ((code === 2 && /LOCAL-ONLY GUARD/i.test(tail)) || /LOCAL-ONLY GUARD/i.test(tail)) {
    summary = `🔒 @${opts.target} ถูกบล็อกโดย [LOCAL-ONLY GUARD] — บอทนี้ล็อก LOCAL-ONLY ใช้ได้เฉพาะโมเดลในเครื่อง (aiva/*, vllm/*, ollama/*, local/*)`;
  } else if ((code === 2 && /PROJECT-POLICY GUARD/i.test(tail)) || /PROJECT-POLICY GUARD/i.test(tail)) {
    summary = `📁 @${opts.target} ถูกบล็อกโดย [PROJECT-POLICY GUARD] — โปรเจกต์นี้บังคับใช้เฉพาะโมเดล Local สำหรับการรันงานจริงในโฟลเดอร์ (สลับโมเดลเป็น Local หรือปรึกษาแผนผ่าน 💬 Direct API ในโหมด 📐 Hybrid)`;
  } else if (OFFLINE_RE.test(tail)) {
    summary =
      opts.botLocalOnly || opts.isPrivate
        ? `🔌 @${opts.target} ไม่สามารถเชื่อมต่อ Local AIVA ได้ (บอทนี้ล็อก 🔒 LOCAL-ONLY เพื่อปกป้องข้อมูลลับ — กรุณาเชื่อมต่อเครือข่ายภายใน/VPN)`
        : `🔌 @${opts.target} ไม่สามารถเชื่อมต่อ Local AIVA ได้ — กรุณาต่อเครือข่ายภายใน/VPN หรือสลับโมเดลของบอทในหน้า Team & Bots ไปใช้ Cloud AI ที่เชื่อม API Key แล้ว`;
  } else if (API_AUTH_RE.test(tail)) {
    summary = `🔑 @${opts.target} เรียกใช้ API ของโมเดลไม่สำเร็จ (ยังไม่ได้ตั้งค่า API Key / คีย์ไม่ถูกต้อง / โควตาเต็ม) — ตรวจสอบคีย์ใน OpenCode หรือสลับไปใช้โมเดลที่ขึ้นสถานะ 🟢 พร้อมใช้`;
  } else {
    summary = `🔔 @${opts.target} ทำงานไม่สำเร็จ (exit code ${code ?? "error"}) — เปิดแท็บ >_ ดู Log จริง เพื่อดูรายละเอียด`;
  }

  // Privacy Rule: NEVER persist raw output for private tasks (Metadata-Only).
  const detail = opts.isPrivate
    ? ""
    : tail.replace(ANSI_RE, "").slice(0, 1200);
  return { summary, detail };
}

/**
 * Core dispatch logic shared by POST /api/dispatch and the routines engine.
 * Returns a plain { status, payload } pair so callers can render it via
 * NextResponse.json (route) or consume it in-process (routines, zero HTTP
 * loopback overhead). Behavior is identical to the original route handler.
 */
export function executeDispatch(body: DispatchBody): DispatchResult {
  const rawPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!rawPrompt) {
    return { status: 400, payload: { error: "prompt is required" } };
  }

  // Leading @<slug> mention in the prompt wins; otherwise fall back to body.target.
  let target: string | null = null;
  let cleanPrompt = rawPrompt;
  const mention = rawPrompt.match(MENTION_RE);
  if (mention) {
    target = mention[1];
    cleanPrompt = rawPrompt.slice(mention[0].length).trim();
  }
  if (!cleanPrompt) {
    return {
      status: 400,
      payload: { error: "prompt is required after the @<slug> mention" },
    };
  }
  if (!target) {
    const bt = typeof body.target === "string" ? body.target.trim() : "";
    const stripped = bt.startsWith("@") ? bt.slice(1).trim() : bt;
    if (stripped) target = stripped;
  }
  if (!target) {
    return {
      status: 400,
      payload: { error: "target (or leading @<slug>) is required" },
    };
  }

  // Resolve target -> executor / role / bot.
  let executor: string;
  let roleArg: string | null = null;
  let botId: string | null = null;
  let botName = "";
  let botLocalOnly = false;
  let botMemoryPolicy = "persistent";
  let botSkills: string[] = [];
  let botPersona = "";
  let botWorkingDir: string | undefined;
  let botModel: string | undefined;

  if (target === "builder" || target === "aiva") {
    executor = "aiva";
    roleArg = "Builder";
  } else if (target === "qa" || target === "aiva_qa") {
    executor = "aiva_qa";
    roleArg = "QA";
  } else if (target === "critic" || target === "aiva_critic") {
    executor = "aiva_critic";
    roleArg = "Critic";
  } else if (SLUG_RE.test(target)) {
    botId = target;
    let md: string;
    try {
      md = fs.readFileSync(
        path.join(resolveBotsRoot().root, target, "bot.md"),
        "utf-8"
      );
    } catch {
      return {
        status: 404,
        payload: { error: `Unknown bot slug: ${target}` },
      };
    }
    const fm = parseBotFrontMatter(md);
    const parsedBot = parseBotMarkdown(md);
    botName =
      typeof parsedBot.front.name === "string" && parsedBot.front.name
        ? parsedBot.front.name
        : target;
    botMemoryPolicy =
      typeof parsedBot.front.memory_policy === "string" &&
      parsedBot.front.memory_policy
        ? parsedBot.front.memory_policy
        : "persistent";
    botSkills = Array.isArray(parsedBot.front.skills)
      ? parsedBot.front.skills
      : [];
    botPersona = parsedBot.body || "";
    botLocalOnly = fm.localOnly === true;
    botWorkingDir = fm.workingDir || undefined;
    botModel = fm.model || undefined;
    const engineRole = (fm.engineRole ?? "").trim().toLowerCase();
    executor =
      engineRole === "qa"
        ? "aiva_qa"
        : engineRole === "critic"
          ? "aiva_critic"
          : "aiva";
  } else {
    return {
      status: 400,
      payload: { error: `Invalid target: ${target}` },
    };
  }

  const workDir =
    (typeof body.working_dir === "string" && body.working_dir.trim()) ||
    botWorkingDir ||
    process.cwd();

  // Task 2.3 (X-5 / PM-2): validate an explicit working_dir override.
  if (typeof body.working_dir === "string" && body.working_dir.trim() !== "") {
    const safe = isSafeWorkingDirectory(body.working_dir);
    if (!safe.ok) {
      return {
        status: 400,
        payload: { error: "unsafe_working_dir", reason: safe.reason },
      };
    }
    if (!fs.existsSync(safe.normalized)) {
      return {
        status: 400,
        payload: { error: "unsafe_working_dir", reason: "directory_not_found" },
      };
    }
  }

  // Task 2.3 (X-2) + Phase H/I dynamic Trusted LOCAL-ONLY & 3-Tier Project Policy guard:
  const db = getDb();
  const trust = getProviderTrustSummary();
  const roleRow = db
    .prepare(`SELECT model, local_only FROM agent_role_configs WHERE role_key = ?`)
    .get(botId ? `bot:${botId}` : executor) as
    | { model?: string; local_only?: number }
    | undefined;
  const configuredBotModel = roleRow?.model ?? botModel;
  const effectiveModel = (configuredBotModel || DEFAULT_LOCAL_MODEL).trim();
  const roleLocalOnly = !botId && Number(roleRow?.local_only ?? 0) === 1;
  const workerLocalOnly = botId ? botLocalOnly : roleLocalOnly;

  const opencodeInstalled = detectOpenCodeCliInstalled();
  const directProvider = resolveDirectApiProvider(effectiveModel, opencodeInstalled);
  const executionMode = directProvider ? "direct_api" : "opencode";
  const modelIsLocal = isLocalModelId(
    effectiveModel,
    trust.trustedLocalProviders,
    trust.untrustedOverrides
  );
  const projectPolicy = resolveProjectPolicy(workDir, cleanPrompt);

  if (workerLocalOnly && !modelIsLocal) {
    return {
      status: 400,
      payload: {
        error: "local_only_requires_local_model",
        model: effectiveModel,
      },
    };
  }

  if (!modelIsLocal) {
    if (projectPolicy.policy === "strict_local") {
      return {
        status: 400,
        payload: {
          error: projectPolicy.matchedKeyword
            ? "private_keyword_requires_local_model"
            : "strict_local_project_requires_local_model",
          policy: projectPolicy.policy,
          model: effectiveModel,
        },
      };
    }
    if (projectPolicy.policy === "hybrid_cloud_plan") {
      if (executionMode !== "direct_api" || projectPolicy.matchedKeyword) {
        return {
          status: 400,
          payload: {
            error: projectPolicy.matchedKeyword
              ? "private_keyword_requires_local_model"
              : "hybrid_project_blocks_cloud_full_agent",
            policy: projectPolicy.policy,
            execution_mode: executionMode,
            model: effectiveModel,
          },
        };
      }
    }
  }

  // Task 2.3 (X-5): scan the prompt for injection / high-risk patterns before
  // any task row is persisted; the scan result also drives -SkipHudGuardrail.
  const injectionReasons = scanForInjection(cleanPrompt);
  if (injectionReasons.length > 0) {
    return {
      status: 400,
      payload: { error: "unsafe_prompt", reasons: injectionReasons },
    };
  }
  const scan = scanCommandText(cleanPrompt);

  // Privacy choke point: local-only bots force redaction; otherwise delegate
  // to the project policy metadataOnly flag (decoupled from strict_local).
  const isPriv = Boolean(botLocalOnly) || projectPolicy.metadataOnly;
  const firstLine = cleanPrompt.split("\n")[0].trim();
  const title =
    firstLine.length > 120
      ? `${firstLine.slice(0, 117)}...`
      : firstLine || `dispatch ${target}`;
  let storedTitle = title;
  let storedPayload = cleanPrompt;
  if (isPriv) {
    const redacted = redactTaskPayloadForDb(workDir, title, cleanPrompt);
    storedTitle = redacted.isPrivate
      ? redacted.title
      : `[${botId ?? target}] Guardrail Check`;
    storedPayload = "";
  }

  const taskId = randomUUID();
  const dryRun = body.dry_run === true;
  // Shared singleton: never close() — other routes (and the finalize closure)
  // keep using the same connection; AGENT_HUD_DB is honored by getDb().
  try {
    db.prepare(
      `INSERT INTO agent_tasks
         (id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, bot_id)
       VALUES (?, ?, ?, 'powershell', ?, ?, ?, ?, ?)`
    ).run(
      taskId,
      storedTitle,
      executor,
      storedPayload,
      dryRun ? "completed" : "running",
      scan.risk_level,
      JSON.stringify(scan.matched_rules),
      botId
    );

    const speechSummary = isPriv
      ? `[redacted] handoff to ${executor}`
      : `handoff -> ${executor}: ${title}`;
    db.prepare(
      `INSERT INTO agent_telemetry
         (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
       VALUES (?, 'user', ?, 'handoff', ?, ?)`
    ).run(
      taskId,
      executor,
      speechSummary,
      JSON.stringify({ bot_id: botId, is_private: isPriv })
    );
  } catch (err) {
    console.error("[dispatch] failed to persist task", taskId, err);
    return { status: 500, payload: { error: "Failed to persist task" } };
  }

  if (dryRun) {
    return {
      status: 200,
      payload: {
        ok: true,
        task_id: taskId,
        executor,
        bot_id: botId,
        is_private: isPriv,
        execution_mode: executionMode,
        ...(directProvider
          ? { capability_note: DIRECT_API_CAPABILITY_BADGE }
          : {}),
        dry_run: true,
      },
    };
  }

  // Phase H: Built-in Direct API Runner (Text / Summary Only — zero OpenCode dependency)
  if (directProvider) {
    const started = startDirectApiDispatch({
      taskId,
      executor,
      botId,
      botName,
      botLocalOnly,
      botMemoryPolicy,
      botSkills,
      botPersona,
      model: effectiveModel,
      provider: directProvider,
      prompt: cleanPrompt,
      workDir,
      isPrivate: isPriv,
    });
    if (!started.ok) {
      db.prepare(
        `UPDATE agent_tasks SET status = 'failed', finished_at = ? WHERE id = ?`
      ).run(new Date().toISOString(), taskId);
      return {
        status: 429,
        payload: { error: started.error ?? "direct_api_unavailable" },
      };
    }
    return {
      status: 202,
      payload: {
        ok: true,
        task_id: taskId,
        executor,
        bot_id: botId,
        is_private: isPriv,
        execution_mode: "direct_api",
        capability_note: DIRECT_API_CAPABILITY_BADGE,
      },
    };
  }

  // Spawn invoke-aiva.ps1 with the clean prompt delivered over stdin.
  // `-CallerSource LocalHud` lets the script's [CLOUD-LEAK AIRLOCK] trust this
  // 127.0.0.1 HUD spawn while still blocking Cloud AI IDE ancestor processes.
  // Task 3.1: always forward the ACTIVE HUD URL so the wrapper's snapshot /
  // score / guardrail callbacks hit the real port (3000 / 3200 / 19300).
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
    workDir,
    "-HudUrl",
    hudUrl,
    "-HudTaskId",
    taskId,
  ];
  if (botId) args.push("-Bot", botId);
  else if (roleArg) args.push("-Role", roleArg);
  // Task 3.1: executeDispatch already ran scanCommandText — skip the wrapper's
  // redundant guardrail round-trip when the prompt scanned low-risk.
  if (scan.risk_level === "low") args.push("-SkipHudGuardrail");
  args.push("-TaskPromptStdin");

  const startedAt = Date.now();
  const child = spawn("powershell.exe", args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  let outputTail = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    outputTail = (outputTail + chunk.toString("utf-8")).slice(-4096);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    outputTail = (outputTail + chunk.toString("utf-8")).slice(-4096);
  });

  let finalized = false;
  const finalize = (code: number | null) => {
    if (finalized) return;
    finalized = true;
    try {
      // Task 3.2: never overwrite a user-initiated killed/rejected status —
      // Force Kill / Deny must win over the process exit code.
      const current = db
        .prepare(`SELECT status FROM agent_tasks WHERE id = ?`)
        .get(taskId) as { status?: string } | undefined;
      const terminalUserAction =
        current?.status === "killed" || current?.status === "rejected";
      if (!terminalUserAction) {
        db.prepare(
          "UPDATE agent_tasks SET status = ?, finished_at = ?, duration_ms = ? WHERE id = ?"
        ).run(
          code === 0 ? "completed" : "failed",
          new Date().toISOString(),
          Date.now() - startedAt,
          taskId
        );
        db.prepare(
          `INSERT INTO agent_heartbeats (agent_name, status, current_task_id, last_seen_at)
           VALUES (?, 'idle', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           ON CONFLICT(agent_name) DO UPDATE
             SET status = 'idle', current_task_id = NULL, last_seen_at = excluded.last_seen_at`
        ).run(executor);
      }
      // Task 3.2: surface the failure reason in the LIVE CONSOLE so the
      // operator instantly sees why the bot failed (offline / API key / etc).
      if (code === 0 && !terminalUserAction) {
        const cleanedReply = isPriv
          ? ""
          : outputTail
              .replace(ANSI_RE, "")
              .split(/\r?\n/)
              .map((ln) => ln.trim())
              .filter(
                (ln) =>
                  ln.length > 0 &&
                  !/^={5,}$/.test(ln) &&
                  !/^Delegating Task to AIVA/i.test(ln) &&
                  !/^\[AGENT HUD\]/i.test(ln) &&
                  !/^>\s+build\s+·/i.test(ln)
              )
              .join("\n")
              .slice(-1200);
        const firstReplyLine = cleanedReply.split("\n")[0]?.trim() || "";
        const summary = isPriv
          ? `[redacted] @${botId ?? target} completed`
          : firstReplyLine
            ? firstReplyLine.slice(0, 180)
            : `✓ @${botId ?? target} completed`;
        db.prepare(
          `INSERT INTO agent_telemetry
             (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
           VALUES (?, ?, 'user', 'dialogue', ?, ?)`
        ).run(
          taskId,
          executor,
          summary,
          JSON.stringify({
            bot_id: botId,
            is_private: isPriv,
            exit_code: 0,
            ...(cleanedReply ? { stdout: cleanedReply } : {}),
          })
        );
      } else if (code !== 0 && !terminalUserAction) {
        const failure = classifyDispatchFailure(code, outputTail, {
          isPrivate: isPriv,
          botLocalOnly,
          model: botModel,
          target: botId ?? target,
        });
        db.prepare(
          `INSERT INTO agent_telemetry
             (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
           VALUES (?, ?, 'user', 'error', ?, ?)`
        ).run(
          taskId,
          executor,
          failure.summary,
          JSON.stringify({
            bot_id: botId,
            is_private: isPriv,
            exit_code: code,
            ...(failure.detail ? { stderr: failure.detail } : {}),
          })
        );
      }
    } catch (err) {
      console.error("[dispatch] failed to finalize task", taskId, err);
    }
    if (code !== 0) {
      console.error(
        `[dispatch] task ${taskId} failed (code ${code}): ${outputTail.trim()}`
      );
    }
  };

  try {
    child.stdin?.write(Buffer.from(cleanPrompt, "utf-8"));
    child.stdin?.end();
  } catch {
    // stdin write failed; the error/close handlers finalize the task.
  }

  child.on("close", (code) => finalize(code));
  child.on("error", () => finalize(null));

  if (child.pid) {
    try {
      db.prepare("UPDATE agent_tasks SET pid = ? WHERE id = ?").run(
        child.pid,
        taskId
      );
    } catch {
      // Non-fatal: pid is only used for kill flows.
    }
  }

  return {
    status: 202,
    payload: { ok: true, task_id: taskId, executor, bot_id: botId, is_private: isPriv },
  };
}