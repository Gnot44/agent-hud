import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { applyTaskAction, getDb } from "../src/lib/db";
import { GET, POST } from "../src/app/api/guardrail/check/route";

describe("Pre-Execution Guardrail Gate API (/api/guardrail/check)", () => {
  let tmpDir: string;
  let dbPath: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    tmpDir = os.tmpdir();
    dbPath = path.join(tmpDir, `hud-guardrail-${Date.now()}-${Math.random()}.db`);
    prevEnv = process.env.AGENT_HUD_DB;
    process.env.AGENT_HUD_DB = dbPath;
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.AGENT_HUD_DB;
    else process.env.AGENT_HUD_DB = prevEnv;
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        if (fs.existsSync(dbPath + suffix)) fs.unlinkSync(dbPath + suffix);
      } catch {
        // ignore Windows SQLite WAL handle lock on process exit
      }
    }
  });

  it("allows benign AIVA tasks immediately without creating an approval pause", async () => {
    const req = new NextRequest("http://localhost:3000/api/guardrail/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Inspect git status",
        command_payload: "Check git status and run npm test",
      }),
    });
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.allowed).toBe(true);
    expect(json.risk_level).toBe("low");
    expect(json.task_id).toBeNull();
  });

  it("accepts executor aiva_critic and pauses Critic tasks awaiting approval", async () => {
    const req = new NextRequest("http://localhost:3000/api/guardrail/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Critic force push",
        command_payload: "git push --force origin main",
        executor: "aiva_critic",
      }),
    });
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.allowed).toBe(false);
    expect(json.task_id).toBeTruthy();

    const db = getDb(dbPath);
    const task = db
      .prepare("SELECT executor FROM agent_tasks WHERE id = ?")
      .get(json.task_id) as { executor: string };
    expect(task.executor).toBe("aiva_critic");
    const hb = db
      .prepare("SELECT status FROM agent_heartbeats WHERE agent_name = 'aiva_critic'")
      .get() as { status: string };
    expect(hb.status).toBe("awaiting_approval");
    db.close();
  });

  it("accepts executor aiva_chief and pauses Chief tasks awaiting approval", async () => {
    const req = new NextRequest("http://localhost:3000/api/guardrail/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Chief force push",
        command_payload: "git push --force origin main",
        executor: "aiva_chief",
        working_dir: "D:\\Pro-manage\\fleet-pm",
      }),
    });
    const res = await POST(req);
    const json = await res.json();
    expect(json.allowed).toBe(false);
    expect(json.task_id).toBeTruthy();

    const db = getDb(dbPath);
    const task = db
      .prepare("SELECT executor FROM agent_tasks WHERE id = ?")
      .get(json.task_id) as { executor: string };
    expect(task.executor).toBe("aiva_chief");
    const hb = db
      .prepare("SELECT status FROM agent_heartbeats WHERE agent_name = 'aiva_chief'")
      .get() as { status: string };
    expect(hb.status).toBe("awaiting_approval");
    db.close();
  });

  it("pauses private-project tasks with zero secret bytes and empty payload for SafePrompt", async () => {
    const postReq = new NextRequest("http://localhost:3000/api/guardrail/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Draft reply Subject: Secret Quote",
        command_payload:
          "node outlook-inbox.mjs --reply-draft CONFIDENTIAL_EMAIL_BODY_12345 && git push --force origin main",
        executor: "aiva_chief",
        working_dir: "D:\\Pro-manage\\office-ops",
      }),
    });
    const postRes = await POST(postReq);
    const created = await postRes.json();
    expect(created.allowed).toBe(false);
    expect(created.risk_level).toBe("high");
    expect(created.task_id).toBeTruthy();

    const db = getDb(dbPath);
    const task = db
      .prepare("SELECT title, command_payload FROM agent_tasks WHERE id = ?")
      .get(created.task_id) as { title: string; command_payload: string };
    expect(task.title).toBe("[office-ops] Guardrail Check");
    expect(task.command_payload).toBe("");

    // invoke-aiva.ps1 polls GET: payload "" means its original $SafePrompt stays intact
    const poll = await GET(
      new NextRequest(`http://localhost:3000/api/guardrail/check?task_id=${created.task_id}`)
    );
    const polled = await poll.json();
    expect(polled.status).toBe("awaiting_approval");
    expect(polled.command_payload).toBe("");

    for (const table of ["agent_tasks", "agent_telemetry", "agent_heartbeats"]) {
      const rows = db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
      const blob = JSON.stringify(rows);
      expect(blob, table).not.toContain("CONFIDENTIAL_EMAIL_BODY_12345");
      expect(blob, table).not.toContain("Secret Quote");
      expect(blob, table).not.toContain("outlook-inbox.mjs");
    }
    db.close();
  });

  it("pauses high-risk AIVA tasks and unlocks when operator approves on HUD", async () => {
    const postReq = new NextRequest("http://localhost:3000/api/guardrail/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Dangerous cleanup",
        command_payload: "rm -rf /etc/config/backup && git push --force origin main",
      }),
    });
    const postRes = await POST(postReq);
    const created = await postRes.json();
    expect(created.allowed).toBe(false);
    expect(created.risk_level).toBe("high");
    expect(created.task_id).toBeTruthy();

    // Poll while still awaiting_approval
    const poll1 = await GET(
      new NextRequest(`http://localhost:3000/api/guardrail/check?task_id=${created.task_id}`)
    );
    expect((await poll1.json()).status).toBe("awaiting_approval");

    // Operator clicks Edit & Allow on HUD
    const db = getDb(dbPath);
    applyTaskAction(db, created.task_id, "edit", "ls -la /etc/config");

    const poll2 = await GET(
      new NextRequest(`http://localhost:3000/api/guardrail/check?task_id=${created.task_id}`)
    );
    const updated = await poll2.json();
    expect(updated.status).toBe("running");
    expect(updated.command_payload).toBe("ls -la /etc/config");
  });
});
