import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPrivateTarget } from "./privacy";
import { listBots, resolveBotsRoot } from "./bots";

/**
 * Task 2.1 — safe working-directory containment for the Workspace Picker and
 * dispatch `working_dir` overrides. Pure path validation (no existence check —
 * callers verify `fs.existsSync` separately) plus a read-only workspace
 * discovery helper used by `GET /api/workspaces`.
 */

export interface SafeWorkingDirectoryResult {
  ok: boolean;
  normalized: string;
  reason?: string;
}

export interface DiscoveredWorkspace {
  name: string;
  path: string;
  isPrivate: boolean;
  source: "current" | "sibling" | "bot";
}

// Drive-anchored dangerous prefixes (lowercased). `Program Files` / `ProgramData`
// are also matched as path segments below so non-C: drives are covered too.
const DANGEROUS_PREFIXES = [
  "c:\\windows",
  "c:\\program files",
  "c:\\program files (x86)",
  "c:\\programdata",
  "/etc",
  "/bin",
  "/sbin",
  "/usr",
  "/system",
];

// Segment-anchored dangerous fragments (lowercased, backslash form).
const DANGEROUS_SEGMENTS = [
  "\\program files",
  "\\program files (x86)",
  "\\programdata",
  "\\appdata\\local\\temp",
  "\\windows\\system32",
];

const WORKSPACE_MARKER_FILES = [
  ".git",
  "package.json",
  "AGENTS.md",
  "pyproject.toml",
  "README.md",
];
const MAX_SIBLINGS = 30;

/**
 * Validates an absolute working directory for dispatch / routine overrides.
 * Rejects empty, relative, control-character-laden, drive-root and dangerous
 * OS/temp locations. Does NOT check existence (callers do that separately).
 */
export function isSafeWorkingDirectory(rawPath: string): SafeWorkingDirectoryResult {
  if (typeof rawPath !== "string" || rawPath.trim() === "") {
    return { ok: false, normalized: "", reason: "empty_path" };
  }
  if (/[\r\n\0]/.test(rawPath)) {
    return { ok: false, normalized: "", reason: "control_characters" };
  }
  if (!path.isAbsolute(rawPath)) {
    return { ok: false, normalized: "", reason: "relative_path" };
  }

  let resolved: string;
  try {
    resolved = path.resolve(rawPath);
  } catch {
    return { ok: false, normalized: "", reason: "unresolvable_path" };
  }

  // Drive root (e.g. "C:\" or "/") is never a safe project workspace.
  if (path.parse(resolved).root === resolved) {
    return { ok: false, normalized: resolved, reason: "drive_root" };
  }

  const lowered = resolved.toLowerCase();
  for (const prefix of DANGEROUS_PREFIXES) {
    if (lowered.startsWith(prefix)) {
      return { ok: false, normalized: resolved, reason: "dangerous_directory" };
    }
  }
  for (const segment of DANGEROUS_SEGMENTS) {
    if (lowered.includes(segment)) {
      return { ok: false, normalized: resolved, reason: "dangerous_directory" };
    }
  }
  const tmpDir = os.tmpdir().toLowerCase();
  if (tmpDir && (lowered === tmpDir || lowered.startsWith(tmpDir + path.sep))) {
    return { ok: false, normalized: resolved, reason: "dangerous_directory" };
  }

  return { ok: true, normalized: resolved };
}

/**
 * Discovers workspaces the Workspace Picker may offer: the current directory,
 * project-like immediate siblings (1 level, max 30), and any valid bot
 * `working_dir`. Deduplicates case-insensitively and flags private targets.
 */
export function discoverAllowedWorkspaces(): DiscoveredWorkspace[] {
  const results: DiscoveredWorkspace[] = [];
  const seen = new Set<string>();

  const add = (p: string, source: DiscoveredWorkspace["source"]) => {
    const safe = isSafeWorkingDirectory(p);
    if (!safe.ok) return;
    const key = safe.normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const { isPrivate } = isPrivateTarget(safe.normalized);
    results.push({
      name: path.basename(safe.normalized) || safe.normalized,
      path: safe.normalized,
      isPrivate,
      source,
    });
  };

  // 1. Current working directory.
  add(process.cwd(), "current");

  // 2. Project-like immediate children of the parent directory (1 level only).
  try {
    const parent = path.dirname(process.cwd());
    const entries = fs.readdirSync(parent, { withFileTypes: true });
    let examined = 0;
    for (const entry of entries) {
      if (examined >= MAX_SIBLINGS) break;
      if (!entry.isDirectory()) continue;
      const full = path.join(parent, entry.name);
      const hasMarker = WORKSPACE_MARKER_FILES.some((m) =>
        fs.existsSync(path.join(full, m))
      );
      if (!hasMarker) continue;
      examined += 1;
      add(full, "sibling");
    }
  } catch {
    // Parent unreadable — skip siblings gracefully.
  }

  // 3. Valid `working_dir` paths declared by registered bots.
  try {
    const { root } = resolveBotsRoot();
    for (const bot of listBots(root)) {
      const wd = typeof bot.working_dir === "string" ? bot.working_dir.trim() : "";
      if (wd) add(wd, "bot");
    }
  } catch {
    // Bots root unreadable — skip bot workspaces gracefully.
  }

  return results;
}