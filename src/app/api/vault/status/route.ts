import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function defaultPointerPath(): string {
  return path.join(os.homedir(), ".gemini", "bin", ".vault-path");
}

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  let vaultPath: string | null = null;
  try {
    const ptr = defaultPointerPath();
    if (fs.existsSync(ptr)) {
      const value = fs.readFileSync(ptr, "utf-8").trim();
      if (value) vaultPath = value;
    }
  } catch {
    // unreadable pointer file -> treat as unconfigured
  }
  return NextResponse.json({
    configured: vaultPath !== null,
    vaultPath,
    exists: vaultPath !== null && fs.existsSync(vaultPath),
  });
}
