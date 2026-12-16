import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DEFAULT_AIVA_URL = "http://127.0.0.1:8000/v1";

function loadAivaBaseUrl(): string {
  const envUrl = process.env.AIVA_BASE_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, "");
  }
  try {
    const cfgPath = path.join(os.homedir(), ".config", "opencode", "opencode.json");
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as {
        provider?: { aiva?: { options?: { baseURL?: string } } };
      };
      const url = cfg.provider?.aiva?.options?.baseURL;
      if (typeof url === "string" && url.trim()) {
        return url.trim().replace(/\/+$/, "");
      }
    }
  } catch {
    // fallback to default
  }
  return DEFAULT_AIVA_URL;
}

function readAivaMetrics(db: ReturnType<typeof getDb>): Record<string, unknown> {
  const row = db
    .prepare(`SELECT metrics FROM agent_heartbeats WHERE agent_name = 'aiva'`)
    .get() as { metrics?: string } | undefined;
  if (!row?.metrics) return {};
  try {
    return JSON.parse(row.metrics) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req, { allowLanSession: true });
  if (denied) return denied;

  let body: { action?: string; test_url?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = body.action;
  if (
    action !== "check" &&
    action !== "fallback_antigravity" &&
    action !== "reset_fallback"
  ) {
    return NextResponse.json(
      { error: "Expected action: check | fallback_antigravity | reset_fallback" },
      { status: 400 }
    );
  }

  const db = getDb();
  const now = new Date().toISOString();
  const existing = readAivaMetrics(db);
  if (body.test_url) {
    if (!process.env.VITEST && process.env.NODE_ENV !== "test") {
      return NextResponse.json(
        { error: "test_url_forbidden_outside_test" },
        { status: 403 }
      );
    }
    try {
      const parsedTest = new URL(body.test_url);
      if (
        (parsedTest.protocol !== "http:" && parsedTest.protocol !== "https:") ||
        parsedTest.username ||
        parsedTest.password
      ) {
        return NextResponse.json({ error: "Invalid test_url" }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: "Invalid test_url" }, { status: 400 });
    }
  }
  const baseUrl = (body.test_url || loadAivaBaseUrl()).replace(/\/+$/, "");

  if (action === "fallback_antigravity") {
    const nextMetrics = {
      ...existing,
      server_url: baseUrl,
      fallback_mode: "antigravity_solo",
    };
    db.prepare(
      `INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
       VALUES ('aiva', 'offline', NULL, ?, ?)
       ON CONFLICT(agent_name) DO UPDATE SET metrics=excluded.metrics, last_seen_at=excluded.last_seen_at`
    ).run(JSON.stringify(nextMetrics), now);

    db.prepare(
      `INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
       VALUES (NULL, 'user', 'antigravity', 'dialogue', ?, ?, ?)`
    ).run(
      "⚡ ผู้ใช้เลือก: AIVA ออฟไลน์ → ให้ Antigravity รับงานทำเองได้เลย (Solo Mode)",
      JSON.stringify({ fallback_mode: "antigravity_solo", server_url: baseUrl }),
      now
    );

    return NextResponse.json({
      ok: true,
      fallback_mode: "antigravity_solo",
      server_url: baseUrl,
    });
  }

  if (action === "reset_fallback") {
    const nextMetrics = { ...existing, fallback_mode: null };
    db.prepare(
      `UPDATE agent_heartbeats SET metrics = ?, last_seen_at = ? WHERE agent_name = 'aiva'`
    ).run(JSON.stringify(nextMetrics), now);
    return NextResponse.json({ ok: true, fallback_mode: null });
  }

  // action === "check": single lightweight HTTP check (1.5s timeout, zero sweep)
  let reachable = false;
  let detail = "";
  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: "GET",
      signal: AbortSignal.timeout(1500),
    });
    reachable = res.status < 500;
    detail = reachable
      ? `AIVA server reachable (HTTP ${res.status})`
      : `AIVA server HTTP ${res.status}`;
  } catch (err) {
    reachable = false;
    detail = `AIVA server unreachable (${err instanceof Error ? err.message : "timeout"})`;
  }

  const nextStatus = reachable ? "idle" : "offline";
  const nextMetrics: Record<string, unknown> = {
    ...existing,
    server_reachable: reachable,
    server_url: baseUrl,
    last_error: reachable ? null : detail,
    fallback_mode: reachable ? null : (existing.fallback_mode ?? null),
  };

  db.prepare(
    `INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
     VALUES ('aiva', ?, NULL, ?, ?)
     ON CONFLICT(agent_name) DO UPDATE SET status=excluded.status, current_task_id=NULL, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at`
  ).run(nextStatus, JSON.stringify(nextMetrics), now);

  db.prepare(
    `INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
     VALUES (NULL, 'user', 'aiva', ?, ?, ?, ?)`
  ).run(
    reachable ? "dialogue" : "error",
    reachable
      ? `✅ เชื่อมต่อ AIVA (${baseUrl}) สำเร็จ — พร้อมรับงานแล้ว`
      : `🔌 ทดสอบเชื่อมต่อ AIVA (${baseUrl}) ไม่สำเร็จ — ยังออฟไลน์อยู่`,
    JSON.stringify({ reachable, detail, server_url: baseUrl }),
    now
  );

  return NextResponse.json({
    ok: true,
    reachable,
    status: nextStatus,
    detail,
    server_url: baseUrl,
    fallback_mode: nextMetrics.fallback_mode ?? null,
  });
}
