import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import {
  deleteProjectPolicy,
  listManagedProjects,
  upsertProjectPolicy,
  type ProjectModelPolicy,
} from "@/lib/projects-registry";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  return NextResponse.json({
    projects: listManagedProjects(),
  });
}

export async function POST(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    path?: string;
    policy?: ProjectModelPolicy;
    metadata_only?: boolean;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  try {
    const saved = upsertProjectPolicy({
      path: String(body.path ?? ""),
      policy: (body.policy ?? "standard") as ProjectModelPolicy,
      metadata_only: body.metadata_only,
    });
    return NextResponse.json({ ok: true, project: saved });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "project_policy_error";
    if (msg.startsWith("invalid_project_path:")) {
      return NextResponse.json(
        { error: "invalid_project_path", reason: msg.split(":")[1] ?? "unsafe" },
        { status: 400 }
      );
    }
    if (msg.startsWith("seed_project_floor_violation")) {
      return NextResponse.json(
        { error: "seed_project_floor_violation", message: msg },
        { status: 400 }
      );
    }
    if (msg.startsWith("invalid_project_policy:")) {
      return NextResponse.json(
        { error: "invalid_project_policy", message: msg },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const targetPath = String(req.nextUrl.searchParams.get("path") ?? "").trim();
  if (!targetPath) {
    return NextResponse.json({ error: "path query parameter is required" }, { status: 400 });
  }
  const deleted = deleteProjectPolicy(targetPath);
  return NextResponse.json({ ok: true, deleted });
}
