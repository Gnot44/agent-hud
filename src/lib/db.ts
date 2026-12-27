import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isPrivateTarget } from "./privacy";
import { DEFAULT_LOCAL_MODEL } from "./models-catalog";
import { writeRoleConfigsMirror } from "./projects-registry";
import { scanForInjection } from "./bots";
import { scanCommandText } from "./guardrail";
import type {
  AgentHeartbeat,
  AgentMission,
  AgentName,
  AgentTask,
  AgentTelemetry,
  HudSnapshot,
  MatchedRule,
  MissionNextHandoff,
  MissionTrailStep,
  MobileSessionInfo,
  TaskActionType,
  TelemetryPayload,
} from "./types";

const DEFAULT_DB_PATH = path.join(process.cwd(), "data", "agent_hud.db");
const SCHEMA_PATH = path.join(process.cwd(), "db", "schema.sql");

let singletonDb: DatabaseSync | null = null;
let singletonPath: string | null = null;

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function migrateSchemaIfNeeded(db: DatabaseSync, schemaSql: string): void {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'`)
    .get() as { sql?: string } | undefined;
  if (!row?.sql || row.sql.includes("aiva_chief")) {
    return;
  }
  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN TRANSACTION;
    ALTER TABLE agent_tasks RENAME TO _old_agent_tasks;
    ALTER TABLE agent_telemetry RENAME TO _old_agent_telemetry;
    ALTER TABLE agent_heartbeats RENAME TO _old_agent_heartbeats;
  `);
  db.exec(schemaSql);
  // Explicit column list: legacy tables predate bot_id, new agent_tasks has it
  db.exec(`
    INSERT INTO agent_tasks
      (id, parent_task_id, title, executor, tool_category, command_payload, status,
       risk_level, matched_rules, pid, started_at, finished_at, duration_ms)
    SELECT id, parent_task_id, title, executor, tool_category, command_payload, status,
       risk_level, matched_rules, pid, started_at, finished_at, duration_ms
    FROM _old_agent_tasks;
    INSERT INTO agent_telemetry SELECT * FROM _old_agent_telemetry;
    INSERT INTO agent_heartbeats SELECT * FROM _old_agent_heartbeats;
    DROP TABLE _old_agent_telemetry;
    DROP TABLE _old_agent_tasks;
    DROP TABLE _old_agent_heartbeats;
    COMMIT;
    PRAGMA foreign_keys = ON;
  `);
}

/** Safe additive migration: bot_id TEXT NULL on agent_tasks (idempotent via PRAGMA table_info). */
function migrateAddBotIdColumn(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(agent_tasks)`).all() as Array<{ name: string }>;
  if (cols.some((c) => c.name === "bot_id")) return;
  db.exec(`ALTER TABLE agent_tasks ADD COLUMN bot_id TEXT NULL`);
}

/** Phase I additive migration: local_only INTEGER NOT NULL DEFAULT 0 on agent_role_configs. */
function migrateAddRoleLocalOnlyColumn(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(agent_role_configs)`).all() as Array<{ name: string }>;
  if (cols.some((c) => c.name === "local_only")) return;
  db.exec(`ALTER TABLE agent_role_configs ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0`);
}

export function getDb(dbPath?: string): DatabaseSync {
  const target = dbPath ?? process.env.AGENT_HUD_DB ?? DEFAULT_DB_PATH;
  if (target !== ":memory:" && singletonDb && singletonPath === target) {
    return singletonDb;
  }

  if (target !== ":memory:") {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }

  const db = new DatabaseSync(target);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");

  const schemaSql = fs.readFileSync(SCHEMA_PATH, "utf-8");
  db.exec(schemaSql);
  migrateSchemaIfNeeded(db, schemaSql);
  migrateAddBotIdColumn(db);
  migrateAddRoleLocalOnlyColumn(db);

  if (target !== ":memory:") {
    singletonDb = db;
    singletonPath = target;
  }
  return db;
}

export const CORE_ROLE_KEYS = ["aiva", "aiva_qa", "aiva_critic"] as const;

export function getRoleConfigsMap(
  dbPath?: string
): Record<string, { model: string; localOnly: boolean }> {
  const db = getDb(dbPath);
  const rows = db
    .prepare(`SELECT role_key, model, local_only FROM agent_role_configs ORDER BY role_key`)
    .all() as Array<{ role_key: string; model: string; local_only?: number }>;
  const out: Record<string, { model: string; localOnly: boolean }> = {};
  for (const r of rows) {
    out[String(r.role_key)] = {
      model: String(r.model),
      localOnly: Number(r.local_only ?? 0) === 1,
    };
  }
  return out;
}

function syncCoreRolesJsonMirror(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT role_key, model, local_only FROM agent_role_configs WHERE role_key IN ('aiva', 'aiva_qa', 'aiva_critic')`
    )
    .all() as Array<{ role_key: string; model: string; local_only?: number }>;
  const roles: Record<string, { model: string; local_only: boolean }> = {
    aiva: { model: DEFAULT_LOCAL_MODEL, local_only: false },
    aiva_qa: { model: DEFAULT_LOCAL_MODEL, local_only: false },
    aiva_critic: { model: DEFAULT_LOCAL_MODEL, local_only: false },
  };
  for (const r of rows) {
    const key = String(r.role_key);
    roles[key] = {
      model: String(r.model || DEFAULT_LOCAL_MODEL),
      local_only: Number(r.local_only ?? 0) === 1,
    };
  }
  writeRoleConfigsMirror(roles);
}

