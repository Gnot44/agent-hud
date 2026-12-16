import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest, NextResponse } from "next/server";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const INIT_SCRIPT = path.join(process.cwd(), "scripts", "init-vault.mjs");

/**
 * POST /api/vault/init
 * Body (all optional): { targetPath?: string; pointerPath?: string; dry?: boolean }
 *
 * Delegates to scripts/init-vault.mjs (single source of truth for validation +
 * copy + git init + pointer write). Local-only and CSRF-guarded. `dry: true`
 * and a custom `pointerPath` allow testing without writing anything or
 * clobbering the user's real ~/.gemini/bin/.vault-path.
 */
export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: { targetPath?: unknown; pointerPath?: unknown; dry?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // empty/invalid body -> use defaults
  }

  const args = [INIT_SCRIPT, "--json"];
  if (typeof body.targetPath === "string" && body.targetPath.trim()) {
    args.push("--target", body.targetPath.trim());
  }
  if (typeof body.pointerPath === "string" && body.pointerPath.trim()) {
    args.push("--pointer-path", body.pointerPath.trim());
  }
  if (body.dry === true) args.push("--dry");

  try {
    const stdout = execFileSync(process.execPath, args, {
      encoding: "utf-8",
      timeout: 120_000,
    });
    const result = JSON.parse(stdout) as Record<string, unknown>;
    if (result.ok === false) {
      return NextResponse.json(
        { error: typeof result.error === "string" ? result.error : "vault init failed" },
        { status: 400 }
      );
    }
    return NextResponse.json(result);
  } catch (err) {
    const execErr = err as { stdout?: string; message?: string };
    if (typeof execErr.stdout === "string" && execErr.stdout.trim()) {
      try {
        const parsed = JSON.parse(execErr.stdout) as { error?: string };
        return NextResponse.json(
          { error: typeof parsed.error === "string" ? parsed.error : "vault init failed" },
          { status: 400 }
        );
      } catch {
        // fall through to generic error
      }
    }
    return NextResponse.json(
      { error: execErr.message ?? "vault init failed" },
      { status: 500 }
    );
  }
}
