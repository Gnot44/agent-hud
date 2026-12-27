import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listBots, parseBotMarkdown, scanForInjection, SLUG_RE } from "@/lib/bots";
import { scanNoteForSecrets } from "@/lib/notes-vault";

export type SkillScope = "custom" | "shared" | "bot_exclusive";

export const DEFAULT_CUSTOM_SKILL_CATEGORIES = [
  "1-Orchestration-QA",
  "2-Office-Mail-Canva",
  "3-Ford-IoT-RutOS",
  "4-Agent-HUD",
  "5-Marketing-Growth",
  "6-Commercial-Pricing",
] as const;

export const SKILL_CATEGORY_LABELS: Record<string, string> = {
  "1-Orchestration-QA": "1 · ระบบคุมทีม AI & QA",
  "2-Office-Mail-Canva": "2 · งานออฟฟิศ อีเมล & สไลด์",
  "3-Ford-IoT-RutOS": "3 · IoT, RFID & Teltonika RutOS",
  "4-Agent-HUD": "4 · Orbit Studio & สมองที่ 2",
  "5-Marketing-Growth": "5 · การตลาด คอนเทนต์ & ครีเอทีฟ",
  "6-Commercial-Pricing": "6 · ต้นทุน ราคาแพ็กเกจ & Deal Desk",
};

const CATEGORY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_SKILL_BYTES = 192 * 1024;

export interface SkillsRootsResolution {
  vaultRoot: string | null;
  vaultConfigured: boolean;
  customRoot: string;
  sharedRoot: string;
  botsRoot: string;
  homeRoot: string | null;
}

export interface SkillItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  category: string;
  owner_bot?: string;
  assigned_bots: string[];
  rel_path: string;
  updated: string;
  excerpt: string;
  content: string;
  extra_files_count: number;
}

export interface WriteSkillInput {
  id?: string;
  create_only?: boolean;
  scope?: SkillScope;
  category?: string;
  owner_bot?: string;
  slug?: string;
  description: string;
  content: string;
}

export function resolveSkillsRoots(): SkillsRootsResolution {
  const vaultOverride = process.env.AGENT_HUD_SKILLS_VAULT_ROOT?.trim();
  const homeOverride = process.env.AGENT_HUD_SKILLS_HOME_ROOT?.trim();

  let vaultRoot: string | null = null;
  if (vaultOverride) {
    vaultRoot = path.resolve(vaultOverride);
  } else if (process.env.AI_KNOWLEDGE_VAULT?.trim()) {
    const envVault = path.resolve(process.env.AI_KNOWLEDGE_VAULT.trim());
    if (fs.existsSync(envVault)) vaultRoot = envVault;
  } else {
    try {
      const ptr = path.join(os.homedir(), ".gemini", "bin", ".vault-path");
      if (fs.existsSync(ptr)) {
        const saved = fs.readFileSync(ptr, "utf-8").trim();
        if (saved && fs.existsSync(saved)) {
          vaultRoot = path.resolve(saved);
        }
      }
    } catch {
      // Standalone fallback
    }
  }

  if (vaultRoot) {
    return {
      vaultRoot,
      vaultConfigured: true,
      customRoot: path.join(vaultRoot, "02-Custom-Skills"),
      sharedRoot: path.join(vaultRoot, "03-Shared-Skills"),
      botsRoot: path.join(vaultRoot, "06-Bots-Roster"),
      homeRoot: homeOverride
        ? path.resolve(homeOverride)
        : vaultOverride
          ? null
          : os.homedir(),
    };
  }

  const standaloneHome = homeOverride ? path.resolve(homeOverride) : os.homedir();
  return {
    vaultRoot: null,
    vaultConfigured: false,
    customRoot: path.join(standaloneHome, ".gemini", "config", "skills"),
    sharedRoot: path.join(standaloneHome, ".agents", "skills"),
    botsRoot: path.join(standaloneHome, ".gemini", "bots"),
    homeRoot: standaloneHome,
  };
}

