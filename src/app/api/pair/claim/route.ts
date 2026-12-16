import { NextRequest, NextResponse } from "next/server";
import { claimPairingToken, getDb } from "@/lib/db";
import {
  HUD_CLIENT_IP_HEADER,
  HUD_LAN_COOKIE,
  isLanGatewayRequest,
  verifyGatewaySecret,
} from "@/lib/lan-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const lan = isLanGatewayRequest(req);
  if (lan && !verifyGatewaySecret(req)) {
    return NextResponse.json({ error: "Forbidden gateway" }, { status: 403 });
  }

  const contentType = req.headers.get("content-type")?.trim().toLowerCase() ?? "";
  const userAgent = req.headers.get("user-agent") ?? "";
  if (
    contentType.startsWith("application/x-www-form-urlencoded") ||
    contentType.startsWith("multipart/form-data") ||
    (contentType.startsWith("text/plain") && userAgent.includes("Mozilla/"))
  ) {
    return NextResponse.json(
      { error: "Forbidden form submission content-type" },
      { status: 403 }
    );
  }

  if (lan) {
    const reqHost = req.headers.get("host")?.trim().toLowerCase() ?? "";
    const origin = req.headers.get("origin")?.trim() ?? "";
    const referer = req.headers.get("referer")?.trim() ?? "";
    const matches = (raw: string): boolean => {
      if (!raw || !reqHost) return false;
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        return parsed.host.toLowerCase() === reqHost;
      } catch {
        return false;
      }
    };
    if (!matches(origin) && !matches(referer)) {
      return NextResponse.json(
        { error: "Forbidden LAN request origin" },
        { status: 403 }
      );
    }
  }

  const clientIp = lan
    ? req.headers.get(HUD_CLIENT_IP_HEADER)?.trim() || "lan"
    : "127.0.0.1";

  let body: { token?: string; shortCode?: string; deviceLabel?: string } = {};
  try {
    body = (await req.json()) as { token?: string; shortCode?: string; deviceLabel?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const token = typeof body.token === "string" ? body.token.trim() : undefined;
  const shortCode =
    typeof body.shortCode === "string" ? body.shortCode.trim() : undefined;
  const deviceLabel =
    typeof body.deviceLabel === "string" ? body.deviceLabel.trim() : undefined;

  const result = claimPairingToken(getDb(), {
    token,
    shortCode,
    clientIp,
    deviceLabel: (deviceLabel || "Mobile Companion").slice(0, 48),
  });

  if (!result.ok) {
    if (result.reason === "rate_limited") {
      return NextResponse.json(
        { error: "Too many failed pairing attempts", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }
    return NextResponse.json(
      { error: "Invalid or expired pairing code", code: "INVALID_OR_EXPIRED" },
      { status: 401 }
    );
  }

  const res = NextResponse.json({ ok: true, expiresAt: result.expiresAt });
  res.cookies.set(HUD_LAN_COOKIE, result.sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 43200,
  });
  return res;
}
