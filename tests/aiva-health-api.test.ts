import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as postAivaHealth } from "../src/app/api/aiva/health/route";
import { POST as postGuardrailCheck } from "../src/app/api/guardrail/check/route";

describe("AIVA Health & Antigravity Solo Fallback API (/api/aiva/health)", () => {
  let dbPath: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    dbPath = path.join(os.tmpdir(), `hud-aiva-health-${Date.now()}-${Math.random()}.db`);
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
        // ignore Windows SQLite WAL handle lock
      }
    }
  });

  it("sets Antigravity Solo fallback mode and short-circuits guardrail check", async () => {
    const fbRes = await postAivaHealth(
      new NextRequest("http://localhost:3000/api/aiva/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "fallback_antigravity" }),
      })
    );
    const fbJson = await fbRes.json();
    expect(fbRes.status).toBe(200);
    expect(fbJson.fallback_mode).toBe("antigravity_solo");

    // Subsequent AIVA check returns fallback: "antigravity_solo" immediately
    const gateRes = await postGuardrailCheck(
      new NextRequest("http://localhost:3000/api/guardrail/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Smoke test",
          command_payload: "git status",
          executor: "aiva",
        }),
      })
    );
    const gateJson = await gateRes.json();
    expect(gateJson.allowed).toBe(false);
    expect(gateJson.fallback).toBe("antigravity_solo");
  });
});
