import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface SnapshotFileEntry {
  path?: unknown;
  action?: unknown;
  kind?: unknown;
  after_sha256?: unknown;
  before_sha256?: unknown;
}

interface BackupEntry {
  encoding?: unknown;
  content?: unknown;
  base64?: unknown;
}

function lookupBackupBuffer(
  backups: Record<string, BackupEntry>,
  rel: string
): Buffer | null {
  const norm = rel.replace(/\\/g, "/");
  const win = rel.replace(/\//g, "\\");
  const entry = backups[rel] ?? backups[norm] ?? backups[win];
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.content === "string") {
    return Buffer.from(entry.content, entry.encoding === "base64" ? "base64" : "utf-8");
  }
  if (typeof entry.base64 === "string") {
    return Buffer.from(entry.base64, "base64");
  }
  return null;
}

interface Conflict {
  path: string;
  reason: string;
}

function sha256File(absPath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

/**
 * Symlink-safe child resolution: walks every path component from the real
 * project root and refuses any segment that is a symbolic link, an absolute
 * path, a drive-qualified path, or contains '..'.
 */
function resolveSafeChild(rootReal: string, rel: string): string | null {
  if (!rel || path.isAbsolute(rel) || /^[a-zA-Z]:[\\/]/.test(rel)) return null;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes("..")) return null;
  let current = rootReal;
  for (const part of parts) {
    const next = path.join(current, part);
    try {
      const st = fs.lstatSync(next);
      if (st.isSymbolicLink()) return null;
    } catch {
      // Component does not exist yet: fine for 'added'/'deleted' restores
    }
    current = next;
  }
  return path.join(rootReal, rel);
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const { id } = await ctx.params;
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM agent_turn_snapshots WHERE id = ?`)
    .get(id) as Record<string, unknown> | undefined;

  if (!row) {
    return NextResponse.json({ error: "snapshot_not_found" }, { status: 404 });
  }
  if (Number(row.undoable) !== 1) {
    return NextResponse.json(
      { error: "snapshot_not_undoable", reason: String(row.undo_reason ?? "") },
      { status: 409 }
    );
  }
  if (row.reverted_at) {
    return NextResponse.json(
      { error: "already_reverted", reverted_at: String(row.reverted_at) },
      { status: 409 }
    );
  }

  const projectDir = String(row.project_dir ?? "");
  if (!projectDir) {
    return NextResponse.json(
      { error: "snapshot_not_undoable", reason: "private snapshot has no project_dir" },
      { status: 409 }
    );
  }

  let projectReal: string;
  try {
    projectReal = fs.realpathSync(projectDir);
  } catch {
    return NextResponse.json(
      { error: "project_dir_missing", project_dir: projectDir },
      { status: 409 }
    );
  }
  if (!fs.existsSync(path.join(projectReal, ".git"))) {
    return NextResponse.json(
      { error: "not_a_git_repo", project_dir: projectReal },
      { status: 409 }
    );
  }

  let files: SnapshotFileEntry[];
  let backups: Record<string, BackupEntry>;
  try {
    files = JSON.parse(String(row.files_json ?? "[]")) as SnapshotFileEntry[];
    backups = JSON.parse(String(row.backups_json ?? "{}")) as Record<string, BackupEntry>;
  } catch {
    return NextResponse.json({ error: "corrupt_snapshot_payload" }, { status: 409 });
  }

  // ---- Phase 1: pre-check EVERY file; ANY conflict => 409 with ZERO writes ----
  const conflicts: Conflict[] = [];
  const resolved: Array<{ entry: SnapshotFileEntry; abs: string }> = [];
  for (const entry of files) {
    const rel = typeof entry.path === "string" ? entry.path : "";
    const abs = resolveSafeChild(projectReal, rel);
    if (!abs) {
      conflicts.push({ path: rel, reason: "unsafe_path" });
      continue;
    }
    const action = String(entry.action ?? entry.kind ?? "");
    if (action === "added" || action === "modified") {
      let st: fs.Stats;
      try {
        st = fs.lstatSync(abs);
      } catch {
        conflicts.push({ path: rel, reason: "missing_file" });
        continue;
      }
      if (st.isSymbolicLink()) {
        conflicts.push({ path: rel, reason: "symlink_refused" });
        continue;
      }
      if (!st.isFile()) {
        conflicts.push({ path: rel, reason: "not_a_file" });
        continue;
      }
      const expected = String(entry.after_sha256 ?? "");
      let actual: string;
      try {
        actual = sha256File(abs);
      } catch {
        conflicts.push({ path: rel, reason: "unreadable_file" });
        continue;
      }
      if (actual !== expected) {
        conflicts.push({ path: rel, reason: "sha256_mismatch" });
        continue;
      }
      if (action === "modified" && lookupBackupBuffer(backups, rel) === null) {
        conflicts.push({ path: rel, reason: "missing_backup" });
        continue;
      }
    } else if (action === "deleted") {
      if (fs.existsSync(abs)) {
        conflicts.push({ path: rel, reason: "file_exists" });
        continue;
      }
      if (lookupBackupBuffer(backups, rel) === null) {
        conflicts.push({ path: rel, reason: "missing_backup" });
        continue;
      }
    } else {
      conflicts.push({ path: rel, reason: "unknown_action" });
      continue;
    }
    resolved.push({ entry, abs });
  }

  if (conflicts.length > 0) {
    return NextResponse.json({ error: "undo_conflict", conflicts }, { status: 409 });
  }

  // ---- Phase 2: atomic restore with in-memory rollback on partial failure ----
  let restored = 0;
  let deleted = 0;
  const rollbackOps: Array<() => void> = [];
  try {
    for (const { entry, abs } of resolved) {
      const action = String(entry.action ?? entry.kind ?? "");
      const rel = String(entry.path ?? "");
      if (action === "added") {
        if (fs.existsSync(abs)) {
          const prevBytes = fs.readFileSync(abs);
          fs.unlinkSync(abs);
          rollbackOps.push(() => {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, prevBytes);
          });
          deleted += 1;
        }
        continue;
      }
      const content = lookupBackupBuffer(backups, rel);
      if (content === null) {
        throw new Error(`Missing backup content for ${rel}`);
      }
      const existedBefore = fs.existsSync(abs);
      const prevBytes = existedBefore ? fs.readFileSync(abs) : null;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      rollbackOps.push(() => {
        if (existedBefore && prevBytes !== null) {
          fs.writeFileSync(abs, prevBytes);
        } else if (fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      });
      restored += 1;
    }
  } catch (err) {
    for (let i = rollbackOps.length - 1; i >= 0; i -= 1) {
      try {
        rollbackOps[i]();
      } catch {
        // Best-effort rollback
      }
    }
    return NextResponse.json(
      { error: "restore_failed", detail: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }

  const revertedAt = new Date().toISOString();
  db.prepare(`UPDATE agent_turn_snapshots SET reverted_at = ? WHERE id = ?`).run(
    revertedAt,
    id
  );

  // Dialogue telemetry so the 3D HUD sees the undo event
  db.prepare(
    `INSERT INTO agent_telemetry
       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
     VALUES (?, 'aiva', 'aiva', 'dialogue', ?, ?, ?)`
  ).run(
    row.task_id ? String(row.task_id) : null,
    `Undo snapshot ${id}: restored ${restored}, removed ${deleted} file(s)`,
    JSON.stringify({
      snapshot_id: id,
      project_name: String(row.project_name ?? ""),
      bot_id: row.bot_id ? String(row.bot_id) : null,
      is_private: Number(row.is_private) === 1,
      restored,
      deleted,
    }),
    revertedAt
  );

  return NextResponse.json({
    ok: true,
    id,
    restored,
    deleted,
    reverted_at: revertedAt,
  });
}
