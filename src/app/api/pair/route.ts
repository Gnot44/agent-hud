import { NextRequest, NextResponse } from "next/server";
import {
  createPairingToken,
  getDb,
  listActiveMobileSessions,
  revokeAllMobileSessions,
  verifyMobileSession,
} from "@/lib/db";
import {
  HUD_LAN_COOKIE,
  detectLanIpv4List,
  isLanGatewayRequest,
  verifyGatewaySecret,
} from "@/lib/lan-auth";
import { generateQrSvg } from "@/lib/qr-svg";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  if (isLanGatewayRequest(req)) {
    if (!verifyGatewaySecret(req)) {
      return NextResponse.json({ error: "Forbidden gateway" }, { status: 403 });
    }
    const sessionToken = req.cookies.get(HUD_LAN_COOKIE)?.value;
    const paired = sessionToken
      ? verifyMobileSession(getDb(), sessionToken)
      : false;
    return NextResponse.json({ lanMode: true, paired });
  }

  return NextResponse.json({
    lanMode: process.env.HUD_LAN_MODE === "1",
    lanPort: Number(process.env.HUD_PORT || 3000),
    lanIps: detectLanIpv4List(),
    paired: true,
    activeSessions: listActiveMobileSessions(getDb()),
  });
}

export async function POST(req: NextRequest) {
  // Desktop-only: default allowLanSession = false keeps LAN gateway out.
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: { action?: string; baseUrl?: string };
  try {
    body = (await req.json()) as { action?: string; baseUrl?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body.action === "revoke_all") {
    const revokedCount = revokeAllMobileSessions(getDb());
    return NextResponse.json({ ok: true, revokedCount });
  }

  if (body.action !== "create") {
    return NextResponse.json(
      { error: "Expected action: create | revoke_all" },
      { status: 400 }
    );
  }

  let origin = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") origin = "";
    } catch {
      origin = "";
    }
  }
  if (!origin) {
    const ips = detectLanIpv4List();
    const port = Number(process.env.HUD_PORT || 3000);
    origin = ips.length > 0 ? `http://${ips[0]}:${port}` : `http://127.0.0.1:${port}`;
  }

  const { token, shortCode, expiresAt } = createPairingToken(getDb(), 300);
  const pairUrl = `${origin}/mobile?p=${token}`;
  const qrSvg = generateQrSvg(pairUrl);
  return NextResponse.json({ ok: true, pairUrl, shortCode, expiresAt, qrSvg });
}
