import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { syncNotesFolderToVaultGit } from "@/lib/notes-vault";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  deleteVaultSkill,
  listVaultSkills,
  SKILL_CATEGORY_LABELS,
  writeVaultSkill,
  type SkillScope,
} from "@/lib/skills-vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const query = req.nextUrl.searchParams.get("q") ?? "";
  const scope = req.nextUrl.searchParams.get("scope") ?? "";
  const category = req.nextUrl.searchParams.get("category") ?? "";

  const { skills, totalCount, categories, bots, resolution } = listVaultSkills({
    query,
    scope,
    category,
  });

  return NextResponse.json({
    skills,
    total_count: totalCount,
    categories,
    category_labels: SKILL_CATEGORY_LABELS,
    bots,
    vault_configured: resolution.vaultConfigured,
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    action?: string;
    id?: string;
    create_only?: boolean;
    scope?: SkillScope;
    category?: string;
    owner_bot?: string;
    slug?: string;
    description?: string;
    content?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body.action === "sync_vault") {
    const synced = await syncNotesFolderToVaultGit();
    return NextResponse.json(synced, { status: synced.ok ? 200 : 500 });
  }

  const saved = writeVaultSkill({
    id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined,
    create_only: body.create_only === true,
    scope: body.scope,
    category: typeof body.category === "string" ? body.category : undefined,
    owner_bot: typeof body.owner_bot === "string" ? body.owner_bot : undefined,
    slug: typeof body.slug === "string" ? body.slug : undefined,
    description: typeof body.description === "string" ? body.description : "",
    content: typeof body.content === "string" ? body.content : "",
  });

  if (!saved.ok) {
    return NextResponse.json(
      { error: saved.error, reasons: saved.reasons },
      { status: saved.status }
    );
  }

  return NextResponse.json({
    ok: true,
    created: saved.created,
    skill: saved.skill,
    vault_configured: saved.resolution.vaultConfigured,
  });
}

export async function DELETE(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const id = req.nextUrl.searchParams.get("id") ?? "";
  const deleted = deleteVaultSkill(id);
  if (!deleted.ok) {
    return NextResponse.json(
      { error: deleted.error, ...(deleted.bots ? { bots: deleted.bots } : {}) },
      { status: deleted.status }
    );
  }

  return NextResponse.json({ ok: true, id: deleted.id, slug: deleted.slug });
}