/**
 * Phase F + Phase I: single shared helper for 2-way model + local_only sync.
 * Mirrors Core Roles (`aiva`, `aiva_qa`, `aiva_critic`) to
 * `~/.gemini/orbit-role-configs.json` so `invoke-aiva.ps1` enforces `$roleLocalOnly`
 * even when the HUD web server is offline.
 */
export function upsertRoleConfig(
  roleKey: string,
  model: string,
  dbPathOrOpts?: string | { dbPath?: string; localOnly?: boolean }
): void {
  const dbPath =
    typeof dbPathOrOpts === "string" ? dbPathOrOpts : dbPathOrOpts?.dbPath;
  const localOnlyOpt =
    typeof dbPathOrOpts === "object" && dbPathOrOpts !== null
      ? dbPathOrOpts.localOnly
      : undefined;

  const target = dbPath ?? process.env.AGENT_HUD_DB ?? DEFAULT_DB_PATH;
  const db = getDb(dbPath);
  const existing = db
    .prepare(`SELECT local_only FROM agent_role_configs WHERE role_key = ?`)
    .get(roleKey) as { local_only?: number } | undefined;
  const localOnlyInt =
    localOnlyOpt !== undefined
      ? localOnlyOpt
        ? 1
        : 0
      : Number(existing?.local_only ?? 0) === 1
        ? 1
        : 0;

  db.prepare(
    `INSERT INTO agent_role_configs (role_key, model, local_only, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(role_key) DO UPDATE SET
       model = excluded.model,
       local_only = excluded.local_only,
       updated_at = excluded.updated_at`
  ).run(roleKey, model, localOnlyInt, new Date().toISOString());

  if (target !== ":memory:") {
    syncCoreRolesJsonMirror(db);
  }
}

/**
 * Task 3.4 (PM-5): remove a `bot:<slug>` (or role) model config so deleting a
 * bot never leaves an orphan row behind in `GET /api/models`.
 */
export function deleteRoleConfig(roleKey: string, dbPath?: string): void {
  const db = getDb(dbPath);
  db.prepare(`DELETE FROM agent_role_configs WHERE role_key = ?`).run(roleKey);
}

function mapTaskRow(row: Record<string, unknown>): AgentTask {
  return {
    id: String(row.id),
    parent_task_id: row.parent_task_id ? String(row.parent_task_id) : null,
    title: String(row.title),
    executor: row.executor as AgentName,
    tool_category: row.tool_category as AgentTask["tool_category"],
    command_payload: String(row.command_payload ?? ""),
    status: row.status as AgentTask["status"],
    risk_level: row.risk_level as AgentTask["risk_level"],
    matched_rules: safeJsonParse<MatchedRule[]>(String(row.matched_rules ?? "[]"), []),
    pid: row.pid !== null && row.pid !== undefined ? Number(row.pid) : null,
    started_at: String(row.started_at),
    finished_at: row.finished_at ? String(row.finished_at) : null,
    duration_ms:
      row.duration_ms !== null && row.duration_ms !== undefined
        ? Number(row.duration_ms)
        : null,
    bot_id: row.bot_id ? String(row.bot_id) : null,
  };
}

