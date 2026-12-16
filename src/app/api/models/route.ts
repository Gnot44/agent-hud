import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getDb, upsertRoleConfig } from "@/lib/db";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import {
  listBots,
  resolveBotsRoot,
  safeBotDir,
  scanForInjection,
  updateBotMarkdownModel,
} from "@/lib/bots";
import {
  RECOMMENDED_CLOUD_MODELS,
  classifyModelOption,
  isLocalModelId,
} from "@/lib/models-catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DEFAULT_MODEL = "aiva/qwen3.8-flash-next";
const MAX_LEN = 120;
// role_key doubles as "bot:<bot_id>" so allow ':' inside the key
const ROLE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,119}$/;

interface OpenCodeConfig {
  provider?: Record<string, { models?: Record<string, unknown> } | undefined>;
}

/**
 * Connected provider ids for the model switcher — reads ONLY Object.keys of
 * opencode.json `provider` and the auth.json files. NEVER reads or returns any
 * secret values.
 */
function connectedProviderKeys(): string[] {
  const keys = new Set<string>();
  try {
    const cfg = JSON.parse(
      fs.readFileSync(
        path.join(os.homedir(), ".config", "opencode", "opencode.json"),
        "utf-8"
      )
    ) as OpenCodeConfig;
    for (const k of Object.keys(cfg.provider ?? {})) keys.add(k);
  } catch {
    // Config missing or malformed: skip
  }
  for (const authPath of [
    path.join(os.homedir(), ".local", "share", "opencode", "auth.json"),
    path.join(os.homedir(), ".config", "opencode", "auth.json"),
  ]) {
    try {
      const auth = JSON.parse(fs.readFileSync(authPath, "utf-8")) as Record<string, unknown>;
      for (const k of Object.keys(auth ?? {})) keys.add(k);
    } catch {
      // Auth file missing or malformed: skip
    }
  }
  return [...keys].sort();
}

function discoverProviders(): Record<string, string[]> {
  const providers: Record<string, string[]> = {};
  const cfgPath = path.join(
    os.homedir(),
    ".config",
    "opencode",
    "opencode.json"
  );
  try {
    const raw = fs.readFileSync(cfgPath, "utf-8");
    const cfg = JSON.parse(raw) as OpenCodeConfig;
    for (const [providerId, providerDef] of Object.entries(cfg.provider ?? {})) {
      const modelIds = Object.keys(providerDef?.models ?? {});
      if (modelIds.length > 0) {
        providers[providerId] = modelIds.map((m) => `${providerId}/${m}`);
      }
    }
  } catch {
    // Config missing or malformed: fall back to defaults only
  }
  // Always advertise the default model even if the config file is absent
  const [defaultProvider, ...rest] = DEFAULT_MODEL.split("/");
  const defaultRef = `${defaultProvider}/${rest.join("/")}`;
  const list = providers[defaultProvider] ?? [];
  if (!list.includes(defaultRef)) {
    providers[defaultProvider] = [defaultRef, ...list];
  }
  return providers;
}

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const db = getDb();
  const savedRows = db
    .prepare(`SELECT role_key, model FROM agent_role_configs ORDER BY role_key`)
    .all() as Array<{ role_key: string; model: string }>;
  const saved: Record<string, string> = {};
  for (const r of savedRows) {
    saved[String(r.role_key)] = String(r.model);
  }

  const providers = discoverProviders();
  // Merge recommended cloud models (append missing, keep custom entries)
  for (const [provider, ids] of Object.entries(RECOMMENDED_CLOUD_MODELS)) {
    const list = providers[provider] ?? [];
    for (const id of ids) {
      if (!list.includes(id)) list.push(id);
    }
    providers[provider] = list;
  }
  // Merge saved custom models from agent_role_configs
  for (const model of Object.values(saved)) {
    const slash = model.indexOf("/");
    if (slash <= 0) continue;
    const provider = model.slice(0, slash);
    const list = providers[provider] ?? [];
    if (!list.includes(model)) list.push(model);
    providers[provider] = list;
  }

  const catalog = Object.values(providers)
    .flat()
    .map((id) => classifyModelOption(id));

  return NextResponse.json({
    providers,
    default_model: DEFAULT_MODEL,
    saved,
    catalog,
    connected_providers: connectedProviderKeys(),
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: { role_key?: string; model?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const roleKey = String(body.role_key ?? "").trim();
  const model = String(body.model ?? "").trim();

  if (!roleKey || !ROLE_KEY_RE.test(roleKey)) {
    return NextResponse.json(
      { error: "role_key must be a non-empty string (max 120 chars)" },
      { status: 400 }
    );
  }
  if (!model || model.length > MAX_LEN) {
    return NextResponse.json(
      { error: "model must be a non-empty string (max 120 chars)" },
      { status: 400 }
    );
  }

  // [LOCAL-ONLY GUARD] confidential local_only bots may only use local on-prem models
  if (roleKey.startsWith("bot:")) {
    const botSlug = roleKey.slice("bot:".length).trim();
    if (botSlug) {
      const { root } = resolveBotsRoot();
      const bot = listBots(root).find((b) => b.slug === botSlug);
      if (bot?.localOnly === true && !isLocalModelId(model)) {
        return NextResponse.json(
          {
            error: "local_only_requires_local_model",
            message:
              "Confidential local_only bots can only use local on-prem models (aiva/*, vllm/*, ollama/*, local/*).",
          },
          { status: 400 }
        );
      }
    }
  }

  upsertRoleConfig(roleKey, model);

  // Phase F 2-way sync: mirror `bot:<slug>` model back into <slug>/bot.md so the
  // Obsidian roster file and SQLite never drift. Non-existent test slugs continue
  // working in SQLite without touching disk.
  const botKeyMatch = roleKey.match(/^bot:([a-z0-9][a-z0-9_-]{0,48})$/);
  if (botKeyMatch) {
    const botSlug = botKeyMatch[1];
    try {
      const { root } = resolveBotsRoot();
      const botDir = safeBotDir(root, botSlug);
      const botFile = botDir ? path.join(botDir, "bot.md") : null;
      if (botFile && fs.existsSync(botFile)) {
        const updated = updateBotMarkdownModel(fs.readFileSync(botFile, "utf-8"), model);
        if (scanForInjection(updated).length === 0) {
          fs.writeFileSync(botFile, updated, "utf-8");
        }
      }
    } catch {
      // Best-effort: agent_role_configs remains the source of truth on failure
    }
  }

  return NextResponse.json({ ok: true, role_key: roleKey, model });
}