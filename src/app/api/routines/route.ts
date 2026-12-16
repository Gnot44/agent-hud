import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  isLanGatewayRequest,
  rejectIfLanRequest,
  verifyLanReadOrLoopback,
} from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  createRoutine,
  deleteRoutine,
  ensureRoutineSchedulerStarted,
  listRoutines,
  runRoutineNow,
  toggleRoutine,
} from "@/lib/routines";
import type { RoutineScheduleKind } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RoutinesBody {
  action?: string;
  id?: string;
  enabled?: boolean;
  dry_run?: boolean;
  name?: string;
  target?: string;
  prompt?: string;
  working_dir?: string;
  schedule_kind?: RoutineScheduleKind;
  time_hm?: string;
  weekday?: number;
  interval_minutes?: number;
}

export async function GET(req: NextRequest) {
  const denied = verifyLanReadOrLoopback(req);
  if (denied) return denied;
  ensureRoutineSchedulerStarted();
  return NextResponse.json({
    routines: listRoutines(getDb(), {
      redactPrivateForLan: isLanGatewayRequest(req),
    }),
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req, { allowLanSession: true });
  if (denied) return denied;

  let body: RoutinesBody;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    body = parsed as RoutinesBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action : "";

  // Desktop-only actions: hard 403 for anything arriving via the LAN gateway.
  if (action === "create" || action === "delete") {
    const lanBlocked = rejectIfLanRequest(req);
    if (lanBlocked) return lanBlocked;
  }

  if (action === "create") {
    try {
      const routine = createRoutine(getDb(), {
        name: body.name as string,
        target: body.target as string,
        prompt: body.prompt as string,
        working_dir: body.working_dir,
        schedule_kind: body.schedule_kind as RoutineScheduleKind,
        time_hm: body.time_hm,
        weekday: body.weekday,
        interval_minutes: body.interval_minutes,
      });
      return NextResponse.json({ ok: true, routine }, { status: 201 });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid routine" },
        { status: 400 }
      );
    }
  }

  if (action === "toggle") {
    const routine = toggleRoutine(
      getDb(),
      String(body.id ?? ""),
      typeof body.enabled === "boolean" ? body.enabled : undefined
    );
    if (!routine) {
      return NextResponse.json({ error: "Routine not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, routine });
  }

  if (action === "run_now") {
    const res = runRoutineNow(getDb(), String(body.id ?? ""), {
      dryRun: Boolean(body.dry_run),
    });
    if (!res) {
      return NextResponse.json({ error: "Routine not found" }, { status: 404 });
    }
    const ok = res.dispatch.status < 300;
    return NextResponse.json(
      { ok, routine: res.routine, dispatch: res.dispatch.payload },
      { status: ok ? 200 : res.dispatch.status }
    );
  }

  if (action === "delete") {
    const deleted = deleteRoutine(getDb(), String(body.id ?? ""));
    if (!deleted) {
      return NextResponse.json({ error: "Routine not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}