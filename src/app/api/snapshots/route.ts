import crypto from "node:crypto";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { isPrivateTarget } from "@/lib/privacy";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_KEEP = 25;
const MAX_BACKUPS_BYTES = 512 * 1024;

type FileAction = "added" | "modified" | "deleted";

interface SnapshotFileInput {
  path?: unknown;
  action?: unknown;
  kind?: unknown;
  before?: unknown;
  after?: unknown;
  after_sha256?: unknown;
  before_sha256?: unknown;
}

interface RawBackupEntry {
  sha256?: unknown;
  base64?: unknown;
  encoding?: unknown;
  content?: unknown;
}

function isSensitivePath(p: string): boolean {
  const base = p.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  return (
    base.startsWith(".env") ||
    base.includes("credentials") ||
    /\.(pem|key|pfx)$/.test(base)
  );
}

function isUnsafePath(p: string): boolean {
  if (!p || path.isAbsolute(p) || /^[a-zA-Z]:[\\/]/.test(p)) return true;
  return p.split(/[\\/]/).includes("..");
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf-8").digest("hex");
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).filter((l) => l.length > 0).length;
}

interface NormalizedFile {
  path: string;
  action: FileAction;
  before: string;
  after: string;
}

function normalizeFiles(raw: unknown): NormalizedFile[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedFile[] = [];
  for (const entry of raw as SnapshotFileInput[]) {
    const p = typeof entry.path === "string" ? entry.path : "";
    const action = typeof entry.action === "string" ? entry.action : "";
    if (!p || isUnsafePath(p) || isSensitivePath(p)) continue;
    if (action !== "added" && action !== "modified" && action !== "deleted") continue;
    out.push({
      path: p.replace(/\\/g, "/"),
      action,
      before: typeof entry.before === "string" ? entry.before : "",
      after: typeof entry.after === "string" ? entry.after : "",
    });
  }
  return out;
}

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const db = getDb();
  // Metadata-only listing: never ship raw backups_json bytes over the wire
  const rows = db
    .prepare(
      `SELECT id, task_id, executor, bot_id, project_name, is_private, file_count,
              lines_added, lines_deleted, files_json, undoable, undo_reason,
              reverted_at, created_at, length(backups_json) AS backups_bytes
       FROM agent_turn_snapshots
       ORDER BY created_at DESC
       LIMIT 50`
    )
    .all() as Array<Record<string, unknown>>;

  return NextResponse.json({
    snapshots: rows.map((r) => ({
      id: String(r.id),
      task_id: r.task_id ? String(r.task_id) : null,
      executor: String(r.executor),
      bot_id: r.bot_id ? String(r.bot_id) : null,
      project_name: String(r.project_name),
      is_private: Number(r.is_private) === 1,
      file_count: Number(r.file_count),
      lines_added: Number(r.lines_added),
      lines_deleted: Number(r.lines_deleted),
      files_json: String(r.files_json ?? "[]"),
      undoable: Number(r.undoable) === 1,
      undo_reason: String(r.undo_reason ?? ""),
      reverted_at: r.reverted_at ? String(r.reverted_at) : null,
      created_at: String(r.created_at),
      backups_bytes: Number(r.backups_bytes ?? 0),
    })),
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    task_id?: string | null;
    executor?: string;
    bot_id?: string | null;
    project_name?: string;
    project_dir?: string;
    files?: unknown;
    files_json?: unknown;
    backups_json?: unknown;
    file_count?: unknown;
    lines_added?: unknown;
    lines_deleted?: unknown;
    undoable?: unknown;
    undo_reason?: unknown;
    diff_preview?: string;
    is_private?: boolean | number | string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const files = normalizeFiles(body.files);
  const projectDir = typeof body.project_dir === "string" ? body.project_dir : "";
  const diffPreview = typeof body.diff_preview === "string" ? body.diff_preview.slice(0, 8000) : "";
  const executor =
    body.executor === "antigravity" ||
    body.executor === "aiva" ||
    body.executor === "aiva_chief" ||
    body.executor === "aiva_qa" ||
    body.executor === "aiva_critic"
      ? body.executor
      : "aiva";
  const botId = typeof body.bot_id === "string" && body.bot_id.trim() ? body.bot_id.trim().slice(0, 120) : null;
  const taskId = typeof body.task_id === "string" && body.task_id.trim() ? body.task_id.trim().slice(0, 64) : null;

  // Dual-contract support: accept PowerShell Send-TurnSnapshot { files_json, backups_json }
  // when `body.files` was not provided.
  let psEntries: Array<{
    path: string;
    action: FileAction;
    after_sha256: string;
    before_sha256?: string;
  }> = [];
  let psBackups: Record<string, { encoding: "base64" | "utf8"; content: string }> = {};
  const usingPsContract =
    files.length === 0 && body.files_json !== undefined;
  if (usingPsContract) {
    let rawFilesList: unknown = body.files_json;
    if (typeof rawFilesList === "string") {
      try {
        const parsed = JSON.parse(rawFilesList);
        rawFilesList = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        rawFilesList = [];
      }
    }
    if (Array.isArray(rawFilesList)) {
      for (const item of rawFilesList as SnapshotFileInput[]) {
        if (!item || typeof item !== "object") continue;
        const p = typeof item.path === "string" ? item.path : "";
        const actRaw =
          typeof item.action === "string"
            ? item.action
            : typeof item.kind === "string"
              ? item.kind
              : "";
        if (!p || isUnsafePath(p) || isSensitivePath(p)) continue;
        if (actRaw !== "added" && actRaw !== "modified" && actRaw !== "deleted") continue;
        psEntries.push({
          path: p.replace(/\\/g, "/"),
          action: actRaw,
          after_sha256: typeof item.after_sha256 === "string" ? item.after_sha256 : "",
          ...(typeof item.before_sha256 === "string"
            ? { before_sha256: item.before_sha256 }
            : {}),
        });
      }
    }
    let rawBackupsObj: unknown = body.backups_json;
    if (typeof rawBackupsObj === "string") {
      try {
        rawBackupsObj = JSON.parse(rawBackupsObj);
      } catch {
        rawBackupsObj = {};
      }
    }
    if (rawBackupsObj && typeof rawBackupsObj === "object" && !Array.isArray(rawBackupsObj)) {
      for (const [rawKey, val] of Object.entries(rawBackupsObj as Record<string, RawBackupEntry>)) {
        if (!rawKey || isUnsafePath(rawKey) || isSensitivePath(rawKey)) continue;
        if (!val || typeof val !== "object") continue;
        const normKey = rawKey.replace(/\\/g, "/");
        if (typeof val.base64 === "string") {
          psBackups[normKey] = { encoding: "base64", content: val.base64 };
          if (rawKey !== normKey) {
            psBackups[rawKey] = { encoding: "base64", content: val.base64 };
          }
        } else if (typeof val.content === "string") {
          const enc = val.encoding === "base64" ? "base64" : "utf8";
          psBackups[normKey] = { encoding: enc, content: val.content };
        }
      }
    }
  }

  const joinedFiles = usingPsContract
    ? psEntries.map((f) => f.path).join(" ")
    : files.map((f) => f.path).join(" ");
  const rawProjectName =
    typeof body.project_name === "string" ? body.project_name.trim() : "";
  const privacy = isPrivateTarget(
    projectDir || rawProjectName,
    `${joinedFiles} ${diffPreview}`
  );
  const explicitPriv =
    body.is_private === true ||
    body.is_private === 1 ||
    body.is_private === "1";
  const isPrivate = privacy.isPrivate || explicitPriv;

  const id = `snap-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const createdAt = new Date().toISOString();

  const db = getDb();

  if (isPrivate) {
    // Metadata-Only: zero file paths, zero diffs, zero backup bytes persisted
    db.prepare(
      `INSERT INTO agent_turn_snapshots
         (id, task_id, executor, bot_id, project_name, project_dir, is_private,
          file_count, lines_added, lines_deleted, files_json, diff_preview,
          backups_json, undoable, undo_reason, reverted_at, created_at)
       VALUES (?, ?, ?, ?, ?, '', 1, 0, 0, 0, '[]', '', '{}', 0, 'private_target', NULL, ?)`
    ).run(
      id,
      taskId,
      executor,
      botId,
      privacy.projectName ?? "private",
      createdAt
    );
    pruneSnapshots(db);
    return NextResponse.json({
      ok: true,
      id,
      is_private: true,
      undoable: 0,
      undo_reason: "private_target",
      file_count: 0,
    });
  }

  const projectName =
    (typeof body.project_name === "string" && body.project_name.trim()
      ? body.project_name.trim().slice(0, 180)
      : null) ?? privacy.projectName ?? "unknown";

  const effectiveFileCount = usingPsContract ? psEntries.length : files.length;
  const filesJson = usingPsContract
    ? JSON.stringify(psEntries)
    : JSON.stringify(
        files.map((f) => ({
          path: f.path,
          action: f.action,
          after_sha256: sha256(f.after),
          before_sha256: sha256(f.before),
        }))
      );
  let backupsJson: string;
  if (usingPsContract) {
    backupsJson = JSON.stringify(psBackups);
  } else {
    const backups: Record<string, { encoding: "utf8"; content: string }> = {};
    for (const f of files) {
      // Backup holds the PRE-turn state (before content); 'added' files restore by deletion
      backups[f.path] = { encoding: "utf8", content: f.before };
    }
    backupsJson = JSON.stringify(backups);
  }
  let undoable =
    usingPsContract && (body.undoable === false || body.undoable === 0) ? 0 : 1;
  let undoReason =
    usingPsContract && typeof body.undo_reason === "string"
      ? body.undo_reason.slice(0, 240)
      : "";
  if (effectiveFileCount === 0) {
    undoable = 0;
    undoReason = undoReason || "no_files_changed";
  } else if (Buffer.byteLength(backupsJson, "utf-8") > MAX_BACKUPS_BYTES) {
    backupsJson = "{}";
    undoable = 0;
    undoReason = "backups exceed 512KB cap";
  }

  const linesAdded = usingPsContract
    ? Math.max(0, Number(body.lines_added ?? 0) || 0)
    : files.reduce((sum, f) => sum + (f.action === "deleted" ? 0 : countLines(f.after)), 0);
  const linesDeleted = usingPsContract
    ? Math.max(0, Number(body.lines_deleted ?? 0) || 0)
    : files.reduce((sum, f) => sum + (f.action === "added" ? 0 : countLines(f.before)), 0);

  db.prepare(
    `INSERT INTO agent_turn_snapshots
       (id, task_id, executor, bot_id, project_name, project_dir, is_private,
        file_count, lines_added, lines_deleted, files_json, diff_preview,
        backups_json, undoable, undo_reason, reverted_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  ).run(
    id,
    taskId,
    executor,
    botId,
    projectName,
    projectDir,
    effectiveFileCount,
    linesAdded,
    linesDeleted,
    filesJson,
    diffPreview,
    backupsJson,
    undoable,
    undoReason,
    createdAt
  );
  pruneSnapshots(db);

  return NextResponse.json({
    ok: true,
    id,
    is_private: false,
    undoable,
    undo_reason: undoReason,
    file_count: effectiveFileCount,
    lines_added: linesAdded,
    lines_deleted: linesDeleted,
  });
}

function pruneSnapshots(db: ReturnType<typeof getDb>): void {
  // Self-prune: keep only the newest MAX_KEEP snapshots (no inbound FK, safe to delete)
  db.prepare(
    `DELETE FROM agent_turn_snapshots
     WHERE id NOT IN (
       SELECT id FROM agent_turn_snapshots ORDER BY created_at DESC, id DESC LIMIT ?
     )`
  ).run(MAX_KEEP);
}
