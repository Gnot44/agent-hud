import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { syncNotesFolderToVaultGit } from "@/lib/notes-vault";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import { syncWikiIndex } from "@/lib/wiki-index";
import {
  archiveMobileInboxNote,
  deleteWikiNote,
  listMobileInboxNotes,
  listWikiNotes,
  promoteSavedNoteToWiki,
  rebuildWikiArtifacts,
  setWikiNoteStatus,
  writeWikiNote,
  type WikiNoteStatus,
  type WikiNoteType,
  type WikiPrivacyTier,
} from "@/lib/wiki-parser";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const query = req.nextUrl.searchParams.get("q") ?? "";
  const project = req.nextUrl.searchParams.get("project") ?? "";
  const statusRaw = (req.nextUrl.searchParams.get("status") ?? "").trim();
  const includeInbox =
    req.nextUrl.searchParams.get("include_inbox") === "1" ||
    req.nextUrl.searchParams.get("include_inbox") === "true";

  const statusFilter: WikiNoteStatus | "" =
    statusRaw === "draft" || statusRaw === "verified" || statusRaw === "superseded"
      ? statusRaw
      : "";

  const { notes, projects, resolution } = listWikiNotes({
    query,
    project,
    status: statusFilter,
  });
  try {
    syncWikiIndex();
  } catch {
    // non-fatal index refresh
  }

  return NextResponse.json({
    notes,
    projects,
    ...(includeInbox ? { inbox: listMobileInboxNotes() } : {}),
    vault_configured: resolution.vaultConfigured,
    wiki_dir: resolution.wikiDir,
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    action?: string;
    id?: string;
    saved_note_id?: string;
    filename?: string;
    project?: string;
    slug?: string;
    title?: string;
    type?: WikiNoteType;
    privacy_tier?: WikiPrivacyTier;
    status?: WikiNoteStatus;
    supersedes?: string;
    aliases?: string[];
    tags?: string[];
    related?: string[];
    content?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body.action === "sync_vault") {
    try {
      rebuildWikiArtifacts();
      syncWikiIndex();
    } catch {
      // non-fatal pre-sync index update
    }
    const res = await syncNotesFolderToVaultGit();
    try {
      syncWikiIndex();
    } catch {
      // ignore
    }
    return NextResponse.json(res, { status: res.ok ? 200 : 500 });
  }

  if (body.action === "set_status") {
    const res = setWikiNoteStatus(typeof body.id === "string" ? body.id : "", {
      status: body.status,
      privacy_tier: body.privacy_tier,
      supersedes:
        typeof body.supersedes === "string" ? body.supersedes : undefined,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 404 });
    }
    syncWikiIndex();
    return NextResponse.json({ ok: true, note: res.note });
  }

  if (body.action === "promote_saved_note") {
    const promoted = promoteSavedNoteToWiki(
      typeof body.saved_note_id === "string" ? body.saved_note_id : "",
      {
        project: typeof body.project === "string" ? body.project : undefined,
        title: typeof body.title === "string" ? body.title : undefined,
        type: body.type,
        privacy_tier: body.privacy_tier,
        status: body.status ?? "verified",
        supersedes:
          typeof body.supersedes === "string" ? body.supersedes : undefined,
        aliases: Array.isArray(body.aliases)
          ? body.aliases.filter((a): a is string => typeof a === "string")
          : undefined,
        tags: Array.isArray(body.tags)
          ? body.tags.filter((t): t is string => typeof t === "string")
          : undefined,
        content: typeof body.content === "string" ? body.content : undefined,
      }
    );
    if (!promoted.ok) {
      return NextResponse.json(
        { error: promoted.error, reasons: promoted.reasons },
        { status: promoted.error === "Saved note not found" ? 404 : 400 }
      );
    }
    syncWikiIndex();
    return NextResponse.json({
      ok: true,
      note: promoted.note,
      already_promoted: promoted.alreadyPromoted,
    });
  }

  if (body.action === "archive_inbox") {
    const archived = archiveMobileInboxNote(
      typeof body.filename === "string" ? body.filename : ""
    );
    if (!archived.ok) {
      return NextResponse.json(
        { error: archived.error ?? "Archive failed" },
        { status: archived.error === "Inbox note not found" ? 404 : 400 }
      );
    }
    return NextResponse.json({ ok: true, filename: body.filename });
  }

  const saved = writeWikiNote({
    id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined,
    project: typeof body.project === "string" ? body.project : undefined,
    slug: typeof body.slug === "string" ? body.slug : undefined,
    title: typeof body.title === "string" ? body.title : "",
    type: body.type,
    privacy_tier: body.privacy_tier,
    status: body.status,
    supersedes: typeof body.supersedes === "string" ? body.supersedes : undefined,
    aliases: Array.isArray(body.aliases)
      ? body.aliases.filter((a): a is string => typeof a === "string")
      : [],
    tags: Array.isArray(body.tags)
      ? body.tags.filter((t): t is string => typeof t === "string")
      : [],
    related: Array.isArray(body.related)
      ? body.related.filter((r): r is string => typeof r === "string")
      : undefined,
    content: typeof body.content === "string" ? body.content : "",
  });

  if (!saved.ok) {
    return NextResponse.json(
      { error: saved.error, reasons: saved.reasons },
      { status: 400 }
    );
  }
  syncWikiIndex();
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
  const deleted = deleteWikiNote(id);
  if (!deleted.ok) {
    return NextResponse.json(
      { error: deleted.error ?? "Delete failed" },
      { status: deleted.error === "Wiki note not found" ? 404 : 400 }
    );
  }
  syncWikiIndex();
  return NextResponse.json({ ok: true, id });
}
