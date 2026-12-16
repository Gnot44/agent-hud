import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  claimPairingToken,
  createPairingToken,
  getDb,
} from "@/lib/db";
import {
  HUD_CLIENT_IP_HEADER,
  HUD_LAN_COOKIE,
  HUD_LAN_GATEWAY_HEADER,
} from "@/lib/lan-auth";
import { GET as getTelemetry } from "@/app/api/telemetry/route";
import { GET as getMemory } from "@/app/api/memory/route";
import { POST as postPair } from "@/app/api/pair/route";
import { POST as postPairClaim } from "@/app/api/pair/claim/route";
import { POST as postDispatch } from "@/app/api/dispatch/route";
import { POST as postTaskAction } from "@/app/api/tasks/[id]/action/route";

const GATEWAY_SECRET = "a1b2c3d4e5f60718293a4b5c6d7e8f90".repeat(2); // 64 chars
const LAN_HOST = "192.168.1.50:3000";

let dbFile = "";

function lanHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET, ...extra };
}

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

describe("Phase B LAN auth (B.1b)", () => {
  beforeEach(() => {
    dbFile = path.join(
      os.tmpdir(),
      `agent-hud-lan-${Date.now()}-${Math.random()}.db`
    );
    process.env.AGENT_HUD_DB = dbFile;
    process.env.HUD_LAN_GATEWAY_SECRET = GATEWAY_SECRET;
    const db = getDb(dbFile);
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)
       VALUES ('task-1', 'ตรวจเส้นทาง', 'aiva', 'powershell', 'Get-NetRoute', 'running', 'low', 1234)`
    ).run();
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

  it("spoofed LAN gateway header without session cookie => 401 on read + mutation", async () => {
    // GET /api/telemetry via "gateway" with no paired cookie
    const readReq = new NextRequest("http://127.0.0.1:3000/api/telemetry", {
      headers: { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET },
    });
    const readRes = await getTelemetry(readReq);
    expect(readRes.status).toBe(401);
    expect(await readRes.json()).toEqual({
      error: "Mobile pairing required",
      code: "PAIRING_REQUIRED",
    });

    // POST /api/dispatch (allowLanSession route) — same 401
    const writeRes = await postDispatch(
      jsonReq("http://127.0.0.1:3000/api/dispatch", "POST", {
        target: "builder",
        prompt: "do the thing",
      }, { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET })
    );
    expect(writeRes.status).toBe(401);
    expect(await writeRes.json()).toEqual({
      error: "Mobile pairing required",
      code: "PAIRING_REQUIRED",
    });
  });

  it("bad gateway secret => 403 Forbidden gateway", async () => {
    const req = new NextRequest("http://127.0.0.1:3000/api/telemetry", {
      headers: {
        [HUD_LAN_GATEWAY_HEADER]: "wrong-secret-wrong-secret-wrong-secret-00",
      },
    });
    const res = await getTelemetry(req);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden gateway" });
  });

  it("desktop-only endpoints stay 403 even with valid gateway + paired cookie", async () => {
    // Mint a valid paired session directly via db helpers
    const db = getDb(dbFile);
    const { token } = createPairingToken(db, 300);
    const claim = claimPairingToken(db, { token, clientIp: "192.168.1.50" });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    const cookie = `${HUD_LAN_COOKIE}=${claim.sessionToken}`;

    // POST /api/pair (create) — desktop-only
    const createRes = await postPair(
      jsonReq("http://127.0.0.1:3000/api/pair", "POST", { action: "create" },
        { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET, cookie })
    );
    expect(createRes.status).toBe(403);
    expect(await createRes.json()).toEqual({ error: "Desktop-only endpoint" });

    // POST /api/pair (revoke_all) — desktop-only
    const revokeRes = await postPair(
      jsonReq("http://127.0.0.1:3000/api/pair", "POST", { action: "revoke_all" },
        { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET, cookie })
    );
    expect(revokeRes.status).toBe(403);
    expect(await revokeRes.json()).toEqual({ error: "Desktop-only endpoint" });

    // GET /api/memory — desktop-only
    const memRes = await getMemory(
      new NextRequest("http://127.0.0.1:3000/api/memory?scope=project", {
        headers: { [HUD_LAN_GATEWAY_HEADER]: GATEWAY_SECRET, cookie },
      })
    );
    expect(memRes.status).toBe(403);
    expect(await memRes.json()).toEqual({ error: "Desktop-only endpoint" });
  });

  it("full pairing flow: create (loopback) -> claim (LAN) -> cookie -> authorized LAN access", async () => {
    // 1. Loopback POST /api/pair create
    const createRes = await postPair(
      jsonReq("http://127.0.0.1:3000/api/pair", "POST", { action: "create" })
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      ok: boolean;
      pairUrl: string;
      shortCode: string;
      qrSvg: string;
    };
    expect(created.ok).toBe(true);
    expect(created.pairUrl).toContain("/mobile?p=");
    expect(created.qrSvg).toContain("<svg");
    const token = new URL(created.pairUrl).searchParams.get("p") as string;

    // 2. LAN claim sets the HttpOnly session cookie
    const claimRes = await postPairClaim(
      jsonReq(`http://${LAN_HOST}/api/pair/claim`, "POST", {
        token,
        deviceLabel: "Pixel 9",
      }, {
        ...lanHeaders({
          host: LAN_HOST,
          origin: `http://${LAN_HOST}`,
          [HUD_CLIENT_IP_HEADER]: "192.168.1.50",
        }),
      })
    );
    expect(claimRes.status).toBe(200);
    const setCookies = claimRes.headers.getSetCookie();
    const sessionCookie = setCookies.find((c) =>
      c.startsWith(`${HUD_LAN_COOKIE}=`)
    );
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie!.toLowerCase()).toContain("httponly");
    const sessionToken = sessionCookie!.split(";")[0].slice(
      `${HUD_LAN_COOKIE}=`.length
    );

    // 3. LAN read with session cookie => 200
    const telRes = await getTelemetry(
      new NextRequest(`http://${LAN_HOST}/api/telemetry`, {
        headers: {
          ...lanHeaders({ cookie: `${HUD_LAN_COOKIE}=${sessionToken}` }),
        },
      })
    );
    expect(telRes.status).toBe(200);

    // 4. LAN mutation with matching Origin + Host passes auth
    const actionRes = await postTaskAction(
      jsonReq(`http://${LAN_HOST}/api/tasks/task-1/action`, "POST", {
        action: "reject",
      }, {
        ...lanHeaders({
          host: LAN_HOST,
          origin: `http://${LAN_HOST}`,
          cookie: `${HUD_LAN_COOKIE}=${sessionToken}`,
        }),
      }),
      { params: Promise.resolve({ id: "task-1" }) }
    );
    expect(actionRes.status).toBe(200);
    const actionBody = (await actionRes.json()) as { ok: boolean };
    expect(actionBody.ok).toBe(true);

    // 5. Evil origin => 403
    const evilRes = await postTaskAction(
      jsonReq(`http://${LAN_HOST}/api/tasks/task-1/action`, "POST", {
        action: "reject",
      }, {
        ...lanHeaders({
          host: LAN_HOST,
          origin: "https://evil.example",
          cookie: `${HUD_LAN_COOKIE}=${sessionToken}`,
        }),
      }),
      { params: Promise.resolve({ id: "task-1" }) }
    );
    expect(evilRes.status).toBe(403);
    expect(await evilRes.json()).toEqual({
      error: "Forbidden LAN request origin",
    });
  });

  it("rate-limits the 6th bad claim from the same client IP (429)", async () => {
    const mk = () =>
      jsonReq(`http://${LAN_HOST}/api/pair/claim`, "POST", {
        token: "f".repeat(24),
      }, {
        ...lanHeaders({
          host: LAN_HOST,
          origin: `http://${LAN_HOST}`,
          [HUD_CLIENT_IP_HEADER]: "5.6.7.8",
        }),
      });

    for (let i = 0; i < 5; i++) {
      const res = await postPairClaim(mk());
      expect(res.status).toBe(401);
    }
    const limited = await postPairClaim(mk());
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as { code?: string };
    expect(body.code).toBe("RATE_LIMITED");
  });
});