function mapTelemetryRow(row: Record<string, unknown>): AgentTelemetry {
  return {
    id: Number(row.id),
    task_id: row.task_id ? String(row.task_id) : null,
    source_agent: row.source_agent as AgentTelemetry["source_agent"],
    target_agent: row.target_agent as AgentTelemetry["target_agent"],
    event_type: row.event_type as AgentTelemetry["event_type"],
    speech_summary: String(row.speech_summary ?? ""),
    raw_payload: safeJsonParse<TelemetryPayload>(String(row.raw_payload ?? "{}"), {}),
    created_at: String(row.created_at),
  };
}

function mapMissionRow(row: Record<string, unknown>): AgentMission {
  const isPrivate = Number(row.is_private ?? 0) === 1;
  return {
    id: String(row.id),
    root_task_id: row.root_task_id ? String(row.root_task_id) : null,
    source_channel:
      row.source_channel === "antigravity" || row.source_channel === "opencode"
        ? row.source_channel
        : "orbit_ui",
    title: String(row.title ?? ""),
    user_prompt: isPrivate ? "" : String(row.user_prompt ?? ""),
    lead_target: String(row.lead_target ?? ""),
    lead_bot_id: row.lead_bot_id ? String(row.lead_bot_id) : null,
    lead_executor: (row.lead_executor as AgentName) || "aiva",
    lead_model: String(row.lead_model ?? ""),
    project_name: isPrivate ? null : row.project_name ? String(row.project_name) : null,
    working_dir: isPrivate ? "" : String(row.working_dir ?? ""),
    auto_consult: Number(row.auto_consult ?? 1) === 1,
    status: (row.status as AgentMission["status"]) || "running",
    current_step: Number(row.current_step ?? 1),
    total_steps: Number(row.total_steps ?? 1),
    step_label: String(row.step_label ?? ""),
    steps: safeJsonParse<MissionTrailStep[]>(String(row.steps_json ?? "[]"), []),
    report_md: isPrivate ? "" : String(row.report_md ?? ""),
    next_handoffs: isPrivate
      ? []
      : safeJsonParse<MissionNextHandoff[]>(String(row.next_handoffs_json ?? "[]"), []),
    is_private: isPrivate,
    started_at: String(row.started_at),
    finished_at: row.finished_at ? String(row.finished_at) : null,
    duration_ms:
      row.duration_ms !== null && row.duration_ms !== undefined
        ? Number(row.duration_ms)
        : null,
  };
}

function defaultHeartbeat(agent: AgentName): AgentHeartbeat {
  return {
    agent_name: agent,
    status: "offline",
    current_task_id: null,
    metrics: {},
    last_seen_at: new Date(0).toISOString(),
  };
}

