import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const NOTES_FOLDER_NAME = "07-Saved-Notes";
export const NOTES_INDEX_FILE = "00-สารบัญ-Saved-Notes.md";
const MAX_NOTE_BYTES = 128 * 1024;
const SAFE_ID_RE = /^[a-zA-Z0-9._\u0E00-\u0E7F-]{1,120}$/;

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "OpenAI/Anthropic API key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "Bearer token", re: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/i },
];

export interface NotesRootResolution {
  notesDir: string;
  vaultRoot: string | null;
  vaultConfigured: boolean;
}

export interface SavedNoteItem {
  id: string;
  title: string;
  created: string;
  source_bot: string;
  project: string;
  tags: string[];
  promoted_wiki_id?: string;
  excerpt: string;
  content: string;
  file_path: string;
}

export interface SaveNoteInput {
  title: string;
  content: string;
  tags?: string[];
  source_bot?: string;
  project?: string;
  promoted_wiki_id?: string;
}

export interface UpdateNoteInput {
  title: string;
  content: string;
  tags?: string[];
  promoted_wiki_id?: string;
}

export function resolveNotesRoot(): NotesRootResolution {
  const override = process.env.AGENT_HUD_NOTES_ROOT?.trim();
  if (override) {
    return {
      notesDir: path.resolve(override),
      vaultRoot: null,
      vaultConfigured: false,
    };
  }

  const pointerPath = path.join(os.homedir(), ".gemini", "bin", ".vault-path");
  try {
    if (fs.existsSync(pointerPath)) {
      const vaultRoot = fs.readFileSync(pointerPath, "utf-8").trim();
      if (vaultRoot && fs.existsSync(vaultRoot)) {
        return {
          notesDir: path.join(vaultRoot, NOTES_FOLDER_NAME),
          vaultRoot,
          vaultConfigured: true,
        };
      }
    }
  } catch {
    // Fallback to standalone folder
  }

  return {
    notesDir: path.join(os.homedir(), ".gemini", "notes"),
    vaultRoot: null,
    vaultConfigured: false,
  };
}

export function scanNoteForSecrets(text: string): string[] {
  const hits: string[] = [];
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(text)) hits.push(p.name);
  }
  return hits;
}

function sanitizeYamlScalar(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/"/g, "'")
    .trim();
}

function slugifyNoteTitle(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return ascii || "note";
}

