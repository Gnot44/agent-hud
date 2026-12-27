import { NextRequest, NextResponse } from "next/server";
import { applyTaskAction, getDb } from "@/lib/db";
import { abortDirectApiTask } from "@/lib/direct-api-runner";
import { abortMissionByTaskOrMissionId } from "@/lib/mission-runner";
import { isLanGatewayRequest } from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import type { TaskActionType } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const VALID_ACTIONS = new Set<TaskActionType>(["approve", "edit", "reject", "kill"]);

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = verifyLocalMutationRequest(req, { allowLanSession: true });
  if (denied) return denied;

  const { id } = await context.params;
  let body: { action?: string; command_payload?: string } = {};
  try {
    body = (await req.json()) as { action?: string; command_payload?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body.action || !VALID_ACTIONS.has(body.action as TaskActionType)) {
    return NextResponse.json(
      { error: "Invalid action. Expected approve | edit | reject | kill" },
      { status: 400 }
    );
  }
  if (body.action === "edit" && isLanGatewayRequest(req)) {
    return NextResponse.json(
      { error: "edit_action_desktop_only" },
      { status: 403 }
    );
  }

  const db = getDb();
  const updated = applyTaskAction(
    db,
    id,
    body.action as TaskActionType,
    body.command_payload
  );

  if (!updated) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  if (body.action === "kill" || body.action === "reject") {
    abortDirectApiTask(id);
    abortMissionByTaskOrMissionId(id);
  }

  return NextResponse.json({ ok: true, task: updated });
}
