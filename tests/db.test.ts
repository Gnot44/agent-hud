import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { getDb, getHudSnapshot, applyTaskAction } from "../src/lib/db";

const tempFiles: string[] = [];

afterEach(() => {
  for (const f of tempFiles.splice(0)) {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        if (fs.existsSync(f + suffix)) fs.unlinkSync(f + suffix);
      } catch {
        // ignore cleanup race
      }
    }
  }
});

describe("SQLite DB helper", () => {
  it("initializes all 11 tables and enables WAL mode on file DB", () => {
    const dbFile = path.join(os.tmpdir(), `agent-hud-test-${Date.now()}.db`);
    tempFiles.push(dbFile);
    const db = getDb(dbFile);
    const modeRow = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    expect(modeRow.journal_mode.toLowerCase()).toBe("wal");

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'agent_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual([
      "agent_heartbeats",
      "agent_missions",
      "agent_mobile_sessions",
      "agent_pair_attempts",
      "agent_pairing_tokens",
      "agent_role_configs",
      "agent_routines",
      "agent_scores",
      "agent_tasks",
      "agent_telemetry",
      "agent_turn_snapshots",
    ]);
    db.close();
  });

  it("filters telemetry by sinceId and agent and enforces limit", () => {
    const db = getDb(":memory:");
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
       VALUES ('t1', 'Check routes', 'aiva', 'powershell', 'Get-NetRoute', 'running', 'low')`
    ).run();

    const ins = db.prepare(
      `INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    ins.run("t1", "antigravity", "aiva", "handoff", "ส่งงานให้ AIVA ตรวจสอบ", '{"latency_ms":12}');
    ins.run("t1", "aiva", "aiva", "log_stream", "กำลังรันคำสั่ง", '{"stdout":"OK ไทย"}');
    ins.run("t1", "aiva", "antigravity", "dialogue", "เสร็จแล้วครับ", '{"exit_code":0}');

    const snapAll = getHudSnapshot(db, { limit: 200 });
    expect(snapAll.telemetry).toHaveLength(3);
    expect(snapAll.maxTelemetryId).toBe(3);

    const snapSince = getHudSnapshot(db, { sinceId: 1, agent: "aiva" });
    expect(snapSince.telemetry).toHaveLength(2);
    expect(snapSince.telemetry[0].raw_payload.stdout).toBe("OK ไทย");
    db.close();
  });

  it("rebuilds legacy DBs missing aiva_critic via transaction without losing rows", () => {
    const dbFile = path.join(os.tmpdir(), `agent-hud-legacy-${Date.now()}.db`);
    tempFiles.push(dbFile);
    const legacy = new DatabaseSync(dbFile);
    legacy.exec(`
      CREATE TABLE agent_tasks (
        id TEXT PRIMARY KEY,
        parent_task_id TEXT NULL REFERENCES agent_tasks(id),
        title TEXT NOT NULL,
        executor TEXT NOT NULL CHECK (executor IN ('antigravity', 'aiva', 'aiva_qa')),
        tool_category TEXT NOT NULL CHECK (tool_category IN ('plan', 'sql', 'api', 'powershell', 'script', 'file', 'network', 'deploy')),
        command_payload TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('pending', 'awaiting_approval', 'running', 'completed', 'failed', 'rejected', 'killed')),
        risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
        matched_rules TEXT NOT NULL DEFAULT '[]',
        pid INTEGER NULL,
        started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        finished_at TEXT NULL,
        duration_ms INTEGER NULL
      );
      CREATE TABLE agent_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NULL REFERENCES agent_tasks(id),
        source_agent TEXT NOT NULL CHECK (source_agent IN ('antigravity', 'aiva', 'aiva_qa', 'user', 'guardrail')),
        target_agent TEXT NOT NULL CHECK (target_agent IN ('antigravity', 'aiva', 'aiva_qa', 'user')),
        event_type TEXT NOT NULL CHECK (event_type IN ('solo_work', 'handoff', 'dialogue', 'log_stream', 'approval_req', 'rule_alert', 'error')),
        speech_summary TEXT NOT NULL DEFAULT '',
        raw_payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE agent_heartbeats (
        agent_name TEXT PRIMARY KEY CHECK (agent_name IN ('antigravity', 'aiva', 'aiva_qa')),
        status TEXT NOT NULL CHECK (status IN ('idle', 'working', 'awaiting_approval', 'error', 'offline')),
        current_task_id TEXT NULL,
        metrics TEXT NOT NULL DEFAULT '{}',
        last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
    legacy
      .prepare(
        `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
         VALUES ('legacy-qa', 'QA audit', 'aiva_qa', 'file', 'npm test', 'completed', 'low')`
      )
      .run();
    legacy
      .prepare(`INSERT INTO agent_heartbeats (agent_name, status) VALUES ('aiva_qa', 'idle')`)
      .run();
    legacy.close();

    const db = getDb(dbFile);
    const ddl = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'`)
      .get() as { sql: string };
    expect(ddl.sql).toContain("aiva_critic");

    const kept = db.prepare(`SELECT COUNT(*) AS c FROM agent_tasks`).get() as { c: number };
    expect(kept.c).toBe(1);

    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
       VALUES ('critic-1', '2nd opinion', 'aiva_critic', 'plan', 'review plan', 'running', 'low')`
    ).run();

    const snap = getHudSnapshot(db);
    expect(snap.heartbeats.aiva_critic.status).toBe("offline");
    db.close();
  });

  it("auto-migrates 4-agent legacy DB to include aiva_chief without losing rows", () => {
    const dbFile = path.join(os.tmpdir(), `agent-hud-chief-${Date.now()}.db`);
    tempFiles.push(dbFile);
    const legacy = new DatabaseSync(dbFile);
    legacy.exec(`
      CREATE TABLE agent_tasks (
        id TEXT PRIMARY KEY,
        parent_task_id TEXT NULL REFERENCES agent_tasks(id),
        title TEXT NOT NULL,
        executor TEXT NOT NULL CHECK (executor IN ('antigravity', 'aiva', 'aiva_qa', 'aiva_critic')),
        tool_category TEXT NOT NULL CHECK (tool_category IN ('plan', 'sql', 'api', 'powershell', 'script', 'file', 'network', 'deploy')),
        command_payload TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('pending', 'awaiting_approval', 'running', 'completed', 'failed', 'rejected', 'killed')),
        risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
        matched_rules TEXT NOT NULL DEFAULT '[]',
        pid INTEGER NULL,
        started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        finished_at TEXT NULL,
        duration_ms INTEGER NULL
      );
      CREATE TABLE agent_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NULL REFERENCES agent_tasks(id),
        source_agent TEXT NOT NULL CHECK (source_agent IN ('antigravity', 'aiva', 'aiva_qa', 'aiva_critic', 'user', 'guardrail')),
        target_agent TEXT NOT NULL CHECK (target_agent IN ('antigravity', 'aiva', 'aiva_qa', 'aiva_critic', 'user')),
        event_type TEXT NOT NULL CHECK (event_type IN ('solo_work', 'handoff', 'dialogue', 'log_stream', 'approval_req', 'rule_alert', 'error')),
        speech_summary TEXT NOT NULL DEFAULT '',
        raw_payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE agent_heartbeats (
        agent_name TEXT PRIMARY KEY CHECK (agent_name IN ('antigravity', 'aiva', 'aiva_qa', 'aiva_critic')),
        status TEXT NOT NULL CHECK (status IN ('idle', 'working', 'awaiting_approval', 'error', 'offline')),
        current_task_id TEXT NULL,
        metrics TEXT NOT NULL DEFAULT '{}',
        last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
    legacy
      .prepare(
        `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
         VALUES ('legacy-critic', '2nd opinion', 'aiva_critic', 'plan', 'review plan', 'completed', 'low')`
      )
      .run();
    legacy.close();

    const db = getDb(dbFile);
    const ddl = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'`)
      .get() as { sql: string };
    expect(ddl.sql).toContain("aiva_chief");

    const kept = db.prepare(`SELECT COUNT(*) AS c FROM agent_tasks`).get() as { c: number };
    expect(kept.c).toBe(1);

    // Chief executor now accepted by CHECK constraints
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
       VALUES ('chief-1', '[office-ops] Scanning Inbox', 'aiva_chief', 'api', '', 'running', 'low')`
    ).run();

    const snap = getHudSnapshot(db);
    expect(snap.heartbeats.aiva_chief.status).toBe("offline");
    expect(snap.tasks.find((t) => t.id === "chief-1")?.executor).toBe("aiva_chief");
    db.close();
  });

  it("keeps metadata-only private task actions free of payload echoes", () => {
    const db = getDb(":memory:");
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
       VALUES ('t-priv', '[office-ops] Creating Reply Draft', 'aiva_chief', 'file', '', 'awaiting_approval', 'medium')`
    ).run();

    const edited = applyTaskAction(db, "t-priv", "edit", "CONFIDENTIAL_EMAIL_BODY_12345");
    expect(edited?.status).toBe("running");
    expect(edited?.command_payload).toBe("");

    const blob = JSON.stringify(getHudSnapshot(db));
    expect(blob).not.toContain("CONFIDENTIAL_EMAIL_BODY_12345");
    expect(blob).toContain("metadata-only");
    db.close();
  });

  it("applies approve, edit, reject, and kill task actions correctly", () => {
    const db = getDb(":memory:");
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)
       VALUES ('t-gate', 'Risky Cmd', 'aiva', 'powershell', 'Remove-Item foo', 'awaiting_approval', 'high', 4321)`
    ).run();

    const edited = applyTaskAction(db, "t-gate", "edit", "Get-ChildItem foo");
    expect(edited?.status).toBe("running");
    expect(edited?.command_payload).toBe("Get-ChildItem foo");

    const killed = applyTaskAction(db, "t-gate", "kill");
    expect(killed?.status).toBe("killed");

    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
       VALUES ('t-rej', 'Bad Cmd', 'aiva', 'powershell', 'bad', 'awaiting_approval', 'high')`
    ).run();
    const rejected = applyTaskAction(db, "t-rej", "reject");
    expect(rejected?.status).toBe("rejected");

    expect(applyTaskAction(db, "missing", "approve")).toBeNull();
    db.close();
  });
});
