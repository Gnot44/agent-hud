import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { discoverAllowedWorkspaces } from "@/lib/workspaces";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Task 2.1 — Workspace Picker source. STRICTLY desktop-only: any request that
 * arrived through the --lan reverse proxy is hard-403'd (this path is NOT in
 * run-hud.mjs `isLanAllowedPath`). Returns the discovered safe workspaces.
 */
export async function GET(req: NextRequest) {
  const lanDenied = rejectIfLanRequest(req);
  if (lanDenied) return lanDenied;

  try {
    const workspaces = discoverAllowedWorkspaces();
    return NextResponse.json({ workspaces });
  } catch {
    // Discovery is best-effort — never crash the picker.
    return NextResponse.json({ workspaces: [] });
  }
}