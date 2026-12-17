import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanForInjection } from "./bots";
import { extractProjectName, loadSeedPrivacyConfig, tokenizePrivacyText } from "./privacy";
import { discoverAllowedWorkspaces, isSafeWorkingDirectory } from "./workspaces";

export type ProjectModelPolicy = "standard" | "hybrid_cloud_plan" | "strict_local";

export interface ProjectPolicyEntry {
  name: string;
  path: string;
  policy: ProjectModelPolicy;
  metadata_only: boolean;
  updated_at: string;
}

export interface ProjectsRegistryFile {
  version: number;
  projects: ProjectPolicyEntry[];
}

export interface ManagedProjectItem {
  name: string;
  path: string;
  source: "current" | "sibling" | "bot" | "custom";
  policy: ProjectModelPolicy;
  metadata_only: boolean;
  seed_protected: boolean;
}

export interface ResolvedProjectPolicy {
  policy: ProjectModelPolicy;
  metadataOnly: boolean;
  projectName: string | null;
  matchedKeyword: boolean;
  seedProtected: boolean;
}

const VALID_POLICIES = new Set<ProjectModelPolicy>([
  "standard",
  "hybrid_cloud_plan",
  "strict_local",
]);

const POLICY_RANK: Record<ProjectModelPolicy, number> = {
  standard: 0,
  hybrid_cloud_plan: 1,
  strict_local: 2,
};

function stricterPolicy(a: ProjectModelPolicy, b: ProjectModelPolicy): ProjectModelPolicy {
  return POLICY_RANK[a] >= POLICY_RANK[b] ? a : b;
}

export function resolveProjectsFilePath(): string {
  const override = process.env.AGENT_HUD_PROJECTS_FILE?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".gemini", "orbit-projects.json");
}

export function resolveRoleConfigsFilePath(): string {
  const override = process.env.AGENT_HUD_ROLE_CONFIGS_FILE?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".gemini", "orbit-role-configs.json");
}

