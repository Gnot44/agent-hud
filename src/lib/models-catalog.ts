/**
 * Phase E + Phase H — Multi-Provider Model Catalog & Capability Helpers.
 * Client-safe: NO node:* imports — usable from browser components and API routes alike.
 */

export const DEFAULT_LOCAL_MODEL = "aiva/qwen3.8-flash-next";

export const BUILTIN_LOCAL_PROVIDERS = ["aiva", "local", "vllm", "ollama"] as const;

export type ProviderProtocol = "openai_compatible" | "google_gemini";
export type ModelExecutionMode = "opencode" | "direct_api";

export const DIRECT_API_CAPABILITY_BADGE =
  "💬 ตอบข้อความ/สรุปงานเท่านั้น (Direct API — ไม่แก้ไฟล์/ไม่รันคำสั่ง)";

export const EXTERNAL_LOCAL_WARNING_TEXT =
  "⚠️ URL นี้อยู่นอกเครือข่าย Localhost/LAN (ส่งผ่าน Internet) — กรุณาติ๊กเฉพาะกรณีเป็นเกตเวย์หรือเซิร์ฟเวอร์ที่บริษัทอนุญาตเท่านั้น";

export interface ProviderPresetTemplate {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  defaultModels: string[];
  defaultTrustedLocal: boolean;
  defaultExecutionMode: ModelExecutionMode;
  requiresApiKey: boolean;
  hint: string;
}

export const PROVIDER_PRESETS: ProviderPresetTemplate[] = [
  {
    id: "openrouter",
    name: "OpenRouter (Multi-Model Cloud)",
    protocol: "openai_compatible",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModels: [
      "google/gemini-2.5-flash",
      "google/gemini-2.5-pro",
      "anthropic/claude-sonnet-4",
      "openai/gpt-4.1",
      "deepseek/deepseek-r1",
    ],
    defaultTrustedLocal: false,
    defaultExecutionMode: "direct_api",
    requiresApiKey: true,
    hint: "คีย์เดียวใช้ได้หลายค่าย (Gemini, Claude, GPT, DeepSeek)",
  },
  {
    id: "google",
    name: "Google Gemini API",
    protocol: "google_gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModels: [
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-2.5-flash-lite",
    ],
    defaultTrustedLocal: false,
    defaultExecutionMode: "direct_api",
    requiresApiKey: true,
    hint: "ใช้ Gemini API Key จาก Google AI Studio (ส่งผ่าน x-goog-api-key header)",
  },
  {
    id: "openai",
    name: "OpenAI API",
    protocol: "openai_compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModels: ["gpt-4.1", "gpt-4.1-mini"],
    defaultTrustedLocal: false,
    defaultExecutionMode: "direct_api",
    requiresApiKey: true,
    hint: "เชื่อมต่อ OpenAI มาตรฐาน (/v1/chat/completions)",
  },
  {
    id: "ollama",
    name: "Ollama (Local Machine)",
    protocol: "openai_compatible",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    defaultModels: ["qwen2.5-coder:7b", "llama3.2"],
    defaultTrustedLocal: true,
    defaultExecutionMode: "opencode",
    requiresApiKey: false,
    hint: "โมเดลรันในเครื่องตัวเอง (ไม่บังคับใส่ API Key)",
  },
  {
    id: "company-gw",
    name: "Company / Private Gateway (OpenAI-Compatible)",
    protocol: "openai_compatible",
    defaultBaseUrl: "https://ai-gateway.company.example/v1",
    defaultModels: ["qwen3-internal"],
    defaultTrustedLocal: true,
    defaultExecutionMode: "opencode",
    requiresApiKey: false,
    hint: "เกตเวย์ AI ภายในองค์กร หรือ vLLM / LM Studio บนเซิร์ฟเวอร์ส่วนตัว",
  },
];

/** Splits `<provider>/<modelPart>` on the first slash. */
export function extractProviderFromModel(model: string): {
  provider: string;
  modelPart: string;
} {
  const trimmed = model.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0) {
    return { provider: trimmed.toLowerCase(), modelPart: trimmed };
  }
  return {
    provider: trimmed.slice(0, slash).toLowerCase(),
    modelPart: trimmed.slice(slash + 1),
  };
}

