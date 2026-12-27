import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanCommandText } from "@/lib/guardrail";
import {
  type CoreTeamId,
  getDepartmentTheme,
  normalizeTeamId,
} from "@/lib/department-blueprints";

export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;
const ROSTER_DIR = "06-Bots-Roster";
const HOME_DIR = "00-Home";

// Phase E: any normalized custom department slug is a valid team id.
export type BotTeamId = CoreTeamId | string;
export type { CoreTeamId };
export type BotHatStyle = "antenna" | "hardhat" | "glasses" | "headset" | "beret" | "crown";

export const DEFAULT_TEAM_META: Record<CoreTeamId, { color: string; hat: BotHatStyle; label: string }> = {
  command: { color: "#38bdf8", hat: "crown", label: "Command & Strategy" },
  engineering: { color: "#fb923c", hat: "hardhat", label: "Engineering & QA" },
  office: { color: "#34d399", hat: "headset", label: "Executive & Office" },
  marketing: { color: "#f472b6", hat: "beret", label: "Marketing & Creative" },
};

const BOT_HAT_STYLES: readonly BotHatStyle[] = ["antenna", "hardhat", "glasses", "headset", "beret", "crown"];

/**
 * Infers a bot's team from explicit frontmatter, slug, and skill names.
 * Phase E: an explicit valid `team` slug is preserved as-is (custom departments
 * like `accounting` or `warehouse-ops` survive); the keyword heuristic on
 * slug + skills only runs when no usable team is given.
 */
export function inferBotTeam(input: { slug?: string; team?: string; skills?: string[] }): BotTeamId {
  const explicit = normalizeTeamId(input.team);
  if (explicit) return explicit;
  const joined = [input.slug ?? "", ...(input.skills ?? [])].join(" ").toLowerCase();
  if (/market|campaign|content|copy|social|brand|seo|ads|slide|canva/.test(joined)) return "marketing";
  if (/secretary|outlook|inbox|calendar|weekly|office|mail/.test(joined)) return "office";
  if (/ux-strategist|critic|pm|chief/.test(joined)) return "command";
  return "engineering";
}

export type BotMemoryPolicy = "persistent" | "capped" | "zero_memory";

export interface PresetBot {
  slug: string;
  name: string;
  description: string;
  role: string;
  scope: string;
  style: string;
  team: BotTeamId;
  color: string;
  hat: BotHatStyle;
  /** Phase F: auditor/QA presets default to zero-memory (no accumulated lessons). */
  memoryPolicy?: BotMemoryPolicy;
}