export function getHudSnapshot(
  db: DatabaseSync,
  opts: { sinceId?: number; agent?: AgentName; limit?: number } = {}
): HudSnapshot {
  const sinceId = Number.isFinite(opts.sinceId) ? Number(opts.sinceId) : 0;
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);

  const taskRows = opts.agent
    ? (db
        .prepare(
          `SELECT * FROM agent_tasks WHERE executor = ? ORDER BY started_at DESC LIMIT 60`
        )
        .all(opts.agent) as Record<string, unknown>[])
    : (db
        .prepare(`SELECT * FROM agent_tasks ORDER BY started_at DESC LIMIT 60`)
        .all() as Record<string, unknown>[]);

  const telRows = opts.agent
    ? (db
        .prepare(
          `SELECT * FROM agent_telemetry
           WHERE id > ? AND (source_agent = ? OR target_agent = ?)
           ORDER BY id DESC LIMIT ?`
        )
        .all(sinceId, opts.agent, opts.agent, limit) as Record<string, unknown>[])
    : (db
        .prepare(
          `SELECT * FROM agent_telemetry WHERE id > ? ORDER BY id DESC LIMIT ?`
        )
        .all(sinceId, limit) as Record<string, unknown>[]);

  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM agent_telemetry`)
    .get() as { max_id: number };

  const hbRows = db
    .prepare(`SELECT * FROM agent_heartbeats`)
    .all() as Record<string, unknown>[];

  const roleConfigRows = db
    .prepare(`SELECT role_key, model FROM agent_role_configs ORDER BY role_key`)
    .all() as Array<{ role_key: string; model: string }>;
  const roleConfigs: Record<string, string> = {};
  for (const r of roleConfigRows) {
    roleConfigs[String(r.role_key)] = String(r.model);
  }

  const scoreRows = db
    .prepare(
      `SELECT role, AVG(score) AS avg_score, COUNT(*) AS cnt
       FROM agent_scores GROUP BY role ORDER BY role`
    )
    .all() as Array<{ role: string; avg_score: number; cnt: number }>;
  const scoreSummary: Record<string, { avgScore: number; count: number }> = {};
  for (const r of scoreRows) {
    scoreSummary[String(r.role)] = {
      avgScore: Math.round(Number(r.avg_score) * 10) / 10,
      count: Number(r.cnt),
    };
  }

  const heartbeats: Record<AgentName, AgentHeartbeat> = {
    antigravity: defaultHeartbeat("antigravity"),
    aiva: defaultHeartbeat("aiva"),
    aiva_chief: defaultHeartbeat("aiva_chief"),
    aiva_qa: defaultHeartbeat("aiva_qa"),
    aiva_critic: defaultHeartbeat("aiva_critic"),
  };

  const knownAgents = new Set<string>(Object.keys(heartbeats));
  for (const row of hbRows) {
    const name = String(row.agent_name) as AgentName;
    if (knownAgents.has(name)) {
      heartbeats[name] = {
        agent_name: name,
        status: row.status as AgentHeartbeat["status"],
        current_task_id: row.current_task_id ? String(row.current_task_id) : null,
        metrics: safeJsonParse(String(row.metrics ?? "{}"), {}),
        last_seen_at: String(row.last_seen_at),
      };
    }
  }

  let missionRows: Record<string, unknown>[] = [];
  try {
    reconcileOrphanMissions(db);
    missionRows = db
      .prepare(`SELECT * FROM agent_missions ORDER BY started_at DESC LIMIT 40`)
      .all() as Record<string, unknown>[];
  } catch {
    missionRows = [];
  }

  return {
    tasks: taskRows.map(mapTaskRow),
    telemetry: telRows.map(mapTelemetryRow).reverse(),
    heartbeats,
    maxTelemetryId: Number(maxRow?.max_id ?? 0),
    serverTime: new Date().toISOString(),
    roleConfigs,
    scoreSummary,
    missions: missionRows.map(mapMissionRow),
  };
}

/**
 * Heals any `agent_missions` row left in `running` / `awaiting_approval` when its
 * `root_task_id` in `agent_tasks` has already reached a terminal state (e.g. reaped
 * after a Windows inherited-pipe hang or across a server restart).
 */
export function reconcileOrphanMissions(db: DatabaseSync): number {
  const orphans = db
    .prepare(
      `SELECT m.id, m.started_at, m.steps_json,
              t.status AS task_status,
              t.finished_at AS task_finished_at,
              t.duration_ms AS task_duration_ms
       FROM agent_missions m
       JOIN agent_tasks t ON t.id = m.root_task_id
       WHERE m.status IN ('running', 'awaiting_approval')
         AND t.status IN ('completed', 'failed', 'killed', 'rejected')`
    )
    .all() as Array<{
    id: string;
    started_at: string;
    steps_json: string;
    task_status: string;
    task_finished_at: string | null;
    task_duration_ms: number | null;
  }>;

  if (orphans.length === 0) return 0;

  const nowIso = new Date().toISOString();
  for (const row of orphans) {
    const nextMissionStatus: AgentMission["status"] =
      row.task_status === "completed"
        ? "completed"
        : row.task_status === "killed" || row.task_status === "rejected"
          ? "killed"
          : "failed";
    const endIso = row.task_finished_at || nowIso;
    const stepStatus = nextMissionStatus === "completed" ? "done" : "failed";
    const stepLabel =
      nextMissionStatus === "completed"
        ? "ดำเนินการเสร็จสมบูรณ์"
        : nextMissionStatus === "killed"
          ? "ยกเลิกภารกิจโดยผู้ใช้"
          : "เซสชันสิ้นสุดการทำงานแล้ว (ปิดสถานะค้างอัตโนมัติ)";
    const patchedSteps = safeJsonParse<MissionTrailStep[]>(
      row.steps_json,
      []
    ).map((s) =>
      s.status === "running"
        ? {
            ...s,
            status: stepStatus as "done" | "failed",
            summary: stepLabel,
            finished_at: endIso,
          }
        : s
    );
    const durMs =
      typeof row.task_duration_ms === "number" && row.task_duration_ms >= 0
        ? row.task_duration_ms
        : Math.max(0, Date.parse(endIso) - (Date.parse(row.started_at) || Date.parse(endIso)));

    db.prepare(
      `UPDATE agent_missions
       SET status = ?,
           step_label = ?,
           steps_json = ?,
           finished_at = COALESCE(finished_at, ?),
           duration_ms = COALESCE(duration_ms, ?)
       WHERE id = ?`
    ).run(
      nextMissionStatus,
      stepLabel,
      JSON.stringify(patchedSteps),
      endIso,
      durMs,
      row.id
    );
  }
  return orphans.length;
}

export function applyTaskAction(
  db: DatabaseSync,
  taskId: string,
  action: TaskActionType,
  editedPayload?: string
): AgentTask | null {
  const existing = db
    .prepare(`SELECT * FROM agent_tasks WHERE id = ?`)
    .get(taskId) as Record<string, unknown> | undefined;

  if (!existing) return null;

  const now = new Date().toISOString();
  // Metadata-only private tasks: keep dialogue generic and never echo/persist payload text.
  const isPrivateTask = isPrivateTarget(
    null,
    `${String(existing.title ?? "")} ${String(existing.command_payload ?? "")}`
  ).isPrivate;
  let nextStatus: AgentTask["status"] = existing.status as AgentTask["status"];
  let nextPayload = String(existing.command_payload ?? "");
  let finishedAt: string | null = existing.finished_at
    ? String(existing.finished_at)
    : null;
  let nextRisk: AgentTask["risk_level"] = existing.risk_level as AgentTask["risk_level"];
  let nextMatchedRules: string = String(existing.matched_rules ?? "[]");
  let summary = "";

  if (action === "approve") {
    nextStatus = "running";
    summary = "User approved task execution";
  } else if (action === "edit") {
    nextStatus = "running";
    if (!isPrivateTask && typeof editedPayload === "string" && editedPayload.trim().length > 0) {
      // Task 2.3 (PM-2 / H-3): a user edit must NOT smuggle a high-risk
      // WatchGuard EDR command past the guardrail. Re-scan the edited payload;
      // on injection patterns or high-risk patterns keep the task in
      // awaiting_approval and upgrade risk instead of auto-running.
      const injectionReasons = scanForInjection(editedPayload);
      const scan = scanCommandText(editedPayload);
      nextPayload = editedPayload;
      if (injectionReasons.length > 0 || scan.risk_level === "high") {
        nextStatus = "awaiting_approval";
        nextRisk = "high";
        nextMatchedRules = JSON.stringify(scan.matched_rules);
        const ruleIds = scan.matched_rules.map((r) => r.id).join(", ");
        summary = `rule_alert: user edit held for approval — ${
          injectionReasons.join("; ") || ruleIds || "high-risk pattern"
        }`;
      } else {
        summary = "User edited command payload and approved execution";
      }
    } else {
      summary = isPrivateTask
        ? "User approved metadata-only task (payload kept redacted)"
        : "User edited command payload and approved execution";
    }
  } else if (action === "reject") {
    nextStatus = "rejected";
    finishedAt = now;
    summary = "User rejected high-risk task";
  } else if (action === "kill") {
    nextStatus = "killed";
    finishedAt = now;
    summary = "User triggered Force Kill on running task";
  }

  if (isPrivateTask) {
    nextPayload = "";
  }

  db.prepare(
    `UPDATE agent_tasks
     SET status = ?, command_payload = ?, finished_at = ?, risk_level = ?, matched_rules = ?
     WHERE id = ?`
  ).run(nextStatus, nextPayload, finishedAt, nextRisk, nextMatchedRules, taskId);

  if (action === "kill" || action === "reject") {
    try {
      const activeMissions = db
        .prepare(
          `SELECT id, started_at, steps_json FROM agent_missions
           WHERE (root_task_id = ? OR id = ?) AND status IN ('running', 'awaiting_approval')`
        )
        .all(taskId, taskId) as Array<{
        id: string;
        started_at: string;
        steps_json: string;
      }>;
      for (const mRow of activeMissions) {
        const parsedSteps = safeJsonParse<MissionTrailStep[]>(
          mRow.steps_json,
          []
        ).map((s) =>
          s.status === "running"
            ? {
                ...s,
                status: "failed" as const,
                summary: "หยุดการทำงานตามคำสั่งยกเลิกของผู้ใช้",
                finished_at: now,
              }
            : s
        );
        const durMs = Math.max(
          0,
          Date.now() - (Date.parse(mRow.started_at) || Date.now())
        );
        db.prepare(
          `UPDATE agent_missions
           SET status = 'killed',
               finished_at = COALESCE(finished_at, ?),
               duration_ms = COALESCE(duration_ms, ?),
               step_label = 'ยกเลิกภารกิจโดยผู้ใช้',
               steps_json = ?
           WHERE id = ?`
        ).run(now, durMs, JSON.stringify(parsedSteps), mRow.id);
      }
      db.prepare(
        `UPDATE agent_heartbeats
         SET status = 'idle', current_task_id = NULL
         WHERE current_task_id = ?`
      ).run(taskId);
    } catch {
      // ignore when table not initialized in isolated legacy mock
    }
  }

  db.prepare(
    `INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
     VALUES (?, 'user', ?, 'dialogue', ?, ?)`
  ).run(
    taskId,
    String(existing.executor),
    summary,
    JSON.stringify({ action, status: nextStatus })
  );

  const updated = db
    .prepare(`SELECT * FROM agent_tasks WHERE id = ?`)
    .get(taskId) as Record<string, unknown>;

  return mapTaskRow(updated);
}

// ---------------------------------------------------------------------------
// Mobile pairing & session helpers (Phase B B.1a)
// ---------------------------------------------------------------------------

const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_TTL_SECONDS_DEFAULT = 43200; // 12h
const MAX_STORED_SESSIONS = 500;
const MAX_STORED_ATTEMPTS = 1000;

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function nowIso(): string {
  return new Date().toISOString();
}

function isoFromNowMs(deltaMs: number): string {
  return new Date(Date.now() + deltaMs).toISOString();
}

/** Cap stored rows: keep only the newest `keep` sessions / attempts. */
function capPairingRows(db: DatabaseSync): void {
  db.prepare(
    `DELETE FROM agent_mobile_sessions
     WHERE session_id_hash NOT IN (
       SELECT session_id_hash FROM agent_mobile_sessions
       ORDER BY created_at DESC LIMIT ?
     )`
  ).run(MAX_STORED_SESSIONS);
  db.prepare(
    `DELETE FROM agent_pair_attempts
     WHERE id NOT IN (
       SELECT id FROM agent_pair_attempts ORDER BY id DESC LIMIT ?
     )`
  ).run(MAX_STORED_ATTEMPTS);
}

/**
 * Mint a short-lived pairing token. Returns the one-time `token` (24-hex,
 * shown once to the desktop UI) plus a 6-char `shortCode` for manual entry.
 * Only the SHA-256 hash is persisted. Expired tokens older than 1 day are pruned.
 */
export function createPairingToken(
  db: DatabaseSync,
  ttlSeconds = 300
): { token: string; shortCode: string; expiresAt: string } {
  const token = randomBytes(12).toString("hex");
  let shortCode = "";
  for (let i = 0; i < 6; i++) {
    shortCode += SHORT_CODE_ALPHABET[randomInt(0, SHORT_CODE_ALPHABET.length)];
  }
  const now = nowIso();
  const expiresAt = isoFromNowMs(ttlSeconds * 1000);
  db.prepare(
    `INSERT INTO agent_pairing_tokens (token_hash, short_code, created_at, expires_at)
     VALUES (?, ?, ?, ?)`
  ).run(sha256Hex(token), shortCode.toUpperCase(), now, expiresAt);
  // Prune expired tokens older than 1 day
  db.prepare(`DELETE FROM agent_pairing_tokens WHERE expires_at < ?`).run(
    isoFromNowMs(-86400 * 1000)
  );
  return { token, shortCode, expiresAt };
}

export type ClaimPairingResult =
  | { ok: true; sessionToken: string; expiresAt: string }
  | { ok: false; reason: "rate_limited" | "invalid_or_expired" };

/**
 * Claim a pairing token (by full token or 6-char short code) and mint a
 * mobile session. Rate-limited after 5 failed attempts from the same IP
 * within 10 minutes. Consumption is atomic (BEGIN IMMEDIATE + changes===1
 * guard) so concurrent replays fail.
 */
export function claimPairingToken(
  db: DatabaseSync,
  input: {
    token?: string;
    shortCode?: string;
    clientIp: string;
    deviceLabel?: string;
    sessionTtlSeconds?: number;
  }
): ClaimPairingResult {
  const { token, shortCode, clientIp, deviceLabel, sessionTtlSeconds } = input;
  const now = nowIso();

  // Rate limit: >= 5 failed attempts from this IP in the last 10 minutes
  const failRow = db
    .prepare(
      `SELECT COUNT(*) AS n FROM agent_pair_attempts
       WHERE client_ip = ? AND succeeded = 0 AND attempted_at > ?`
    )
    .get(clientIp, isoFromNowMs(-600 * 1000)) as { n: number | bigint } | undefined;
  if (Number(failRow?.n ?? 0) >= 5) {
    return { ok: false, reason: "rate_limited" };
  }

  // Match an unconsumed, unexpired token row by SHA-256(token) OR short_code
  const tokenHash = token ? sha256Hex(token) : null;
  const row = tokenHash
    ? (db
        .prepare(
          `SELECT token_hash FROM agent_pairing_tokens
           WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?`
        )
        .get(tokenHash, now) as { token_hash: string } | undefined)
    : shortCode
      ? (db
          .prepare(
            `SELECT token_hash FROM agent_pairing_tokens
             WHERE short_code = ? AND consumed_at IS NULL AND expires_at > ?`
          )
          .get(shortCode.toUpperCase(), now) as { token_hash: string } | undefined)
      : undefined;

  if (!row) {
    db.prepare(
      `INSERT INTO agent_pair_attempts (client_ip, attempted_at, succeeded) VALUES (?, ?, 0)`
    ).run(clientIp, now);
    capPairingRows(db);
    return { ok: false, reason: "invalid_or_expired" };
  }

  // Atomic consume + session mint
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = db
      .prepare(
        `UPDATE agent_pairing_tokens SET consumed_at = ?
         WHERE token_hash = ? AND consumed_at IS NULL`
      )
      .run(now, row.token_hash);
    if (Number(res.changes) !== 1) {
      // Concurrent replay: another caller already consumed this token
      db.exec("ROLLBACK");
      return { ok: false, reason: "invalid_or_expired" };
    }
    const sessionToken = randomBytes(32).toString("hex");
    const sessionTtl = sessionTtlSeconds ?? SESSION_TTL_SECONDS_DEFAULT;
    const sessionExpires = isoFromNowMs(sessionTtl * 1000);
    db.prepare(
      `INSERT INTO agent_mobile_sessions
         (session_id_hash, device_label, client_ip, created_at, expires_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(sha256Hex(sessionToken), deviceLabel ?? "", clientIp, now, sessionExpires, now);
    db.prepare(
      `INSERT INTO agent_pair_attempts (client_ip, attempted_at, succeeded) VALUES (?, ?, 1)`
    ).run(clientIp, now);
    db.exec("COMMIT");
    capPairingRows(db);
    return { ok: true, sessionToken, expiresAt: sessionExpires };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Verify a mobile session token; refreshes last_seen_at when valid. */
export function verifyMobileSession(db: DatabaseSync, sessionToken: string): boolean {
  const hash = sha256Hex(sessionToken);
  const now = nowIso();
  const row = db
    .prepare(
      `SELECT 1 FROM agent_mobile_sessions
       WHERE session_id_hash = ? AND revoked_at IS NULL AND expires_at > ?`
    )
    .get(hash, now);
  if (!row) return false;
  db.prepare(`UPDATE agent_mobile_sessions SET last_seen_at = ? WHERE session_id_hash = ?`).run(
    now,
    hash
  );
  return true;
}

/** List active (unrevoked, unexpired) mobile sessions — hashes never exposed. */
export function listActiveMobileSessions(db: DatabaseSync): MobileSessionInfo[] {
  const rows = db
    .prepare(
      `SELECT session_id_hash, device_label, client_ip, created_at, expires_at, last_seen_at
       FROM agent_mobile_sessions
       WHERE revoked_at IS NULL AND expires_at > ?
       ORDER BY last_seen_at DESC`
    )
    .all(nowIso()) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    idPrefix: String(r.session_id_hash).slice(0, 8),
    device_label: String(r.device_label),
    client_ip: String(r.client_ip),
    created_at: String(r.created_at),
    expires_at: String(r.expires_at),
    last_seen_at: String(r.last_seen_at),
  }));
}

/** Revoke all unrevoked mobile sessions; returns the number revoked. */
export function revokeAllMobileSessions(db: DatabaseSync): number {
  const res = db
    .prepare(`UPDATE agent_mobile_sessions SET revoked_at = ? WHERE revoked_at IS NULL`)
    .run(nowIso());
  return Number(res.changes);
}
