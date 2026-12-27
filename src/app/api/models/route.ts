import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { CORE_ROLE_KEYS, getRoleConfigsMap, upsertRoleConfig } from "@/lib/db";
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
  DEFAULT_LOCAL_MODEL,
  DIRECT_API_CAPABILITY_BADGE,
  RECOMMENDED_CLOUD_MODELS,
  classifyModelOption,
  isLocalModelId,
} from "@/lib/models-catalog";
import {
  detectOpenCodeCliInstalled,
  getProviderTrustSummary,
  readOpenCodeAndOrbitCatalog,
  refreshOpenCodeLiveModelsAsync,
} from "@/lib/providers-registry";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_LEN = 120;
const ROLE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,119}$/;

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const roleCfgMap = getRoleConfigsMap();
  const saved: Record<string, string> = {};
  const roleLocalOnly: Record<string, boolean> = {
    aiva: false,
    aiva_qa: false,
    aiva_critic: false,
  };
  for (const [key, val] of Object.entries(roleCfgMap)) {
    saved[key] = val.model;
    if ((CORE_ROLE_KEYS as readonly string[]).includes(key)) {
      roleLocalOnly[key] = val.localOnly;
    }
  }

  const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
  if (forceRefresh) {
    await refreshOpenCodeLiveModelsAsync(true);
  }
  const { providers, connectedProviders, opencodeLiveProviders } =
    readOpenCodeAndOrbitCatalog({ forceRefresh: false });
  const trust = getProviderTrustSummary();
  const opencodeInstalled = detectOpenCodeCliInstalled();

  // Merge recommended cloud models ONLY for providers that do not already have
  // a live discovered model list (prevents polluting connected providers with stale IDs).
  for (const [provider, ids] of Object.entries(RECOMMENDED_CLOUD_MODELS)) {
    const existing = providers[provider];
    if (existing && existing.length > 0) continue;
    providers[provider] = [...ids];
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
    .map((id) =>
      classifyModelOption(id, {
        trustedLocalProviders: trust.trustedLocalProviders,
        untrustedOverrides: trust.untrustedOverrides,
        directApiProviders: trust.directApiProviders,
        externalLocalProviders: trust.externalLocalProviders,
      })
    );

  return NextResponse.json({
    providers,
    default_model: DEFAULT_LOCAL_MODEL,
    saved,
    role_local_only: roleLocalOnly,
    catalog,
    connected_providers: connectedProviders,
    trusted_local_providers: trust.trustedLocalProviders,
    untrusted_local_overrides: trust.untrustedOverrides,
    model_trust_overrides: trust.modelTrustOverrides,
    direct_api_providers: trust.directApiProviders,
    external_local_providers: trust.externalLocalProviders,
    opencode_installed: opencodeInstalled,
    opencode_live_providers: opencodeLiveProviders,
    direct_api_capability_badge: DIRECT_API_CAPABILITY_BADGE,
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: { role_key?: string; model?: string; local_only?: boolean } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const roleKey = String(body.role_key ?? "").trim();
  const existingMap = getRoleConfigsMap();
  const rawModel =
    body.model !== undefined
      ? String(body.model).trim()
      : existingMap[roleKey]?.model ?? DEFAULT_LOCAL_MODEL;
  const model = rawModel;
  const hasLocalOnlyProp = typeof body.local_only === "boolean";
  const isCoreRole = (CORE_ROLE_KEYS as readonly string[]).includes(roleKey);
  const effectiveCoreLocalOnly = isCoreRole
    ? hasLocalOnlyProp
      ? Boolean(body.local_only)
      : existingMap[roleKey]?.localOnly === true
    : false;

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

  const trust = getProviderTrustSummary();

  // [LOCAL-ONLY GUARD] Core Roles with local_only enabled AND confidential local_only bots
  // may only use trusted local models
  if (
    isCoreRole &&
    effectiveCoreLocalOnly &&
    !isLocalModelId(model, trust.trustedLocalProviders, trust.untrustedOverrides)
  ) {
    return NextResponse.json(
      {
        error: "local_only_requires_local_model",
        message:
          "Core roles locked to LOCAL-ONLY can only use trusted local models (aiva/*, vllm/*, ollama/*, local/*, or a provider marked Trusted LOCAL-ONLY).",
      },
      { status: 400 }
    );
  }

  if (roleKey.startsWith("bot:")) {
    const botSlug = roleKey.slice("bot:".length).trim();
    if (botSlug) {
      const { root } = resolveBotsRoot();
      const bot = listBots(root).find((b) => b.slug === botSlug);
      if (
        bot?.localOnly === true &&
        !isLocalModelId(model, trust.trustedLocalProviders, trust.untrustedOverrides)
      ) {
        return NextResponse.json(
          {
            error: "local_only_requires_local_model",
            message:
              "Confidential local_only bots can only use trusted local models (aiva/*, vllm/*, ollama/*, local/*, or a provider marked Trusted LOCAL-ONLY).",
          },
          { status: 400 }
        );
      }
    }
  }

  const reasons = scanForInjection(model);
  if (reasons.length > 0) {
    return NextResponse.json(
      { error: "unsafe_model_value", reasons },
      { status: 400 }
    );
  }

  upsertRoleConfig(roleKey, model, {
    ...(isCoreRole && hasLocalOnlyProp
      ? { localOnly: Boolean(body.local_only) }
      : {}),
  });

  // Phase F: 2-Way Model Sync — persist back into <slug>/bot.md so CLI & Obsidian stay aligned
  if (roleKey.startsWith("bot:")) {
    const botSlug = roleKey.slice("bot:".length).trim();
    if (botSlug) {
      const { root } = resolveBotsRoot();
      const dir = safeBotDir(root, botSlug);
      if (dir) {
        const mdPath = path.join(dir, "bot.md");
        if (fs.existsSync(mdPath)) {
          const raw = fs.readFileSync(mdPath, "utf-8");
          fs.writeFileSync(mdPath, updateBotMarkdownModel(raw, model), "utf-8");
        }
      }
    }
  }

  return NextResponse.json({
    ok: true,
    role_key: roleKey,
    model,
    ...(isCoreRole ? { local_only: effectiveCoreLocalOnly } : {}),
  });
}