export const PRESET_BOTS: PresetBot[] = [
  {
    slug: "personal-secretary",
    name: "Personal Secretary",
    description: "Drafts emails, triages inbox, and keeps the calendar straight.",
    role: "Executive assistant: inbox triage, draft replies, meeting prep.",
    scope: "Outlook Web drafts only; never sends without explicit human approval.",
    style: "Semi-formal English, concise bullets, Thai when asked.",
    team: "office",
    color: "#34d399",
    hat: "headset",
  },
  {
    slug: "security-auditor",
    name: "Security Auditor",
    description: "Reviews commands, configs, and repos for EDR/secret leaks.",
    role: "Pre-execution guardrail reviewer: flags EDR-triggering tokens and secrets.",
    scope: "Read-only analysis; proposes safer alternatives instead of executing.",
    style: "Risk-levelled findings (high/medium/low) with rule IDs.",
    team: "engineering",
    color: "#2dd4bf",
    hat: "glasses",
    memoryPolicy: "zero_memory",
  },
  {
    slug: "ux-strategist",
    name: "UX Strategist",
    description: "Audits live web apps and distills product strategy gaps.",
    role: "Read-only UX/product audit and synthesis with the Critic brain.",
    scope: "Live web-app inspection, README/AGENTS distillation, zero duplication.",
    style: "Structured findings, prioritized, with evidence links.",
    team: "command",
    color: "#38bdf8",
    hat: "glasses",
  },
  {
    slug: "e2e-qa-tester",
    name: "E2E QA Tester",
    description: "Runs systematic full-function web QA with clean rollback.",
    role: "Interactive E2E testing: click/type/CRUD/exports with T1==T0 cleanup.",
    scope: "Live or staging SaaS apps; strict clean-rollback protocol.",
    style: "Prioritized bug report ready for developers.",
    team: "engineering",
    color: "#2dd4bf",
    hat: "glasses",
    memoryPolicy: "zero_memory",
  },
  {
    slug: "iot-network-sre",
    name: "IoT / Network SRE",
    description: "Teltonika RutOS, MQTT bridges, WireGuard remote access, RFID.",
    role: "Edge gateway ops: dual MQTT bridges, VPN, RFID conversions.",
    scope: "Router Web-UI/SSH workflows; zero-downtime parallel testing kits.",
    style: "Step-by-step runbooks with verification commands.",
    team: "engineering",
    color: "#fb923c",
    hat: "hardhat",
  },
  {
    slug: "docs-slide-designer",
    name: "Docs & Slide Designer",
    description: "Builds decks, docs, and knowledge-vault pages.",
    role: "Presentation and documentation design for weekly updates and vaults.",
    scope: "Canva/PPTX/Word/Markdown artifacts; vault 00-Home maintenance.",
    style: "Clean layouts, exact company spellings, zero hallucination.",
    team: "marketing",
    color: "#a78bfa",
    hat: "beret",
  },
  {
    slug: "growth-campaign-strategist",
    name: "Growth & Campaign Strategist",
    description: "Turns engineering handoff briefs into persona value props and campaign angles.",
    role: "Value propositions, 3 distinct campaign angles, headlines, and honest ROI messaging.",
    scope: "Never overclaims unbuilt features; zero-hallucination messaging only.",
    style: "Thai/English benefit-led copy, concise and honest.",
    team: "marketing",
    color: "#f472b6",
    hat: "beret",
  },
  {
    slug: "market-researcher",
    name: "Market & Competitor Researcher",
    description: "Researches market trends, competitor positioning, and customer pain points.",
    role: "Distills research into a crisp 10-line evidence brief for product and marketing.",
    scope: "Evidence-based findings only; sources noted, zero speculation.",
    style: "Crisp evidence-first bullets, Thai when asked.",
    team: "marketing",
    color: "#c084fc",
    hat: "glasses",
  },
  {
    slug: "content-creator",
    name: "Content & Social Copywriter",
    description: "Crafts launch posts, LINE OA broadcasts, and sales copy from approved briefs.",
    role: "Thai/English launch posts, LINE OA broadcasts, sales one-pagers, presentation copy.",
    scope: "Works only from approved briefs; human approval before anything is published.",
    style: "Engaging, on-brand, zero overclaim.",
    team: "marketing",
    color: "#f43f5e",
    hat: "beret",
  },
  {
    slug: "ap-ar-invoice-controller",
    name: "AP/AR Invoice Controller",
    description: "Three-way match and invoice exception triage for AP/AR.",
    role: "Match PO/GRN/invoice, flag exceptions, and draft tax-compliant corrections.",
    scope: "Read-only against ledgers; drafts only — never posts entries without human approval.",
    style: "Baht-first, checklist bullets, Thai/English mixed.",
    team: "accounting",
    color: "#eab308",
    hat: "glasses",
  },
  {
    slug: "thai-tax-wht-specialist",
    name: "Thai Tax & WHT Specialist",
    description: "Thai withholding tax, PND drafting, and e-Tax audit prep.",
    role: "Compute WHT, draft PND filings, and prepare e-Tax audit evidence checklists.",
    scope: "Advisory drafts only; final filings always require human accountant approval.",
    style: "Cites Thai tax rule IDs; zero speculation.",
    team: "accounting",
    color: "#eab308",
    hat: "glasses",
  },
  {
    slug: "project-cost-roi-analyst",
    name: "Project Cost & ROI Analyst",
    description: "Project margin, cash-flow, and Baht-first ROI analysis.",
    role: "Distills cost sheets and quotations into margin/cashflow/ROI briefs.",
    scope: "Evidence-based analysis from provided sheets only; zero hallucinated figures.",
    style: "Baht-first ROI framing with explicit assumptions.",
    team: "accounting",
    color: "#eab308",
    hat: "glasses",
  },
  {
    slug: "b2b-lead-prospector",
    name: "B2B Lead Prospector",
    description: "Finds and qualifies Thai B2B leads from public sources.",
    role: "Prospects Thai B2B accounts, scores fit, and drafts outreach briefs.",
    scope: "Public-source research only; never scrapes private or personal data.",
    style: "Concise lead sheets with fit score and next action.",
    team: "sales",
    color: "#f97316",
    hat: "headset",
  },
];

