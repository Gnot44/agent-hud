import fs from "node:fs";
import path from "node:path";

/**
 * Metadata-Only Privacy Engine (TypeScript mirror of collector/privacy.py).
 * Path matching is SEGMENT-based (never blind substring): a configured private
 * project matches only as a full path token, and command text is scanned too.
 */

export interface PrivacyConfig {
  version: number;
  privateProjects: string[];
  privatePathKeywords: string[];
  redactedPlaceholder: string;
}

const DEFAULT_PRIVACY_CONFIG_PATH = path.join(process.cwd(), "rules", "privacy-config.json");

const FALLBACK_CONFIG: PrivacyConfig = {
  version: 1,
  privateProjects: ["office-ops"],
  privatePathKeywords: ["outlook-inbox.mjs", "run-weekly-draft.mjs", "aiva-edge-profile"],
  redactedPlaceholder: "[REDACTED: private project — metadata only]",
};

let cachedConfig: PrivacyConfig | null = null;

export function loadPrivacyConfig(configPath = DEFAULT_PRIVACY_CONFIG_PATH): PrivacyConfig {
  if (configPath === DEFAULT_PRIVACY_CONFIG_PATH && cachedConfig) {
    return cachedConfig;
  }
  let cfg = FALLBACK_CONFIG;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
      version?: number;
      private_projects?: string[];
      private_path_keywords?: string[];
      redacted_placeholder?: string;
    };
    cfg = {
      version: raw.version ?? 1,
      privateProjects: (
        Array.isArray(raw.private_projects) && raw.private_projects.length > 0
          ? raw.private_projects
          : FALLBACK_CONFIG.privateProjects
      ).map((p) => p.toLowerCase()),
      privatePathKeywords: (
        Array.isArray(raw.private_path_keywords) && raw.private_path_keywords.length > 0
          ? raw.private_path_keywords
          : FALLBACK_CONFIG.privatePathKeywords
      ).map((k) => k.toLowerCase()),
      redactedPlaceholder: raw.redacted_placeholder ?? FALLBACK_CONFIG.redactedPlaceholder,
    };
  } catch {
    cfg = FALLBACK_CONFIG;
  }
  if (configPath === DEFAULT_PRIVACY_CONFIG_PATH) {
    cachedConfig = cfg;
  }
  return cfg;
}

const PATH_SEPARATORS = /[/\\*?<>|"']/g;
const TOKEN_SPLIT = /[\s,;=()[\]{}&+^%$#@!~`:@]+/;

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(PATH_SEPARATORS, " ")
    .split(TOKEN_SPLIT)
    .filter(Boolean);
}

function normalizePath(p: string): string {
  return p.replace(/\//g, "\\").toLowerCase().replace(/\\+$/, "");
}

export function extractProjectName(p?: string | null): string | null {
  if (!p) return null;
  const segments = normalizePath(p)
    .split("\\")
    .filter(Boolean);
  return segments.length ? segments[segments.length - 1] : null;
}

export function isPrivateTarget(
  directory?: string | null,
  text?: string | null
): { isPrivate: boolean; projectName: string | null } {
  const cfg = loadPrivacyConfig();
  if (directory) {
    const segments = new Set(tokens(directory));
    for (const project of cfg.privateProjects) {
      if (segments.has(project)) return { isPrivate: true, projectName: project };
    }
  }
  const combined = [directory, text].filter((v): v is string => Boolean(v)).join(" ");
  if (combined) {
    const found = new Set(tokens(combined));
    for (const project of cfg.privateProjects) {
      if (found.has(project)) return { isPrivate: true, projectName: project };
    }
    const lowered = combined.toLowerCase();
    for (const keyword of cfg.privatePathKeywords) {
      if (lowered.includes(keyword)) {
        return { isPrivate: true, projectName: cfg.privateProjects[0] ?? null };
      }
    }
  }
  return { isPrivate: false, projectName: directory ? extractProjectName(directory) : null };
}

/**
 * Guardrail persistence helper: private targets persist ONLY `[project] Guardrail Check`
 * with an empty command payload, so GET /api/guardrail/check returns "" and
 * invoke-aiva.ps1 keeps its original $SafePrompt intact.
 */
export function redactTaskPayloadForDb(
  directory: string | null | undefined,
  title: string,
  commandPayload: string
): { isPrivate: boolean; projectName: string | null; title: string; commandPayload: string } {
  const { isPrivate, projectName } = isPrivateTarget(directory, commandPayload);
  if (!isPrivate) {
    return { isPrivate: false, projectName, title, commandPayload };
  }
  return {
    isPrivate: true,
    projectName,
    title: `[${projectName ?? "private"}] Guardrail Check`,
    commandPayload: "",
  };
}
