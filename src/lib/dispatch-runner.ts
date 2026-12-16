import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb } from "./db";
import { isPrivateTarget, redactTaskPayloadForDb } from "./privacy";
import { resolveBotsRoot } from "./bots";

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
}

/** Minimal YAML-ish frontmatter parser for <botsRoot>/<slug>/bot.md. */
export function parseBotFrontMatter(md: string): BotFrontMatter {
  const out: BotFrontMatter = {};
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return out;
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const value = kv[2].trim().replace(/^["'](.*)["']$/, "$1").trim();
    if (key === "local_only") out.localOnly = /^(true|yes|1)$/i.test(value);
    else if (key === "working_dir") out.workingDir = value || undefined;
    else if (key === "engine_role") out.engineRole = value || undefined;
  }
  return out;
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
  let botLocalOnly = false;
  let botWorkingDir: string | undefined;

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
    botLocalOnly = fm.localOnly === true;
    botWorkingDir = fm.workingDir || undefined;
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

  // Privacy choke point: local-only bots force redaction; otherwise delegate
  // to the metadata-only privacy engine (path + prompt token scan).
  const isPriv =
    Boolean(botLocalOnly) || isPrivateTarget(workDir, cleanPrompt).isPrivate;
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
  const db = getDb();
  try {
    db.prepare(
      `INSERT INTO agent_tasks
         (id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, bot_id)
       VALUES (?, ?, ?, 'powershell', ?, ?, 'low', '[]', ?)`
    ).run(taskId, storedTitle, executor, storedPayload, dryRun ? "completed" : "running", botId);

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
        dry_run: true,
      },
    };
  }

  // Spawn invoke-aiva.ps1 with the clean prompt delivered over stdin.
  // `-CallerSource LocalHud` lets the script's [CLOUD-LEAK AIRLOCK] trust this
  // 127.0.0.1 HUD spawn while still blocking Cloud AI IDE ancestor processes.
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
  ];
  if (botId) args.push("-Bot", botId);
  else if (roleArg) args.push("-Role", roleArg);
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