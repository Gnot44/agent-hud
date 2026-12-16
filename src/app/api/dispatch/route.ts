import { NextRequest, NextResponse } from "next/server";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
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

  const res = executeDispatch(body);
  return NextResponse.json(res.payload, { status: res.status });
}