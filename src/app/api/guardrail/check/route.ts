import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { scanCommandText } from "@/lib/guardrail";
import { isPrivateTarget, redactTaskPayloadForDb } from "@/lib/privacy";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Preferred model lookup: bot-specific key first, then the executor role key
function lookupPreferredModel(
  db: ReturnType<typeof getDb>,
  botId: string | null,
  executor: string
): string | null {
  if (botId) {
    const botRow = db
      .prepare(`SELECT model FROM agent_role_configs WHERE role_key = ?`)
      .get(`bot:${botId}`) as { model?: string } | undefined;
    if (botRow?.model) return String(botRow.model);
  }
  const roleRow = db
    .prepare(`SELECT model FROM agent_role_configs WHERE role_key = ?`)
    .get(executor) as { model?: string } | undefined;
  if (roleRow?.model) return String(roleRow.model);
  return null;
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    task_id?: string | null;
    title?: string;
    command_payload?: string;
    executor?: string;
    working_dir?: string;
    bot_id?: string | null;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const commandPayload = String(body.command_payload ?? "");
  const title =
    String(body.title ?? "").trim() || "AIVA Pre-Execution Guardrail Check";
  const executor =
    body.executor === "antigravity"
      ? "antigravity"
      : body.executor === "aiva_chief"
        ? "aiva_chief"
        : body.executor === "aiva_qa"
          ? "aiva_qa"
          : body.executor === "aiva_critic"
            ? "aiva_critic"
            : "aiva";
  const botId =
    typeof body.bot_id === "string" && body.bot_id.trim().length > 0
      ? body.bot_id.trim().slice(0, 120)
      : null;

  // Respect user's explicit HUD choice: if AIVA is in Antigravity Solo fallback mode, notify wrapper immediately
  // (aiva_chief runs live in OpenCode Desktop and is Monitor-Only, so fallback never gates it)
  const db = getDb();
  const preferredModel = lookupPreferredModel(db, botId, executor);
  if (executor !== "antigravity" && executor !== "aiva_chief") {
    const hb = db
      .prepare(`SELECT status, metrics FROM agent_heartbeats WHERE agent_name = 'aiva'`)
      .get() as { status?: string; metrics?: string } | undefined;
    if (hb?.metrics) {
      try {
        const m = JSON.parse(hb.metrics) as { fallback_mode?: string | null };
        if (m.fallback_mode === "antigravity_solo") {
          return NextResponse.json({
            allowed: false,
            fallback: "antigravity_solo",
            risk_level: "low",
            task_id: null,
            matched_rules: [],
            preferred_model: preferredModel,
            message: "User chose Antigravity Solo Mode while AIVA is offline",
          });
        }
      } catch {
        // ignore parse error
      }
    }
  }

  const scan = scanCommandText(commandPayload);

  if (scan.risk_level === "low") {
    return NextResponse.json({
      allowed: true,
      risk_level: "low",
      task_id: null,
      matched_rules: [],
      preferred_model: preferredModel,
    });
  }

  const requestedTaskId =
    typeof body.task_id === "string" && /^[a-zA-Z0-9_-]{8,64}$/.test(body.task_id.trim())
      ? body.task_id.trim()
      : null;
  const existingTask = requestedTaskId
    ? (db
        .prepare(`SELECT id FROM agent_tasks WHERE id = ?`)
        .get(requestedTaskId) as { id: string } | undefined)
    : undefined;
  const taskId = existingTask ? existingTask.id : crypto.randomUUID();
  const now = new Date().toISOString();

  // Privacy choke point (scan already ran in-memory above): private projects persist a
  // redacted title, EMPTY command_payload (so GET keeps invoke-aiva's $SafePrompt intact)
  // and metadata-only raw_payload — zero prompt text, zero working_dir subpaths.
  const redacted = redactTaskPayloadForDb(body.working_dir ?? null, title, commandPayload);

  if (existingTask) {
    db.prepare(
      `UPDATE agent_tasks
       SET status = 'awaiting_approval',
           risk_level = ?,
           matched_rules = ?,
           started_at = COALESCE(started_at, ?)
       WHERE id = ?`
    ).run(scan.risk_level, JSON.stringify(scan.matched_rules), now, taskId);
  } else {
    db.prepare(
      `INSERT INTO agent_tasks
         (id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, pid, started_at, bot_id)
       VALUES (?, ?, ?, 'powershell', ?, 'awaiting_approval', ?, ?, NULL, ?, ?)`
    ).run(
      taskId,
      redacted.title.slice(0, 180),
      executor,
      redacted.commandPayload.slice(0, 4000),
      scan.risk_level,
      JSON.stringify(scan.matched_rules),
      now,
      botId
    );
  }

  const ruleIds = scan.matched_rules.map((r) => r.id).join(", ");
  db.prepare(
    `INSERT INTO agent_telemetry
       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
     VALUES (?, 'guardrail', ?, 'rule_alert', ?, ?, ?)`
  ).run(
    taskId,
    executor,
    redacted.isPrivate
      ? `⚠ หยุดรอ Allow บน HUD! [${redacted.projectName ?? "private"}] Guardrail Check (metadata-only)`
      : `⚠ หยุดรอ Allow บน HUD! ตรวจพบกฎ [${ruleIds}] ก่อนสั่งรัน AIVA`,
    redacted.isPrivate
      ? JSON.stringify({
          rule_id: scan.matched_rules[0]?.id,
          risk_level: scan.risk_level,
          project_name: redacted.projectName,
          is_private: true,
        })
      : JSON.stringify({
          rule_id: scan.matched_rules[0]?.id,
          risk_level: scan.risk_level,
          working_dir: body.working_dir,
          stderr: `Pre-Execution Guardrail Gate paused AIVA (${scan.risk_level.toUpperCase()}): ${ruleIds}`,
        }),
    now
  );

  db.prepare(
    `INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
     VALUES (?, 'awaiting_approval', ?, '{}', ?)
     ON CONFLICT(agent_name) DO UPDATE SET status='awaiting_approval', current_task_id=excluded.current_task_id, last_seen_at=excluded.last_seen_at`
  ).run(executor, taskId, now);

  return NextResponse.json({
    allowed: false,
    risk_level: scan.risk_level,
    task_id: taskId,
    matched_rules: scan.matched_rules,
    preferred_model: preferredModel,
  });
}

export async function GET(req: NextRequest) {
  const taskId = req.nextUrl.searchParams.get("task_id");
  if (!taskId) {
    return NextResponse.json({ error: "Missing task_id" }, { status: 400 });
  }

  const db = getDb();
  const row = db
    .prepare(`SELECT id, status, command_payload FROM agent_tasks WHERE id = ?`)
    .get(taskId) as
    | { id: string; status: string; command_payload: string }
    | undefined;

  if (!row) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  return NextResponse.json({
    task_id: row.id,
    status: row.status,
    command_payload: row.command_payload,
  });
}
