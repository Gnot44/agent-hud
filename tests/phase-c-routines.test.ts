import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { claimPairingToken, createPairingToken, getDb } from "@/lib/db";
import {
  HUD_LAN_COOKIE,
  HUD_LAN_GATEWAY_HEADER,
} from "@/lib/lan-auth";
import { GET as getRoutines, POST as postRoutines } from "@/app/api/routines/route";
import {
  computeNextRunAt,
  createRoutine,
  listRoutines,
  tickDueRoutines,
  toggleRoutine,
} from "@/lib/routines";

const GATEWAY_SECRET = "a1b2c3d4e5f60718293a4b5c6d7e8f90".repeat(2); // 64 chars
const LAN_HOST = "192.168.1.50:3000";

let dbFile = "";

function jsonReq(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(new URL(url, "http://127.0.0.1:3000"), {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function lanHeaders(cookie: string): Record<string, string> {
  return {
    [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET,
    cookie: `${HUD_LAN_COOKIE}=${cookie}`,
    host: LAN_HOST,
    origin: `http://${LAN_HOST}`,
  };
}

describe("Phase C C.2 routines (paused-by-default scheduler)", () => {
  beforeEach(() => {
    dbFile = path.join(
      os.tmpdir(),
      `agent-hud-routines-${Date.now()}-${Math.random()}.db`
    );
    process.env.AGENT_HUD_DB = dbFile;
    process.env.HUD_LAN_GATEWAY_SECRET = GATEWAY_SECRET;
    getDb(dbFile);
  });

  afterEach(() => {
    delete process.env.AGENT_HUD_DB;
    delete process.env.HUD_LAN_GATEWAY_SECRET;
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        if (fs.existsSync(dbFile + suffix)) fs.unlinkSync(dbFile + suffix);
      } catch {
        // ignore
      }
    }
  });

  it("create is paused-by-default even when the body claims enabled: true", async () => {
    const res = await postRoutines(
      jsonReq("http://127.0.0.1:3000/api/routines", "POST", {
        action: "create",
        name: "Morning Brief",
        target: "builder",
        prompt: "Summarize status",
        schedule_kind: "weekdays",
        time_hm: "08:30",
        enabled: true,
      })
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { ok: boolean; routine: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(body.routine.enabled).toBe(false);
    expect(body.routine.next_run_at).toBeNull();

    // Nothing is due while paused: the tick must fire zero routines.
    const fired = tickDueRoutines(getDb(), { dryRun: true });
    expect(fired).toHaveLength(0);
  });

  it("computeNextRunAt: Friday 09:00 weekdays@08:30 -> Monday 08:30; interval < 5 rejected", async () => {
    const from = new Date(2026, 11, 18, 9, 0, 0); // Fri 2026-12-18 09:00 local
    const next = computeNextRunAt(
      { schedule_kind: "weekdays", time_hm: "08:30", weekday: 1, interval_minutes: 60 },
      from
    );
    const expected = new Date(2026, 11, 21, 8, 30, 0, 0); // Mon 2026-12-21 08:30 local
    expect(next).toBe(expected.toISOString());

    expect(() =>
      computeNextRunAt({
        schedule_kind: "interval",
        time_hm: "08:30",
        weekday: 1,
        interval_minutes: 2,
      })
    ).toThrow("interval_minutes must be between 5 and 10080");

    const res = await postRoutines(
      jsonReq("http://127.0.0.1:3000/api/routines", "POST", {
        action: "create",
        name: "Too frequent",
        target: "builder",
        prompt: "ping",
        schedule_kind: "interval",
        interval_minutes: 2,
      })
    );
    expect(res.status).toBe(400);
  });

  it("toggle enables with next_run_at; tick fires once then re-tick fires zero", () => {
    const db = getDb();
    const created = createRoutine(db, {
      name: "Half-hourly ping",
      target: "builder",
      prompt: "ping",
      schedule_kind: "interval",
      interval_minutes: 30,
    });
    expect(created.enabled).toBe(false);
    expect(created.next_run_at).toBeNull();

    const t0 = new Date("2026-12-15T01:00:00.000Z");
    const enabled = toggleRoutine(db, created.id, true, t0);
    expect(enabled?.enabled).toBe(true);
    expect(enabled?.next_run_at).toBe(
      new Date("2026-12-15T01:30:00.000Z").toISOString()
    );

    // Advance past next_run_at: exactly one fire, dispatched, next run advanced.
    const t1 = new Date("2026-12-15T01:31:00.000Z");
    const fired = tickDueRoutines(db, { now: t1, dryRun: true });
    expect(fired).toHaveLength(1);
    expect(fired[0].routineId).toBe(created.id);
    expect(fired[0].ok).toBe(true);
    expect(fired[0].taskId).toBeTruthy();

    const after = listRoutines(db).find((r) => r.id === created.id);
    expect(after?.last_status).toBe("dispatched");
    expect(after?.last_run_at).toBe(t1.toISOString());
    expect(after?.next_run_at).toBe(
      new Date("2026-12-15T02:01:00.000Z").toISOString()
    );

    // Re-tick at the same instant: the advanced next_run_at is in the future.
    const refired = tickDueRoutines(db, { now: t1, dryRun: true });
    expect(refired).toHaveLength(0);
  });

  it("LAN boundary: create/delete are 403, GET redacts private, toggle/run_now succeed", async () => {
    // 1. Loopback create of a private routine (office-ops working dir).
    const createRes = await postRoutines(
      jsonReq("http://127.0.0.1:3000/api/routines", "POST", {
        action: "create",
        name: "Office Ops Sweep",
        target: "builder",
        prompt: "scan inbox",
        working_dir: "D:\\Pro-manage\\office-ops",
        schedule_kind: "daily",
        time_hm: "08:30",
      })
    );
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { routine: { id: string; is_private: boolean } })
      .routine;
    expect(created.is_private).toBe(true);

    // 2. Mint a paired LAN session directly via db helpers.
    const db = getDb();
    const { token } = createPairingToken(db, 300);
    const claim = claimPairingToken(db, { token, clientIp: "192.168.1.50" });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    const headers = lanHeaders(claim.sessionToken);

    // 3. LAN create + delete are desktop-only -> 403 even with valid session.
    const lanCreate = await postRoutines(
      jsonReq(`http://${LAN_HOST}/api/routines`, "POST", {
        action: "create",
        name: "Nope",
        target: "builder",
        prompt: "nope",
        schedule_kind: "daily",
      }, headers)
    );
    expect(lanCreate.status).toBe(403);
    expect(await lanCreate.json()).toEqual({ error: "Desktop-only endpoint" });

    const lanDelete = await postRoutines(
      jsonReq(`http://${LAN_HOST}/api/routines`, "POST", {
        action: "delete",
        id: created.id,
      }, headers)
    );
    expect(lanDelete.status).toBe(403);
    expect(await lanDelete.json()).toEqual({ error: "Desktop-only endpoint" });

    // 4. LAN GET -> 200 with metadata-only redaction of the private routine.
    const lanGet = await getRoutines(
      new NextRequest(`http://${LAN_HOST}/api/routines`, {
        headers: { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET, cookie: `${HUD_LAN_COOKIE}=${claim.sessionToken}` },
      })
    );
    expect(lanGet.status).toBe(200);
    const listed = ((await lanGet.json()) as { routines: Array<{ id: string; prompt: string; working_dir: string }> })
      .routines.find((r) => r.id === created.id);
    expect(listed).toBeDefined();
    expect(listed!.prompt).toBe("[PRIVATE • METADATA-ONLY]");
    expect(listed!.working_dir).toBe("");

    // 5. LAN toggle + run_now (dry run) are session-allowed -> 200.
    const lanToggle = await postRoutines(
      jsonReq(`http://${LAN_HOST}/api/routines`, "POST", {
        action: "toggle",
        id: created.id,
        enabled: true,
      }, headers)
    );
    expect(lanToggle.status).toBe(200);

    const lanRun = await postRoutines(
      jsonReq(`http://${LAN_HOST}/api/routines`, "POST", {
        action: "run_now",
        id: created.id,
        dry_run: true,
      }, headers)
    );
    expect(lanRun.status).toBe(200);
    const runBody = (await lanRun.json()) as { ok: boolean };
    expect(runBody.ok).toBe(true);
  });
});