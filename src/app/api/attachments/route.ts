import { NextRequest, NextResponse } from "next/server";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_DISPATCH,
  saveUploadedAttachment,
  type SavedAttachmentMeta,
} from "@/lib/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Desktop-only (`403` over `--lan`) file & clipboard-screenshot upload endpoint.
 * Stores files safely inside `<workingDir>/.orbit-attachments/` (git-ignored,
 * never `%TEMP%`) with pure-ASCII filenames and strict extension whitelisting.
 */
export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req, {
    allowMultipartWithHeader: true,
  });
  if (denied) return denied;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { error: "invalid_multipart_form" },
      { status: 400 }
    );
  }

  const workingDirRaw = formData.get("working_dir");
  const workingDir =
    typeof workingDirRaw === "string" ? workingDirRaw.trim() : "";

  const rawFiles = formData.getAll("files");
  const singleFile = formData.get("file");
  const fileEntries =
    rawFiles.length > 0 ? rawFiles : singleFile ? [singleFile] : [];

  if (fileEntries.length === 0) {
    return NextResponse.json({ error: "no_files_provided" }, { status: 400 });
  }
  if (fileEntries.length > MAX_ATTACHMENTS_PER_DISPATCH) {
    return NextResponse.json(
      {
        error: "too_many_files",
        max: MAX_ATTACHMENTS_PER_DISPATCH,
      },
      { status: 400 }
    );
  }

  const saved: SavedAttachmentMeta[] = [];
  for (const entry of fileEntries) {
    if (!entry || typeof entry === "string" || !("arrayBuffer" in entry)) {
      return NextResponse.json({ error: "invalid_file_entry" }, { status: 400 });
    }
    const blob = entry as File;
    if (blob.size > MAX_ATTACHMENT_BYTES) {
      return NextResponse.json(
        {
          error: "file_too_large",
          max_bytes: MAX_ATTACHMENT_BYTES,
          name: blob.name || "attachment",
        },
        { status: 413 }
      );
    }
    const buf = Buffer.from(await blob.arrayBuffer());
    try {
      const meta = saveUploadedAttachment({
        originalName: blob.name || "clipboard-screenshot",
        mimeType: blob.type || "",
        bytes: buf,
        workingDir,
      });
      saved.push(meta);
    } catch (err) {
      const code = err instanceof Error ? err.message : "upload_failed";
      const status = code === "file_too_large" ? 413 : 400;
      return NextResponse.json(
        { error: code, name: blob.name || "attachment" },
        { status }
      );
    }
  }

  return NextResponse.json({ ok: true, attachments: saved });
}