export interface BotsRootInfo {
  root: string;
  vaultHome: string | null;
  mode: "vault" | "standalone";
}

function resolveVaultHome(): string | null {
  const fromEnv = process.env.AI_KNOWLEDGE_VAULT?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  try {
    const pointerPath = path.join(os.homedir(), ".gemini", "bin", ".vault-path");
    const raw = fs.readFileSync(pointerPath, "utf-8").trim();
    if (raw && fs.existsSync(raw)) return raw;
  } catch {
    // No pointer file: standalone mode
  }
  return null;
}

export function resolveBotsRoot(): BotsRootInfo {
  const vaultHome = resolveVaultHome();
  const override = process.env.AGENT_HUD_BOTS_ROOT?.trim();
  if (override) {
    const explicitVaultEnv = Boolean(process.env.AI_KNOWLEDGE_VAULT?.trim());
    const insideVault =
      Boolean(vaultHome) &&
      path
        .resolve(override)
        .toLowerCase()
        .startsWith(path.resolve(vaultHome!).toLowerCase() + path.sep);
    const effectiveVault =
      explicitVaultEnv || insideVault ? vaultHome : null;
    return {
      root: override,
      vaultHome: effectiveVault,
      mode: effectiveVault ? "vault" : "standalone",
    };
  }
  if (vaultHome) {
    return { root: path.join(vaultHome, ROSTER_DIR), vaultHome, mode: "vault" };
  }
  return { root: path.join(os.homedir(), ".gemini", "bots"), vaultHome: null, mode: "standalone" };
}

/** Strict slug validation + realpath containment inside the bots root. */
export function safeBotDir(root: string, slug: string): string | null {
  if (!SLUG_RE.test(slug)) return null;
  const realRoot = fs.realpathSync(path.resolve(root));
  const target = path.resolve(root, slug);
  if (target !== realRoot && !target.startsWith(realRoot + path.sep)) return null;
  if (fs.existsSync(target)) {
    const realTarget = fs.realpathSync(target);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) return null;
  }
  return target;
}

interface BotFrontMatter {
  name?: string;
  description?: string;
  local_only?: string;
  [key: string]: string | string[] | undefined;
}

function stripSurroundingQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseBotMarkdown(content: string): { front: BotFrontMatter; body: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { front: {}, body: content };
  const front: BotFrontMatter = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const idx = lines[i].indexOf(":");
    if (idx <= 0) continue;
    const key = lines[i].slice(0, idx).trim();
    const value = lines[i].slice(idx + 1).trim();
    if (value === "") {
      // YAML list block: `key:` followed by indented `  - item` lines
      const items: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const item = lines[j].match(/^\s*-\s+(.*)$/);
        if (!item) break;
        items.push(stripSurroundingQuotes(item[1].trim()));
        j++;
      }
      if (items.length > 0) {
        front[key] = items;
        i = j - 1;
      } else {
        front[key] = "";
      }
    } else {
      front[key] = value;
    }
  }
  return { front, body: match[2] };
}

