import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  deleteSavedNote,
  listSavedNotes,
  saveNoteToVault,
  syncNotesFolderToVaultGit,
  updateSavedNote,
} from "@/lib/notes-vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const query = req.nextUrl.searchParams.get("q") ?? "";
  const tag = req.nextUrl.searchParams.get("tag") ?? "";
  const { notes, allTags, resolution } = listSavedNotes({ query, tag });

  return NextResponse.json({
    notes,
    tags: allTags,
    vault_configured: resolution.vaultConfigured,
    notes_dir: resolution.notesDir,
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    action?: string;
    id?: string;
    title?: string;
    content?: string;
    tags?: string[];
    source_bot?: string;
    project?: string;
    promoted_wiki_id?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body.action === "sync_vault") {
    const res = await syncNotesFolderToVaultGit();
    return NextResponse.json(res, { status: res.ok ? 200 : 500 });
  }

  if (body.action === "update") {
    const updated = updateSavedNote(typeof body.id === "string" ? body.id : "", {
      title: typeof body.title === "string" ? body.title : "",
      content: typeof body.content === "string" ? body.content : "",
      tags: Array.isArray(body.tags)
        ? body.tags.filter((t): t is string => typeof t === "string")
        : undefined,
      promoted_wiki_id:
        typeof body.promoted_wiki_id === "string"
          ? body.promoted_wiki_id
          : undefined,
    });
    if (!updated.ok) {
      return NextResponse.json(
        { error: updated.error, reasons: updated.reasons },
        { status: updated.error === "Note not found" ? 404 : 400 }
      );
    }
    return NextResponse.json({
      ok: true,
      note: updated.note,
      vault_configured: updated.resolution.vaultConfigured,
    });
  }

  const saved = saveNoteToVault({
    title: typeof body.title === "string" ? body.title : "",
    content: typeof body.content === "string" ? body.content : "",
    tags: Array.isArray(body.tags)
      ? body.tags.filter((t): t is string => typeof t === "string")
      : [],
    source_bot: typeof body.source_bot === "string" ? body.source_bot : "",
    project: typeof body.project === "string" ? body.project : "",
  });

  if (!saved.ok) {
    return NextResponse.json(
      { error: saved.error, reasons: saved.reasons },
      { status: 400 }
    );
  }

  return NextResponse.json({
    ok: true,
    note: saved.note,
    vault_configured: saved.resolution.vaultConfigured,
  });
}

export async function DELETE(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const id = req.nextUrl.searchParams.get("id") ?? "";
  const result = deleteSavedNote(id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error ?? "Delete failed" },
      { status: result.error === "Note not found" ? 404 : 400 }
    );
  }
  return NextResponse.json({ ok: true, id });
}
