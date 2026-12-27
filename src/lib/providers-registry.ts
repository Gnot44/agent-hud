import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { getDb, upsertRoleConfig } from "./db";
import {
  listBots,
  resolveBotsRoot,
  safeBotDir,
  updateBotMarkdownModel,
} from "./bots";
import {
  BUILTIN_LOCAL_PROVIDERS,
  DEFAULT_LOCAL_MODEL,
  isExternalBaseUrl,
  type ModelExecutionMode,
  type ProviderProtocol,
} from "./models-catalog";

export const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const LIVE_MODELS_CACHE_TTL_MS = 300_000;
const LIVE_MODELS_FAIL_COOLDOWN_MS = 60_000;

let liveModelsCache: {
  at: number;
  providers: Record<string, string[]>;
} | null = null;
let liveModelsInflight: Promise<Record<string, string[]>> | null = null;

export function invalidateOpenCodeModelsCache(): void {
  liveModelsCache = null;
}

export function resolveOpenCodeModelsCacheFile(): string | null {
  const override = process.env.AGENT_HUD_OPENCODE_MODELS_CACHE?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.env.VITEST) {
    return null;
  }
  return path.join(os.homedir(), ".gemini", "orbit-opencode-models-cache.json");
}

export interface OrbitProviderEntry {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  execution_mode: ModelExecutionMode;
  base_url: string;
  models: string[];
  trusted_local: boolean;
  enabled: boolean;
  is_external_url: boolean;
  updated_at: string;
}

export interface OrbitProviderPublicView extends OrbitProviderEntry {
  has_api_key: boolean;
}

interface OrbitProvidersFile {
  version: 1;
  providers: OrbitProviderEntry[];
  trust_overrides?: Record<string, boolean>;
  model_trust_overrides?: Record<string, boolean>;
}

export function resolveProvidersFilePath(): string {
  return (
    process.env.AGENT_HUD_PROVIDERS_FILE?.trim() ||
    path.join(os.homedir(), ".gemini", "orbit-providers.json")
  );
}

export function resolveSecretsDirPath(): string {
  return (
    process.env.AGENT_HUD_SECRETS_DIR?.trim() ||
    path.join(os.homedir(), ".gemini", "orbit-secrets")
  );
}

export function resolveSecretsFilePath(): string {
  return (
    process.env.AGENT_HUD_SECRETS_FILE?.trim() ||
    path.join(resolveSecretsDirPath(), "orbit-secrets.json")
  );
}

export function resolveOpenCodeConfigPath(): string {
  return (
    process.env.AGENT_HUD_OPENCODE_CONFIG?.trim() ||
    path.join(os.homedir(), ".config", "opencode", "opencode.json")
  );
}

function writeTextAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  fs.writeFileSync(tmp, content, "utf-8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.writeFileSync(filePath, content, "utf-8");
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Validates a provider `base_url` against SSRF, dangerous schemes, embedded
 * credentials, and cloud-metadata / link-local endpoints while still allowing
 * both localhost/LAN and legitimate corporate HTTPS internet gateways.
 */
export function validateProviderBaseUrl(rawUrl: string): {
  ok: boolean;
  normalized: string;
  isExternal: boolean;
  reason?: string;
} {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed || trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) {
    return { ok: false, normalized: "", isExternal: false, reason: "invalid_url" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, normalized: "", isExternal: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      normalized: "",
      isExternal: false,
      reason: "unsupported_scheme",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      normalized: "",
      isExternal: false,
      reason: "credentials_in_url",
    };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    return { ok: false, normalized: "", isExternal: false, reason: "invalid_host" };
  }
  // Block unspecified, cloud-metadata, and link-local addresses (SSRF protection)
  if (
    host === "0.0.0.0" ||
    host === "::" ||
    host === "0:0:0:0:0:0:0:0" ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "100.100.100.200" ||
    /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^fe[89ab][0-9a-f]:/i.test(host)
  ) {
    return {
      ok: false,
      normalized: "",
      isExternal: false,
      reason: "metadata_or_link_local_forbidden",
    };
  }

  const normalized = trimmed.replace(/\/+$/, "");
  return {
    ok: true,
    normalized,
    isExternal: isExternalBaseUrl(normalized),
  };
}

export function sanitizeModelIds(models: unknown): string[] {
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of models) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean || !MODEL_ID_RE.test(clean)) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 50);
}

