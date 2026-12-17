import { NextRequest, NextResponse } from "next/server";
import {
  getEphemeralDirectReply,
  listRecentEphemeralDirectReplies,
} from "@/lib/direct-api-runner";
import { rejectIfLanRequest } from "@/lib/lan-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Desktop-Only RAM-ephemeral Direct API response viewer for confidential
 * (`local_only` / `isPrivate`) dispatches. NEVER persisted to SQLite and
 * strictly blocked (`403`) over `--lan`.
 */
export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const taskId = String(req.nextUrl.searchParams.get("task_id") ?? "").trim();
  if (taskId) {
    const reply = getEphemeralDirectReply(taskId);
    if (!reply) {
      return NextResponse.json({ error: "ephemeral_reply_not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, reply });
  }

  return NextResponse.json({
    ok: true,
    replies: listRecentEphemeralDirectReplies(),
  });
}
