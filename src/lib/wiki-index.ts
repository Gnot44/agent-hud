import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  WIKI_MOC_FILE,
  parseWikiMarkdownFile,
  resolveWikiRoots,
} from "./wiki-parser";

let singletonWikiDb: DatabaseSync | null = null;
let singletonWikiDbPath: string | null = null;

function resolveWikiDbPath(): string {
  return (
    process.env.AGENT_HUD_WIKI_DB?.trim() ||
    path.join(process.cwd(), "data", "wiki_index.db")
  );
}

export function closeWikiIndexDb(): void {
  if (singletonWikiDb) {
    try {
      singletonWikiDb.close();
    } catch {
      // ignore close error
    }
    singletonWikiDb = null;
    singletonWikiDbPath = null;
  }
}

export function getWikiIndexDb(): DatabaseSync {
  const target = resolveWikiDbPath();
  if (singletonWikiDb && singletonWikiDbPath === target) {
    return singletonWikiDb;
  }
  if (singletonWikiDb) {
    closeWikiIndexDb();
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS wiki_notes_meta (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      rel_path TEXT NOT NULL UNIQUE,
      project TEXT NOT NULL,
      title TEXT NOT NULL,
      type TEXT NOT NULL,
      privacy_tier TEXT NOT NULL CHECK (privacy_tier IN ('local_only', 'cloud_safe')),
      status TEXT NOT NULL CHECK (status IN ('draft', 'verified', 'superseded')),
      aliases_text TEXT NOT NULL DEFAULT '',
      tags_text TEXT NOT NULL DEFAULT '',
      outgoing_links_json TEXT NOT NULL DEFAULT '[]',
      body TEXT NOT NULL DEFAULT '',
      updated TEXT NOT NULL DEFAULT '',
      mtime_ms INTEGER NOT NULL,
      size_bytes INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_wiki_meta_lookup
      ON wiki_notes_meta(status, project, privacy_tier);
    CREATE INDEX IF NOT EXISTS idx_wiki_meta_slug
      ON wiki_notes_meta(slug);

    CREATE VIRTUAL TABLE IF NOT EXISTS wiki_fts USING fts5(
      note_id UNINDEXED,
      title,
      aliases,
      tags,
      body,
      tokenize = 'trigram'
    );
  `);

  singletonWikiDb = db;
  singletonWikiDbPath = target;
  return db;
}

interface DiskManifestEntry {
  filePath: string;
  relPath: string;
  mtimeMs: number;
  sizeBytes: number;
}

function scanDiskManifest(wikiDir: string): Map<string, DiskManifestEntry> {
  const map = new Map<string, DiskManifestEntry>();
  if (!fs.existsSync(wikiDir)) return map;
  const resolvedRoot = path.resolve(wikiDir);

  for (const ent of fs.readdirSync(resolvedRoot, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (ent.name.startsWith(".")) continue;
      const subDir = path.join(resolvedRoot, ent.name);
      for (const f of fs.readdirSync(subDir, { withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith(".md")) continue;
        if (f.name === WIKI_MOC_FILE || f.name.startsWith("00-")) continue;
        const full = path.join(subDir, f.name);
        try {
          const st = fs.statSync(full);
          const relPath = path.relative(resolvedRoot, full).replace(/\\/g, "/");
          map.set(relPath, {
            filePath: full,
            relPath,
            mtimeMs: Math.trunc(st.mtimeMs),
            sizeBytes: st.size,
          });
        } catch {
          // ignore race unlink
        }
      }
    }
  }
  return map;
}

/**
 * Incremental manifest diff (`rel_path -> mtime_ms + size_bytes`).
 * Purges deleted/renamed Zombie rows and re-indexes only added/changed files
 * in a single short transaction (<5 ms for hundreds of files, ~0 MB idle RAM).
 */
export function syncWikiIndex(opts?: { force?: boolean }): {
  indexed: number;
  removed: number;
  total: number;
} {
  const db = getWikiIndexDb();
  const { wikiDir } = resolveWikiRoots();
  const diskMap = scanDiskManifest(wikiDir);

  const existingRows = db
    .prepare(
      `SELECT id, rel_path, mtime_ms, size_bytes FROM wiki_notes_meta`
    )
    .all() as Array<{
    id: string;
    rel_path: string;
    mtime_ms: number;
    size_bytes: number;
  }>;

  const toDelete: Array<{ id: string; rel_path: string }> = [];
  const existingByRel = new Map<
    string,
    { id: string; mtime_ms: number; size_bytes: number }
  >();

  for (const row of existingRows) {
    existingByRel.set(row.rel_path, {
      id: row.id,
      mtime_ms: Number(row.mtime_ms),
      size_bytes: Number(row.size_bytes),
    });
    if (!diskMap.has(row.rel_path)) {
      toDelete.push({ id: row.id, rel_path: row.rel_path });
    }
  }

  const toUpsert: DiskManifestEntry[] = [];
  for (const [relPath, entry] of diskMap.entries()) {
    const prev = existingByRel.get(relPath);
    if (
      opts?.force ||
      !prev ||
      prev.mtime_ms !== entry.mtimeMs ||
      prev.size_bytes !== entry.sizeBytes
    ) {
      toUpsert.push(entry);
    }
  }

  if (toDelete.length === 0 && toUpsert.length === 0) {
    return { indexed: 0, removed: 0, total: diskMap.size };
  }

  const parsedBatch = toUpsert.map((entry) => ({
    entry,
    parsed: parseWikiMarkdownFile(entry.filePath, wikiDir),
  }));

  db.exec("BEGIN IMMEDIATE");
  try {
    const delFtsStmt = db.prepare(`DELETE FROM wiki_fts WHERE note_id = ?`);
    const delMetaStmt = db.prepare(`DELETE FROM wiki_notes_meta WHERE id = ?`);
    const replaceMetaStmt = db.prepare(`
      INSERT OR REPLACE INTO wiki_notes_meta
        (id, slug, rel_path, project, title, type, privacy_tier, status,
         aliases_text, tags_text, outgoing_links_json, body, updated, mtime_ms, size_bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFtsStmt = db.prepare(`
      INSERT INTO wiki_fts (note_id, title, aliases, tags, body)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const dead of toDelete) {
      delFtsStmt.run(dead.id);
      delMetaStmt.run(dead.id);
    }

    let indexedCount = 0;
    for (const { entry, parsed } of parsedBatch) {
      const prev = existingByRel.get(entry.relPath);
      if (prev) {
        delFtsStmt.run(prev.id);
        if (!parsed) {
          delMetaStmt.run(prev.id);
          continue;
        }
      }
      if (!parsed) continue;
      delFtsStmt.run(parsed.id);
      const aliasesText = parsed.aliases.join(" | ");
      const tagsText = parsed.tags.join(" ");
      replaceMetaStmt.run(
        parsed.id,
        parsed.slug,
        parsed.rel_path,
        parsed.project,
        parsed.title,
        parsed.type,
        parsed.privacy_tier,
        parsed.status,
        aliasesText,
        tagsText,
        JSON.stringify(parsed.outgoing_links),
        parsed.content,
        parsed.updated,
        entry.mtimeMs,
        entry.sizeBytes
      );
      insertFtsStmt.run(
        parsed.id,
        parsed.title,
        aliasesText,
        tagsText,
        parsed.content
      );
      indexedCount += 1;
    }

    db.exec("COMMIT");
    return {
      indexed: indexedCount,
      removed: toDelete.length,
      total: diskMap.size,
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
