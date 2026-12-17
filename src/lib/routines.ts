import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getDb } from "./db";
import { isPrivateTarget } from "./privacy";
import { resolveProjectPolicy } from "./projects-registry";
import { resolveBotsRoot, scanForInjection } from "./bots";
import { isSafeWorkingDirectory } from "./workspaces";
import { executeDispatch, parseBotFrontMatter } from "./dispatch-runner";
import type { AgentRoutine, RoutineScheduleKind } from "./types";

const TIME_HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SCHEDULE_KINDS: readonly string[] = ["daily", "weekdays", "weekly", "interval"];
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;
const REDACTED_PROMPT = "[PRIVATE • METADATA-ONLY]";

interface RoutineRow {
  id: string;
  name: string;
  target: string;
  prompt: string;
  working_dir: string;
  schedule_kind: string;
  time_hm: string;
  weekday: number;
  interval_minutes: number;
  enabled: number;
  is_private: number;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string | null;
  last_task_id: string | null;
  created_at: string;
  updated_at: string;
}

function mapRoutineRow(row: RoutineRow): AgentRoutine {
  return {
    id: String(row.id),
    name: String(row.name),
    target: String(row.target),
    prompt: String(row.prompt),
    working_dir: String(row.working_dir ?? ""),
    schedule_kind: row.schedule_kind as RoutineScheduleKind,
    time_hm: String(row.time_hm),
    weekday: Number(row.weekday),
    interval_minutes: Number(row.interval_minutes),
    enabled: Number(row.enabled) === 1,
    is_private: Number(row.is_private) === 1,
    last_run_at: row.last_run_at ?? null,
    next_run_at: row.next_run_at ?? null,
    last_status: row.last_status ?? null,
    last_task_id: row.last_task_id ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function getRoutineRow(db: DatabaseSync, id: string): RoutineRow | null {
  const row = db
    .prepare("SELECT * FROM agent_routines WHERE id = ?")
    .get(id) as RoutineRow | undefined;
  return row ?? null;
}

/**
 * Next local-time run as ISO string. `time_hm` is HH:MM local; `weekday` is
 * 0=Sunday..6=Saturday for `weekly`; `interval` fires every N minutes from
 * `fromDate` (5 min <= N <= 10080 min = 7 days).
 */
export function computeNextRunAt(
  spec: {
    schedule_kind: RoutineScheduleKind;
    time_hm: string;
    weekday: number;
    interval_minutes: number;
  },
  fromDate: Date = new Date()
): string {
  if (!TIME_HM_RE.test(spec.time_hm)) {
    throw new Error("Invalid time_hm (expected HH:MM)");
  }
  if (!SCHEDULE_KINDS.includes(spec.schedule_kind)) {
    throw new Error("Invalid schedule_kind");
  }
  if (spec.schedule_kind === "interval") {
    if (
      !Number.isInteger(spec.interval_minutes) ||
      spec.interval_minutes < 5 ||
      spec.interval_minutes > 10080
    ) {
      throw new Error("interval_minutes must be between 5 and 10080");
    }
    return new Date(fromDate.getTime() + spec.interval_minutes * 60_000).toISOString();
  }

  const [hh, mm] = spec.time_hm.split(":").map(Number);
  const candidate = new Date(fromDate);
  candidate.setHours(hh, mm, 0, 0);

  if (spec.schedule_kind === "daily") {
    if (candidate.getTime() <= fromDate.getTime()) {
      candidate.setDate(candidate.getDate() + 1);
    }
  } else if (spec.schedule_kind === "weekdays") {
    while (
      candidate.getTime() <= fromDate.getTime() ||
      candidate.getDay() === 0 ||
      candidate.getDay() === 6
    ) {
      candidate.setDate(candidate.getDate() + 1);
    }
  } else {
    // weekly
    if (
      !Number.isInteger(spec.weekday) ||
      spec.weekday < 0 ||
      spec.weekday > 6
    ) {
      throw new Error("weekday must be an integer between 0 and 6");
    }
    while (
      candidate.getTime() <= fromDate.getTime() ||
      candidate.getDay() !== spec.weekday
    ) {
      candidate.setDate(candidate.getDate() + 1);
    }
  }
  return candidate.toISOString();
}

/**
 * Privacy detection for a routine: private working dir/prompt (metadata-only
 * engine) OR a target bot whose bot.md is local_only or points at a private
 * working dir.
 */
export function detectRoutinePrivacy(
  target: string,
  workingDir: string,
  prompt: string
): boolean {
  if (isPrivateTarget(workingDir, prompt).isPrivate) return true;
  const slug = (target.startsWith("@") ? target.slice(1) : target).trim();
  if (!SLUG_RE.test(slug)) return false;
  try {
    const md = fs.readFileSync(
      path.join(resolveBotsRoot().root, slug, "bot.md"),
      "utf-8"
    );
    const fm = parseBotFrontMatter(md);
    if (fm.localOnly === true) return true;
    if (fm.workingDir && isPrivateTarget(fm.workingDir, prompt).isPrivate) {
      return true;
    }
  } catch {
    // Bot slug not found on disk — not private by itself.
  }
  return false;
}

export function listRoutines(
  db: DatabaseSync,
  opts?: { redactPrivateForLan?: boolean }
): AgentRoutine[] {
  const rows = db
    .prepare("SELECT * FROM agent_routines ORDER BY created_at ASC")
    .all() as unknown as RoutineRow[];
  return rows.map((row) => {
    const routine = mapRoutineRow(row);
    const shouldRedactForLan =
      routine.is_private ||
      resolveProjectPolicy(routine.working_dir, routine.prompt).policy ===
        "strict_local";
    if (opts?.redactPrivateForLan && shouldRedactForLan) {
      routine.prompt = REDACTED_PROMPT;
      routine.working_dir = "";
    }
    return routine;
  });
}

export function createRoutine(
  db: DatabaseSync,
  input: {
    name: string;
    target: string;
    prompt: string;
    working_dir?: string;
    schedule_kind: RoutineScheduleKind;
    time_hm?: string;
    weekday?: number;
    interval_minutes?: number;
  }
): AgentRoutine {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) {
    throw new Error("name is required (max 80 chars)");
  }
  const target = typeof input.target === "string" ? input.target.trim() : "";
  if (!target) throw new Error("target is required");
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt || prompt.length > 4000) {
    throw new Error("prompt is required (max 4000 chars)");
  }
  const workingDir =
    typeof input.working_dir === "string" ? input.working_dir.trim() : "";

  // Task 2.3 (X-5): routines are unattended prompts — block injection payloads
  // and dangerous working directories before any row is written.
  const routineInjectionReasons = scanForInjection(prompt);
  if (routineInjectionReasons.length > 0) {
    throw new Error(`unsafe_routine_prompt: ${routineInjectionReasons.join(", ")}`);
  }
  if (workingDir) {
    const safeDir = isSafeWorkingDirectory(workingDir);
    if (!safeDir.ok) {
      throw new Error(`unsafe_working_dir: ${safeDir.reason ?? "invalid_path"}`);
    }
  }

  const timeHm =
    typeof input.time_hm === "string" && input.time_hm ? input.time_hm : "08:30";
  const weekday = input.weekday === undefined ? 1 : input.weekday;
  const intervalMinutes =
    input.interval_minutes === undefined ? 60 : input.interval_minutes;

  // Validate the schedule upfront so bad time_hm / interval_minutes throw
  // cleanly before any row is written.
  computeNextRunAt({
    schedule_kind: input.schedule_kind,
    time_hm: timeHm,
    weekday,
    interval_minutes: intervalMinutes,
  });

  const now = new Date().toISOString();
  const id = randomUUID();
  const isPrivate = detectRoutinePrivacy(target, workingDir, prompt) ? 1 : 0;

  // HARD SAFETY RULE (Paused-by-Default): enabled = 0 and next_run_at = NULL
  // are hardcoded below — extra properties on `input` (e.g. enabled: true)
  // are deliberately ignored.
  db.prepare(
    `INSERT INTO agent_routines
       (id, name, target, prompt, working_dir, schedule_kind, time_hm, weekday,
        interval_minutes, enabled, is_private, last_run_at, next_run_at,
        last_status, last_task_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, NULL, NULL, ?, ?)`
  ).run(
    id,
    name,
    target,
    prompt,
    workingDir,
    input.schedule_kind,
    timeHm,
    weekday,
    intervalMinutes,
    isPrivate,
    now,
    now
  );

  const row = getRoutineRow(db, id);
  if (!row) throw new Error("Failed to persist routine");
  return mapRoutineRow(row);
}