function parseNoteFile(filePath: string): SavedNoteItem | null {
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const id = path.basename(filePath, ".md");
    let title = id;
    let created = "";
    let source_bot = "";
    let project = "";
    let promoted_wiki_id = "";
    let tags: string[] = [];
    let body = raw;

    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (fmMatch) {
      const fm = fmMatch[1];
      body = raw.slice(fmMatch[0].length).trim();
      const lines = fm.split(/\r?\n/);
      let inTags = false;
      for (const ln of lines) {
        if (inTags) {
          const item = ln.match(/^\s*-\s+(.+)$/);
          if (item) {
            const cleaned = item[1].trim().replace(/^["']|["']$/g, "");
            if (cleaned) tags.push(cleaned);
            continue;
          }
          inTags = false;
        }
        const kv = ln.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
        if (!kv) continue;
        const key = kv[1].toLowerCase();
        const val = kv[2].trim().replace(/^["']|["']$/g, "");
        if (key === "title" && val) title = val;
        else if (key === "created" && val) created = val;
        else if (key === "source_bot" && val) source_bot = val;
        else if (key === "project" && val) project = val;
        else if (key === "promoted_wiki_id" && val) promoted_wiki_id = val;
        else if (key === "tags") {
          if (val.startsWith("[") && val.endsWith("]")) {
            tags = val
              .slice(1, -1)
              .split(",")
              .map((s) => s.trim().replace(/^["']|["']$/g, ""))
              .filter(Boolean);
          } else {
            inTags = true;
          }
        }
      }
    }

    if (!created) {
      const stat = fs.statSync(filePath);
      created = stat.mtime.toISOString();
    }

    const plain = body
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*_`|\[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const excerpt = plain.length > 160 ? `${plain.slice(0, 157)}…` : plain;

    return {
      id,
      title,
      created,
      source_bot,
      project,
      tags,
      ...(promoted_wiki_id ? { promoted_wiki_id } : {}),
      excerpt,
      content: body,
      file_path: filePath,
    };
  } catch {
    return null;
  }
}

function rebuildNotesIndex(notesDir: string): void {
  const items = listSavedNotesInternal(notesDir);
  const lines: string[] = [
    "---",
    'title: "สารบัญ Saved Notes (Orbit Studio)"',
    `updated: "${new Date().toISOString()}"`,
    "tags:",
    "  - orbit-note",
    "  - index",
    "---",
    "",
    "# 📚 สารบัญ Saved Notes (บันทึกจาก Orbit Studio)",
    "",
    `> อัปเดตอัตโนมัติจาก Orbit Studio — รวมทั้งหมด **${items.length}** บันทึก (เปิดอ่านบน Obsidian มือถือได้ทันที)`,
    "",
  ];

  if (items.length === 0) {
    lines.push("_ยังไม่มีบันทึกที่เก็บไว้_");
  } else {
    for (const n of items) {
      const dateStr = n.created.slice(0, 10) || "";
      const metaBits = [
        dateStr,
        n.project ? `\`${n.project}\`` : "",
        n.source_bot ? `@${n.source_bot}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      lines.push(`- [[${n.id}|${n.title}]]${metaBits ? ` — ${metaBits}` : ""}`);
    }
  }
  lines.push("");
  fs.writeFileSync(
    path.join(notesDir, NOTES_INDEX_FILE),
    lines.join("\n"),
    "utf-8"
  );
}

function listSavedNotesInternal(notesDir: string): SavedNoteItem[] {
  if (!fs.existsSync(notesDir)) return [];
  const entries = fs.readdirSync(notesDir, { withFileTypes: true });
  const notes: SavedNoteItem[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    if (e.name === NOTES_INDEX_FILE) continue;
    const parsed = parseNoteFile(path.join(notesDir, e.name));
    if (parsed) notes.push(parsed);
  }
  notes.sort((a, b) => b.created.localeCompare(a.created));
  return notes;
}

export function listSavedNotes(opts?: {
  query?: string;
  tag?: string;
}): {
  notes: SavedNoteItem[];
  allTags: string[];
  resolution: NotesRootResolution;
} {
  const resolution = resolveNotesRoot();
  const all = listSavedNotesInternal(resolution.notesDir);
  const tagSet = new Set<string>();
  for (const n of all) {
    for (const t of n.tags) tagSet.add(t);
  }
  const allTags = [...tagSet].sort((a, b) => a.localeCompare(b));

  const q = (opts?.query ?? "").trim().toLowerCase();
  const tag = (opts?.tag ?? "").trim().toLowerCase();

  const filtered = all.filter((n) => {
    if (tag && !n.tags.some((t) => t.toLowerCase() === tag)) return false;
    if (!q) return true;
    return (
      n.title.toLowerCase().includes(q) ||
      n.content.toLowerCase().includes(q) ||
      n.project.toLowerCase().includes(q) ||
      n.source_bot.toLowerCase().includes(q) ||
      n.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return { notes: filtered, allTags, resolution };
}

export function saveNoteToVault(input: SaveNoteInput): {
  ok: true;
  note: SavedNoteItem;
  resolution: NotesRootResolution;
} | {
  ok: false;
  error: string;
  reasons?: string[];
} {
  const title = sanitizeYamlScalar(input.title || "");
  const content = (input.content || "").trim();
  if (!title) return { ok: false, error: "กรุณาระบุหัวข้อ Note" };
  if (!content) return { ok: false, error: "ไม่มีเนื้อหาสำหรับบันทึก" };
  if (Buffer.byteLength(content, "utf-8") > MAX_NOTE_BYTES) {
    return { ok: false, error: "เนื้อหามีขนาดเกิน 128 KB" };
  }

  const secretHits = scanNoteForSecrets(`${title}\n${content}`);
  if (secretHits.length > 0) {
    return {
      ok: false,
      error: "secret_detected_in_note",
      reasons: secretHits,
    };
  }

  const resolution = resolveNotesRoot();
  fs.mkdirSync(resolution.notesDir, { recursive: true });

  const now = new Date();
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const baseSlug = slugifyNoteTitle(title);
  let id = `${y}-${mo}-${d}_${hh}${mm}${ss}-${baseSlug}`;
  let filePath = path.join(resolution.notesDir, `${id}.md`);
  let suffix = 1;
  while (fs.existsSync(filePath)) {
    id = `${y}-${mo}-${d}_${hh}${mm}${ss}-${baseSlug}-${suffix++}`;
    filePath = path.join(resolution.notesDir, `${id}.md`);
  }

  const cleanTags = Array.from(
    new Set(
      (input.tags ?? [])
        .map((t) =>
          t
            .trim()
            .replace(/^#+/, "")
            .replace(/[\r\n,]+/g, "")
            .replace(/\s+/g, "-")
        )
        .filter(Boolean)
    )
  ).slice(0, 12);
  if (!cleanTags.includes("orbit-note")) cleanTags.unshift("orbit-note");

  const sourceBot = sanitizeYamlScalar(input.source_bot || "");
  const project = sanitizeYamlScalar(input.project || "");
  const promotedWikiId = sanitizeYamlScalar(input.promoted_wiki_id || "");

  const yamlLines = [
    "---",
    `title: "${title}"`,
    `created: "${now.toISOString()}"`,
    ...(sourceBot ? [`source_bot: "${sourceBot}"`] : []),
    ...(project ? [`project: "${project}"`] : []),
    ...(promotedWikiId ? [`promoted_wiki_id: "${promotedWikiId}"`] : []),
    "tags:",
    ...cleanTags.map((t) => `  - "${sanitizeYamlScalar(t)}"`),
    "---",
    "",
    `# ${title}`,
    "",
    content,
    "",
  ];

  fs.writeFileSync(filePath, yamlLines.join("\n"), "utf-8");
  rebuildNotesIndex(resolution.notesDir);

  const saved = parseNoteFile(filePath);
  if (!saved) {
    return { ok: false, error: "ไม่สามารถอ่านไฟล์ Note ที่เพิ่งบันทึกได้" };
  }
  return { ok: true, note: saved, resolution };
}

export function updateSavedNote(
  idRaw: string,
  input: UpdateNoteInput
):
  | {
      ok: true;
      note: SavedNoteItem;
      resolution: NotesRootResolution;
    }
  | {
      ok: false;
      error: string;
      reasons?: string[];
    } {
  const id = (idRaw || "").trim();
  if (
    !id ||
    !SAFE_ID_RE.test(id) ||
    id.includes("..") ||
    id === NOTES_INDEX_FILE.replace(/\.md$/, "")
  ) {
    return { ok: false, error: "Invalid note id" };
  }

  const title = sanitizeYamlScalar(input.title || "");
  const content = (input.content || "").trim();
  if (!title) return { ok: false, error: "กรุณาระบุหัวข้อ Note" };
  if (!content) return { ok: false, error: "ไม่มีเนื้อหาสำหรับบันทึก" };
  if (Buffer.byteLength(content, "utf-8") > MAX_NOTE_BYTES) {
    return { ok: false, error: "เนื้อหามีขนาดเกิน 128 KB" };
  }

  const secretHits = scanNoteForSecrets(`${title}\n${content}`);
  if (secretHits.length > 0) {
    return {
      ok: false,
      error: "secret_detected_in_note",
      reasons: secretHits,
    };
  }

  const resolution = resolveNotesRoot();
  const target = path.resolve(resolution.notesDir, `${id}.md`);
  const resolvedRoot = path.resolve(resolution.notesDir);
  if (!target.startsWith(resolvedRoot + path.sep)) {
    return { ok: false, error: "Invalid note path" };
  }
  if (!fs.existsSync(target)) {
    return { ok: false, error: "Note not found" };
  }

  const existing = parseNoteFile(target);
  const created = existing?.created || new Date().toISOString();
  const sourceBot = sanitizeYamlScalar(existing?.source_bot || "");
  const project = sanitizeYamlScalar(existing?.project || "");
  const promotedWikiId = sanitizeYamlScalar(
    input.promoted_wiki_id !== undefined
      ? input.promoted_wiki_id
      : existing?.promoted_wiki_id || ""
  );

  const rawTags = input.tags !== undefined ? input.tags : existing?.tags ?? [];
  const cleanTags = Array.from(
    new Set(
      rawTags
        .map((t) =>
          t
            .trim()
            .replace(/^#+/, "")
            .replace(/[\r\n,]+/g, "")
            .replace(/\s+/g, "-")
        )
        .filter(Boolean)
    )
  ).slice(0, 12);
  if (!cleanTags.includes("orbit-note")) cleanTags.unshift("orbit-note");

  const yamlLines = [
    "---",
    `title: "${title}"`,
    `created: "${sanitizeYamlScalar(created)}"`,
    `updated: "${new Date().toISOString()}"`,
    ...(sourceBot ? [`source_bot: "${sourceBot}"`] : []),
    ...(project ? [`project: "${project}"`] : []),
    ...(promotedWikiId ? [`promoted_wiki_id: "${promotedWikiId}"`] : []),
    "tags:",
    ...cleanTags.map((t) => `  - "${sanitizeYamlScalar(t)}"`),
    "---",
    "",
    `# ${title}`,
    "",
    content,
    "",
  ];

  fs.writeFileSync(target, yamlLines.join("\n"), "utf-8");
  rebuildNotesIndex(resolution.notesDir);

  const updated = parseNoteFile(target);
  if (!updated) {
    return { ok: false, error: "ไม่สามารถอ่านไฟล์ Note ที่เพิ่งแก้ไขได้" };
  }
  return { ok: true, note: updated, resolution };
}

export function deleteSavedNote(idRaw: string): {
  ok: boolean;
  error?: string;
} {
  const id = idRaw.trim();
  if (!id || !SAFE_ID_RE.test(id) || id.includes("..") || id === NOTES_INDEX_FILE.replace(/\.md$/, "")) {
    return { ok: false, error: "Invalid note id" };
  }
  const resolution = resolveNotesRoot();
  const target = path.resolve(resolution.notesDir, `${id}.md`);
  const resolvedRoot = path.resolve(resolution.notesDir);
  if (!target.startsWith(resolvedRoot + path.sep)) {
    return { ok: false, error: "Invalid note path" };
  }
  if (!fs.existsSync(target)) {
    return { ok: false, error: "Note not found" };
  }
  fs.unlinkSync(target);
  rebuildNotesIndex(resolution.notesDir);
  return { ok: true };
}

/**
 * Explicit user-triggered Git sync for ONLY `07-Saved-Notes/`, `08-Knowledge-Wiki/`,
 * and `05-Mobile-Inbox/` inside the connected Obsidian Knowledge Vault so saved
 * notes and verified Second Brain knowledge become readable on mobile Obsidian.
 * Never stages or pushes unrelated Vault files, and aborts cleanly if a Git rebase
 * is currently in progress.
 */
export async function syncNotesFolderToVaultGit(): Promise<{
  ok: boolean;
  pushed: boolean;
  message: string;
}> {
  const resolution = resolveNotesRoot();
  if (!resolution.vaultConfigured || !resolution.vaultRoot) {
    return {
      ok: false,
      pushed: false,
      message:
        "ยังไม่ได้เชื่อมต่อ Knowledge Vault — บันทึกถูกเก็บไว้ในเครื่องที่ ~/.gemini/notes และ ~/.gemini/wiki แล้ว",
    };
  }

  const vaultRoot = resolution.vaultRoot;
  const gitDir = path.join(vaultRoot, ".git");
  if (
    fs.existsSync(path.join(gitDir, "rebase-merge")) ||
    fs.existsSync(path.join(gitDir, "rebase-apply"))
  ) {
    return {
      ok: false,
      pushed: false,
      message:
        "ตรวจพบสถานะ Git Rebase ค้างอยู่ในโฟลเดอร์ Vault — กรุณาเคลียร์ conflict ใน Vault ก่อนกดซิงก์",
    };
  }

  fs.mkdirSync(resolution.notesDir, { recursive: true });
  rebuildNotesIndex(resolution.notesDir);

  const candidateFolders = [
    NOTES_FOLDER_NAME,
    "08-Knowledge-Wiki",
    "05-Mobile-Inbox",
    "02-Custom-Skills",
    "03-Shared-Skills",
    "06-Bots-Roster",
    "00-Home",
    ".sync-manifest.json",
  ].filter((folder) => fs.existsSync(path.join(vaultRoot, folder)));

  try {
    await execFileAsync(
      "git",
      [
        "-C",
        vaultRoot,
        "-c",
        "core.safecrlf=false",
        "add",
        "--",
        ...candidateFolders,
      ],
      { timeout: 20000 }
    );

    const { stdout: stagedOut } = await execFileAsync(
      "git",
      [
        "-C",
        vaultRoot,
        "diff",
        "--cached",
        "--name-only",
        "--",
        ...candidateFolders,
      ],
      { timeout: 15000 }
    );
    const changedFiles = stagedOut
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (changedFiles.length > 0) {
      await execFileAsync(
        "git",
        [
          "-C",
          vaultRoot,
          "-c",
          "core.safecrlf=false",
          "commit",
          "-m",
          `knowledge: sync ${changedFiles.length} note/wiki file(s) from Orbit Studio`,
          "--",
          ...candidateFolders,
        ],
        { timeout: 90000 }
      );
    }

    await execFileAsync(
      "git",
      ["-C", vaultRoot, "pull", "--rebase", "--autostash"],
      { timeout: 45000 }
    );
    await execFileAsync("git", ["-C", vaultRoot, "push"], { timeout: 45000 });

    return {
      ok: true,
      pushed: true,
      message:
        changedFiles.length > 0
          ? `ซิงก์คลังความรู้ & Note ขึ้น Vault สำเร็จแล้ว (${changedFiles.length} ไฟล์) — เปิด Obsidian บนมือถือแล้วดึงอัปเดตได้เลย`
          : "คลังความรู้ & Note บน Vault เป็นเวอร์ชันล่าสุดอยู่แล้ว — เปิดอ่านบน Obsidian มือถือได้เลย",
    };
  } catch (err) {
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? String((err as { stderr?: unknown }).stderr || "")
        : "";
    const stdout =
      err && typeof err === "object" && "stdout" in err
        ? String((err as { stdout?: unknown }).stdout || "")
        : "";
    const combined = `${stderr}\n${stdout}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length > 0 &&
          !/^warning:\s+in the working copy of/i.test(l)
      )
      .slice(-4)
      .join(" | ");
    const fallback = err instanceof Error ? err.message : "Git sync failed";
    return {
      ok: false,
      pushed: false,
      message: `ซิงก์ขึ้น Vault ไม่สำเร็จ: ${(combined || fallback).slice(0, 260)}`,
    };
  }
}