function sanitizeOneLineYaml(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatYamlScalar(raw: string): string {
  const clean = sanitizeOneLineYaml(raw);
  if (/[:#\[\]{}&*!|>'"%@`]/.test(clean)) {
    return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return clean;
}

function stripOuterQuotes(val: string): string {
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'")))
  ) {
    return val
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return val;
}

function parseSkillFile(
  skillFilePath: string,
  slug: string
): {
  name: string;
  description: string;
  extraLines: string[];
  body: string;
  excerpt: string;
  updated: string;
} | null {
  try {
    const raw = fs.readFileSync(skillFilePath, "utf-8");
    const stat = fs.statSync(skillFilePath);
    let name = slug;
    let description = "";
    const extraLines: string[] = [];
    let body = raw.trim();

    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (fmMatch) {
      const fmLines = fmMatch[1].split(/\r?\n/);
      body = fmMatch[2].trim();
      for (let i = 0; i < fmLines.length; i++) {
        const line = fmLines[i];
        const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
        if (!kv) {
          if (line.trim()) extraLines.push(line);
          continue;
        }
        const key = kv[1].toLowerCase();
        const val = kv[2].trim();
        if (key === "name") {
          const parsed = stripOuterQuotes(val).trim();
          if (parsed) name = parsed;
        } else if (key === "description") {
          if (val === "|" || val === ">" || val === "|-" || val === ">-") {
            const parts: string[] = [];
            let j = i + 1;
            while (j < fmLines.length && /^\s+\S/.test(fmLines[j])) {
              parts.push(fmLines[j].trim());
              j++;
            }
            description = parts.join(" ");
            i = j - 1;
          } else {
            description = stripOuterQuotes(val).trim();
          }
        } else {
          extraLines.push(line);
        }
      }
    }

    const plain = body
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*_`|\[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const excerpt = plain.length > 160 ? `${plain.slice(0, 157)}…` : plain;

    return {
      name,
      description,
      extraLines,
      body,
      excerpt,
      updated: stat.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

function countCompanionFiles(skillDir: string, depth = 0): number {
  if (depth > 4) return 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    if (e.isFile()) {
      if (depth === 0 && e.name === "SKILL.md") continue;
      count += 1;
    } else if (e.isDirectory()) {
      count += countCompanionFiles(path.join(skillDir, e.name), depth + 1);
    }
  }
  return count;
}

function buildBotSkillUsageMap(botsRoot: string): {
  usageMap: Map<string, string[]>;
  explicitFrontmatterMap: Map<string, string[]>;
  bots: Array<{ slug: string; name: string; team: string }>;
} {
  const usageMap = new Map<string, Set<string>>();
  const explicitMap = new Map<string, Set<string>>();
  const bots = listBots(botsRoot);

  for (const b of bots) {
    for (const sk of b.skills) {
      if (!usageMap.has(sk)) usageMap.set(sk, new Set());
      usageMap.get(sk)!.add(b.slug);
    }
    // Also read explicit frontmatter `skills:` so active reference guard matches sync-agent-kit.ps1
    const botMdPath = path.join(botsRoot, b.slug, "bot.md");
    try {
      if (fs.existsSync(botMdPath)) {
        const { front } = parseBotMarkdown(fs.readFileSync(botMdPath, "utf-8"));
        const frontSkills = Array.isArray(front.skills) ? front.skills : [];
        for (const sk of frontSkills) {
          if (!explicitMap.has(sk)) explicitMap.set(sk, new Set());
          explicitMap.get(sk)!.add(b.slug);
        }
      }
    } catch {
      // ignore unreadable bot.md
    }
  }

  const toSortedRecord = (m: Map<string, Set<string>>) => {
    const out = new Map<string, string[]>();
    for (const [k, set] of m.entries()) {
      out.set(k, [...set].sort((a, b) => a.localeCompare(b)));
    }
    return out;
  };

  return {
    usageMap: toSortedRecord(usageMap),
    explicitFrontmatterMap: toSortedRecord(explicitMap),
    bots: bots.map((b) => ({ slug: b.slug, name: b.name, team: b.team })),
  };
}

function discoverAllSkillsInternal(res: SkillsRootsResolution): {
  skills: SkillItem[];
  categories: string[];
  explicitFrontmatterMap: Map<string, string[]>;
  bots: Array<{ slug: string; name: string; team: string }>;
} {
  const { usageMap, explicitFrontmatterMap, bots } = buildBotSkillUsageMap(
    res.botsRoot
  );
  const skills: SkillItem[] = [];
  const categorySet = new Set<string>(DEFAULT_CUSTOM_SKILL_CATEGORIES);

  const relFromBase = (absFile: string): string => {
    const base = res.vaultRoot ?? res.homeRoot ?? path.dirname(absFile);
    return path.relative(base, absFile).replace(/\\/g, "/");
  };

  // 1. Custom Skills (02-Custom-Skills/<category>/<slug>/SKILL.md or flat <slug>/SKILL.md)
  if (fs.existsSync(res.customRoot)) {
    const lvl1 = fs.readdirSync(res.customRoot, { withFileTypes: true });
    for (const d1 of lvl1) {
      if (!d1.isDirectory() || d1.name.startsWith(".") || d1.name.startsWith("_")) {
        continue;
      }
      const d1Path = path.join(res.customRoot, d1.name);
      const directSkillMd = path.join(d1Path, "SKILL.md");
      if (fs.existsSync(directSkillMd)) {
        const parsed = parseSkillFile(directSkillMd, d1.name);
        if (parsed) {
          skills.push({
            id: `custom:${d1.name}`,
            slug: d1.name,
            name: parsed.name,
            description: parsed.description,
            scope: "custom",
            category: "Custom",
            assigned_bots: usageMap.get(d1.name) ?? [],
            rel_path: relFromBase(directSkillMd),
            updated: parsed.updated,
            excerpt: parsed.excerpt,
            content: parsed.body,
            extra_files_count: countCompanionFiles(d1Path),
          });
        }
        continue;
      }

      categorySet.add(d1.name);
      let lvl2: fs.Dirent[] = [];
      try {
        lvl2 = fs.readdirSync(d1Path, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d2 of lvl2) {
        if (!d2.isDirectory() || d2.name.startsWith(".") || d2.name.startsWith("_")) {
          continue;
        }
        const skillDir = path.join(d1Path, d2.name);
        const skillMd = path.join(skillDir, "SKILL.md");
        if (!fs.existsSync(skillMd)) continue;
        const parsed = parseSkillFile(skillMd, d2.name);
        if (!parsed) continue;
        skills.push({
          id: `custom:${d1.name}/${d2.name}`,
          slug: d2.name,
          name: parsed.name,
          description: parsed.description,
          scope: "custom",
          category: d1.name,
          assigned_bots: usageMap.get(d2.name) ?? [],
          rel_path: relFromBase(skillMd),
          updated: parsed.updated,
          excerpt: parsed.excerpt,
          content: parsed.body,
          extra_files_count: countCompanionFiles(skillDir),
        });
      }
    }
  }

  // 2. Shared Skills (03-Shared-Skills/<slug>/SKILL.md)
  if (fs.existsSync(res.sharedRoot)) {
    const entries = fs.readdirSync(res.sharedRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        entry.name.startsWith("_")
      ) {
        continue;
      }
      const skillDir = path.join(res.sharedRoot, entry.name);
      const skillMd = path.join(skillDir, "SKILL.md");
      if (!fs.existsSync(skillMd)) continue;
      const parsed = parseSkillFile(skillMd, entry.name);
      if (!parsed) continue;
      skills.push({
        id: `shared:${entry.name}`,
        slug: entry.name,
        name: parsed.name,
        description: parsed.description,
        scope: "shared",
        category: "Shared",
        assigned_bots: usageMap.get(entry.name) ?? [],
        rel_path: relFromBase(skillMd),
        updated: parsed.updated,
        excerpt: parsed.excerpt,
        content: parsed.body,
        extra_files_count: countCompanionFiles(skillDir),
      });
    }
  }

  // 3. Bot-Exclusive Skills (06-Bots-Roster/<botSlug>/skills/<slug>/SKILL.md)
  if (fs.existsSync(res.botsRoot)) {
    const botDirs = fs.readdirSync(res.botsRoot, { withFileTypes: true });
    for (const bDir of botDirs) {
      if (
        !bDir.isDirectory() ||
        bDir.name.startsWith(".") ||
        bDir.name.startsWith("_")
      ) {
        continue;
      }
      const botSkillsDir = path.join(res.botsRoot, bDir.name, "skills");
      if (!fs.existsSync(botSkillsDir)) continue;
      let exEntries: fs.Dirent[] = [];
      try {
        exEntries = fs.readdirSync(botSkillsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ex of exEntries) {
        if (
          !ex.isDirectory() ||
          ex.name.startsWith(".") ||
          ex.name.startsWith("_")
        ) {
          continue;
        }
        const skillDir = path.join(botSkillsDir, ex.name);
        const skillMd = path.join(skillDir, "SKILL.md");
        if (!fs.existsSync(skillMd)) continue;
        const parsed = parseSkillFile(skillMd, ex.name);
        if (!parsed) continue;
        const assigned = Array.from(
          new Set([bDir.name, ...(usageMap.get(ex.name) ?? [])])
        );
        skills.push({
          id: `bot:${bDir.name}/${ex.name}`,
          slug: ex.name,
          name: parsed.name,
          description: parsed.description,
          scope: "bot_exclusive",
          category: `@${bDir.name}`,
          owner_bot: bDir.name,
          assigned_bots: assigned,
          rel_path: relFromBase(skillMd),
          updated: parsed.updated,
          excerpt: parsed.excerpt,
          content: parsed.body,
          extra_files_count: countCompanionFiles(skillDir),
        });
      }
    }
  }

  const scopeRank = (s: SkillScope) =>
    s === "custom" ? 0 : s === "shared" ? 1 : 2;
  skills.sort((a, b) => {
    const r = scopeRank(a.scope) - scopeRank(b.scope);
    if (r !== 0) return r;
    const c = a.category.localeCompare(b.category);
    if (c !== 0) return c;
    return a.slug.localeCompare(b.slug);
  });

  return {
    skills,
    categories: [...categorySet].sort((a, b) => a.localeCompare(b)),
    explicitFrontmatterMap,
    bots,
  };
}

export function listVaultSkills(opts?: {
  query?: string;
  scope?: string;
  category?: string;
}): {
  skills: SkillItem[];
  totalCount: number;
  categories: string[];
  bots: Array<{ slug: string; name: string; team: string }>;
  resolution: SkillsRootsResolution;
} {
  const resolution = resolveSkillsRoots();
  const { skills: all, categories, bots } = discoverAllSkillsInternal(resolution);

  const q = (opts?.query ?? "").trim().toLowerCase();
  const scope = (opts?.scope ?? "").trim();
  const category = (opts?.category ?? "").trim();

  const filtered = all.filter((s) => {
    if (scope && s.scope !== scope) return false;
    if (category && s.category !== category) return false;
    if (!q) return true;
    return (
      s.slug.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.assigned_bots.some((b) => b.toLowerCase().includes(q)) ||
      s.content.toLowerCase().includes(q)
    );
  });

  return {
    skills: filtered,
    totalCount: all.length,
    categories,
    bots,
    resolution,
  };
}

function findHomeDashboardFile(vaultRoot: string): string | null {
  const homeDir = path.join(vaultRoot, "00-Home");
  try {
    if (!fs.existsSync(homeDir)) return null;
    const match = fs
      .readdirSync(homeDir)
      .filter((f) => /^00-.*\.md$/i.test(f))
      .sort()[0];
    return match ? path.join(homeDir, match) : null;
  } catch {
    return null;
  }
}

function sanitizeDashboardDescription(desc: string): string {
  // Never emit `[[...]]` inside 00-Home descriptions because sync-agent-kit.ps1
  // validates every `[[...]]` token in 00-Home/00-*.md as a Vault file path.
  const cleaned = desc
    .replace(/\[\[|\]\]/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 140 ? `${cleaned.slice(0, 137)}…` : cleaned;
}

function upsertSkillInHomeDashboard(
  vaultRoot: string,
  opts: {
    scope: "custom" | "shared";
    category?: string;
    slug: string;
    description: string;
  }
): void {
  const dashPath = findHomeDashboardFile(vaultRoot);
  if (!dashPath) return;

  const raw = fs.readFileSync(dashPath, "utf-8");
  if (raw.includes(`/${opts.slug}/SKILL`)) return;

  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const safeDesc = sanitizeDashboardDescription(opts.description);
  const linkTarget =
    opts.scope === "custom"
      ? `02-Custom-Skills/${opts.category}/${opts.slug}/SKILL`
      : `03-Shared-Skills/${opts.slug}/SKILL`;
  const sectionPrefix =
    opts.scope === "custom"
      ? `[[02-Custom-Skills/${opts.category}/`
      : `[[03-Shared-Skills/`;

  let lastSectionLinkIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(sectionPrefix)) {
      lastSectionLinkIdx = i;
    }
  }

  if (lastSectionLinkIdx >= 0) {
    const isBlockquote = lines[lastSectionLinkIdx].trimStart().startsWith(">");
    const entryLine = isBlockquote
      ? `> - **[[${linkTarget}|${opts.slug}]]** — ${safeDesc}`
      : `- **[[${linkTarget}|${opts.slug}]]** — ${safeDesc}`;

    let insertAt = lastSectionLinkIdx + 1;
    if (isBlockquote) {
      while (
        insertAt < lines.length &&
        lines[insertAt].startsWith(">   ") &&
        !lines[insertAt].startsWith("> - ")
      ) {
        insertAt++;
      }
      lines.splice(insertAt, 0, ">", entryLine);
    } else {
      lines.splice(insertAt, 0, entryLine);
    }
    fs.writeFileSync(dashPath, lines.join(eol), "utf-8");
    return;
  }

  const fallbackLine = `- **[[${linkTarget}|${opts.slug}]]** — ${safeDesc}`;
  const trimmed = raw.trimEnd();
  fs.writeFileSync(dashPath, `${trimmed}${eol}${fallbackLine}${eol}`, "utf-8");
}

function removeSkillFromHomeDashboard(vaultRoot: string, slug: string): void {
  const dashPath = findHomeDashboardFile(vaultRoot);
  if (!dashPath) return;

  const raw = fs.readFileSync(dashPath, "utf-8");
  const needle = `/${slug}/SKILL`;
  if (!raw.includes(needle)) return;

  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.includes(needle)) {
      const isQuotedBullet = /^\s*>\s*-\s+/.test(ln);
      if (isQuotedBullet) {
        while (
          i + 1 < lines.length &&
          /^>\s{2,}\S/.test(lines[i + 1]) &&
          !/^>\s*-\s+/.test(lines[i + 1])
        ) {
          i++;
        }
        if (
          kept.length > 0 &&
          kept[kept.length - 1].trim() === ">" &&
          (i + 1 >= lines.length || !lines[i + 1].trimStart().startsWith(">"))
        ) {
          kept.pop();
        }
      }
      continue;
    }
    kept.push(ln);
  }

  fs.writeFileSync(dashPath, kept.join(eol), "utf-8");
}

function getClientMirrorDirs(
  homeRoot: string,
  scope: "custom" | "shared",
  slug: string
): { primaryTrackedFile: string; primaryRelKey: string; targetDirs: string[] } {
  const primaryBase =
    scope === "custom"
      ? path.join(homeRoot, ".gemini", "config", "skills", slug)
      : path.join(homeRoot, ".agents", "skills", slug);
  const primaryRelKey =
    scope === "custom"
      ? `.gemini/config/skills/${slug}/SKILL.md`
      : `.agents/skills/${slug}/SKILL.md`;
  const targetDirs = [
    primaryBase,
    path.join(homeRoot, ".config", "opencode", "skills", slug),
    path.join(homeRoot, ".claude", "skills", slug),
    path.join(homeRoot, ".codex", "skills", slug),
  ];
  return {
    primaryTrackedFile: path.join(primaryBase, "SKILL.md"),
    primaryRelKey,
    targetDirs,
  };
}

function updateSyncManifestHash(
  vaultRoot: string,
  relKey: string,
  sha256Upper: string | null
): void {
  const manifestPath = path.join(vaultRoot, ".sync-manifest.json");
  if (!fs.existsSync(manifestPath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
      version?: number;
      generatedUtc?: string;
      vault?: string;
      files?: Record<string, string>;
    };
    const files: Record<string, string> =
      parsed.files && typeof parsed.files === "object" ? { ...parsed.files } : {};
    if (sha256Upper) {
      files[relKey] = sha256Upper;
    } else {
      delete files[relKey];
    }
    const nextObj = {
      version: parsed.version ?? 1,
      generatedUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      vault: parsed.vault ?? vaultRoot,
      files,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(nextObj, null, 2), "utf-8");
  } catch {
    // Non-fatal manifest update
  }
}

function mirrorSkillToClients(
  res: SkillsRootsResolution,
  scope: "custom" | "shared",
  slug: string,
  vaultSkillDir: string
): void {
  if (!res.vaultConfigured || !res.vaultRoot || !res.homeRoot) return;
  const { primaryTrackedFile, primaryRelKey, targetDirs } = getClientMirrorDirs(
    res.homeRoot,
    scope,
    slug
  );
  for (const dst of targetDirs) {
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(vaultSkillDir, dst, { recursive: true, force: true });
  }
  if (fs.existsSync(primaryTrackedFile)) {
    const sha = crypto
      .createHash("sha256")
      .update(fs.readFileSync(primaryTrackedFile))
      .digest("hex")
      .toUpperCase();
    updateSyncManifestHash(res.vaultRoot, primaryRelKey, sha);
  }
}

function removeSkillFromClients(
  res: SkillsRootsResolution,
  scope: "custom" | "shared",
  slug: string
): void {
  if (!res.vaultConfigured || !res.vaultRoot) return;
  const relKey =
    scope === "custom"
      ? `.gemini/config/skills/${slug}/SKILL.md`
      : `.agents/skills/${slug}/SKILL.md`;
  if (res.homeRoot) {
    const { targetDirs } = getClientMirrorDirs(res.homeRoot, scope, slug);
    for (const dst of targetDirs) {
      fs.rmSync(dst, { recursive: true, force: true });
    }
  }
  updateSyncManifestHash(res.vaultRoot, relKey, null);
}

function resolveSkillDirFromItem(
  res: SkillsRootsResolution,
  item: SkillItem
): { dir: string; allowedRoot: string } | null {
  if (item.scope === "custom") {
    const dir =
      item.category === "Custom" && !res.vaultConfigured
        ? path.resolve(res.customRoot, item.slug)
        : path.resolve(res.customRoot, item.category, item.slug);
    return { dir, allowedRoot: path.resolve(res.customRoot) };
  }
  if (item.scope === "shared") {
    return {
      dir: path.resolve(res.sharedRoot, item.slug),
      allowedRoot: path.resolve(res.sharedRoot),
    };
  }
  if (item.scope === "bot_exclusive" && item.owner_bot) {
    return {
      dir: path.resolve(res.botsRoot, item.owner_bot, "skills", item.slug),
      allowedRoot: path.resolve(res.botsRoot),
    };
  }
  return null;
}

export function writeVaultSkill(
  input: WriteSkillInput
):
  | {
      ok: true;
      skill: SkillItem;
      created: boolean;
      resolution: SkillsRootsResolution;
    }
  | {
      ok: false;
      status: number;
      error: string;
      reasons?: string[];
    } {
  const description = sanitizeOneLineYaml(input.description || "");
  const content = (input.content || "").trim();
  if (!description) {
    return {
      ok: false,
      status: 400,
      error: "กรุณาระบุคำอธิบายเงื่อนไขการเรียกใช้ Skill (description)",
    };
  }
  if (description.length > 1024) {
    return {
      ok: false,
      status: 400,
      error: "description ยาวเกิน 1,024 ตัวอักษร",
    };
  }
  if (!content) {
    return {
      ok: false,
      status: 400,
      error: "กรุณาระบุเนื้อหาขั้นตอนของ Skill (SKILL.md)",
    };
  }
  if (Buffer.byteLength(content, "utf-8") > MAX_SKILL_BYTES) {
    return {
      ok: false,
      status: 400,
      error: "เนื้อหา SKILL.md มีขนาดเกิน 192 KB",
    };
  }

  const res = resolveSkillsRoots();
  const { skills: existingAll } = discoverAllSkillsInternal(res);

  let targetScope: SkillScope;
  let targetCategory: string;
  let targetOwnerBot: string | undefined;
  let targetSlug: string;
  let targetDir: string;
  let allowedRoot: string;
  let extraLines: string[] = [];
  let created = false;

  if (input.id && input.id.trim() && !input.create_only) {
    const found = existingAll.find((s) => s.id === input.id!.trim());
    if (!found) {
      return { ok: false, status: 404, error: "skill_not_found" };
    }
    const loc = resolveSkillDirFromItem(res, found);
    if (!loc) {
      return { ok: false, status: 400, error: "invalid_skill_location" };
    }
    targetScope = found.scope;
    targetCategory = found.category;
    targetOwnerBot = found.owner_bot;
    targetSlug = found.slug;
    targetDir = loc.dir;
    allowedRoot = loc.allowedRoot;
    const prevParsed = parseSkillFile(
      path.join(targetDir, "SKILL.md"),
      targetSlug
    );
    extraLines = prevParsed?.extraLines ?? [];
  } else {
    created = true;
    targetSlug = (input.slug || "").trim().toLowerCase();
    if (!SLUG_RE.test(targetSlug)) {
      return {
        ok: false,
        status: 400,
        error:
          "ชื่อรหัส Skill (slug) ต้องเป็นตัวพิมพ์เล็ก a-z, 0-9 หรือขีดกลาง เช่น rutos-vlan-check",
      };
    }

    targetScope =
      input.scope === "shared" || input.scope === "bot_exclusive"
        ? input.scope
        : "custom";

    if (targetScope === "custom" || targetScope === "shared") {
      // sync-agent-kit.ps1 requires unique skill slugs across ALL custom + shared skills
      const collision = existingAll.find(
        (s) =>
          (s.scope === "custom" || s.scope === "shared") &&
          s.slug === targetSlug
      );
      if (collision) {
        return {
          ok: false,
          status: 409,
          error: "skill_already_exists",
        };
      }
    }

    if (targetScope === "custom") {
      if (res.vaultConfigured) {
        const cat = (input.category || "4-Agent-HUD").trim();
        if (!CATEGORY_RE.test(cat)) {
          return { ok: false, status: 400, error: "invalid_skill_category" };
        }
        targetCategory = cat;
        allowedRoot = path.resolve(res.customRoot);
        targetDir = path.resolve(res.customRoot, targetCategory, targetSlug);
      } else {
        targetCategory = "Custom";
        allowedRoot = path.resolve(res.customRoot);
        targetDir = path.resolve(res.customRoot, targetSlug);
      }
    } else if (targetScope === "shared") {
      targetCategory = "Shared";
      allowedRoot = path.resolve(res.sharedRoot);
      targetDir = path.resolve(res.sharedRoot, targetSlug);
    } else {
      const owner = (input.owner_bot || "").trim();
      if (!SLUG_RE.test(owner)) {
        return { ok: false, status: 400, error: "invalid_owner_bot" };
      }
      const ownerBotMd = path.resolve(res.botsRoot, owner, "bot.md");
      if (!fs.existsSync(ownerBotMd)) {
        return { ok: false, status: 404, error: "owner_bot_not_found" };
      }
      const dupEx = existingAll.find(
        (s) =>
          s.scope === "bot_exclusive" &&
          s.owner_bot === owner &&
          s.slug === targetSlug
      );
      if (dupEx) {
        return { ok: false, status: 409, error: "skill_already_exists" };
      }
      targetOwnerBot = owner;
      targetCategory = `@${owner}`;
      allowedRoot = path.resolve(res.botsRoot);
      targetDir = path.resolve(res.botsRoot, owner, "skills", targetSlug);
    }
  }

  if (!targetDir.startsWith(allowedRoot + path.sep)) {
    return { ok: false, status: 400, error: "invalid_skill_path" };
  }

  const fullMarkdown = [
    "---",
    `name: ${targetSlug}`,
    `description: ${formatYamlScalar(description)}`,
    ...extraLines,
    "---",
    "",
    content,
    "",
  ].join("\n");

  const secretHits = scanNoteForSecrets(fullMarkdown);
  if (secretHits.length > 0) {
    return {
      ok: false,
      status: 400,
      error: "secret_detected_in_skill",
      reasons: secretHits,
    };
  }
  const injectionHits = scanForInjection(fullMarkdown);
  if (injectionHits.length > 0) {
    return {
      ok: false,
      status: 400,
      error: "unsafe_skill_content",
      reasons: injectionHits,
    };
  }

  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, "SKILL.md"), fullMarkdown, "utf-8");

  if (
    res.vaultConfigured &&
    res.vaultRoot &&
    (targetScope === "custom" || targetScope === "shared")
  ) {
    upsertSkillInHomeDashboard(res.vaultRoot, {
      scope: targetScope,
      category: targetCategory,
      slug: targetSlug,
      description,
    });
    mirrorSkillToClients(res, targetScope, targetSlug, targetDir);
  }

  const refreshed = discoverAllSkillsInternal(res).skills;
  const expectedId =
    targetScope === "custom"
      ? res.vaultConfigured
        ? `custom:${targetCategory}/${targetSlug}`
        : `custom:${targetSlug}`
      : targetScope === "shared"
        ? `shared:${targetSlug}`
        : `bot:${targetOwnerBot}/${targetSlug}`;

  const saved = refreshed.find((s) => s.id === expectedId);
  if (!saved) {
    return {
      ok: false,
      status: 500,
      error: "ไม่สามารถอ่านไฟล์ SKILL.md ที่เพิ่งบันทึกได้",
    };
  }

  return {
    ok: true,
    skill: saved,
    created,
    resolution: res,
  };
}

export function deleteVaultSkill(
  idRaw: string
):
  | { ok: true; id: string; slug: string }
  | { ok: false; status: number; error: string; bots?: string[] } {
  const queryId = (idRaw || "").trim();
  if (!queryId) {
    return { ok: false, status: 400, error: "missing_skill_id" };
  }

  const res = resolveSkillsRoots();
  const { skills, explicitFrontmatterMap } = discoverAllSkillsInternal(res);
  const found =
    skills.find((s) => s.id === queryId) ??
    skills.find((s) => s.slug === queryId);
  if (!found) {
    return { ok: false, status: 404, error: "skill_not_found" };
  }

  if (found.scope === "custom" || found.scope === "shared") {
    const referencingBots = explicitFrontmatterMap.get(found.slug) ?? [];
    if (referencingBots.length > 0) {
      return {
        ok: false,
        status: 409,
        error: "skill_in_use_by_bots",
        bots: referencingBots,
      };
    }
  }

  const loc = resolveSkillDirFromItem(res, found);
  if (!loc || !loc.dir.startsWith(loc.allowedRoot + path.sep)) {
    return { ok: false, status: 400, error: "invalid_skill_path" };
  }
  if (!fs.existsSync(loc.dir)) {
    return { ok: false, status: 404, error: "skill_not_found" };
  }

  fs.rmSync(loc.dir, { recursive: true, force: true });

  if (
    res.vaultConfigured &&
    res.vaultRoot &&
    (found.scope === "custom" || found.scope === "shared")
  ) {
    removeSkillFromHomeDashboard(res.vaultRoot, found.slug);
    removeSkillFromClients(res, found.scope, found.slug);
  }

  return { ok: true, id: found.id, slug: found.slug };
}