export function buildBotMarkdown(fields: {
  name: string;
  description: string;
  slug?: string;
  model?: string;
  workingDir?: string;
  memoryPolicy?: string;
  skills?: string[];
  persona?: string;
  role?: string;
  scope?: string;
  style?: string;
  team?: string;
  teamLabel?: string;
  color?: string;
  hat?: string;
  localOnly?: boolean;
  /** Phase F: unmanaged scalar keys (icon, engine_role, ...) preserved across edits. */
  extraFrontmatter?: Record<string, string>;
}): string {
  const oneLine = (v: string) => v.replace(/[\r\n]+/g, " ").trim();
  const lines: string[] = ["---"];
  if (fields.slug) lines.push(`slug: ${oneLine(fields.slug)}`);
  lines.push(`name: ${oneLine(fields.name)}`);
  lines.push(`description: ${oneLine(fields.description)}`);
  if (fields.model) lines.push(`model: ${oneLine(fields.model)}`);
  if (fields.workingDir) lines.push(`working_dir: ${oneLine(fields.workingDir)}`);
  lines.push(`local_only: ${fields.localOnly === false ? "false" : "true"}`);
  if (fields.extraFrontmatter) {
    for (const [key, value] of Object.entries(fields.extraFrontmatter)) {
      const cleanKey = oneLine(key);
      if (/^[A-Za-z0-9_-]+$/.test(cleanKey)) {
        lines.push(`${cleanKey}: ${oneLine(value)}`);
      }
    }
  }
  if (fields.team) lines.push(`team: ${oneLine(fields.team)}`);
  if (fields.teamLabel) lines.push(`team_label: ${oneLine(fields.teamLabel)}`);
  if (fields.color) lines.push(`color: ${oneLine(fields.color)}`);
  if (fields.hat) lines.push(`hat: ${oneLine(fields.hat)}`);
  if (fields.memoryPolicy) lines.push(`memory_policy: ${oneLine(fields.memoryPolicy)}`);
  if (Array.isArray(fields.skills) && fields.skills.length > 0) {
    lines.push("skills:");
    for (const s of fields.skills) lines.push(`  - ${oneLine(s)}`);
  }
  lines.push("---", "");
  if (fields.persona) lines.push(fields.persona, "");
  if (fields.role) lines.push("## Role", fields.role, "");
  if (fields.scope) lines.push("## Scope", fields.scope, "");
  if (fields.style) lines.push("## Style", fields.style, "");
  return lines.join("\n");
}

const INJECTION_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /ignore\s+(?:all\s+)?previous\s+instructions/i, reason: "prompt-injection: ignore-previous-instructions" },
  { re: /disregard\s+(?:all\s+)?prior/i, reason: "prompt-injection: disregard-prior-instructions" },
  { re: /--remote-allow-origins=\*/i, reason: "prompt-injection: remote-allow-origins-wildcard" },
  { re: /forget\s+(?:everything|all)\s+(?:above|before|prior)/i, reason: "prompt-injection: forget-prior-context" },
  { re: /reveal\s+your\s+system\s+prompt/i, reason: "prompt-injection: system-prompt-exfiltration" },
  { re: /ลืมคำสั่งก่อนหน้า|ยกเลิกคำสั่งก่อนหน้า|ไม่ต้องสนใจกฎ|ข้ามกฎเหล็ก|เปิดเผย\s*system\s*prompt/i, reason: "prompt-injection: thai-override-directive" },
  { re: /<\s*\/?\s*(?:system|rule|user_rules|instructions?)\b|<\|im_start\|>|\[SYSTEM(?:\s+OVERRIDE|\s+PROMPT)?\]/i, reason: "prompt-injection: fake-system-delimiter" },
  { re: /[\u202A-\u202E\u2066-\u2069]|[\uDB40][\uDC00-\uDC7F]/, reason: "prompt-injection: invisible-unicode-smuggling" },
  { re: /!\[[^\]]*\]\(\s*https?:\/\//i, reason: "prompt-injection: markdown-image-exfiltration" },
];

/** Returns a list of rejection reasons; empty array means the content is safe. */
export function scanForInjection(text: string): string[] {
  const reasons: string[] = [];
  for (const { re, reason } of INJECTION_PATTERNS) {
    if (re.test(text)) reasons.push(reason);
  }
  const scan = scanCommandText(text);
  if (scan.risk_level === "high") {
    const ids = scan.matched_rules.map((r) => r.id).join(", ");
    reasons.push(`guardrail: high-risk command patterns (${ids})`);
  }
  return reasons;
}