export function readOrbitProviders(): OrbitProviderEntry[] {
  const filePath = resolveProvidersFilePath();
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<OrbitProvidersFile>;
    if (!Array.isArray(parsed.providers)) return [];
    const out: OrbitProviderEntry[] = [];
    for (const p of parsed.providers) {
      if (!p || typeof p !== "object") continue;
      const id = String(p.id ?? "").trim().toLowerCase();
      if (!PROVIDER_ID_RE.test(id)) continue;
      const baseCheck = validateProviderBaseUrl(String(p.base_url ?? ""));
      if (!baseCheck.ok) continue;
      out.push({
        id,
        name: String(p.name ?? id).trim().slice(0, 120) || id,
        protocol:
          p.protocol === "google_gemini" ? "google_gemini" : "openai_compatible",
        execution_mode:
          p.execution_mode === "direct_api" ? "direct_api" : "opencode",
        base_url: baseCheck.normalized,
        models: sanitizeModelIds(p.models),
        trusted_local: p.trusted_local === true,
        enabled: p.enabled !== false,
        is_external_url: baseCheck.isExternal,
        updated_at: String(p.updated_at ?? new Date().toISOString()),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function readProviderTrustOverrides(): Record<string, boolean> {
  const filePath = resolveProvidersFilePath();
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<OrbitProvidersFile>;
    const out: Record<string, boolean> = {};
    if (parsed.trust_overrides && typeof parsed.trust_overrides === "object") {
      for (const [k, v] of Object.entries(parsed.trust_overrides)) {
        const id = k.trim().toLowerCase();
        if (PROVIDER_ID_RE.test(id) && typeof v === "boolean") {
          out[id] = v;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readModelTrustOverrides(): Record<string, boolean> {
  const filePath = resolveProvidersFilePath();
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<OrbitProvidersFile>;
    const out: Record<string, boolean> = {};
    if (
      parsed.model_trust_overrides &&
      typeof parsed.model_trust_overrides === "object"
    ) {
      for (const [k, v] of Object.entries(parsed.model_trust_overrides)) {
        const clean = k.trim().toLowerCase();
        const slash = clean.indexOf("/");
        if (
          slash > 0 &&
          PROVIDER_ID_RE.test(clean.slice(0, slash)) &&
          MODEL_ID_RE.test(clean.slice(slash + 1)) &&
          typeof v === "boolean"
        ) {
          out[clean] = v;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeOrbitProviders(
  providers: OrbitProviderEntry[],
  trustOverrides?: Record<string, boolean>,
  modelTrustOverrides?: Record<string, boolean>
): void {
  const effectiveOverrides =
    trustOverrides !== undefined ? trustOverrides : readProviderTrustOverrides();
  const effectiveModelOverrides =
    modelTrustOverrides !== undefined
      ? modelTrustOverrides
      : readModelTrustOverrides();
  const payload: OrbitProvidersFile = {
    version: 1,
    providers,
    ...(Object.keys(effectiveOverrides).length > 0
      ? { trust_overrides: effectiveOverrides }
      : {}),
    ...(Object.keys(effectiveModelOverrides).length > 0
      ? { model_trust_overrides: effectiveModelOverrides }
      : {}),
  };
  writeTextAtomic(resolveProvidersFilePath(), JSON.stringify(payload, null, 2));
}

export function setProviderTrustOverride(
  providerId: string,
  trustedLocal: boolean
): { id: string; trusted_local: boolean } {
  const id = providerId.trim().toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    throw new Error("invalid_provider_id");
  }
  const providers = readOrbitProviders();
  const overrides = readProviderTrustOverrides();
  const modelOverrides = readModelTrustOverrides();
  const isBuiltIn = (BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(id);
  if ((isBuiltIn && trustedLocal) || (!isBuiltIn && !trustedLocal)) {
    delete overrides[id];
  } else {
    overrides[id] = Boolean(trustedLocal);
  }
  // Whole-provider shortcut clears stale per-model overrides under that provider
  const prefix = `${id}/`;
  for (const mk of Object.keys(modelOverrides)) {
    if (mk.startsWith(prefix)) {
      delete modelOverrides[mk];
    }
  }
  writeOrbitProviders(providers, overrides, modelOverrides);
  return { id, trusted_local: Boolean(trustedLocal) };
}

export function setModelTrustOverride(
  modelId: string,
  trustedLocal: boolean
): { model: string; trusted_local: boolean } {
  const clean = modelId.trim().toLowerCase();
  const slash = clean.indexOf("/");
  if (
    slash <= 0 ||
    !PROVIDER_ID_RE.test(clean.slice(0, slash)) ||
    !MODEL_ID_RE.test(clean.slice(slash + 1))
  ) {
    throw new Error("invalid_model_id");
  }
  const providers = readOrbitProviders();
  const overrides = readProviderTrustOverrides();
  const modelOverrides = readModelTrustOverrides();
  const provider = clean.slice(0, slash);

  // Determine the provider's baseline trust (without model overrides)
  const matchingEntry = providers.find(
    (p) => p.enabled !== false && p.id === provider
  );
  let providerTrusted = (BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(
    provider
  );
  if (matchingEntry) providerTrusted = matchingEntry.trusted_local;
  if (provider in overrides) providerTrusted = overrides[provider];

  if (Boolean(trustedLocal) === providerTrusted) {
    // Matches provider default -> prune redundant override for clean T1 === T0 rollback
    delete modelOverrides[clean];
  } else {
    modelOverrides[clean] = Boolean(trustedLocal);
  }
  writeOrbitProviders(providers, overrides, modelOverrides);
  return { model: clean, trusted_local: Boolean(trustedLocal) };
}

function readSecretsMap(): Record<string, string> {
  const filePath = resolveSecretsFilePath();
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed ?? {})) {
      if (PROVIDER_ID_RE.test(k) && typeof v === "string" && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function keyFileForProvider(providerId: string): string {
  return path.join(resolveSecretsDirPath(), `${providerId}.key`);
}

export function saveProviderSecret(providerId: string, apiKey: string): void {
  const trimmed = apiKey.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return;
  const map = readSecretsMap();
  map[providerId] = trimmed;
  writeTextAtomic(resolveSecretsFilePath(), JSON.stringify(map, null, 2));
  writeTextAtomic(keyFileForProvider(providerId), trimmed);
}

export function deleteProviderSecret(providerId: string): void {
  const map = readSecretsMap();
  if (providerId in map) {
    delete map[providerId];
    writeTextAtomic(resolveSecretsFilePath(), JSON.stringify(map, null, 2));
  }
  const kf = keyFileForProvider(providerId);
  try {
    if (fs.existsSync(kf)) fs.unlinkSync(kf);
  } catch {
    // ignore
  }
}

export function hasProviderSecret(providerId: string): boolean {
  const map = readSecretsMap();
  if (typeof map[providerId] === "string" && map[providerId].length > 0) {
    return true;
  }
  const kf = keyFileForProvider(providerId);
  try {
    return fs.existsSync(kf) && fs.statSync(kf).size > 0;
  } catch {
    return false;
  }
}

/** Server-internal only — NEVER expose return value in any HTTP GET response. */
export function readProviderSecretInternal(providerId: string): string | null {
  const map = readSecretsMap();
  if (typeof map[providerId] === "string" && map[providerId].length > 0) {
    return map[providerId];
  }
  const kf = keyFileForProvider(providerId);
  try {
    if (fs.existsSync(kf)) {
      const val = fs.readFileSync(kf, "utf-8").trim();
      return val || null;
    }
  } catch {
    // ignore
  }
  return null;
}

export function listOrbitProvidersPublic(): OrbitProviderPublicView[] {
  const entries = readOrbitProviders();
  return entries.map((p) => ({
    ...p,
    has_api_key: hasProviderSecret(p.id),
  }));
}

/**
 * Computes effective trusted-local provider sets from built-in defaults +
 * `~/.gemini/orbit-providers.json`.
 */
export function getProviderTrustSummary(): {
  trustedLocalProviders: string[];
  untrustedOverrides: string[];
  modelTrustOverrides: Record<string, boolean>;
  directApiProviders: string[];
  externalLocalProviders: string[];
} {
  const entries = readOrbitProviders().filter((p) => p.enabled !== false);
  const overrides = readProviderTrustOverrides();
  const modelOverrides = readModelTrustOverrides();
  const trusted = new Set<string>(BUILTIN_LOCAL_PROVIDERS);
  const untrustedSet = new Set<string>();
  const directApiProviders: string[] = [];
  const externalLocalSet = new Set<string>();

  for (const p of entries) {
    if (p.execution_mode === "direct_api") {
      directApiProviders.push(p.id);
    }
    if (p.trusted_local) {
      trusted.add(p.id);
      untrustedSet.delete(p.id);
      if (p.is_external_url) externalLocalSet.add(p.id);
    } else if ((BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(p.id)) {
      trusted.delete(p.id);
      untrustedSet.add(p.id);
    }
  }

  for (const [pid, isTrusted] of Object.entries(overrides)) {
    if (isTrusted) {
      trusted.add(pid);
      untrustedSet.delete(pid);
      if (!(BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(pid)) {
        externalLocalSet.add(pid);
      }
    } else {
      trusted.delete(pid);
      if ((BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(pid)) {
        untrustedSet.add(pid);
      }
      externalLocalSet.delete(pid);
    }
  }

  // Per-model trust overrides (exact `provider/model` entries honored first by isLocalModelId)
  for (const [mid, isTrusted] of Object.entries(modelOverrides)) {
    if (isTrusted) {
      trusted.add(mid);
      untrustedSet.delete(mid);
    } else {
      trusted.delete(mid);
      untrustedSet.add(mid);
    }
  }

  return {
    trustedLocalProviders: [...trusted].sort(),
    untrustedOverrides: [...untrustedSet].sort(),
    modelTrustOverrides: modelOverrides,
    directApiProviders,
    externalLocalProviders: [...externalLocalSet].sort(),
  };
}

/** Non-destructively syncs an `opencode`-mode provider into `opencode.json`. */
export function syncProviderToOpenCode(entry: OrbitProviderEntry): void {
  const ocPath = resolveOpenCodeConfigPath();
  let cfg: Record<string, unknown> = {};
  try {
    if (fs.existsSync(ocPath)) {
      cfg = JSON.parse(fs.readFileSync(ocPath, "utf-8")) as Record<string, unknown>;
    }
  } catch {
    cfg = {};
  }

  const providerMap =
    cfg.provider && typeof cfg.provider === "object" && !Array.isArray(cfg.provider)
      ? { ...(cfg.provider as Record<string, unknown>) }
      : {};

  if (entry.execution_mode !== "opencode" || !entry.enabled) {
    // If previously managed by Orbit, remove from opencode.json when switched to direct_api
    const prev = providerMap[entry.id] as { options?: { apiKey?: string } } | undefined;
    const prevKeyRef = String(prev?.options?.apiKey ?? "");
    if (prevKeyRef.includes("orbit-secrets")) {
      delete providerMap[entry.id];
      cfg.provider = providerMap;
      writeTextAtomic(ocPath, JSON.stringify(cfg, null, 2));
    }
    return;
  }

  const prevEntry =
    providerMap[entry.id] && typeof providerMap[entry.id] === "object"
      ? (providerMap[entry.id] as Record<string, unknown>)
      : {};
  const prevModels =
    prevEntry.models && typeof prevEntry.models === "object"
      ? (prevEntry.models as Record<string, unknown>)
      : {};

  const modelsObj: Record<string, unknown> = {};
  for (const m of entry.models) {
    const existingModel =
      prevModels[m] && typeof prevModels[m] === "object"
        ? (prevModels[m] as Record<string, unknown>)
        : {};
    modelsObj[m] = { name: m, ...existingModel };
  }

  const hasKey = hasProviderSecret(entry.id);
  const keyFilePosix = keyFileForProvider(entry.id).replace(/\\/g, "/");
  const prevOptions =
    prevEntry.options && typeof prevEntry.options === "object"
      ? { ...(prevEntry.options as Record<string, unknown>) }
      : {};
  prevOptions.baseURL = entry.base_url;
  if (hasKey) {
    prevOptions.apiKey = `{file:${keyFilePosix}}`;
  }

  const npmPkg =
    entry.protocol === "google_gemini" || entry.id === "google"
      ? "@ai-sdk/google"
      : "@ai-sdk/openai-compatible";

  providerMap[entry.id] = {
    ...prevEntry,
    name: entry.name,
    npm: typeof prevEntry.npm === "string" ? prevEntry.npm : npmPkg,
    options: prevOptions,
    models: modelsObj,
  };
  cfg.provider = providerMap;

  // Ensure enabled provider is removed from `disabled_providers`
  if (Array.isArray(cfg.disabled_providers)) {
    cfg.disabled_providers = (cfg.disabled_providers as unknown[]).filter(
      (x) => String(x).toLowerCase() !== entry.id
    );
  }

  if (!cfg.$schema) {
    cfg.$schema = "https://opencode.ai/config.json";
  }
  writeTextAtomic(ocPath, JSON.stringify(cfg, null, 2));
}

export function removeProviderFromOpenCode(providerId: string): void {
  const ocPath = resolveOpenCodeConfigPath();
  if (!fs.existsSync(ocPath)) return;
  try {
    const cfg = JSON.parse(fs.readFileSync(ocPath, "utf-8")) as Record<string, unknown>;
    let changed = false;
    if (cfg.provider && typeof cfg.provider === "object" && !Array.isArray(cfg.provider)) {
      const pm = cfg.provider as Record<string, unknown>;
      if (providerId in pm) {
        delete pm[providerId];
        changed = true;
      }
    }
    if (cfg.providers && typeof cfg.providers === "object" && !Array.isArray(cfg.providers)) {
      const pm2 = cfg.providers as Record<string, unknown>;
      if (providerId in pm2) {
        delete pm2[providerId];
        changed = true;
      }
    }
    if (changed) {
      writeTextAtomic(ocPath, JSON.stringify(cfg, null, 2));
    }
  } catch {
    // ignore malformed opencode.json
  }
}

export function upsertOrbitProvider(input: {
  id: string;
  name?: string;
  protocol?: ProviderProtocol;
  execution_mode?: ModelExecutionMode;
  base_url: string;
  api_key?: string;
  clear_api_key?: boolean;
  models: string[];
  trusted_local?: boolean;
  enabled?: boolean;
}): OrbitProviderPublicView {
  const id = input.id.trim().toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    throw new Error("invalid_provider_id");
  }
  const urlCheck = validateProviderBaseUrl(input.base_url);
  if (!urlCheck.ok) {
    throw new Error(`invalid_base_url:${urlCheck.reason ?? "invalid"}`);
  }
  const models = sanitizeModelIds(input.models);
  if (models.length === 0) {
    throw new Error("models_required");
  }

  if (input.clear_api_key === true) {
    deleteProviderSecret(id);
  } else if (typeof input.api_key === "string" && input.api_key.trim().length > 0) {
    saveProviderSecret(id, input.api_key);
  }

  const list = readOrbitProviders();
  const entry: OrbitProviderEntry = {
    id,
    name: String(input.name ?? id).trim().slice(0, 120) || id,
    protocol:
      input.protocol === "google_gemini" ? "google_gemini" : "openai_compatible",
    execution_mode:
      input.execution_mode === "direct_api" ? "direct_api" : "opencode",
    base_url: urlCheck.normalized,
    models,
    trusted_local: input.trusted_local === true,
    enabled: input.enabled !== false,
    is_external_url: urlCheck.isExternal,
    updated_at: new Date().toISOString(),
  };

  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);

  writeOrbitProviders(list);
  syncProviderToOpenCode(entry);
  invalidateOpenCodeModelsCache();

  return {
    ...entry,
    has_api_key: hasProviderSecret(id),
  };
}

/**
 * Deletes an Orbit-configured provider, removes its Write-Only key, cleans
 * `opencode.json`, and cascade-resets any bot or role config using `<id>/*`
 * back to `DEFAULT_LOCAL_MODEL` (`aiva/qwen3.8-flash-next`).
 */
export function deleteOrbitProvider(providerId: string): {
  deleted: boolean;
  reset_bots: string[];
  reset_targets: string[];
} {
  const id = providerId.trim().toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    return { deleted: false, reset_bots: [], reset_targets: [] };
  }
  const list = readOrbitProviders();
  const next = list.filter((p) => p.id !== id);
  const deleted = next.length !== list.length;
  if (deleted) {
    writeOrbitProviders(next);
  }
  deleteProviderSecret(id);
  removeProviderFromOpenCode(id);
  invalidateOpenCodeModelsCache();

  const prefix = `${id}/`;
  const resetBots = new Set<string>();

  // 1) Cascade-reset bot.md files whose model starts with `<id>/`
  try {
    const { root } = resolveBotsRoot();
    for (const bot of listBots(root)) {
      if (typeof bot.model === "string" && bot.model.toLowerCase().startsWith(prefix)) {
        const dir = safeBotDir(root, bot.slug);
        if (dir) {
          const mdPath = path.join(dir, "bot.md");
          if (fs.existsSync(mdPath)) {
            const raw = fs.readFileSync(mdPath, "utf-8");
            fs.writeFileSync(
              mdPath,
              updateBotMarkdownModel(raw, DEFAULT_LOCAL_MODEL),
              "utf-8"
            );
            upsertRoleConfig(`bot:${bot.slug}`, DEFAULT_LOCAL_MODEL);
            resetBots.add(bot.slug);
          }
        }
      }
    }
  } catch {
    // best-effort cascade
  }

  // 2) Cascade-reset any remaining `agent_role_configs` rows pointing to `<id>/`
  const resetTargets = new Set<string>([...resetBots].map((s) => `@${s}`));
  const coreLabelMap: Record<string, string> = {
    aiva: "BUILDER",
    aiva_qa: "QA",
    aiva_critic: "CRITIC",
  };
  try {
    const db = getDb();
    const rows = db
      .prepare(`SELECT role_key, model FROM agent_role_configs`)
      .all() as Array<{ role_key: string; model: string }>;
    for (const r of rows) {
      if (String(r.model).toLowerCase().startsWith(prefix)) {
        upsertRoleConfig(r.role_key, DEFAULT_LOCAL_MODEL);
        if (r.role_key.startsWith("bot:")) {
          const slug = r.role_key.slice(4);
          resetBots.add(slug);
          resetTargets.add(`@${slug}`);
        } else if (coreLabelMap[r.role_key]) {
          resetTargets.add(coreLabelMap[r.role_key]);
        }
      }
    }
  } catch {
    // ignore
  }

  return {
    deleted,
    reset_bots: [...resetBots].sort(),
    reset_targets: [...resetTargets].sort(),
  };
}

/** Resolves the absolute path to `opencode-cli.exe` (or `opencode-cli`), or null if absent. */
export function resolveOpenCodeCliPath(): string | null {
  const testOverride = process.env.AGENT_HUD_OPENCODE_CLI?.trim();
  if (testOverride === "0" || testOverride === "false") return null;
  if (testOverride && testOverride !== "1" && testOverride !== "true") {
    return fs.existsSync(testOverride) ? testOverride : null;
  }

  const envCli = process.env.OPENCODE_CLI?.trim();
  if (envCli && fs.existsSync(envCli)) return envCli;

  const appData = process.env.APPDATA || "";
  if (appData) {
    const cliRoot = path.join(appData, "ai.opencode.desktop", "cli");
    if (fs.existsSync(cliRoot)) {
      try {
        let newestPath: string | null = null;
        let newestMtime = -1;
        const stack = [cliRoot];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
            const full = path.join(cur, ent.name);
            if (ent.isFile() && /^opencode-cli(\.exe)?$/i.test(ent.name)) {
              const mtime = fs.statSync(full).mtimeMs;
              if (mtime > newestMtime) {
                newestMtime = mtime;
                newestPath = full;
              }
            } else if (ent.isDirectory()) {
              stack.push(full);
            }
          }
        }
        if (newestPath) return newestPath;
      } catch {
        // ignore
      }
    }
  }

  const localAppData = process.env.LOCALAPPDATA || "";
  if (localAppData) {
    const candidate = path.join(
      localAppData,
      "Programs",
      "ai.opencode.desktop",
      "resources",
      "opencode-cli.exe"
    );
    if (fs.existsSync(candidate)) return candidate;
  }

  const pathEnv = process.env.PATH || "";
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        const candidate = path.join(dir, `opencode-cli${ext}`);
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function parseOpenCodeModelsLines(raw: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.includes(" ")) continue;
    const slash = line.indexOf("/");
    if (slash <= 0) continue;
    const provider = line.slice(0, slash).trim();
    const modelPart = line.slice(slash + 1).trim();
    if (!PROVIDER_ID_RE.test(provider.toLowerCase()) || !MODEL_ID_RE.test(modelPart)) {
      continue;
    }
    const pid = provider.toLowerCase();
    const ref = `${pid}/${modelPart}`;
    const list = out[pid] ?? [];
    if (!list.includes(ref)) list.push(ref);
    out[pid] = list;
  }
  return out;
}

function readPersistedOpenCodeModelsCache(): Record<string, string[]> {
  const cacheFile = resolveOpenCodeModelsCacheFile();
  if (!cacheFile || !fs.existsSync(cacheFile)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf-8")) as {
      providers?: Record<string, unknown>;
    };
    if (!raw?.providers || typeof raw.providers !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [rawPid, refs] of Object.entries(raw.providers)) {
      const pid = rawPid.trim().toLowerCase();
      if (!PROVIDER_ID_RE.test(pid) || !Array.isArray(refs)) continue;
      const valid: string[] = [];
      for (const item of refs) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        const slash = trimmed.indexOf("/");
        if (slash <= 0) continue;
        const p = trimmed.slice(0, slash).trim().toLowerCase();
        const m = trimmed.slice(slash + 1).trim();
        if (p !== pid || !MODEL_ID_RE.test(m)) continue;
        const normalized = `${pid}/${m}`;
        if (!valid.includes(normalized)) valid.push(normalized);
      }
      if (valid.length > 0) {
        out[pid] = valid;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePersistedOpenCodeModelsCache(
  providers: Record<string, string[]>
): void {
  const cacheFile = resolveOpenCodeModelsCacheFile();
  if (!cacheFile || Object.keys(providers).length === 0) return;
  try {
    writeTextAtomic(
      cacheFile,
      `${JSON.stringify(
        {
          version: 1,
          updated_at: new Date().toISOString(),
          providers,
        },
        null,
        2
      )}\n`
    );
  } catch {
    // non-fatal cache write failure
  }
}

/**
 * Non-blocking single-flight async probe of `opencode-cli models` with
 * progressive warm-up retries (covers OpenCode v2.3+ ~11.5s cold background
 * service & MCP plugin activation when OpenCode Desktop is closed) plus
 * non-secret disk cache persistence (`~/.gemini/orbit-opencode-models-cache.json`).
 */
export async function refreshOpenCodeLiveModelsAsync(
  forceRefresh = false
): Promise<Record<string, string[]>> {
  const mockOutput = process.env.AGENT_HUD_OPENCODE_MODELS_OUTPUT;
  if (typeof mockOutput === "string") {
    const parsed = parseOpenCodeModelsLines(mockOutput);
    if (Object.keys(parsed).length > 0) {
      writePersistedOpenCodeModelsCache(parsed);
      liveModelsCache = { at: Date.now(), providers: parsed };
      return parsed;
    }
    const persisted = readPersistedOpenCodeModelsCache();
    if (Object.keys(persisted).length > 0) {
      liveModelsCache = { at: Date.now(), providers: persisted };
      return persisted;
    }
    return {};
  }
  if (process.env.VITEST) {
    return readPersistedOpenCodeModelsCache();
  }
  const now = Date.now();
  if (
    !forceRefresh &&
    liveModelsCache &&
    liveModelsCache.at > 0 &&
    now - liveModelsCache.at < LIVE_MODELS_CACHE_TTL_MS
  ) {
    return liveModelsCache.providers;
  }
  if (liveModelsInflight) {
    return liveModelsInflight;
  }
  const cliPath = resolveOpenCodeCliPath();
  if (!cliPath) {
    return liveModelsCache?.providers ?? readPersistedOpenCodeModelsCache();
  }

  liveModelsInflight = (async () => {
    const probeOnce = async (
      timeoutMs: number
    ): Promise<Record<string, string[]>> => {
      try {
        const { stdout } = await execFileAsync(cliPath, ["models"], {
          encoding: "utf-8",
          timeout: timeoutMs,
          windowsHide: true,
          cwd: os.homedir(),
        });
        return parseOpenCodeModelsLines(stdout);
      } catch (err) {
        const maybeStdout =
          err &&
          typeof err === "object" &&
          "stdout" in err &&
          typeof (err as { stdout?: unknown }).stdout === "string"
            ? (err as { stdout: string }).stdout
            : "";
        return maybeStdout ? parseOpenCodeModelsLines(maybeStdout) : {};
      }
    };

    try {
      // Attempt 1 returns in ~0.4s when OpenCode service is warm; if cold,
      // Attempt 1 wakes the background service (exiting after 5s 503) and
      // Attempts 2-3 succeed once plugins finish activating (~11-15s).
      const retryDelaysMs = [2_000, 3_000];
      let parsed = await probeOnce(20_000);
      for (const delayMs of retryDelaysMs) {
        if (Object.keys(parsed).length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        parsed = await probeOnce(15_000);
      }

      if (Object.keys(parsed).length > 0) {
        writePersistedOpenCodeModelsCache(parsed);
        liveModelsCache = { at: Date.now(), providers: parsed };
        return parsed;
      }

      const fallback =
        liveModelsCache && Object.keys(liveModelsCache.providers).length > 0
          ? liveModelsCache.providers
          : readPersistedOpenCodeModelsCache();
      liveModelsCache = {
        at:
          Date.now() -
          (LIVE_MODELS_CACHE_TTL_MS - LIVE_MODELS_FAIL_COOLDOWN_MS),
        providers: fallback,
      };
      return fallback;
    } finally {
      liveModelsInflight = null;
    }
  })();

  return liveModelsInflight;
}

/**
 * Queries `opencode-cli models` using Stale-While-Revalidate (5-min TTL +
 * persistent disk cache): returns all cached models immediately in `<1ms`
 * even on cold restarts while triggering a single-flight background refresh.
 */
export function discoverOpenCodeLiveModels(
  forceRefresh = false
): Record<string, string[]> {
  const mockOutput = process.env.AGENT_HUD_OPENCODE_MODELS_OUTPUT;
  if (typeof mockOutput === "string") {
    const parsed = parseOpenCodeModelsLines(mockOutput);
    if (Object.keys(parsed).length > 0) return parsed;
    return readPersistedOpenCodeModelsCache();
  }
  // Keep Vitest hermetic unless AGENT_HUD_OPENCODE_MODELS_CACHE is explicitly set
  if (
    process.env.VITEST &&
    !process.env.AGENT_HUD_OPENCODE_MODELS_CACHE?.trim()
  ) {
    return {};
  }
  if (!liveModelsCache) {
    const persisted = readPersistedOpenCodeModelsCache();
    if (Object.keys(persisted).length > 0) {
      liveModelsCache = { at: 0, providers: persisted };
    }
  }
  const now = Date.now();
  if (
    !forceRefresh &&
    liveModelsCache &&
    liveModelsCache.at > 0 &&
    now - liveModelsCache.at < LIVE_MODELS_CACHE_TTL_MS
  ) {
    return liveModelsCache.providers;
  }
  if (!process.env.VITEST) {
    void refreshOpenCodeLiveModelsAsync(forceRefresh);
  }
  return liveModelsCache?.providers ?? {};
}

/**
 * Instant (<2 ms) read-only discovery of models used in OpenCode Desktop from
 * `~/.local/share/opencode/opencode.db` (`session_v2.model` ONLY — strictly on
 * the read-only table allowlist, zero secrets/credentials queried).
 */
function readOpenCodeSessionModelsReadOnly(): Record<string, string[]> {
  const overrideDb = process.env.AGENT_HUD_OPENCODE_DB?.trim();
  if (!overrideDb && process.env.VITEST) {
    return {};
  }
  const dbPath = overrideDb
    ? path.resolve(overrideDb)
    : path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
  if (!fs.existsSync(dbPath)) return {};

  const out: Record<string, string[]> = {};
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const hasSessionV2 = db
      .prepare(
        `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2' LIMIT 1`
      )
      .get();
    if (!hasSessionV2) return {};

    const rows = db
      .prepare(
        `SELECT DISTINCT model FROM session_v2 WHERE model IS NOT NULL AND model != '' LIMIT 200`
      )
      .all() as Array<{ model?: unknown }>;

    for (const row of rows) {
      if (typeof row.model !== "string" || !row.model.trim()) continue;
      const raw = row.model.trim();
      let pid = "";
      let modelId = "";
      if (raw.startsWith("{")) {
        try {
          const parsed = JSON.parse(raw) as {
            id?: unknown;
            providerID?: unknown;
          };
          pid =
            typeof parsed.providerID === "string"
              ? parsed.providerID.trim().toLowerCase()
              : "";
          modelId = typeof parsed.id === "string" ? parsed.id.trim() : "";
        } catch {
          continue;
        }
      } else {
        const slash = raw.indexOf("/");
        if (slash > 0) {
          pid = raw.slice(0, slash).trim().toLowerCase();
          modelId = raw.slice(slash + 1).trim();
        }
      }
      if (!PROVIDER_ID_RE.test(pid) || !MODEL_ID_RE.test(modelId)) continue;
      const ref = `${pid}/${modelId}`;
      const list = out[pid] ?? [];
      if (!list.includes(ref)) list.push(ref);
      out[pid] = list;
    }
  } catch {
    // non-fatal if opencode.db is absent or locked
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return out;
}

/**
 * Reads OpenCode V1 (`provider`), V2 (`providers`), read-only `opencode.db`
 * `session_v2.model`, live `opencode-cli models`, and Orbit-configured
 * providers while honoring `disabled_providers`. NEVER reads or returns secret values.
 */
export function readOpenCodeAndOrbitCatalog(opts?: {
  forceRefresh?: boolean;
}): {
  providers: Record<string, string[]>;
  connectedProviders: string[];
  opencodeLiveProviders: Record<string, string[]>;
} {
  const providers: Record<string, string[]> = {};
  const opencodeLiveProviders: Record<string, string[]> = {};
  const connected = new Set<string>();
  const disabled = new Set<string>();

  const orbitEntries = readOrbitProviders();
  const orbitManagedIds = new Set(
    orbitEntries.map((e) => e.id.trim().toLowerCase())
  );

  const addLiveOpenCodeRef = (rawProvider: string, ref: string) => {
    const pidLower = rawProvider.trim().toLowerCase();
    if (!pidLower || disabled.has(pidLower) || orbitManagedIds.has(pidLower)) {
      return;
    }
    const list = opencodeLiveProviders[pidLower] ?? [];
    if (!list.includes(ref)) list.push(ref);
    opencodeLiveProviders[pidLower] = list;
  };

  const ocPath = resolveOpenCodeConfigPath();
  try {
    if (fs.existsSync(ocPath)) {
      const cfg = JSON.parse(fs.readFileSync(ocPath, "utf-8")) as {
        disabled_providers?: unknown;
        provider?: Record<string, { models?: Record<string, unknown> } | undefined>;
        providers?: Record<string, { models?: Record<string, unknown> } | undefined>;
      };
      if (Array.isArray(cfg.disabled_providers)) {
        for (const d of cfg.disabled_providers) {
          disabled.add(String(d).trim().toLowerCase());
        }
      }
      for (const block of [cfg.provider, cfg.providers]) {
        if (!block || typeof block !== "object") continue;
        for (const [rawId, def] of Object.entries(block)) {
          const pid = rawId.trim();
          const pidLower = pid.toLowerCase();
          if (disabled.has(pidLower)) continue;
          connected.add(pid);
          const modelIds = Object.keys(def?.models ?? {});
          if (modelIds.length > 0) {
            const list = providers[pid] ?? [];
            for (const m of modelIds) {
              const ref = `${pid}/${m}`;
              if (!list.includes(ref)) list.push(ref);
              addLiveOpenCodeRef(pidLower, `${pidLower}/${m}`);
            }
            providers[pid] = list;
          }
        }
      }
    }
  } catch {
    // ignore missing or malformed opencode.json
  }

  // Instant (<2 ms) read-only OpenCode Desktop session_v2 model discovery
  const sessionModels = readOpenCodeSessionModelsReadOnly();
  for (const [pid, refs] of Object.entries(sessionModels)) {
    if (disabled.has(pid)) continue;
    connected.add(pid);
    const list = providers[pid] ?? [];
    for (const ref of refs) {
      if (!list.includes(ref)) list.push(ref);
      addLiveOpenCodeRef(pid, ref);
    }
    providers[pid] = list;
  }

  // Live OpenCode Desktop v2 integrations (`opencode-cli models`)
  const rawLive = discoverOpenCodeLiveModels(opts?.forceRefresh === true);
  for (const [pid, refs] of Object.entries(rawLive)) {
    if (disabled.has(pid.toLowerCase())) continue;
    connected.add(pid);
    const list = providers[pid] ?? [];
    for (const ref of refs) {
      if (!list.includes(ref)) list.push(ref);
      addLiveOpenCodeRef(pid, ref);
    }
    providers[pid] = list;
  }

  // Merge active non-Orbit models assigned on roster bots / roles when running live
  if (!process.env.VITEST || Boolean(process.env.AGENT_HUD_OPENCODE_DB)) {
    try {
      const { root } = resolveBotsRoot();
      for (const b of listBots(root)) {
        const mdl = (b.model || "").trim();
        const slash = mdl.indexOf("/");
        if (slash <= 0) continue;
        const pid = mdl.slice(0, slash).trim().toLowerCase();
        const modelId = mdl.slice(slash + 1).trim();
        if (
          !PROVIDER_ID_RE.test(pid) ||
          !MODEL_ID_RE.test(modelId) ||
          disabled.has(pid)
        ) {
          continue;
        }
        const ref = `${pid}/${modelId}`;
        const list = providers[pid] ?? [];
        if (!list.includes(ref)) list.push(ref);
        providers[pid] = list;
        addLiveOpenCodeRef(pid, ref);
      }
    } catch {
      // ignore
    }
  }

  // Legacy OpenCode auth.json keys (keys only — never values)
  for (const authPath of [
    path.join(os.homedir(), ".local", "share", "opencode", "auth.json"),
    path.join(os.homedir(), ".config", "opencode", "auth.json"),
  ]) {
    try {
      if (fs.existsSync(authPath)) {
        const auth = JSON.parse(fs.readFileSync(authPath, "utf-8")) as Record<
          string,
          unknown
        >;
        for (const k of Object.keys(auth ?? {})) {
          if (!disabled.has(k.toLowerCase())) connected.add(k);
        }
      }
    } catch {
      // ignore
    }
  }

  // Merge Orbit providers registry
  for (const entry of orbitEntries) {
    if (!entry.enabled) continue;
    const list = providers[entry.id] ?? [];
    for (const m of entry.models) {
      const ref = `${entry.id}/${m}`;
      if (!list.includes(ref)) list.push(ref);
    }
    providers[entry.id] = list;
    const keyOptional =
      entry.trusted_local && !entry.is_external_url && entry.protocol === "openai_compatible";
    if (hasProviderSecret(entry.id) || keyOptional) {
      connected.add(entry.id);
    }
  }

  // Built-in OpenCode provider is ready whenever OpenCode CLI is installed (unless explicitly disabled)
  if (detectOpenCodeCliInstalled() && !disabled.has("opencode")) {
    connected.add("opencode");
  }

  // Always advertise the default local model
  const [defaultProv, ...rest] = DEFAULT_LOCAL_MODEL.split("/");
  const defaultRef = `${defaultProv}/${rest.join("/")}`;
  const defList = providers[defaultProv] ?? [];
  if (!defList.includes(defaultRef)) {
    providers[defaultProv] = [defaultRef, ...defList];
  }

  return {
    providers,
    connectedProviders: [...connected].sort(),
    opencodeLiveProviders,
  };
}

/** Detects whether `opencode-cli.exe` (or `opencode-cli`) is available on this machine. */
export function detectOpenCodeCliInstalled(): boolean {
  const testOverride = process.env.AGENT_HUD_OPENCODE_CLI?.trim();
  if (testOverride === "1" || testOverride === "true") return true;
  return resolveOpenCodeCliPath() !== null;
}