export function toggleRoutine(
  db: DatabaseSync,
  id: string,
  enabled?: boolean,
  now: Date = new Date()
): AgentRoutine | null {
  const existing = getRoutineRow(db, id);
  if (!existing) return null;
  const current = mapRoutineRow(existing);
  const nextEnabled = typeof enabled === "boolean" ? enabled : !current.enabled;
  const nextRunAt = nextEnabled
    ? computeNextRunAt(
        { ...existing, schedule_kind: existing.schedule_kind as RoutineScheduleKind },
        now
      )
    : null;
  db.prepare(
    "UPDATE agent_routines SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?"
  ).run(nextEnabled ? 1 : 0, nextRunAt, now.toISOString(), id);
  const updated = getRoutineRow(db, id);
  if (!updated) return null;
  return mapRoutineRow(updated);
}

export function deleteRoutine(db: DatabaseSync, id: string): boolean {
  const res = db.prepare("DELETE FROM agent_routines WHERE id = ?").run(id);
  return Number(res.changes) === 1;
}

export function runRoutineNow(
  db: DatabaseSync,
  id: string,
  opts?: { dryRun?: boolean; now?: Date }
): { routine: AgentRoutine; dispatch: { status: number; payload: Record<string, unknown> } } | null {
  const row = getRoutineRow(db, id);
  if (!row) return null;
  const nowIso = (opts?.now ?? new Date()).toISOString();
  const res = executeDispatch({
    target: row.target,
    prompt: row.prompt,
    working_dir: row.working_dir || undefined,
    dry_run: opts?.dryRun,
  });
  db.prepare(
    "UPDATE agent_routines SET last_run_at = ?, last_status = ?, last_task_id = ?, updated_at = ? WHERE id = ?"
  ).run(
    nowIso,
    res.status < 300 ? "dispatched" : "error",
    typeof res.payload.task_id === "string" ? res.payload.task_id : null,
    nowIso,
    id
  );
  const updated = getRoutineRow(db, id);
  if (!updated) return null;
  return { routine: mapRoutineRow(updated), dispatch: res };
}