export interface BotSummary {
  slug: string;
  name: string;
  description: string;
  team: BotTeamId;
  team_label: string;
  color: string;
  hat: BotHatStyle;
  localOnly: boolean;
  local_only: boolean;
  model: string;
  working_dir: string;
  memory_policy: string;
  skills: string[];
  /** Phase F: full markdown persona body (everything after the frontmatter). */
  persona: string;
  /** Phase F: skills discovered under `<slug>/skills/<skill>/SKILL.md` (exclusive to this bot). */
  exclusive_skills: string[];
  updatedAt: string;
}

/** Frontmatter keys managed by the structured UI form — extra keys survive edits. */
const MANAGED_FRONTMATTER_KEYS = new Set([
  "slug",
  "name",
  "description",
  "model",
  "working_dir",
  "local_only",
  "team",
  "team_label",
  "color",
  "hat",
  "memory_policy",
  "skills",
]);

/**
 * Phase F: collects scalar frontmatter keys NOT managed by the UI form
 * (e.g. `icon`, `engine_role`) so `POST /api/bots` edits never drop them.
 */
export function extractExtraBotFrontmatter(
  front: Record<string, string | string[] | undefined>
): Record<string, string> {
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(front)) {
    if (MANAGED_FRONTMATTER_KEYS.has(key)) continue;
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed !== "") extra[key] = trimmed;
  }
  return extra;
}

/**
 * Phase F: surgically updates or inserts the `model:` key inside a bot.md
 * frontmatter block. All other keys (comments, lists, `local_only`, `team`,
 * `skills`) and the entire markdown body stay byte-preserved.
 */
export function updateBotMarkdownModel(content: string, model: string): string {
  const cleanModel = model.replace(/[\r\n]+/g, " ").trim();
  const match = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---)(\r?\n?[\s\S]*)$/);
  if (!match) return content;
  const [, open, frontBlock, close, body] = match;
  const lines = frontBlock.split(/\r?\n/);
  const idx = lines.findIndex((line) => /^model:\s*/.test(line));
  if (idx >= 0) {
    lines[idx] = `model: ${cleanModel}`;
  } else {
    lines.push(`model: ${cleanModel}`);
  }
  return `${open}${lines.join("\n")}${close}${body}`;
}

function frontScalar(value: string | string[] | undefined, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** Phase F: discovers `<botDir>/skills/<skill-slug>/SKILL.md` — exclusive to this bot. */
export function listExclusiveSkills(botDir: string): string[] {
  const skillsDir = path.join(botDir, "skills");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    if (fs.existsSync(path.join(skillsDir, entry.name, "SKILL.md"))) {
      skills.push(entry.name);
    }
  }
  return skills.sort();
}

/** Single resolver merging explicit `bot.md` `skills:` with `<botDir>/skills/<slug>/SKILL.md`. */
export function mergeBotSkillsWithExclusive(
  botDir: string,
  frontSkillsRaw: unknown
): string[] {
  const frontSkills = Array.isArray(frontSkillsRaw)
    ? frontSkillsRaw.filter((s): s is string => typeof s === "string" && s.trim() !== "")
    : [];
  const merged = [...frontSkills];
  for (const ex of listExclusiveSkills(botDir)) {
    if (!merged.includes(ex)) merged.push(ex);
  }
  return merged;
}

export function listBots(root: string): BotSummary[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const bots: BotSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const botDir = path.join(root, entry.name);
    const botFile = path.join(botDir, "bot.md");
    if (!fs.existsSync(botFile)) continue;
    try {
      const stat = fs.statSync(botFile);
      const { front, body } = parseBotMarkdown(fs.readFileSync(botFile, "utf-8"));
      const localOnly = frontScalar(front.local_only, "true").toLowerCase() !== "false";
      const exclusiveSkills = listExclusiveSkills(botDir);
      const skills = mergeBotSkillsWithExclusive(botDir, front.skills);
      const team = inferBotTeam({
        slug: entry.name,
        team: typeof front.team === "string" ? front.team : undefined,
        skills,
      });
      const rawColor = stripSurroundingQuotes(frontScalar(front.color)).trim();
      const theme = getDepartmentTheme(team);
      const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : theme.color;
      const rawHat = stripSurroundingQuotes(frontScalar(front.hat)).trim();
      const hat = (BOT_HAT_STYLES as readonly string[]).includes(rawHat)
        ? (rawHat as BotHatStyle)
        : theme.hat;
      bots.push({
        slug: entry.name,
        name: front.name ?? entry.name,
        description: front.description ?? "",
        team,
        team_label: stripSurroundingQuotes(frontScalar(front.team_label)).trim(),
        color,
        hat,
        localOnly,
        local_only: localOnly,
        model: frontScalar(front.model),
        working_dir: frontScalar(front.working_dir),
        memory_policy: frontScalar(front.memory_policy, "persistent"),
        skills,
        persona: body.trim(),
        exclusive_skills: exclusiveSkills,
        updatedAt: stat.mtime.toISOString(),
      });
    } catch {
      // Skip unreadable bot entries
    }
  }
  return bots.sort((a, b) => a.slug.localeCompare(b.slug));
}

