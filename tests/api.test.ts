import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { NextRequest } from "next/server";
import { getDb } from "../src/lib/db";
import { GET as getTelemetry } from "../src/app/api/telemetry/route";
import { GET as getStream } from "../src/app/api/stream/route";
import { POST as postAction } from "../src/app/api/tasks/[id]/action/route";
import { POST as postGuardrailCheck } from "../src/app/api/guardrail/check/route";
import { POST as postAivaHealth } from "../src/app/api/aiva/health/route";

let dbFile = "";

beforeEach(() => {
  dbFile = path.join(os.tmpdir(), `agent-hud-api-${Date.now()}-${Math.random()}.db`);
  process.env.AGENT_HUD_DB = dbFile;
  const db = getDb(dbFile);
  db.prepare(
    `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)
     VALUES ('task-1', 'ตรวจเส้นทาง', 'aiva', 'powershell', 'Get-NetRoute', 'running', 'low', 1234)`
  ).run();
  db.prepare(
    `INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
     VALUES ('task-1', 'antigravity', 'aiva', 'handoff', 'ส่งงานภาษาไทยสำเร็จ', '{"stdout":"ผ่าน 100%"}')`
  ).run();
});

afterEach(() => {
  delete process.env.AGENT_HUD_DB;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      if (fs.existsSync(dbFile + suffix)) fs.unlinkSync(dbFile + suffix);
    } catch {
      // ignore
    }
  }
});

describe("Next.js API routes", () => {
  it("GET /api/telemetry returns Thai UTF-8 data and supports filters", async () => {
    const req = new NextRequest("http://localhost:3000/api/telemetry?since_id=0&agent=aiva");
    const res = await getTelemetry(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.telemetry).toHaveLength(1);
    expect(data.telemetry[0].speech_summary).toBe("ส่งงานภาษาไทยสำเร็จ");
    expect(data.telemetry[0].raw_payload.stdout).toBe("ผ่าน 100%");
  });

  it("filters by agent=aiva_chief (OpenCode Desktop Chief) on GET /api/telemetry", async () => {
    const db = getDb(dbFile);
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
       VALUES ('chief-1', '[office-ops] Scanning Inbox', 'aiva_chief', 'api', '', 'running', 'low')`
    ).run();
    db.prepare(
      `INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload)
       VALUES ('chief-1', 'aiva_chief', 'aiva_chief', 'solo_work', '[office-ops] AIVA CHIEF • Scanning Inbox', '{"is_private":true}')`
    ).run();
    db.prepare(
      `INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
       VALUES ('aiva_chief', 'working', 'chief-1', '{"project_name":"office-ops","is_private":true}', ?)`
    ).run(new Date().toISOString());

    const req = new NextRequest("http://localhost:3000/api/telemetry?agent=aiva_chief");
    const res = await getTelemetry(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.tasks.every((t: { executor: string }) => t.executor === "aiva_chief")).toBe(true);
    expect(data.telemetry).toHaveLength(1);
    expect(data.telemetry[0].speech_summary).toBe("[office-ops] AIVA CHIEF • Scanning Inbox");
    expect(data.heartbeats.aiva_chief.status).toBe("working");
    expect(data.heartbeats.aiva_chief.metrics.project_name).toBe("office-ops");
  });

  it("POST /api/tasks/[id]/action validates action and updates status", async () => {
    const badReq = new NextRequest("http://localhost:3000/api/tasks/task-1/action", {
      method: "POST",
      body: JSON.stringify({ action: "invalid" }),
    });
    const badRes = await postAction(badReq, { params: Promise.resolve({ id: "task-1" }) });
    expect(badRes.status).toBe(400);

    const killReq = new NextRequest("http://localhost:3000/api/tasks/task-1/action", {
      method: "POST",
      body: JSON.stringify({ action: "kill" }),
    });
    const killRes = await postAction(killReq, { params: Promise.resolve({ id: "task-1" }) });
    expect(killRes.status).toBe(200);
    const body = await killRes.json();
    expect(body.ok).toBe(true);
    expect(body.task.status).toBe("killed");
  });

  it("GET /api/stream returns SSE content-type and emits initial snapshot frame", async () => {
    const controller = new AbortController();
    const req = new NextRequest("http://localhost:3000/api/stream", {
      signal: controller.signal,
    });
    const res = await getStream(req);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const first = await reader.read();
    controller.abort();
    const chunkText = new TextDecoder().decode(first.value);
    expect(chunkText).toContain("event: snapshot");
    expect(chunkText).toContain("ส่งงานภาษาไทยสำเร็จ");
  });

  it("blocks cross-origin CSRF POST requests while allowing localhost browser and CLI callers", async () => {
    const crossOriginAction = new NextRequest("http://127.0.0.1:3000/api/tasks/task-1/action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://external-site.example",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({ action: "approve" }),
    });
    const res1 = await postAction(crossOriginAction, { params: Promise.resolve({ id: "task-1" }) });
    expect(res1.status).toBe(403);

    const nullOriginCheck = new NextRequest("http://127.0.0.1:3000/api/guardrail/check", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "null",
      },
      body: JSON.stringify({ title: "test", command_payload: "git status" }),
    });
    const res2 = await postGuardrailCheck(nullOriginCheck);
    expect(res2.status).toBe(403);

    const formPostHealth = new NextRequest("http://127.0.0.1:3000/api/aiva/health", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "action=fallback_antigravity",
    });
    const res3 = await postAivaHealth(formPostHealth);
    expect(res3.status).toBe(403);

    const invalidSchemeHealth = new NextRequest("http://127.0.0.1:3000/api/aiva/health", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:3000",
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ action: "check", test_url: "ftp://127.0.0.1:21" }),
    });
    const res4 = await postAivaHealth(invalidSchemeHealth);
    expect(res4.status).toBe(400);

    const validLocalAction = new NextRequest("http://127.0.0.1:3000/api/tasks/task-1/action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:3000",
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ action: "approve" }),
    });
    const res5 = await postAction(validLocalAction, { params: Promise.resolve({ id: "task-1" }) });
    expect(res5.status).toBe(200);
  });
});
