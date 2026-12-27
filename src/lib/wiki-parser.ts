import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanForInjection } from "./bots";
import {
  listSavedNotes,
  scanNoteForSecrets,
  updateSavedNote,
} from "./notes-vault";
import { isPrivateTarget } from "./privacy";

export const WIKI_FOLDER_NAME = "08-Knowledge-Wiki";
export const WIKI_MOC_FILE = "00-สารบัญสมองที่สอง-AI.md";
export const WIKI_BASE_FILE = "Knowledge-Base.base";
export const INBOX_FOLDER_NAME = "05-Mobile-Inbox";

const MAX_WIKI_BYTES = 128 * 1024;
const SAFE_PROJECT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SAFE_SLUG_RE = /^[a-zA-Z0-9\u0E00-\u0E7F][a-zA-Z0-9._\u0E00-\u0E7F-]{0,95}$/;
const VALID_TYPES = new Set<WikiNoteType>([
  "fact",
  "decision",
  "pricing",
  "spec",
  "competitor",
  "playbook",
]);
const VALID_STATUSES = new Set<WikiNoteStatus>([
  "draft",
  "verified",
  "superseded",
]);
const BINARY_OR_BASE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|pdf|base|canvas|mp4|zip)$/i;

export type WikiPrivacyTier = "local_only" | "cloud_safe";
export type WikiNoteStatus = "draft" | "verified" | "superseded";
export type WikiNoteType =
  | "fact"
  | "decision"
  | "pricing"
  | "spec"
  | "competitor"
  | "playbook";

export interface WikiRootResolution {
  wikiDir: string;
  inboxDir: string;
  vaultRoot: string | null;
  vaultConfigured: boolean;
}

export interface WikiNoteRecord {
  id: string;
  slug: string;
  project: string;
  rel_path: string;
  file_path: string;
  title: string;
  type: WikiNoteType;
  privacy_tier: WikiPrivacyTier;
  status: WikiNoteStatus;
  updated: string;
  supersedes: string;
  promoted_from: string;
  aliases: string[];
  tags: string[];
  outgoing_links: string[];
  excerpt: string;
  content: string;
}

export interface WriteWikiNoteInput {
  id?: string;
  project?: string;
  slug?: string;
  title: string;
  type?: WikiNoteType;
  privacy_tier?: WikiPrivacyTier;
  status?: WikiNoteStatus;
  supersedes?: string;
  promoted_from?: string;
  aliases?: string[];
  tags?: string[];
  related?: string[];
  content: string;
}

export interface MobileInboxNote {
  filename: string;
  title: string;
  updated: string;
  excerpt: string;
  content: string;
}

export function resolveWikiRoots(): WikiRootResolution {
  const wikiOverride = process.env.AGENT_HUD_WIKI_ROOT?.trim();
  const inboxOverride = process.env.AGENT_HUD_INBOX_ROOT?.trim();

  let vaultRoot: string | null = null;
  let vaultConfigured = false;
  const pointerPath = path.join(os.homedir(), ".gemini", "bin", ".vault-path");
  try {
    if (fs.existsSync(pointerPath)) {
      const candidate = fs.readFileSync(pointerPath, "utf-8").trim();
      if (candidate && fs.existsSync(candidate)) {
        vaultRoot = candidate;
        vaultConfigured = true;
      }
    }
  } catch {
    // standalone fallback
  }

  const wikiDir = wikiOverride
    ? path.resolve(wikiOverride)
    : vaultRoot
      ? path.join(vaultRoot, WIKI_FOLDER_NAME)
      : path.join(os.homedir(), ".gemini", "wiki");

  const inboxDir = inboxOverride
    ? path.resolve(inboxOverride)
    : vaultRoot
      ? path.join(vaultRoot, INBOX_FOLDER_NAME)
      : path.join(os.homedir(), ".gemini", "mobile-inbox");

  return {
    wikiDir,
    inboxDir,
    vaultRoot: wikiOverride ? null : vaultRoot,
    vaultConfigured: wikiOverride ? false : vaultConfigured,
  };
}

function sanitizeYamlScalar(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/"/g, "'")
    .trim();
}