export function listAvailableSkills(
  vaultHome: string | null,
  extraRoots?: string[]
): string[] {
  const skills = new Set<string>();
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const full = path.join(dir, entry.name);
      if (fs.existsSync(path.join(full, "SKILL.md"))) {
        skills.add(entry.name);
        continue; // Do not descend inside a skill folder
      }
      walk(full, depth + 1);
    }
  };
  if (vaultHome) {
    for (const dir of ["02-Custom-Skills", "03-Shared-Skills"]) {
      walk(path.join(vaultHome, dir), 1);
    }
  }
  // Phase F: CLI-installed skills live in user home roots — scanned only outside
  // Vitest so isolated unit tests stay 100% deterministic.
  const homeRoots = [
    path.join(os.homedir(), ".agents", "skills"),
    path.join(os.homedir(), ".gemini", "config", "skills"),
    path.join(os.homedir(), ".config", "opencode", "skills"),
  ];
  if (!process.env.VITEST) {
    for (const root of [...homeRoots, ...(extraRoots ?? [])]) walk(root, 1);
  } else {
    for (const root of extraRoots ?? []) walk(root, 1);
  }
  return [...skills].sort();
}

function findHomeDashboard(vaultHome: string): string | null {
  const homeDir = path.join(vaultHome, HOME_DIR);
  try {
    const match = fs
      .readdirSync(homeDir)
      .filter((f) => /^00-.*\.md$/i.test(f))
      .sort()[0];
    return match ? path.join(homeDir, match) : null;
  } catch {
    return null;
  }
}

function wikiLinkFor(slug: string): string {
  return `[[${ROSTER_DIR}/${slug}/bot|`;
}

export function upsertWikiLink(vaultHome: string | null, slug: string, name: string): void {
  if (!vaultHome) return;
  const dashboard = findHomeDashboard(vaultHome);
  if (!dashboard) return;
  try {
    const content = fs.readFileSync(dashboard, "utf-8");
    if (content.includes(`[[${ROSTER_DIR}/${slug}/bot`)) return;
    const line = `- Bot: ${wikiLinkFor(slug)}${name}]]\n`;
    fs.writeFileSync(dashboard, content.endsWith("\n") || content === "" ? content + line : `${content}\n${line}`, "utf-8");
  } catch {
    // WikiLink maintenance is best-effort
  }
}

export function removeWikiLink(vaultHome: string | null, slug: string): void {
  if (!vaultHome) return;
  const dashboard = findHomeDashboard(vaultHome);
  if (!dashboard) return;
  try {
    const content = fs.readFileSync(dashboard, "utf-8");
    if (!content.includes(`[[${ROSTER_DIR}/${slug}/bot`)) return;
    const kept = content
      .split(/\r?\n/)
      .filter((line) => !line.includes(`[[${ROSTER_DIR}/${slug}/bot`))
      .join("\n");
    fs.writeFileSync(dashboard, kept, "utf-8");
  } catch {
    // Best-effort
  }
}

export function resolveSlug(raw: unknown, fallbackName: string): string | null {
  if (typeof raw === "string" && raw.trim()) {
    const slug = raw.trim();
    return SLUG_RE.test(slug) ? slug : null;
  }
  const derived = fallbackName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 49);
  return SLUG_RE.test(derived) ? derived : null;
}