function normalizeWinPath(p: string): string {
  return p.replace(/\//g, "\\").toLowerCase().replace(/\\+$/, "");
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
  fs.renameSync(tmpPath, targetPath);
}

let cachedRegistryPath: string | null = null;
let cachedRegistryMtimeMs = -1;
let cachedRegistryData: ProjectsRegistryFile = { version: 1, projects: [] };

export function readProjectsRegistry(): ProjectsRegistryFile {
  const filePath = resolveProjectsFilePath();
  try {
    const stat = fs.statSync(filePath);
    if (cachedRegistryPath === filePath && cachedRegistryMtimeMs === stat.mtimeMs) {
      return cachedRegistryData;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as {
      version?: number;
      projects?: Array<Partial<ProjectPolicyEntry>>;
    };
    const list: ProjectPolicyEntry[] = [];
    if (Array.isArray(raw.projects)) {
      for (const item of raw.projects) {
        if (!item || typeof item.path !== "string") continue;
        const safe = isSafeWorkingDirectory(item.path);
        if (!safe.ok) continue;
        const pol: ProjectModelPolicy = VALID_POLICIES.has(item.policy as ProjectModelPolicy)
          ? (item.policy as ProjectModelPolicy)
          : "standard";
        const name =
          (typeof item.name === "string" && item.name.trim()) ||
          path.basename(safe.normalized) ||
          safe.normalized;
        list.push({
          name,
          path: safe.normalized,
          policy: pol,
          metadata_only: Boolean(item.metadata_only),
          updated_at:
            typeof item.updated_at === "string" && item.updated_at
              ? item.updated_at
              : new Date(0).toISOString(),
        });
      }
    }
    const parsed: ProjectsRegistryFile = {
      version: typeof raw.version === "number" ? raw.version : 1,
      projects: list,
    };
    cachedRegistryPath = filePath;
    cachedRegistryMtimeMs = stat.mtimeMs;
    cachedRegistryData = parsed;
    return parsed;
  } catch {
    cachedRegistryPath = filePath;
    cachedRegistryMtimeMs = -1;
    cachedRegistryData = { version: 1, projects: [] };
    return cachedRegistryData;
  }
}

export function isSeedProtectedProject(pathOrName: string): boolean {
  const seed = loadSeedPrivacyConfig();
  const segments = new Set(tokenizePrivacyText(pathOrName));
  return seed.privateProjects.some((p) => segments.has(p));
}

export function upsertProjectPolicy(input: {
  path: string;
  policy: ProjectModelPolicy;
  metadata_only?: boolean;
}): ProjectPolicyEntry {
  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  const safe = isSafeWorkingDirectory(rawPath);
  if (!safe.ok) {
    throw new Error(`invalid_project_path:${safe.reason ?? "unsafe"}`);
  }
  const inj = scanForInjection(safe.normalized);
  if (inj.length > 0) {
    throw new Error(`invalid_project_path:injection_detected`);
  }
  if (!VALID_POLICIES.has(input.policy)) {
    throw new Error(`invalid_project_policy:${String(input.policy)}`);
  }

  const seedProtected = isSeedProtectedProject(safe.normalized);
  const metadataOnly =
    input.metadata_only !== undefined
      ? Boolean(input.metadata_only)
      : input.policy === "hybrid_cloud_plan" || seedProtected;

  if (seedProtected) {
    if (input.policy === "standard" || !metadataOnly) {
      throw new Error(
        "seed_project_floor_violation: Seed confidential projects require hybrid_cloud_plan or strict_local with metadata_only enabled."
      );
    }
  }

  const current = readProjectsRegistry();
  const normTarget = normalizeWinPath(safe.normalized);
  const now = new Date().toISOString();
  const entry: ProjectPolicyEntry = {
    name: path.basename(safe.normalized) || safe.normalized,
    path: safe.normalized,
    policy: input.policy,
    metadata_only: metadataOnly,
    updated_at: now,
  };

  const filtered = current.projects.filter(
    (p) => normalizeWinPath(p.path) !== normTarget
  );
  filtered.push(entry);

  const nextFile: ProjectsRegistryFile = {
    version: 1,
    projects: filtered,
  };
  const targetFile = resolveProjectsFilePath();
  atomicWriteJson(targetFile, nextFile);
  cachedRegistryMtimeMs = -1;
  return entry;
}

export function deleteProjectPolicy(projectPath: string): boolean {
  const rawPath = typeof projectPath === "string" ? projectPath.trim() : "";
  const safe = isSafeWorkingDirectory(rawPath);
  if (!safe.ok) return false;
  const current = readProjectsRegistry();
  const normTarget = normalizeWinPath(safe.normalized);
  const nextProjects = current.projects.filter(
    (p) => normalizeWinPath(p.path) !== normTarget
  );
  if (nextProjects.length === current.projects.length) return false;
  atomicWriteJson(resolveProjectsFilePath(), {
    version: 1,
    projects: nextProjects,
  });
  cachedRegistryMtimeMs = -1;
  return true;
}

export function resolveProjectPolicy(
  directory?: string | null,
  text?: string | null
): ResolvedProjectPolicy {
  const seed = loadSeedPrivacyConfig();
  const reg = readProjectsRegistry();

  let policy: ProjectModelPolicy = "standard";
  let metadataOnly = false;
  let projectName: string | null = directory ? extractProjectName(directory) : null;
  let seedProtected = false;
  let matchedByExactPath = false;

  // 1) Resolve directory first (longest-path prefix wins so nested child configs override parents)
  if (directory && directory.trim()) {
    const dirTrim = directory.trim();
    const normDir = normalizeWinPath(dirTrim);

    const pathMatches = reg.projects
      .map((entry) => ({ entry, norm: normalizeWinPath(entry.path) }))
      .filter(
        ({ norm }) =>
          norm.length > 0 &&
          (normDir === norm || normDir.startsWith(norm + "\\"))
      )
      .sort((a, b) => b.norm.length - a.norm.length);

    if (pathMatches.length > 0) {
      const best = pathMatches[0].entry;
      matchedByExactPath = true;
      policy = best.policy;
      metadataOnly = best.metadata_only;
      projectName = best.name || projectName;
    }

    // Seed confidential project segment check on directory (immutable floor)
    const dirTokens = new Set(tokenizePrivacyText(dirTrim));
    for (const seedProj of seed.privateProjects) {
      if (dirTokens.has(seedProj)) {
        seedProtected = true;
        metadataOnly = true;
        projectName = seedProj;
        // Look up if user explicitly upgraded this seed project (e.g. to strict_local)
        if (!matchedByExactPath) {
          const seedOverride = reg.projects.find(
            (p) => p.name.toLowerCase() === seedProj
          );
          policy =
            seedOverride && seedOverride.policy !== "standard"
              ? seedOverride.policy
              : "hybrid_cloud_plan";
        } else if (policy === "standard") {
          policy = "hybrid_cloud_plan";
        }
        break;
      }
    }

    // Bare basename fallback when directory had no full-path match (e.g. snapshots fallback)
    if (!matchedByExactPath && !seedProtected) {
      for (const entry of reg.projects) {
        const entryName = entry.name.toLowerCase();
        if (
          entryName &&
          dirTokens.has(entryName) &&
          (entry.policy !== "standard" || entry.metadata_only)
        ) {
          policy = stricterPolicy(policy, entry.policy);
          metadataOnly = metadataOnly || entry.metadata_only;
          projectName = entry.name;
        }
      }
    }
  }

  // 2) Scan free command/prompt text for cross-directory references to confidential targets
  if (text && text.trim()) {
    const textTokens = new Set(tokenizePrivacyText(text));
    for (const seedProj of seed.privateProjects) {
      if (textTokens.has(seedProj)) {
        seedProtected = true;
        metadataOnly = true;
        const seedOverride = reg.projects.find(
          (p) => p.name.toLowerCase() === seedProj
        );
        const seedPol: ProjectModelPolicy =
          seedOverride && seedOverride.policy !== "standard"
            ? seedOverride.policy
            : "hybrid_cloud_plan";
        policy = stricterPolicy(policy, seedPol);
        projectName = seedProj;
      }
    }
    const normText = normalizeWinPath(text);
    for (const entry of reg.projects) {
      if (entry.policy === "standard" && !entry.metadata_only) continue;
      const normEntry = normalizeWinPath(entry.path);
      if (
        normEntry &&
        (normText.includes(normEntry + "\\") ||
          normText.endsWith(normEntry) ||
          normText.includes(normEntry + " "))
      ) {
        policy = stricterPolicy(policy, entry.policy);
        metadataOnly = metadataOnly || entry.metadata_only;
        if (!projectName) projectName = entry.name;
      }
    }
  }

  // 3) Immutable Keyword Floor (outlook-inbox.mjs, run-weekly-draft.mjs, aiva-edge-profile)
  const combinedLower = [directory, text]
    .filter((v): v is string => Boolean(v))
    .join(" ")
    .toLowerCase();
  if (combinedLower) {
    for (const kw of seed.privatePathKeywords) {
      if (kw && combinedLower.includes(kw)) {
        return {
          policy: "strict_local",
          metadataOnly: true,
          projectName:
            (seedProtected ? projectName : null) ??
            seed.privateProjects[0] ??
            projectName,
          matchedKeyword: true,
          seedProtected: true,
        };
      }
    }
  }

  return {
    policy,
    metadataOnly,
    projectName,
    matchedKeyword: false,
    seedProtected,
  };
}

export function listManagedProjects(): ManagedProjectItem[] {
  const discovered = discoverAllowedWorkspaces();
  const reg = readProjectsRegistry();
  const seen = new Set<string>();
  const items: ManagedProjectItem[] = [];

  for (const ws of discovered) {
    const key = normalizeWinPath(ws.path);
    seen.add(key);
    const resolved = resolveProjectPolicy(ws.path);
    items.push({
      name: ws.name,
      path: ws.path,
      source: ws.source,
      policy: resolved.policy,
      metadata_only: resolved.metadataOnly,
      seed_protected: resolved.seedProtected,
    });
  }

  for (const custom of reg.projects) {
    const key = normalizeWinPath(custom.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const resolved = resolveProjectPolicy(custom.path);
    items.push({
      name: custom.name,
      path: custom.path,
      source: "custom",
      policy: resolved.policy,
      metadata_only: resolved.metadataOnly,
      seed_protected: resolved.seedProtected,
    });
  }

  return items;
}

export function writeRoleConfigsMirror(
  roles: Record<string, { model: string; local_only: boolean }>
): void {
  try {
    atomicWriteJson(resolveRoleConfigsFilePath(), {
      version: 1,
      updated_at: new Date().toISOString(),
      roles,
    });
  } catch {
    // Best-effort mirror write; SQLite remains primary on Desktop HUD
  }
}
