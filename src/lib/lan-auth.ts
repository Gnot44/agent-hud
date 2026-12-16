import { timingSafeEqual } from "node:crypto";
import os from "node:os";
import { NextRequest, NextResponse } from "next/server";
import { getDb, verifyMobileSession } from "./db";

export const HUD_LAN_COOKIE = "hud_lan_session";
export const HUD_LAN_GATEWAY_HEADER = "x-hud-lan-gateway";
export const HUD_CLIENT_IP_HEADER = "x-hud-client-ip";

const VIRTUAL_ADAPTER_RE = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Tailscale|ZeroTier|Docker|Loopback/i;

/**
 * Passively enumerate physical LAN IPv4 addresses (zero network probes).
 * Skips loopback/link-local, virtual adapters (WSL/Hyper-V/Docker/VPN...),
 * and sorts the most likely office/subnet ranges first.
 */
export function detectLanIpv4List(): string[] {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!addrs) continue;
    if (VIRTUAL_ADAPTER_RE.test(name)) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith("127.") || ip.startsWith("169.254.")) continue;
      out.push(ip);
    }
  }
  const rank = (ip: string): number => {
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 3;
  };
  return out.sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true })
  );
}

/** True when the request came through the --lan reverse proxy (run-hud.mjs). */
export function isLanGatewayRequest(req: NextRequest): boolean {
  return req.headers.has(HUD_LAN_GATEWAY_HEADER);
}

/** Constant-time check of the proxy-stamped gateway secret (min 32 chars). */
export function verifyGatewaySecret(req: NextRequest): boolean {
  const expected = process.env.HUD_LAN_GATEWAY_SECRET ?? "";
  if (expected.length < 32) return false;
  const provided = req.headers.get(HUD_LAN_GATEWAY_HEADER) ?? "";
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Desktop-only endpoints: hard 403 for anything arriving via the LAN gateway. */
export function rejectIfLanRequest(req: NextRequest): NextResponse | null {
  if (isLanGatewayRequest(req)) {
    return NextResponse.json({ error: "Desktop-only endpoint" }, { status: 403 });
  }
  return null;
}

/**
 * Read endpoints shared with mobile: loopback passes freely; LAN gateway
 * requests must present the gateway secret AND a valid paired session cookie.
 */
export function verifyLanReadOrLoopback(req: NextRequest): NextResponse | null {
  if (!isLanGatewayRequest(req)) return null;
  if (!verifyGatewaySecret(req)) {
    return NextResponse.json({ error: "Forbidden gateway" }, { status: 403 });
  }
  const sessionToken = req.cookies.get(HUD_LAN_COOKIE)?.value;
  if (!sessionToken || !verifyMobileSession(getDb(), sessionToken)) {
    return NextResponse.json(
      { error: "Mobile pairing required", code: "PAIRING_REQUIRED" },
      { status: 401 }
    );
  }
  return null;
}