/**
 * Fire every enabled routine whose next_run_at has passed. Each row is claimed
 * atomically (BEGIN IMMEDIATE + guarded UPDATE) so concurrent ticks can never
 * double-fire the same occurrence.
 */
export function tickDueRoutines(
  db: DatabaseSync,
  opts?: { now?: Date; dryRun?: boolean }
): Array<{ routineId: string; ok: boolean; taskId: string | null }> {
  const now = opts?.now ?? new Date();
  const nowIso = now.toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM agent_routines
        WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?`
    )
    .all(nowIso) as unknown as RoutineRow[];

  const fired: Array<{ routineId: string; ok: boolean; taskId: string | null }> = [];
  for (const row of rows) {
    const nextIso = computeNextRunAt(
      { ...row, schedule_kind: row.schedule_kind as RoutineScheduleKind },
      now
    );
    // Atomic claim: only wins if the row is still enabled with the exact
    // next_run_at we read (prevents concurrent double-fire).
    let claimed = false;
    db.exec("BEGIN IMMEDIATE");
    try {
      const res = db
        .prepare(
          `UPDATE agent_routines
             SET last_run_at = ?, next_run_at = ?, last_status = 'running', updated_at = ?
           WHERE id = ? AND enabled = 1 AND next_run_at = ?`
        )
        .run(nowIso, nextIso, nowIso, row.id, row.next_run_at);
      claimed = Number(res.changes) === 1;
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // rollback best-effort
      }
      console.error("[routines] claim failed for", row.id, err);
      continue;
    }
    if (!claimed) continue;

    const dispatch = executeDispatch({
      target: row.target,
      prompt: row.prompt,
      working_dir: row.working_dir || undefined,
      dry_run: opts?.dryRun,
    });
    const ok = dispatch.status < 300;
    const taskId =
      typeof dispatch.payload.task_id === "string" ? dispatch.payload.task_id : null;
    db.prepare(
      "UPDATE agent_routines SET last_status = ?, last_task_id = ?, updated_at = ? WHERE id = ?"
    ).run(ok ? "dispatched" : "error", taskId, new Date().toISOString(), row.id);
    fired.push({ routineId: row.id, ok, taskId });
  }
  return fired;
}

/** 30s in-process scheduler tick (no-op under Vitest). */
export function ensureRoutineSchedulerStarted(): void {
  if (process.env.VITEST) return;
  const g = globalThis as Record<string, unknown>;
  if (g.__agentHudRoutineTimer) return;
  const timer = setInterval(() => {
    try {
      tickDueRoutines(getDb());
    } catch {
      // Scheduler tick is best-effort; the next tick retries.
    }
  }, 30_000);
  (timer as unknown as { unref?: () => void }).unref?.();
  g.__agentHudRoutineTimer = timer;
}