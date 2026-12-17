import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { isLanGatewayRequest, verifyLanReadOrLoopback } from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  SLUG_RE,
  PRESET_BOTS,
  resolveBotsRoot,
  parseBotMarkdown,
  buildBotMarkdown,
  extractExtraBotFrontmatter,
  scanForInjection,
  safeBotDir,
  listBots,
  listAvailableSkills,
  upsertWikiLink,
  removeWikiLink,
  resolveSlug,
} from "@/lib/bots";
import { deleteRoleConfig, upsertRoleConfig } from "@/lib/db";
import { DEPARTMENT_BLUEPRINTS } from "@/lib/department-blueprints";
import { isLocalModelId } from "@/lib/models-catalog";
import { getProviderTrustSummary } from "@/lib/providers-registry";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanDenied = verifyLanReadOrLoopback(req);
  if (lanDenied) return lanDenied;

  const { root, vaultHome, mode } = resolveBotsRoot();
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch {
    // Read-only listing still works below
  }

  // Phase F: single-bot detail mode — `GET /api/bots?slug=<slug>` returns the
  // full BotSummary (including the markdown `persona` body) for the Edit form.
  const isLan = isLanGatewayRequest(req);
  const slugParam = req.nextUrl.searchParams.get("slug")?.trim() ?? "";
  if (slugParam) {
    if (isLan) {
      return NextResponse.json({ error: "Desktop-only endpoint" }, { status: 403 });
    }
    if (!SLUG_RE.test(slugParam)) {
      return NextResponse.json({ error: "invalid slug" }, { status: 400 });
    }
    const bot = listBots(root).find((b) => b.slug === slugParam);
    if (!bot) {
      return NextResponse.json({ error: "bot not found" }, { status: 404 });
    }
    return NextResponse.json({ bot });
  }

  if (isLan) {
    return NextResponse.json({
      mode,
      botsRoot: "",
      vaultHome: null,
      bots: listBots(root).map((b) => ({ ...b, working_dir: "", persona: "" })),
      availableSkills: [],
      presets: [],
      departmentBlueprints: [],
    });
  }

  return NextResponse.json({
    mode,
    botsRoot: root,
    vaultHome,
    bots: listBots(root),
    availableSkills: listAvailableSkills(vaultHome),
    presets: PRESET_BOTS,
    departmentBlueprints: DEPARTMENT_BLUEPRINTS,
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    mode?: string;
    slug?: string;
    name?: string;
    description?: string;
    role?: string;
    scope?: string;
    style?: string;
    local_only?: boolean;
    markdown?: string;
    working_dir?: string;
    model?: string;
    memory_policy?: string;
    skills?: string[];
    persona?: string;
    team?: string;
    team_label?: string;
    color?: string;
    hat?: string;
    create_only?: boolean;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { root, vaultHome } = resolveBotsRoot();
  fs.mkdirSync(root, { recursive: true });

  if (body.mode === "import_markdown") {
    const markdown = typeof body.markdown === "string" ? body.markdown : "";
    if (!markdown.trim()) {
      return NextResponse.json({ error: "markdown is required for import" }, { status: 400 });
    }
    const reasons = scanForInjection(markdown);
    if (reasons.length > 0) {
      return NextResponse.json({ error: "unsafe_bot_markdown", reasons }, { status: 400 });
    }
    const { front } = parseBotMarkdown(markdown);
    // [LOCAL-ONLY GUARD] confidential imported bots may only use local on-prem models
    const importedModel = typeof front.model === "string" ? front.model.trim() : "";
    const importedLocalOnly =
      typeof front.local_only === "string" && /^(true|yes|1)$/i.test(front.local_only);
    const importTrust = getProviderTrustSummary();
    if (
      importedLocalOnly &&
      importedModel &&
      !isLocalModelId(
        importedModel,
        importTrust.trustedLocalProviders,
        importTrust.untrustedOverrides
      )
    ) {
      return NextResponse.json(
        { error: "local_only_requires_local_model" },
        { status: 400 }
      );
    }
    const name = (typeof body.name === "string" && body.name.trim()) || front.name || "Imported Bot";
    const slug = resolveSlug(body.slug, name);
    if (!slug) {
      return NextResponse.json({ error: "invalid slug (must match ^[a-z0-9][a-z0-9_-]{0,48}$)" }, { status: 400 });
    }
    const dir = safeBotDir(root, slug);
    if (!dir) {
      return NextResponse.json({ error: "invalid slug (path traversal rejected)" }, { status: 400 });
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "bot.md"), markdown, "utf-8");
    } catch {
      return NextResponse.json({ error: "Failed to write bot.md" }, { status: 500 });
    }
    upsertWikiLink(vaultHome, slug, name);
    if (importedModel && !(process.env.VITEST && !process.env.AGENT_HUD_DB)) {
      try {
        upsertRoleConfig(`bot:${slug}`, importedModel);
      } catch {
        // Best-effort SQLite sync
      }
    }
    return NextResponse.json({ ok: true, mode: "import", slug, name });
  }

  // Default: create/update a bot from structured fields
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ error: "name is required (max 120 chars)" }, { status: 400 });
  }
  const persona = typeof body.persona === "string" ? body.persona : "";
  if (persona.trim()) {
    const personaReasons = scanForInjection(persona);
    if (personaReasons.length > 0) {
      return NextResponse.json({ error: "unsafe_bot_markdown", reasons: personaReasons }, { status: 400 });
    }
  }
  // [LOCAL-ONLY GUARD] confidential local_only bots may only use local on-prem models
  const model = typeof body.model === "string" ? body.model.trim() : "";
  const localOnly = body.local_only !== false;
  const trust = getProviderTrustSummary();
  if (
    localOnly &&
    model &&
    !isLocalModelId(model, trust.trustedLocalProviders, trust.untrustedOverrides)
  ) {
    return NextResponse.json(
      { error: "local_only_requires_local_model" },
      { status: 400 }
    );
  }
  const slug = resolveSlug(body.slug, name);
  if (!slug) {
    return NextResponse.json({ error: "invalid slug (must match ^[a-z0-9][a-z0-9_-]{0,48}$)" }, { status: 400 });
  }
  const dir = safeBotDir(root, slug);
  if (!dir) {
    return NextResponse.json({ error: "invalid slug (path traversal rejected)" }, { status: 400 });
  }
  // Phase F: preserve unmanaged frontmatter scalars (icon, engine_role, ...) when
  // editing an existing bot.md so the Edit round-trip never drops fields.
  const botFile = path.join(dir, "bot.md");
  const existed = fs.existsSync(botFile);
  if (body.create_only === true && existed) {
    return NextResponse.json(
      {
        error: "bot_already_exists",
        message: "Bot slug already exists. Edit the existing bot or choose a different slug.",
      },
      { status: 409 }
    );
  }
  let extraFrontmatter: Record<string, string> | undefined;
  if (existed) {
    try {
      const { front: existingFront } = parseBotMarkdown(
        fs.readFileSync(botFile, "utf-8")
      );
      extraFrontmatter = extractExtraBotFrontmatter(existingFront);
    } catch {
      // Unreadable existing file: write without extras rather than fail
    }
  }
  const markdown = buildBotMarkdown({
    slug,
    name,
    description,
    model: model || undefined,
    workingDir: typeof body.working_dir === "string" ? body.working_dir : undefined,
    memoryPolicy: typeof body.memory_policy === "string" ? body.memory_policy : undefined,
    skills: Array.isArray(body.skills)
      ? body.skills.filter((s): s is string => typeof s === "string" && s.trim() !== "")
      : undefined,
    persona: persona.trim() || undefined,
    role: typeof body.role === "string" ? body.role : undefined,
    scope: typeof body.scope === "string" ? body.scope : undefined,
    style: typeof body.style === "string" ? body.style : undefined,
    team: typeof body.team === "string" ? body.team : undefined,
    teamLabel: typeof body.team_label === "string" ? body.team_label : undefined,
    color: typeof body.color === "string" ? body.color : undefined,
    hat: typeof body.hat === "string" ? body.hat : undefined,
    localOnly,
    extraFrontmatter,
  });
  const markdownReasons = scanForInjection(markdown);
  if (markdownReasons.length > 0) {
    return NextResponse.json({ error: "unsafe_bot_markdown", reasons: markdownReasons }, { status: 400 });
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(botFile, markdown, "utf-8");
  } catch {
    return NextResponse.json({ error: "Failed to write bot.md" }, { status: 500 });
  }
  upsertWikiLink(vaultHome, slug, name);
  // Phase F 2-way sync: mirror the bot.md model into agent_role_configs['bot:<slug>'].
  // Guarded so tests without an isolated AGENT_HUD_DB never touch data/agent_hud.db.
  if (model && !(process.env.VITEST && !process.env.AGENT_HUD_DB)) {
    try {
      upsertRoleConfig(`bot:${slug}`, model);
    } catch {
      // Best-effort: bot.md is the source of truth; SQLite sync may lag
    }
  }
  return NextResponse.json({
    ok: true,
    mode: existed ? "update" : "create",
    updated: existed,
    slug,
    name,
  });
}

export async function DELETE(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const slug = req.nextUrl.searchParams.get("slug")?.trim() ?? "";
  if (!SLUG_RE.test(slug)) {
    return NextResponse.json({ error: "invalid slug" }, { status: 400 });
  }
  const { root, vaultHome } = resolveBotsRoot();
  const dir = safeBotDir(root, slug);
  if (!dir) {
    return NextResponse.json({ error: "invalid slug (path traversal rejected)" }, { status: 400 });
  }
  if (!fs.existsSync(dir)) {
    return NextResponse.json({ error: "bot not found" }, { status: 404 });
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    return NextResponse.json({ error: "Failed to remove bot directory" }, { status: 500 });
  }
  removeWikiLink(vaultHome, slug);
  if (!(process.env.VITEST && !process.env.AGENT_HUD_DB)) {
    try {
      deleteRoleConfig(`bot:${slug}`);
    } catch {
      // Best-effort cleanup
    }
  }
  return NextResponse.json({ ok: true, removed: slug });
}