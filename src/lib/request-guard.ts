import { NextRequest, NextResponse } from "next/server";
import { getDb, verifyMobileSession } from "./db";
import { HUD_LAN_COOKIE, isLanGatewayRequest, verifyGatewaySecret } from "./lan-auth";

const ALLOWED_LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function lanOriginMatches(rawUrl: string, reqHost: string): boolean {
  if (!rawUrl || rawUrl === "null") return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return parsed.host.toLowerCase() === reqHost;
  } catch {
    return false;
  }
}

function isAllowedLocalUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl === "null") return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return ALLOWED_LOCAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Protects state-mutating POST/DELETE routes against drive-by cross-site CSRF
 * while preserving local CLI callers (e.g. invoke-aiva.ps1).
 *
 * LAN gateway branch (opt-in per route via `allowLanSession`): requests stamped
 * by the --lan reverse proxy must present the gateway secret AND a valid paired
 * mobile session cookie, plus a same-host Origin/Referer. Desktop-only routes
 * keep the default `allowLanSession = false` and stay 100% blocked from LAN.
 */
export function verifyLocalMutationRequest(
  req: NextRequest,
  opts?: { allowLanSession?: boolean; allowMultipartWithHeader?: boolean }
): NextResponse | null {
  if (isLanGatewayRequest(req)) {
    if (opts?.allowLanSession !== true) {
      return NextResponse.json({ error: "Desktop-only endpoint" }, { status: 403 });
    }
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

    const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      return NextResponse.json(
        { error: "Forbidden cross-site request" },
        { status: 403 }
      );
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

    const reqHost = req.headers.get("host")?.trim().toLowerCase() ?? "";
    if (!reqHost) {
      return NextResponse.json(
        { error: "Forbidden LAN request origin" },
        { status: 403 }
      );
    }
    const origin = req.headers.get("origin")?.trim() ?? "";
    const referer = req.headers.get("referer")?.trim() ?? "";
    if (!origin && !referer) {
      return NextResponse.json(
        { error: "Forbidden LAN request origin" },
        { status: 403 }
      );
    }
    if (origin && !lanOriginMatches(origin, reqHost)) {
      return NextResponse.json(
        { error: "Forbidden LAN request origin" },
        { status: 403 }
      );
    }
    if (referer && !lanOriginMatches(referer, reqHost)) {
      return NextResponse.json(
        { error: "Forbidden LAN request origin" },
        { status: 403 }
      );
    }
    return null;
  }

  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return NextResponse.json(
      { error: "Forbidden cross-site request" },
      { status: 403 }
    );
  }

  const origin = req.headers.get("origin")?.trim();
  if (origin !== undefined && origin !== null && origin !== "") {
    if (!isAllowedLocalUrl(origin)) {
      return NextResponse.json(
        { error: "Forbidden request origin" },
        { status: 403 }
      );
    }
  }

  const referer = req.headers.get("referer")?.trim();
  if (referer !== undefined && referer !== null && referer !== "") {
    if (!isAllowedLocalUrl(referer)) {
      return NextResponse.json(
        { error: "Forbidden request referer" },
        { status: 403 }
      );
    }
  }

  const contentType = req.headers.get("content-type")?.trim().toLowerCase() ?? "";
  const userAgent = req.headers.get("user-agent") ?? "";
  const multipartAuthorized =
    opts?.allowMultipartWithHeader === true &&
    req.headers.get("x-orbit-upload") === "1";
  if (
    contentType.startsWith("application/x-www-form-urlencoded") ||
    (contentType.startsWith("multipart/form-data") && !multipartAuthorized) ||
    (contentType.startsWith("text/plain") && userAgent.includes("Mozilla/"))
  ) {
    return NextResponse.json(
      { error: "Forbidden form submission content-type" },
      { status: 403 }
    );
  }

  return null;
}