export function sanitizeProjectSlug(raw?: string | null): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  if (!cleaned || !SAFE_PROJECT_RE.test(cleaned) || cleaned === "..") {
    return "shared";
  }
  return cleaned;
}

export function slugifyWikiTitle(raw: string): string {
  const slug = (raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  return slug && SAFE_SLUG_RE.test(slug) ? slug : "wiki-note";
}

function enforceEffectivePrivacyTier(
  project: string,
  requested?: string | null
): WikiPrivacyTier {
  // Folder / project privacy rule always wins (e.g. office-ops forces local_only)
  if (isPrivateTarget(project, "").isPrivate) {
    return "local_only";
  }
  return requested === "cloud_safe" ? "cloud_safe" : "local_only";
}

/**
 * Extracts outgoing Obsidian `[[WikiLinks]]` while ignoring fenced/inline code
 * blocks, binary embeds, table-escaped `\|` pipes, and `#heading` suffixes.
 */
export function extractOutgoingWikiLinks(markdown: string): string[] {
  const stripped = (markdown || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\r\n]+`/g, " ");

  const seen = new Set<string>();
  const out: string[] = [];
  const re = /(!?)\[\[([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const isEmbed = m[1] === "!";
    const inner = m[2].trim();
    if (!inner) continue;
    const beforeAlias = inner.split("|")[0].trim().replace(/\\+$/, "").trim();
    const beforeAnchor = beforeAlias.split("#")[0].trim();
    if (!beforeAnchor) continue;
    if (isEmbed && BINARY_OR_BASE_EXT_RE.test(beforeAnchor)) continue;
    if (BINARY_OR_BASE_EXT_RE.test(beforeAnchor)) continue;

    const normalized = beforeAnchor
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/\.md$/i, "")
      .trim();
    if (
      !normalized ||
      normalized.includes("..") ||
      normalized === WIKI_MOC_FILE.replace(/\.md$/i, "") ||
      normalized.endsWith(`/${WIKI_MOC_FILE.replace(/\.md$/i, "")}`)
    ) {
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export function parseWikiMarkdownFile(
  filePath: string,
  wikiDir: string
): WikiNoteRecord | null {
  try {
    if (!filePath.endsWith(".md")) return null;
    const baseName = path.basename(filePath);
    if (baseName === WIKI_MOC_FILE || baseName.startsWith("00-")) return null;

    const resolvedWiki = path.resolve(wikiDir);
    const resolvedFile = path.resolve(filePath);
    if (!resolvedFile.startsWith(resolvedWiki + path.sep)) return null;

    const relPath = path
      .relative(resolvedWiki, resolvedFile)
      .replace(/\\/g, "/");
    const parts = relPath.split("/").filter(Boolean);
    // Authoritative project folder: <project>/<slug>.md overrides frontmatter!
    let project = "shared";
    let slug = path.basename(filePath, ".md");
    if (parts.length >= 2) {
      project = sanitizeProjectSlug(parts[0]);
      slug = path.basename(parts[parts.length - 1], ".md");
    } else if (parts.length === 1) {
      project = "shared";
      slug = path.basename(parts[0], ".md");
    }
    if (!SAFE_SLUG_RE.test(slug) || slug.includes("..")) return null;

    const raw = fs.readFileSync(resolvedFile, "utf-8");
    let title = slug;
    let type: WikiNoteType = "fact";
    let rawPrivacy = "local_only";
    let status: WikiNoteStatus = "draft";
    let updated = "";
    let supersedes = "";
    let promoted_from = "";
    let aliases: string[] = [];
    let tags: string[] = [];
    let relatedLinks: string[] = [];
    let body = raw;

    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (fmMatch) {
      const fm = fmMatch[1];
      body = raw.slice(fmMatch[0].length).trim();
      let activeList: "aliases" | "tags" | "related" | null = null;
      for (const ln of fm.split(/\r?\n/)) {
        if (activeList) {
          const item = ln.match(/^\s*-\s+(.+)$/);
          if (item) {
            const val = item[1].trim().replace(/^["']|["']$/g, "");
            if (val) {
              if (activeList === "aliases") aliases.push(val);
              else if (activeList === "tags") tags.push(val);
              else if (activeList === "related") relatedLinks.push(val);
            }
            continue;
          }
          activeList = null;
        }
        const kv = ln.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
        if (!kv) continue;
        const key = kv[1].toLowerCase();
        const val = kv[2].trim().replace(/^["']|["']$/g, "");
        if (key === "title" && val) title = val;
        else if (key === "type" && VALID_TYPES.has(val as WikiNoteType)) {
          type = val as WikiNoteType;
        } else if (key === "privacy_tier" && val) {
          rawPrivacy = val.toLowerCase();
        } else if (key === "status" && VALID_STATUSES.has(val as WikiNoteStatus)) {
          status = val as WikiNoteStatus;
        } else if (key === "updated" && val) {
          updated = val;
        } else if (key === "supersedes" && val) {
          supersedes = val;
        } else if (key === "promoted_from" && val) {
          promoted_from = val;
        } else if (key === "aliases" || key === "tags" || key === "related") {
          if (val.startsWith("[") && val.endsWith("]")) {
            const parsedArr = val
              .slice(1, -1)
              .split(",")
              .map((s) => s.trim().replace(/^["']|["']$/g, ""))
              .filter(Boolean);
            if (key === "aliases") aliases = parsedArr;
            else if (key === "tags") tags = parsedArr;
            else relatedLinks = parsedArr;
          } else if (!val) {
            activeList = key;
          }
        }
      }
    }

    // Strip leading `# Title` heading if identical to title so content stays clean on round-trips
    const headingMatch = body.match(/^#\s+([^\r\n]+)\r?\n+/);
    if (headingMatch && headingMatch[1].trim() === title.trim()) {
      body = body.slice(headingMatch[0].length).trim();
    }

    if (!updated) {
      updated = fs.statSync(resolvedFile).mtime.toISOString();
    }

    const privacy_tier = enforceEffectivePrivacyTier(project, rawPrivacy);
    const outgoingSet = new Set<string>([
      ...extractOutgoingWikiLinks(body),
      ...extractOutgoingWikiLinks(relatedLinks.join("\n")),
    ]);

    const plain = body
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*_`|\[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const excerpt = plain.length > 160 ? `${plain.slice(0, 157)}…` : plain;

    return {
      id: `${project}/${slug}`,
      slug,
      project,
      rel_path: relPath,
      file_path: resolvedFile,
      title,
      type,
      privacy_tier,
      status,
      updated,
      supersedes,
      promoted_from,
      aliases,
      tags,
      outgoing_links: [...outgoingSet],
      excerpt,
      content: body,
    };
  } catch {
    return null;
  }
}

export function buildKnowledgeBaseYaml(): string {
  return [
    "filters:",
    "  and:",
    `    - 'file.inFolder("${WIKI_FOLDER_NAME}")'`,
    `    - 'file.ext == "md"'`,
    `    - 'file.basename != "${WIKI_MOC_FILE.replace(/\.md$/, "")}"'`,
    "",
    "formulas:",
    `  tier_badge: 'if(privacy_tier == "cloud_safe", "🌐 Cloud-Safe", "🔒 Local-Only")'`,
    `  status_badge: 'if(status == "verified", "✅ Verified", if(status == "draft", "📝 Draft", "🗄️ Superseded"))'`,
    "",
    "properties:",
    "  note.project:",
    '    displayName: "โปรเจกต์"',
    "  note.type:",
    '    displayName: "หมวด"',
    "  formula.tier_badge:",
    '    displayName: "ชั้นความลับ"',
    "  formula.status_badge:",
    '    displayName: "สถานะ"',
    "",
    "views:",
    "  - type: table",
    '    name: "ความรู้ที่รับรองแล้ว (Verified)"',
    `    filters: 'status == "verified"'`,
    "    sort:",
    "      - property: file.mtime",
    "        direction: DESC",
    "    order:",
    "      - file.name",
    "      - project",
    "      - type",
    "      - formula.tier_badge",
    "      - file.mtime",
    "",
    "  - type: table",
    '    name: "รออนุมัติ (Drafts)"',
    `    filters: 'status == "draft"'`,
    "    sort:",
    "      - property: file.mtime",
    "        direction: DESC",
    "    order:",
    "      - file.name",
    "      - project",
    "      - formula.tier_badge",
    "      - file.mtime",
    "",
  ].join("\n");
}

function listAllWikiNotesOnDisk(wikiDir: string): WikiNoteRecord[] {
  if (!fs.existsSync(wikiDir)) return [];
  const notes: WikiNoteRecord[] = [];
  const entries = fs.readdirSync(wikiDir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (ent.name.startsWith(".")) continue;
      const subDir = path.join(wikiDir, ent.name);
      for (const f of fs.readdirSync(subDir, { withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith(".md")) continue;
        const parsed = parseWikiMarkdownFile(path.join(subDir, f.name), wikiDir);
        if (parsed) notes.push(parsed);
      }
    } else if (
      ent.isFile() &&
      ent.name.endsWith(".md") &&
      ent.name !== WIKI_MOC_FILE &&
      !ent.name.startsWith("00-")
    ) {
      const parsed = parseWikiMarkdownFile(path.join(wikiDir, ent.name), wikiDir);
      if (parsed) notes.push(parsed);
    }
  }
  notes.sort((a, b) => b.updated.localeCompare(a.updated));
  return notes;
}

export function rebuildWikiArtifacts(wikiDir?: string): void {
  const dir = wikiDir ?? resolveWikiRoots().wikiDir;
  fs.mkdirSync(dir, { recursive: true });

  const basePath = path.join(dir, WIKI_BASE_FILE);
  if (!fs.existsSync(basePath)) {
    fs.writeFileSync(basePath, buildKnowledgeBaseYaml(), "utf-8");
  }

  const all = listAllWikiNotesOnDisk(dir);
  const byProject = new Map<string, WikiNoteRecord[]>();
  for (const n of all) {
    const arr = byProject.get(n.project) ?? [];
    arr.push(n);
    byProject.set(n.project, arr);
  }

  const lines: string[] = [
    "---",
    'title: "สารบัญสมองที่สอง AI (Obsidian Second Brain)"',
    'type: "wiki-moc"',
    `updated: "${new Date().toISOString()}"`,
    "tags:",
    "  - orbit-wiki",
    "  - index",
    "---",
    "",
    "# 🧠 สารบัญสมองที่สอง AI (Second Brain Knowledge Wiki)",
    "",
    `> คลังความรู้ที่สกัดและรับรองแล้วสำหรับบอทใน **Orbit Studio** — รวมทั้งหมด **${all.length}** รายการ (\`status: verified\` ค้นได้ทันทีบนเครื่องและเปิดตารางบน Obsidian มือถือ)`,
    "",
    `![[${WIKI_BASE_FILE}]]`,
    "",
    "---",
    "",
    "## 📂 รายการความรู้แยกตามโปรเจกต์",
    "",
  ];

  if (all.length === 0) {
    lines.push(
      "_ยังไม่มีโน้ตความรู้ในสมองที่สอง — กดปุ่ม “บันทึกความรู้ / Note” หรือ “ยกระดับเป็น Wiki” บนหน้าเว็บ Orbit Studio เพื่อเพิ่มรายการแรก_"
    );
  } else {
    for (const [proj, items] of [...byProject.entries()].sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      lines.push(`### 📁 \`${proj}\` (${items.length})`);
      for (const item of items) {
        const tierIcon = item.privacy_tier === "cloud_safe" ? "🌐" : "🔒";
        const statusIcon =
          item.status === "verified"
            ? "✅"
            : item.status === "draft"
              ? "📝"
              : "🗄️";
        lines.push(
          `- ${statusIcon} ${tierIcon} [[${item.rel_path.replace(/\.md$/, "")}|${item.title}]] · \`${item.type}\` · ${item.updated.slice(0, 10)}`
        );
      }
      lines.push("");
    }
  }

  fs.writeFileSync(path.join(dir, WIKI_MOC_FILE), lines.join("\n"), "utf-8");
}

function serializeWikiNoteMarkdown(record: {
  title: string;
  type: WikiNoteType;
  project: string;
  privacy_tier: WikiPrivacyTier;
  status: WikiNoteStatus;
  updated: string;
  supersedes?: string;
  promoted_from?: string;
  aliases: string[];
  tags: string[];
  related?: string[];
  content: string;
}): string {
  const cleanTitle = sanitizeYamlScalar(record.title);
  const cleanTags = Array.from(
    new Set([
      "orbit-wiki",
      record.project,
      record.type,
      ...record.tags.map((t) =>
        t
          .trim()
          .replace(/^#+/, "")
          .replace(/[\r\n,]+/g, "")
          .replace(/\s+/g, "-")
      ),
    ].filter(Boolean))
  ).slice(0, 14);
  const cleanAliases = Array.from(
    new Set(record.aliases.map((a) => sanitizeYamlScalar(a)).filter(Boolean))
  ).slice(0, 12);
  const cleanRelated = Array.from(
    new Set((record.related ?? []).map((r) => sanitizeYamlScalar(r)).filter(Boolean))
  ).slice(0, 12);

  const lines: string[] = [
    "---",
    `title: "${cleanTitle}"`,
    `type: "${record.type}"`,
    `project: "${record.project}"`,
    `privacy_tier: "${record.privacy_tier}"`,
    `status: "${record.status}"`,
    `updated: "${record.updated}"`,
    ...(record.supersedes
      ? [`supersedes: "${sanitizeYamlScalar(record.supersedes)}"`]
      : []),
    ...(record.promoted_from
      ? [`promoted_from: "${sanitizeYamlScalar(record.promoted_from)}"`]
      : []),
  ];

  if (cleanAliases.length > 0) {
    lines.push("aliases:");
    for (const a of cleanAliases) lines.push(`  - "${a}"`);
  }
  lines.push("tags:");
  for (const t of cleanTags) lines.push(`  - "${sanitizeYamlScalar(t)}"`);
  if (cleanRelated.length > 0) {
    lines.push("related:");
    for (const r of cleanRelated) {
      const wrapped = r.startsWith("[[") ? r : `[[${r}]]`;
      lines.push(`  - "${wrapped}"`);
    }
  }
  lines.push("---", "", `# ${cleanTitle}`, "", record.content.trim(), "");
  return lines.join("\n");
}

function resolveExistingWikiFileById(
  wikiDir: string,
  idRaw: string
): { filePath: string; project: string; slug: string } | null {
  const clean = (idRaw || "").trim().replace(/\\/g, "/").replace(/\.md$/i, "");
  const parts = clean.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [proj, slug] = parts;
  if (
    !SAFE_PROJECT_RE.test(proj) ||
    !SAFE_SLUG_RE.test(slug) ||
    proj.includes("..") ||
    slug.includes("..")
  ) {
    return null;
  }
  const resolvedWiki = path.resolve(wikiDir);
  const filePath = path.resolve(resolvedWiki, proj, `${slug}.md`);
  if (!filePath.startsWith(resolvedWiki + path.sep)) return null;
  return { filePath, project: proj.toLowerCase(), slug };
}

export function listWikiNotes(opts?: {
  query?: string;
  project?: string;
  status?: WikiNoteStatus | "";
}): {
  notes: WikiNoteRecord[];
  projects: string[];
  resolution: WikiRootResolution;
} {
  const resolution = resolveWikiRoots();
  const all = listAllWikiNotesOnDisk(resolution.wikiDir);
  const projectSet = new Set<string>();
  for (const n of all) projectSet.add(n.project);

  const q = (opts?.query ?? "").trim().toLowerCase();
  const projFilter = (opts?.project ?? "").trim().toLowerCase();
  const statusFilter = (opts?.status ?? "").trim().toLowerCase();

  const notes = all.filter((n) => {
    if (projFilter && n.project.toLowerCase() !== projFilter) return false;
    if (statusFilter && n.status !== statusFilter) return false;
    if (!q) return true;
    return (
      n.title.toLowerCase().includes(q) ||
      n.content.toLowerCase().includes(q) ||
      n.project.toLowerCase().includes(q) ||
      n.type.toLowerCase().includes(q) ||
      n.aliases.some((a) => a.toLowerCase().includes(q)) ||
      n.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return {
    notes,
    projects: [...projectSet].sort((a, b) => a.localeCompare(b)),
    resolution,
  };
}

export function writeWikiNote(
  input: WriteWikiNoteInput
):
  | { ok: true; note: WikiNoteRecord; resolution: WikiRootResolution }
  | { ok: false; error: string; reasons?: string[] } {
  const title = sanitizeYamlScalar(input.title || "");
  const content = (input.content || "").trim();
  if (!title) return { ok: false, error: "กรุณาระบุหัวข้อความรู้ Wiki" };
  if (!content) return { ok: false, error: "ไม่มีเนื้อหาสำหรับบันทึก" };
  if (Buffer.byteLength(content, "utf-8") > MAX_WIKI_BYTES) {
    return { ok: false, error: "เนื้อหามีขนาดเกิน 128 KB" };
  }

  const combinedText = `${title}\n${(input.aliases ?? []).join(" ")}\n${content}`;
  const secretHits = scanNoteForSecrets(combinedText);
  if (secretHits.length > 0) {
    return {
      ok: false,
      error: "secret_detected_in_wiki",
      reasons: secretHits,
    };
  }
  const injectionHits = scanForInjection(combinedText);
  if (injectionHits.length > 0) {
    return {
      ok: false,
      error: "unsafe_wiki_content",
      reasons: injectionHits,
    };
  }

  const resolution = resolveWikiRoots();
  let project: string;
  let slug: string;
  let filePath: string;

  if (input.id && input.id.trim()) {
    const existingLoc = resolveExistingWikiFileById(resolution.wikiDir, input.id);
    if (!existingLoc) {
      return { ok: false, error: "Invalid wiki note id" };
    }
    project = existingLoc.project;
    slug = existingLoc.slug;
    filePath = existingLoc.filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  } else {
    project = sanitizeProjectSlug(input.project);
    const projDir = path.resolve(resolution.wikiDir, project);
    fs.mkdirSync(projDir, { recursive: true });
    const baseSlug = input.slug?.trim()
      ? slugifyWikiTitle(input.slug)
      : slugifyWikiTitle(title);
    slug = baseSlug;
    filePath = path.join(projDir, `${slug}.md`);
    if (!input.slug && fs.existsSync(filePath)) {
      let suffix = 2;
      while (fs.existsSync(filePath)) {
        slug = `${baseSlug}-${suffix++}`;
        filePath = path.join(projDir, `${slug}.md`);
      }
    }
  }

  const type: WikiNoteType =
    input.type && VALID_TYPES.has(input.type) ? input.type : "fact";
  const status: WikiNoteStatus =
    input.status && VALID_STATUSES.has(input.status) ? input.status : "draft";
  const privacy_tier = enforceEffectivePrivacyTier(project, input.privacy_tier);
  const supersedes = (input.supersedes ?? "").trim();
  const promoted_from = (input.promoted_from ?? "").trim();

  const md = serializeWikiNoteMarkdown({
    title,
    type,
    project,
    privacy_tier,
    status,
    updated: new Date().toISOString(),
    supersedes: supersedes || undefined,
    promoted_from: promoted_from || undefined,
    aliases: input.aliases ?? [],
    tags: input.tags ?? [],
    related: input.related,
    content,
  });

  fs.writeFileSync(filePath, md, "utf-8");

  const currentId = `${project}/${slug}`;
  if (supersedes && supersedes !== currentId) {
    setWikiNoteStatusInternal(resolution.wikiDir, supersedes, {
      status: "superseded",
    });
  }

  rebuildWikiArtifacts(resolution.wikiDir);
  const parsed = parseWikiMarkdownFile(filePath, resolution.wikiDir);
  if (!parsed) {
    return { ok: false, error: "ไม่สามารถอ่านไฟล์ Wiki ที่เพิ่งบันทึกได้" };
  }
  return { ok: true, note: parsed, resolution };
}

function setWikiNoteStatusInternal(
  wikiDir: string,
  idRaw: string,
  patch: {
    status?: WikiNoteStatus;
    privacy_tier?: WikiPrivacyTier;
    supersedes?: string;
  }
): WikiNoteRecord | null {
  const loc = resolveExistingWikiFileById(wikiDir, idRaw);
  if (!loc || !fs.existsSync(loc.filePath)) return null;
  const existing = parseWikiMarkdownFile(loc.filePath, wikiDir);
  if (!existing) return null;

  const nextStatus =
    patch.status && VALID_STATUSES.has(patch.status)
      ? patch.status
      : existing.status;
  const nextPrivacy = enforceEffectivePrivacyTier(
    existing.project,
    patch.privacy_tier ?? existing.privacy_tier
  );
  const nextSupersedes =
    patch.supersedes !== undefined ? patch.supersedes.trim() : existing.supersedes;

  const md = serializeWikiNoteMarkdown({
    title: existing.title,
    type: existing.type,
    project: existing.project,
    privacy_tier: nextPrivacy,
    status: nextStatus,
    updated: new Date().toISOString(),
    supersedes: nextSupersedes || undefined,
    promoted_from: existing.promoted_from || undefined,
    aliases: existing.aliases,
    tags: existing.tags,
    content: existing.content,
  });
  fs.writeFileSync(loc.filePath, md, "utf-8");
  return parseWikiMarkdownFile(loc.filePath, wikiDir);
}

export function setWikiNoteStatus(
  idRaw: string,
  patch: {
    status?: WikiNoteStatus;
    privacy_tier?: WikiPrivacyTier;
    supersedes?: string;
  }
): { ok: true; note: WikiNoteRecord } | { ok: false; error: string } {
  const resolution = resolveWikiRoots();
  const updated = setWikiNoteStatusInternal(resolution.wikiDir, idRaw, patch);
  if (!updated) {
    return { ok: false, error: "Wiki note not found" };
  }
  if (patch.supersedes && patch.supersedes !== updated.id) {
    setWikiNoteStatusInternal(resolution.wikiDir, patch.supersedes, {
      status: "superseded",
    });
  }
  rebuildWikiArtifacts(resolution.wikiDir);
  return { ok: true, note: updated };
}

export function deleteWikiNote(idRaw: string): { ok: boolean; error?: string } {
  const resolution = resolveWikiRoots();
  const loc = resolveExistingWikiFileById(resolution.wikiDir, idRaw);
  if (!loc) return { ok: false, error: "Invalid wiki note id" };
  if (!fs.existsSync(loc.filePath)) {
    return { ok: false, error: "Wiki note not found" };
  }
  fs.unlinkSync(loc.filePath);
  try {
    fs.rmdirSync(path.dirname(loc.filePath));
  } catch {
    // non-empty project folder stays intact
  }
  rebuildWikiArtifacts(resolution.wikiDir);
  return { ok: true };
}

/**
 * One-way idempotent promotion from `07-Saved-Notes` -> `08-Knowledge-Wiki/<project>/`.
 * Re-promoting an already-promoted Saved Note updates/returns its linked Wiki note
 * instead of creating diverging duplicate files.
 */
export function promoteSavedNoteToWiki(
  savedNoteId: string,
  overrides?: Partial<WriteWikiNoteInput>
):
  | { ok: true; note: WikiNoteRecord; alreadyPromoted: boolean }
  | { ok: false; error: string; reasons?: string[] } {
  const saved = listSavedNotes().notes.find((n) => n.id === savedNoteId.trim());
  if (!saved) {
    return { ok: false, error: "Saved note not found" };
  }

  const resolution = resolveWikiRoots();
  if (saved.promoted_wiki_id) {
    const existingLoc = resolveExistingWikiFileById(
      resolution.wikiDir,
      saved.promoted_wiki_id
    );
    if (existingLoc && fs.existsSync(existingLoc.filePath)) {
      const prevWiki = parseWikiMarkdownFile(
        existingLoc.filePath,
        resolution.wikiDir
      );
      if (prevWiki) {
        const updated = writeWikiNote({
          id: prevWiki.id,
          title: overrides?.title ?? prevWiki.title,
          type: overrides?.type ?? prevWiki.type,
          privacy_tier: overrides?.privacy_tier ?? prevWiki.privacy_tier,
          status: overrides?.status ?? prevWiki.status,
          supersedes: overrides?.supersedes ?? prevWiki.supersedes,
          promoted_from: saved.id,
          aliases: overrides?.aliases ?? prevWiki.aliases,
          tags: overrides?.tags ?? prevWiki.tags,
          related: overrides?.related,
          content: overrides?.content ?? prevWiki.content,
        });
        if (!updated.ok) return updated;
        return { ok: true, note: updated.note, alreadyPromoted: true };
      }
    }
  }

  const created = writeWikiNote({
    project: overrides?.project || saved.project || "shared",
    slug: overrides?.slug,
    title: overrides?.title || saved.title,
    type: overrides?.type ?? "fact",
    privacy_tier: overrides?.privacy_tier ?? "local_only",
    status: overrides?.status ?? "verified",
    supersedes: overrides?.supersedes,
    promoted_from: saved.id,
    aliases: overrides?.aliases ?? [],
    tags:
      overrides?.tags ??
      saved.tags.filter((t) => t.toLowerCase() !== "orbit-note"),
    related: overrides?.related,
    content: overrides?.content || saved.content,
  });
  if (!created.ok) return created;

  updateSavedNote(saved.id, {
    title: saved.title,
    content: saved.content,
    tags: saved.tags,
    promoted_wiki_id: created.note.id,
  });

  return { ok: true, note: created.note, alreadyPromoted: false };
}

export function listMobileInboxNotes(): MobileInboxNote[] {
  const { inboxDir } = resolveWikiRoots();
  if (!fs.existsSync(inboxDir)) return [];
  const items: MobileInboxNote[] = [];
  for (const ent of fs.readdirSync(inboxDir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
    if (/^README/i.test(ent.name) || ent.name.startsWith("00-") || ent.name.startsWith("_")) {
      continue;
    }
    try {
      const full = path.join(inboxDir, ent.name);
      const raw = fs.readFileSync(full, "utf-8");
      const stat = fs.statSync(full);
      const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
      const firstHeading = body.match(/^#+\s+(.+)$/m)?.[1]?.trim();
      const title = firstHeading || path.basename(ent.name, ".md");
      const plain = body.replace(/\s+/g, " ").trim();
      items.push({
        filename: ent.name,
        title,
        updated: stat.mtime.toISOString(),
        excerpt: plain.length > 140 ? `${plain.slice(0, 137)}…` : plain,
        content: body || raw.trim(),
      });
    } catch {
      // ignore unreadable file
    }
  }
  items.sort((a, b) => b.updated.localeCompare(a.updated));
  return items;
}

export function archiveMobileInboxNote(filenameRaw: string): {
  ok: boolean;
  archivedPath?: string;
  error?: string;
} {
  const filename = (filenameRaw || "").trim();
  if (
    !filename ||
    !filename.endsWith(".md") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..") ||
    /^README/i.test(filename)
  ) {
    return { ok: false, error: "Invalid inbox filename" };
  }
  const { inboxDir } = resolveWikiRoots();
  const resolvedInbox = path.resolve(inboxDir);
  const src = path.resolve(resolvedInbox, filename);
  if (!src.startsWith(resolvedInbox + path.sep) || !fs.existsSync(src)) {
    return { ok: false, error: "Inbox note not found" };
  }
  const processedDir = path.join(resolvedInbox, "processed");
  fs.mkdirSync(processedDir, { recursive: true });
  let dest = path.join(processedDir, filename);
  if (fs.existsSync(dest)) {
    const stem = path.basename(filename, ".md");
    dest = path.join(processedDir, `${stem}-${Date.now()}.md`);
  }
  try {
    fs.renameSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
    fs.unlinkSync(src);
  }
  return { ok: true, archivedPath: dest };
}