/** True when `model` belongs to a built-in native local provider (`aiva/*`, `local/*`, `vllm/*`, `ollama/*`). */
export function isBuiltinLocalModel(model: string): boolean {
  const trimmed = model.trim();
  if (!trimmed.includes("/")) return false;
  const { provider } = extractProviderFromModel(trimmed);
  return Boolean(
    provider && (BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(provider)
  );
}

/**
 * True when `model` is allowed for Local-Only bots/projects.
 * Precedence (Model Override > Provider Default):
 * 1. Exact model ID (`provider/model`) in `untrustedOverrides` -> false
 * 2. Exact model ID (`provider/model`) in `trustedLocalProviders` -> true
 * 3. Provider ID in `untrustedOverrides` -> false
 * 4. Provider ID in `BUILTIN_LOCAL_PROVIDERS` or `trustedLocalProviders` -> true
 * 5. Otherwise -> false
 */
export function isLocalModelId(
  model: string,
  trustedLocalProviders?: Iterable<string>,
  untrustedOverrides?: Iterable<string>
): boolean {
  const trimmed = model.trim();
  if (!trimmed.includes("/")) return false;
  const modelLower = trimmed.toLowerCase();
  const { provider } = extractProviderFromModel(trimmed);
  if (!provider) return false;

  const untrustedSet = new Set<string>();
  if (untrustedOverrides) {
    for (const u of untrustedOverrides) {
      const clean = u.trim().toLowerCase();
      if (clean) untrustedSet.add(clean);
    }
  }
  const trustedSet = new Set<string>();
  if (trustedLocalProviders) {
    for (const t of trustedLocalProviders) {
      const clean = t.trim().toLowerCase();
      if (clean) trustedSet.add(clean);
    }
  }

  // 1-2: Exact per-model override always beats provider-level defaults
  if (untrustedSet.has(modelLower)) return false;
  if (trustedSet.has(modelLower)) return true;

  // 3-4: Provider-level trust / built-in local providers
  if (untrustedSet.has(provider)) return false;
  if ((BUILTIN_LOCAL_PROVIDERS as readonly string[]).includes(provider)) {
    return true;
  }
  if (trustedSet.has(provider)) return true;
  return false;
}

/**
 * True when `rawUrl` points outside localhost / loopback / RFC1918 Private LAN /
 * internal single-label or `.local`/`.internal`/`.lan` hostnames.
 * Used to show a non-blocking amber warning when the user marks an internet
 * URL as `trusted_local: true`.
 */
export function isExternalBaseUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;

  // Loopback
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  ) {
    return false;
  }

  // RFC1918 Private IPv4
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    return true;
  }

  // Unique-local IPv6 (fc00::/7)
  if (host.includes(":") && /^(fc|fd)[0-9a-f]{0,2}:/i.test(host)) {
    return false;
  }

  // Single-label internal host (e.g. Docker/LAN hostname `http://ollama:11434`) or internal suffixes
  if (
    !host.includes(".") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".intranet") ||
    host.endsWith(".home.arpa")
  ) {
    return false;
  }

  return true;
}

/**
 * Recommended cloud models merged into GET /api/models (append-missing only —
 * user-configured provider entries are never removed).
 */
export const RECOMMENDED_CLOUD_MODELS: Record<string, string[]> = {
  google: [
    "google/gemini-2.5-pro",
    "google/gemini-2.5-flash",
    "google/gemini-2.5-flash-lite",
  ],
  openrouter: [
    "openrouter/google/gemini-2.5-pro",
    "openrouter/google/gemini-2.5-flash",
    "openrouter/anthropic/claude-sonnet-4",
    "openrouter/openai/gpt-4.1",
    "openrouter/deepseek/deepseek-r1",
  ],
};

export interface ModelOptionMeta {
  id: string;
  provider: string;
  tier: "local" | "cloud";
  execution_mode: ModelExecutionMode;
  is_external_url: boolean;
  label: string;
}

function prettifyModelName(modelPart: string): string {
  return modelPart
    .split(/[-_\s]+/)
    .flatMap((seg) => seg.split("/"))
    .filter(Boolean)
    .map((w) => (/^[0-9]/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** Classifies a model id into { provider, tier, execution_mode, label } for the model switcher UI. */
export function classifyModelOption(
  id: string,
  opts?: {
    trustedLocalProviders?: Iterable<string>;
    untrustedOverrides?: Iterable<string>;
    directApiProviders?: Iterable<string>;
    externalLocalProviders?: Iterable<string>;
  }
): ModelOptionMeta {
  const trimmed = id.trim();
  const slash = trimmed.indexOf("/");
  const provider = slash > 0 ? trimmed.slice(0, slash) : trimmed;
  const providerLower = provider.toLowerCase();
  const modelPart = slash > 0 ? trimmed.slice(slash + 1) : trimmed;
  const tier: "local" | "cloud" = isLocalModelId(
    trimmed,
    opts?.trustedLocalProviders,
    opts?.untrustedOverrides
  )
    ? "local"
    : "cloud";
  let executionMode: ModelExecutionMode = "opencode";
  if (opts?.directApiProviders) {
    for (const p of opts.directApiProviders) {
      if (p.trim().toLowerCase() === providerLower) {
        executionMode = "direct_api";
        break;
      }
    }
  }
  let isExternalUrl = false;
  if (opts?.externalLocalProviders) {
    for (const p of opts.externalLocalProviders) {
      if (p.trim().toLowerCase() === providerLower) {
        isExternalUrl = true;
        break;
      }
    }
  }
  return {
    id: trimmed,
    provider,
    tier,
    execution_mode: executionMode,
    is_external_url: isExternalUrl,
    label: `${prettifyModelName(modelPart)} (${provider})`,
  };
}
