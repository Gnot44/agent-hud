/**
 * Phase E — Multi-Provider Model Catalog helpers.
 * Client-safe: NO node:* imports — usable from browser components and API routes alike.
 */

export const DEFAULT_LOCAL_MODEL = "aiva/qwen3.8-flash-next";

const LOCAL_MODEL_RE = /^(aiva|local|vllm|ollama)\//i;

/** True for on-prem/local model ids: aiva/*, local/*, vllm/*, ollama/*. */
export function isLocalModelId(model: string): boolean {
  return LOCAL_MODEL_RE.test(model.trim());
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

/** Classifies a model id into { provider, tier, label } for the model switcher UI. */
export function classifyModelOption(id: string): ModelOptionMeta {
  const trimmed = id.trim();
  const slash = trimmed.indexOf("/");
  const provider = slash > 0 ? trimmed.slice(0, slash) : trimmed;
  const modelPart = slash > 0 ? trimmed.slice(slash + 1) : trimmed;
  const tier: "local" | "cloud" = isLocalModelId(trimmed) ? "local" : "cloud";
  return { id: trimmed, provider, tier, label: `${prettifyModelName(modelPart)} (${provider})` };
}