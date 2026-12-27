import { NextRequest, NextResponse } from "next/server";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import { isLanGatewayRequest } from "@/lib/lan-auth";
import { executeDispatch, type DispatchBody } from "@/lib/dispatch-runner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const guard = verifyLocalMutationRequest(req, { allowLanSession: true });
  if (guard) return guard;

  let body: DispatchBody;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    body = parsed as DispatchBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Task 2.3 (X-1): a `working_dir` override or local file attachments are
  // desktop-only capabilities — blocked over LAN.
  if (isLanGatewayRequest(req)) {
    if (typeof body.working_dir === "string" && body.working_dir.trim() !== "") {
      return NextResponse.json(
        { error: "working_dir_override_desktop_only" },
        { status: 403 }
      );
    }
    if (Array.isArray(body.attachments) && body.attachments.length > 0) {
      return NextResponse.json(
        { error: "attachments_desktop_only" },
        { status: 403 }
      );
    }
  }

  const res = executeDispatch(body);
  return NextResponse.json(res.payload, { status: res.status });
}