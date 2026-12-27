import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { getDb, getRoleConfigsMap, upsertRoleConfig } from "../src/lib/db";
import { classifyDispatchFailure, executeDispatch } from "../src/lib/dispatch-runner";
import { isPrivateTarget } from "../src/lib/privacy";
import {
  deleteProjectPolicy,
  listManagedProjects,
  resolveProjectPolicy,
  upsertProjectPolicy,
} from "../src/lib/projects-registry";
import { createRoutine, listRoutines } from "../src/lib/routines";
import { POST as postBot } from "../src/app/api/bots/route";
import { GET as getModels, POST as postModels } from "../src/app/api/models/route";
import {
  DELETE as deleteProjectsApi,
  GET as getProjectsApi,
  POST as postProjectsApi,
} from "../src/app/api/projects/route";
import {
  DELETE as deleteProvidersApi,
  POST as postProvidersApi,
} from "../src/app/api/providers/route";
import { POST as postSnapshotsApi } from "../src/app/api/snapshots/route";

const GATEWAY_SECRET = "c1d2e3f405162738495a6b7c8d9e0f12".repeat(2);

describe("Phase I — Unified Bots & 3-Tier Project Policy Registry", () => {
  let tmpRoot: string;
  let prevEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-phase-i-"));
    const keys = [
      "AGENT_HUD_DB",
      "AGENT_HUD_BOTS_ROOT",
      "AI_KNOWLEDGE_VAULT",
      "AGENT_HUD_MEMORY_ROOT",
      "AGENT_HUD_PROVIDERS_FILE",
      "AGENT_HUD_SECRETS_FILE",
      "AGENT_HUD_SECRETS_DIR",
      "AGENT_HUD_OPENCODE_CONFIG",
      "AGENT_HUD_PROJECTS_FILE",
      "AGENT_HUD_ROLE_CONFIGS_FILE",
      "HUD_LAN_GATEWAY_SECRET",
      "HUD_LAN_MODE",
    ];
    prevEnv = {};
    for (const k of keys) prevEnv[k] = process.env[k];

    const botsRoot = path.join(tmpRoot, "bots");
    const vaultRoot = path.join(tmpRoot, "vault");
    const memRoot = path.join(tmpRoot, "memory");
    const secretsDir = path.join(tmpRoot, "secrets");
    const ocDir = path.join(tmpRoot, "opencode");
    fs.mkdirSync(botsRoot, { recursive: true });
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(memRoot, { recursive: true });
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.mkdirSync(ocDir, { recursive: true });

    process.env.AGENT_HUD_DB = path.join(tmpRoot, "hud.db");
    process.env.AGENT_HUD_BOTS_ROOT = botsRoot;
    process.env.AI_KNOWLEDGE_VAULT = vaultRoot;
    process.env.AGENT_HUD_MEMORY_ROOT = memRoot;
    process.env.AGENT_HUD_PROVIDERS_FILE = path.join(tmpRoot, "orbit-providers.json");
    process.env.AGENT_HUD_SECRETS_FILE = path.join(secretsDir, "orbit-secrets.json");
    process.env.AGENT_HUD_SECRETS_DIR = secretsDir;
    process.env.AGENT_HUD_OPENCODE_CONFIG = path.join(ocDir, "opencode.json");
    process.env.AGENT_HUD_PROJECTS_FILE = path.join(tmpRoot, "orbit-projects.json");
    process.env.AGENT_HUD_ROLE_CONFIGS_FILE = path.join(tmpRoot, "orbit-role-configs.json");
    process.env.HUD_LAN_GATEWAY_SECRET = GATEWAY_SECRET;
    process.env.HUD_LAN_MODE = "1";
    getDb();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL handle cleanup
    }
  });

  it("enforces seed floor on office-ops, avoids false positives on office-ops-archive, and decouples strict_local from metadata_only", () => {
    // 1. Default seed: office-ops -> hybrid_cloud_plan + metadataOnly: true + seedProtected: true
    const officeSeed = resolveProjectPolicy("D:\\Pro-manage\\office-ops\\inbox\\runs");
    expect(officeSeed.policy).toBe("hybrid_cloud_plan");
    expect(officeSeed.metadataOnly).toBe(true);
    expect(officeSeed.seedProtected).toBe(true);
    expect(officeSeed.projectName).toBe("office-ops");
    expect(isPrivateTarget("D:\\Pro-manage\\office-ops").isPrivate).toBe(true);

    // Review Focus #1: similar directory names MUST NOT match office-ops
    const archive = resolveProjectPolicy("D:\\Pro-manage\\office-ops-archive");
    expect(archive.policy).toBe("standard");
    expect(archive.metadataOnly).toBe(false);
    expect(isPrivateTarget("D:\\Pro-manage\\office-ops-archive").isPrivate).toBe(false);

    // 2. Seed floor guard: cannot downgrade office-ops to standard or metadata_only: false
    expect(() =>
      upsertProjectPolicy({
        path: "D:\\Pro-manage\\office-ops",
        policy: "standard",
        metadata_only: true,
      })
    ).toThrow(/seed_project_floor_violation/);
    expect(() =>
      upsertProjectPolicy({
        path: "D:\\Pro-manage\\office-ops",
        policy: "strict_local",
        metadata_only: false,
      })
    ).toThrow(/seed_project_floor_violation/);

    // Upgrading office-ops to strict_local with metadata_only: true succeeds
    const upgradedOffice = upsertProjectPolicy({
      path: "D:\\Pro-manage\\office-ops",
      policy: "strict_local",
      metadata_only: true,
    });
    expect(upgradedOffice.policy).toBe("strict_local");
    expect(upgradedOffice.metadata_only).toBe(true);
    expect(resolveProjectPolicy("D:\\Pro-manage\\office-ops").policy).toBe("strict_local");

    // 3. Review Focus #4: internal code project with strict_local + metadata_only: false
    const internalRepo = "D:\\Pro-manage\\internal-fleet";
    upsertProjectPolicy({
      path: internalRepo,
      policy: "strict_local",
      metadata_only: false,
    });
    const resolvedInternal = resolveProjectPolicy(internalRepo);
    expect(resolvedInternal.policy).toBe("strict_local");
    expect(resolvedInternal.metadataOnly).toBe(false);
    // Logs & Undo stay readable on localhost when metadata_only is false!
    expect(isPrivateTarget(internalRepo).isPrivate).toBe(false);

    // Nested child project with longest-path match overrides parent policy
    const childSecret = path.join(internalRepo, "secret-module");
    upsertProjectPolicy({
      path: childSecret,
      policy: "hybrid_cloud_plan",
      metadata_only: true,
    });
    const resolvedChild = resolveProjectPolicy(path.join(childSecret, "src"));
    expect(resolvedChild.policy).toBe("hybrid_cloud_plan");
    expect(resolvedChild.metadataOnly).toBe(true);
    expect(isPrivateTarget(path.join(childSecret, "src")).isPrivate).toBe(true);
    // Bare basename fallback (Review Focus #2)
    expect(isPrivateTarget("secret-module").isPrivate).toBe(true);

    // Keyword floor always forces strict_local + metadataOnly: true
    const kwResolved = resolveProjectPolicy(
      internalRepo,
      "node outlook-inbox.mjs --list"
    );
    expect(kwResolved.policy).toBe("strict_local");
    expect(kwResolved.metadataOnly).toBe(true);
    expect(kwResolved.matchedKeyword).toBe(true);

    const managed = listManagedProjects();
    expect(managed.some((p) => p.name === "internal-fleet" && p.policy === "strict_local")).toBe(
      true
    );
    expect(deleteProjectPolicy(childSecret)).toBe(true);
  });

  it("persists Core Role local_only in SQLite agent_role_configs and mirrors ~/.gemini/orbit-role-configs.json", () => {
    upsertRoleConfig("aiva", "aiva/qwen3.8-flash-next", { localOnly: true });
    upsertRoleConfig("aiva_critic", "google/gemini-2.5-pro", { localOnly: false });

    const map = getRoleConfigsMap();
    expect(map.aiva).toEqual({
      model: "aiva/qwen3.8-flash-next",
      localOnly: true,
    });
    expect(map.aiva_critic).toEqual({
      model: "google/gemini-2.5-pro",
      localOnly: false,
    });

    // Updating model without specifying localOnly preserves existing localOnly = true
    upsertRoleConfig("aiva", "aiva/qwen3.8-coder");
    expect(getRoleConfigsMap().aiva).toEqual({
      model: "aiva/qwen3.8-coder",
      localOnly: true,
    });

    // Verify offline JSON mirror on disk
    const mirrorRaw = JSON.parse(
      fs.readFileSync(process.env.AGENT_HUD_ROLE_CONFIGS_FILE!, "utf-8")
    ) as {
      version: number;
      roles: Record<string, { model: string; local_only: boolean }>;
    };
    expect(mirrorRaw.version).toBe(1);
    expect(mirrorRaw.roles.aiva).toEqual({
      model: "aiva/qwen3.8-coder",
      local_only: true,
    });
    expect(mirrorRaw.roles.aiva_critic).toEqual({
      model: "google/gemini-2.5-pro",
      local_only: false,
    });
  });

  it("serves Desktop-only /api/projects (403 on LAN), enforces Core Role local_only in /api/models, and reports reset_targets on provider deletion", async () => {
    // LAN requests to /api/projects must be rejected 403
    const lanGet = await getProjectsApi(
      new NextRequest("http://192.168.1.10:3000/api/projects", {
        headers: { "x-hud-lan-gateway": GATEWAY_SECRET },
      })
    );
    expect(lanGet.status).toBe(403);

    // Desktop GET /api/projects succeeds and marks office-ops seed_protected
    const getRes = await getProjectsApi(
      new NextRequest("http://localhost:3000/api/projects")
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      projects: Array<{
        name: string;
        path: string;
        policy: string;
        metadata_only: boolean;
        seed_protected: boolean;
      }>;
    };
    expect(Array.isArray(getJson.projects)).toBe(true);

    // Unsafe path rejected 400
    const badPathRes = await postProjectsApi(
      new NextRequest("http://localhost:3000/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "C:\\Windows\\System32",
          policy: "strict_local",
        }),
      })
    );
    expect(badPathRes.status).toBe(400);

    // Seed floor violation rejected 400
    const seedViolationRes = await postProjectsApi(
      new NextRequest("http://localhost:3000/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "D:\\Pro-manage\\office-ops",
          policy: "standard",
          metadata_only: false,
        }),
      })
    );
    expect(seedViolationRes.status).toBe(400);

    // Register custom project via POST /api/projects and delete via DELETE /api/projects
    const saveProjRes = await postProjectsApi(
      new NextRequest("http://localhost:3000/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "D:\\Pro-manage\\erp-internal",
          policy: "strict_local",
          metadata_only: false,
        }),
      })
    );
    expect(saveProjRes.status).toBe(200);

    const delProjRes = await deleteProjectsApi(
      new NextRequest(
        `http://localhost:3000/api/projects?path=${encodeURIComponent("D:\\Pro-manage\\erp-internal")}`,
        { method: "DELETE" }
      )
    );
    expect(delProjRes.status).toBe(200);

    // Core Role local_only guard on POST /api/models
    const lockBuilderRes = await postModels(
      new NextRequest("http://localhost:3000/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_key: "aiva",
          model: "aiva/qwen3.8-flash-next",
          local_only: true,
        }),
      })
    );
    expect(lockBuilderRes.status).toBe(200);

    const modelsGetRes = await getModels(
      new NextRequest("http://localhost:3000/api/models")
    );
    const modelsJson = (await modelsGetRes.json()) as {
      role_local_only?: Record<string, boolean>;
    };
    expect(modelsJson.role_local_only?.aiva).toBe(true);

    // Attempting to switch locked Core Role aiva to Cloud model fails 400
    const badCloudSwitch = await postModels(
      new NextRequest("http://localhost:3000/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_key: "aiva",
          model: "opencode/deepseek-v4.1-flash-free",
        }),
      })
    );
    expect(badCloudSwitch.status).toBe(400);

    // Register a Direct API provider, assign CRITIC to it, then delete provider -> reset_targets includes CRITIC
    await postProvidersApi(
      new NextRequest("http://localhost:3000/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "cloud-arch",
          name: "Cloud Architect API",
          protocol: "openai_compatible",
          execution_mode: "direct_api",
          base_url: "https://api.example.com/v1",
          models: ["arch-pro"],
          trusted_local: false,
        }),
      })
    );
    await postModels(
      new NextRequest("http://localhost:3000/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_key: "aiva_critic",
          model: "cloud-arch/arch-pro",
          local_only: false,
        }),
      })
    );
    const delProvRes = await deleteProvidersApi(
      new NextRequest("http://localhost:3000/api/providers?id=cloud-arch", {
        method: "DELETE",
      })
    );
    const delProvJson = (await delProvRes.json()) as {
      reset_targets?: string[];
    };
    expect(delProvJson.reset_targets).toContain("CRITIC");
  });

  it("enforces the 3-tier dispatch matrix across Core Roles & Custom Bots, server-side snapshot basename fallback, and LAN routine redaction", async () => {
    // Create temporary real project directories inside workspace scratch (NOT os.tmpdir())
    const scratchBase = path.join(process.cwd(), ".tmp-phase-i-workspaces");
    const stdDir = path.join(scratchBase, "web-marketing");
    const hybridDir = path.join(scratchBase, "hybrid-ops");
    const strictDir = path.join(scratchBase, "strict-core");
    fs.mkdirSync(stdDir, { recursive: true });
    fs.mkdirSync(hybridDir, { recursive: true });
    fs.mkdirSync(strictDir, { recursive: true });

    try {
      upsertProjectPolicy({
        path: stdDir,
        policy: "standard",
        metadata_only: false,
      });
      upsertProjectPolicy({
        path: hybridDir,
        policy: "hybrid_cloud_plan",
        metadata_only: true,
      });
      upsertProjectPolicy({
        path: strictDir,
        policy: "strict_local",
        metadata_only: false,
      });

      // Register a Direct API Cloud provider + a Cloud bot
      await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "gemini-direct",
            name: "Gemini Direct",
            protocol: "google_gemini",
            execution_mode: "direct_api",
            base_url: "https://generativelanguage.googleapis.com/v1beta",
            models: ["gemini-2.5-pro"],
            trusted_local: false,
          }),
        })
      );
      await postBot(
        new NextRequest("http://localhost:3000/api/bots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: "arch-consultant",
            name: "Architect Consultant",
            team: "command",
            model: "gemini-direct/gemini-2.5-pro",
            local_only: false,
            create_only: true,
          }),
        })
      );

      // Set Core Role BUILDER (`aiva`) to an OpenCode Full-Agent Cloud model (`opencode/deepseek-v4.1-flash-free`)
      upsertRoleConfig("aiva", "opencode/deepseek-v4.1-flash-free", {
        localOnly: false,
      });

      // 1) STANDARD workspace: allows both OpenCode Cloud (@builder) and Direct API Cloud (@arch-consultant)
      const stdFull = executeDispatch({
        target: "builder",
        prompt: "Refactor UI helper",
        working_dir: stdDir,
        dry_run: true,
      });
      expect(stdFull.status).toBe(200);
      expect(stdFull.payload.execution_mode).toBe("opencode");

      // 2) HYBRID workspace (Review Focus #3):
      //    - Blocks @builder (Core Role!) using OpenCode Cloud Full-Agent!
      const hybridFullBlocked = executeDispatch({
        target: "builder",
        prompt: "Review scripts in hybrid workspace",
        working_dir: hybridDir,
        dry_run: true,
      });
      expect(hybridFullBlocked.status).toBe(400);
      expect(hybridFullBlocked.payload.error).toBe(
        "hybrid_project_blocks_cloud_full_agent"
      );

      //    - ALLOWS @arch-consultant using Direct API Cloud (tool-less text consultation) with is_private = true!
      const hybridDirectAllowed = executeDispatch({
        target: "arch-consultant",
        prompt: "Suggest clean folder architecture for weekly report templates",
        working_dir: hybridDir,
        dry_run: true,
      });
      expect(hybridDirectAllowed.status).toBe(200);
      expect(hybridDirectAllowed.payload.execution_mode).toBe("direct_api");
      expect(hybridDirectAllowed.payload.is_private).toBe(true);

      //    - Blocks Direct API Cloud if private_path_keywords appear in prompt!
      const hybridKwBlocked = executeDispatch({
        target: "arch-consultant",
        prompt: "Run outlook-inbox.mjs --list right now",
        working_dir: hybridDir,
        dry_run: true,
      });
      expect(hybridKwBlocked.status).toBe(400);

      // 3) STRICT_LOCAL workspace (Review Focus #4):
      //    - Blocks BOTH OpenCode Cloud AND Direct API Cloud!
      const strictFullBlocked = executeDispatch({
        target: "builder",
        prompt: "Build module",
        working_dir: strictDir,
        dry_run: true,
      });
      expect(strictFullBlocked.status).toBe(400);
      expect(strictFullBlocked.payload.error).toBe(
        "strict_local_project_requires_local_model"
      );

      const strictDirectBlocked = executeDispatch({
        target: "arch-consultant",
        prompt: "Summarize module",
        working_dir: strictDir,
        dry_run: true,
      });
      expect(strictDirectBlocked.status).toBe(400);
      expect(strictDirectBlocked.payload.error).toBe(
        "strict_local_project_requires_local_model"
      );

      //    - Switch BUILDER back to Local `aiva/qwen3.8-flash-next` -> strictDir succeeds AND preserves logs (is_private = false)!
      upsertRoleConfig("aiva", "aiva/qwen3.8-flash-next", { localOnly: false });
      const strictLocalOk = executeDispatch({
        target: "builder",
        prompt: "Build strict-core module locally",
        working_dir: strictDir,
        dry_run: true,
      });
      expect(strictLocalOk.status).toBe(200);
      expect(strictLocalOk.payload.is_private).toBe(false);

      //    - LAN `/mobile` routine listing redacts `strict_local` routines even when metadata_only is false
      const db = getDb();
      createRoutine(db, {
        name: "Nightly Strict Build",
        target: "builder",
        prompt: "INTERNAL_STRICT_PROMPT_SECRET",
        working_dir: strictDir,
        schedule_kind: "daily",
      });
      const lanRoutines = listRoutines(db, { redactPrivateForLan: true });
      const strictRoutine = lanRoutines.find(
        (r) => r.name === "Nightly Strict Build"
      );
      expect(strictRoutine?.prompt).not.toContain("INTERNAL_STRICT_PROMPT_SECRET");
      expect(strictRoutine?.working_dir).toBe("");

      // 4) Review Focus #2: POST /api/snapshots redacts via project_name even if project_dir is empty and is_private is 0
      const snapRes = await postSnapshotsApi(
        new NextRequest("http://localhost:3000/api/snapshots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            executor: "aiva",
            project_name: "hybrid-ops",
            project_dir: "",
            is_private: 0,
            files: [{ path: "secret.txt", action: "modified", after: "SENSITIVE_DIFF" }],
            diff_preview: "SENSITIVE_DIFF",
          }),
        })
      );
      const snapJson = (await snapRes.json()) as { is_private: boolean; file_count: number };
      expect(snapJson.is_private).toBe(true);
      expect(snapJson.file_count).toBe(0);

      // Failure classifier handles [PROJECT-POLICY GUARD] cleanly
      const classified = classifyDispatchFailure(
        2,
        "[PROJECT-POLICY GUARD] Blocked: project requires Trusted Local model",
        { target: "builder", botLocalOnly: false, isPrivate: false }
      );
      expect(classified.summary).toContain("PROJECT-POLICY GUARD");
    } finally {
      fs.rmSync(scratchBase, { recursive: true, force: true });
    }
  });

  it("keeps invoke-aiva.ps1 pure ASCII with 0 AST errors and enforces offline role & project local-only guards (Review Focus #5)", () => {
    const psScript = path.join(
      process.cwd(),
      "starter-vault",
      "bin",
      "invoke-aiva.ps1"
    );
    const rawBytes = fs.readFileSync(psScript);
    const nonAscii = rawBytes.findIndex((b) => b > 0x7f);
    expect(nonAscii).toBe(-1);

    // AST parse check + offline enforcement checks in one isolated child workspace
    const scratchDir = path.join(process.cwd(), ".tmp-phase-i-ps");
    fs.mkdirSync(scratchDir, { recursive: true });
    const promptFile = path.join(scratchDir, ".aiva-prompt.md");

    try {
      // 1) PowerShell AST parse check
      const astCheck = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `$e = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('${psScript.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count -gt 0) { Write-Error ($e | Out-String); exit 1 }`,
        ],
        { encoding: "utf-8" }
      );
      expect(astCheck.status).toBe(0);

      // 2) Offline Core Role local_only = true blocks Cloud model with exit 2
      upsertRoleConfig("aiva", "aiva/qwen3.8-flash-next", { localOnly: true });
      fs.writeFileSync(promptFile, "Offline role local_only test", "utf-8");
      const roleBlocked = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          psScript,
          "-CallerSource",
          "LocalHud",
          "-WorkingDirectory",
          scratchDir,
          "-Role",
          "Builder",
          "-Model",
          "google/gemini-2.5-pro",
          "-HudUrl",
          "http://127.0.0.1:19999",
          "-TaskPromptFile",
          promptFile,
          "-DeletePromptFile",
        ],
        {
          encoding: "utf-8",
          env: {
            ...process.env,
            AIVA_ACTIVE_ROLE: "",
            AIVA_CALL_DEPTH: "0",
          },
        }
      );
      // Note: LocalHud check requires parent node.exe; vitest worker IS node.exe, or if airlock triggers exit 5, check LOCAL-ONLY GUARD runs first or with LocalHud!
      expect([2]).toContain(roleBlocked.status);
      expect(roleBlocked.stdout + roleBlocked.stderr).toContain("LOCAL-ONLY GUARD");

      // 3) Offline Project strict_local blocks Cloud model with exit 2 [PROJECT-POLICY GUARD]
      upsertRoleConfig("aiva", "aiva/qwen3.8-flash-next", { localOnly: false });
      upsertProjectPolicy({
        path: scratchDir,
        policy: "hybrid_cloud_plan",
        metadata_only: false,
      });
      fs.writeFileSync(promptFile, "Offline project policy test", "utf-8");
      const projBlocked = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          psScript,
          "-WorkingDirectory",
          scratchDir,
          "-Role",
          "Builder",
          "-Model",
          "google/gemini-2.5-pro",
          "-HudUrl",
          "http://127.0.0.1:19999",
          "-TaskPromptFile",
          promptFile,
          "-DeletePromptFile",
        ],
        {
          encoding: "utf-8",
          env: {
            ...process.env,
            AIVA_ACTIVE_ROLE: "",
            AIVA_CALL_DEPTH: "0",
          },
        }
      );
      expect(projBlocked.status).toBe(2);
      expect(projBlocked.stdout + projBlocked.stderr).toContain(
        "PROJECT-POLICY GUARD"
      );
    } finally {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("supports action='set_trust' for OpenCode Desktop providers with confirmation popup guard and fail-closed revocation", async () => {
    const scratchDir = path.join(process.cwd(), ".tmp-phase-i-trust-override");
    fs.mkdirSync(scratchDir, { recursive: true });
    try {
      upsertProjectPolicy({
        path: scratchDir,
        policy: "strict_local",
        metadata_only: true,
      });
      upsertRoleConfig("aiva", "opencode/deepseek-v4.1-flash-free", {
        localOnly: false,
      });

      // Before trust override: opencode/deepseek is blocked on strict_local
      const blockedBefore = executeDispatch({
        target: "builder",
        prompt: "Review internal draft",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(blockedBefore.status).toBe(400);

      // Enabling trusted_local without confirm_external_local must be rejected 400
      const noConfirmRes = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_trust",
            id: "opencode",
            trusted_local: true,
          }),
        })
      );
      expect(noConfirmRes.status).toBe(400);
      const noConfirmJson = (await noConfirmRes.json()) as { error?: string };
      expect(noConfirmJson.error).toBe("confirm_external_local_required");

      // Enabling trusted_local WITH confirm_external_local: true unlocks opencode for strict_local & office-ops
      const confirmRes = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_trust",
            id: "opencode",
            trusted_local: true,
            confirm_external_local: true,
          }),
        })
      );
      expect(confirmRes.status).toBe(200);

      const allowedAfter = executeDispatch({
        target: "builder",
        prompt: "Review internal draft",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(allowedAfter.status).toBe(200);

      // Revoking trusted_local: false immediately fails closed again
      const revokeRes = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_trust",
            id: "opencode",
            trusted_local: false,
          }),
        })
      );
      expect(revokeRes.status).toBe(200);

      const blockedAgain = executeDispatch({
        target: "builder",
        prompt: "Review internal draft",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(blockedAgain.status).toBe(400);
    } finally {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  });

  it("supports per-model Local-Trust allow/deny precedence over provider defaults (TS, API, and offline PowerShell CLI)", async () => {
    const scratchDir = path.join(process.cwd(), ".tmp-phase-i-model-trust");
    fs.mkdirSync(scratchDir, { recursive: true });
    const promptFile = path.join(scratchDir, ".aiva-prompt.md");
    const psScript = path.join(
      process.cwd(),
      "starter-vault",
      "bin",
      "invoke-aiva.ps1"
    );

    try {
      upsertProjectPolicy({
        path: scratchDir,
        policy: "strict_local",
        metadata_only: true,
      });

      // 1) Enabling a single Cloud model WITHOUT confirm_external_local must fail 400
      const noConfirm = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_model_trust",
            model: "google/gemini-2.5-flash-lite",
            trusted_local: true,
          }),
        })
      );
      expect(noConfirm.status).toBe(400);
      expect(((await noConfirm.json()) as { error?: string }).error).toBe(
        "confirm_external_local_required"
      );

      // 2) Confirm ONLY google/gemini-2.5-flash-lite -> allows ONLY that model, keeps sibling google/gemini-3.8-flash BLOCKED!
      const allowOne = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_model_trust",
            model: "google/gemini-2.5-flash-lite",
            trusted_local: true,
            confirm_external_local: true,
          }),
        })
      );
      expect(allowOne.status).toBe(200);

      upsertRoleConfig("aiva", "google/gemini-2.5-flash-lite", {
        localOnly: true,
      });
      const allowedOneRes = executeDispatch({
        target: "builder",
        prompt: "Check allowed model",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(allowedOneRes.status).toBe(200);

      // Sibling model under same provider `google` MUST STILL BE BLOCKED
      upsertRoleConfig("aiva", "google/gemini-3.8-flash", { localOnly: false });
      const blockedSiblingRes = executeDispatch({
        target: "builder",
        prompt: "Check sibling model",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(blockedSiblingRes.status).toBe(400);

      // 3) Provider allow + single-model DENY: trust whole `google` provider, then deny `google/gemini-3.8-flash`
      const allowAllGoogle = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_trust",
            id: "google",
            trusted_local: true,
            confirm_external_local: true,
          }),
        })
      );
      expect(allowAllGoogle.status).toBe(200);

      const denyOne = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_model_trust",
            model: "google/gemini-3.8-flash",
            trusted_local: false,
          }),
        })
      );
      expect(denyOne.status).toBe(200);

      // Denied model is blocked even though `google` provider is trusted!
      const blockedDeniedModel = executeDispatch({
        target: "builder",
        prompt: "Denied model under trusted provider",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(blockedDeniedModel.status).toBe(400);

      // Offline PowerShell CLI also blocks the denied model with exit 2 [PROJECT-POLICY GUARD]
      fs.writeFileSync(promptFile, "Offline per-model deny check", "utf-8");
      const psDenied = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          psScript,
          "-WorkingDirectory",
          scratchDir,
          "-Role",
          "Builder",
          "-Model",
          "google/gemini-3.8-flash",
          "-HudUrl",
          "http://127.0.0.1:19999",
          "-TaskPromptFile",
          promptFile,
          "-DeletePromptFile",
        ],
        {
          encoding: "utf-8",
          env: { ...process.env, AIVA_ACTIVE_ROLE: "", AIVA_CALL_DEPTH: "0" },
        }
      );
      expect(psDenied.status).toBe(2);
      expect(psDenied.stdout + psDenied.stderr).toContain("PROJECT-POLICY GUARD");

      // 4) Whole-provider revoke clears stale per-model allows under that provider
      const revokeAllGoogle = await postProvidersApi(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "set_trust",
            id: "google",
            trusted_local: false,
          }),
        })
      );
      expect(revokeAllGoogle.status).toBe(200);

      upsertRoleConfig("aiva", "google/gemini-2.5-flash-lite", {
        localOnly: false,
      });
      const blockedAfterProviderRevoke = executeDispatch({
        target: "builder",
        prompt: "Must be blocked after whole-provider revoke",
        working_dir: scratchDir,
        dry_run: true,
      });
      expect(blockedAfterProviderRevoke.status).toBe(400);
    } finally {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("records @bot slug and resolved model (never 'handoff -> aiva:') in dispatch telemetry", async () => {
    const botRes = await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "marketing-strategist",
          name: "Marketing Strategist",
          team: "marketing",
          local_only: false,
          model: "opencode/deepseek-v4.1-flash-free",
          persona: "PMM strategist",
        }),
      })
    );
    expect(botRes.status).toBe(200);

    const res = executeDispatch({
      target: "marketing-strategist",
      prompt: "สำรวจตลาด Fleet ในประเทศไทย",
      dry_run: true,
    });
    expect(res.status).toBe(200);

    const db = getDb();
    const tel = db
      .prepare(
        `SELECT speech_summary, raw_payload FROM agent_telemetry WHERE task_id = ? AND event_type = 'handoff'`
      )
      .get(String(res.payload.task_id)) as {
      speech_summary: string;
      raw_payload: string;
    };
    expect(tel.speech_summary).toContain("handoff -> @marketing-strategist:");
    expect(tel.speech_summary).not.toContain("handoff -> aiva:");
    const raw = JSON.parse(tel.raw_payload) as {
      bot_id?: string;
      model?: string;
    };
    expect(raw.bot_id).toBe("marketing-strategist");
    expect(raw.model).toBe("opencode/deepseek-v4.1-flash-free");
  });

  it("injects [BOT PROFILE] only on Turn 1 of a new session (skips on resumed turns unless bot.md changes)", async () => {
    const scratchDir = path.join(process.cwd(), ".tmp-phase-i-profile-dedup");
    fs.mkdirSync(scratchDir, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: scratchDir });
    const mockVault = path.join(scratchDir, "vault");
    const botDir = path.join(mockVault, "06-Bots-Roster", "test-dedup");
    const memRoot = path.join(scratchDir, "memory");
    fs.mkdirSync(path.join(mockVault, "01-Global-Rules"), { recursive: true });
    fs.writeFileSync(
      path.join(mockVault, "01-Global-Rules", "GLOBAL-RULES.md"),
      "# Rules\n",
      "utf-8"
    );
    fs.mkdirSync(botDir, { recursive: true });
    fs.mkdirSync(memRoot, { recursive: true });

    const botMdPath = path.join(botDir, "bot.md");
    const writeBotPersona = (personaText: string) => {
      fs.writeFileSync(
        botMdPath,
        [
          "---",
          "slug: test-dedup",
          "name: Test Dedup Bot",
          "description: Deduplication test bot",
          "model: aiva/qwen3.8-flash-next",
          "local_only: false",
          "memory_policy: persistent",
          "skills:",
          "  - gsheets",
          "---",
          "",
          personaText,
        ].join("\n"),
        "utf-8"
      );
    };
    writeBotPersona("Original persona v1");

    const sessMarker = path.join(scratchDir, "has-session.flag");
    const lastArgsFile = path.join(scratchDir, "last-run-args.txt");
    const fakeCliPs1 = path.join(scratchDir, "fake-opencode.ps1");
    const driverPs1 = path.join(scratchDir, "run-four-turns.ps1");
    const projLeaf = path.basename(scratchDir);
    fs.writeFileSync(
      fakeCliPs1,
      [
        "if ($args.Count -gt 0 -and $args[0] -eq 'session') {",
        `  if (Test-Path -LiteralPath '${sessMarker.replace(/'/g, "''")}') {`,
        `    Write-Output 'ses_resume99   [BOT-test-dedup] ${projLeaf}   1m'`,
        "  }",
        "  exit 0",
        "}",
        `[System.IO.File]::WriteAllText('${lastArgsFile.replace(/'/g, "''")}', ($args -join ' '), [System.Text.UTF8Encoding]::new($false))`,
        `[System.IO.File]::WriteAllText('${sessMarker.replace(/'/g, "''")}', 'ok')`,
        "exit 0",
      ].join("\n"),
      "utf-8"
    );

    const psScript = path.join(
      process.cwd(),
      "starter-vault",
      "bin",
      "invoke-aiva.ps1"
    );
    const q = (s: string) => s.replace(/'/g, "''");
    const pFile = path.join(scratchDir, ".aiva-prompt.md");
    fs.writeFileSync(
      driverPs1,
      [
        `$s = '${q(psScript)}'`,
        `$wd = '${q(scratchDir)}'`,
        `$pf = '${q(pFile)}'`,
        `$la = '${q(lastArgsFile)}'`,
        `$bm = '${q(botMdPath)}'`,
        "function Invoke-Turn([string]$msg, [string]$outName) {",
        "  [System.IO.File]::WriteAllText($pf, $msg, [System.Text.UTF8Encoding]::new($false))",
        "  & $s -WorkingDirectory $wd -Bot 'test-dedup' -SkipHudGuardrail -TaskPromptFile $pf -DeletePromptFile | Out-Null",
        "  Copy-Item -LiteralPath $la -Destination (Join-Path $wd $outName) -Force",
        "}",
        "Invoke-Turn 'Turn 1 check inbox' 'turn1.txt'",
        "Invoke-Turn 'Turn 2 reply to item 1' 'turn2.txt'",
        "((Get-Content -LiteralPath $bm -Raw -Encoding UTF8) -replace 'Original persona v1', 'Updated persona v2 with new rules') | Set-Content -LiteralPath $bm -Encoding UTF8",
        "Invoke-Turn 'Turn 3 after bot edit' 'turn3.txt'",
        "Invoke-Turn 'Turn 4 clean follow-up' 'turn4.txt'",
      ].join("\n"),
      "utf-8"
    );

    try {
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", driverPs1],
        {
          encoding: "utf-8",
          env: {
            ...process.env,
            OPENCODE_CLI: fakeCliPs1,
            AI_KNOWLEDGE_VAULT: mockVault,
            AGENT_HUD_MEMORY_ROOT: memRoot,
            AIVA_ACTIVE_ROLE: "",
            AIVA_CALL_DEPTH: "0",
          },
        }
      );

      // Turn 1 (New Session): MUST include [BOT PROFILE: ...]
      const turn1Args = fs.readFileSync(path.join(scratchDir, "turn1.txt"), "utf-8");
      expect(turn1Args).toContain("--title");
      expect(turn1Args).toContain("[BOT PROFILE: Test Dedup Bot");
      expect(turn1Args).toContain("Original persona v1");
      expect(turn1Args).toContain("Turn 1 check inbox");

      // Turn 2 (Resuming ses_resume99, unchanged bot.md): MUST NOT re-send [BOT PROFILE: ...]
      const turn2Args = fs.readFileSync(path.join(scratchDir, "turn2.txt"), "utf-8");
      expect(turn2Args).toContain("--session ses_resume99");
      expect(turn2Args).toContain("Turn 2 reply to item 1");
      expect(turn2Args).not.toContain("[BOT PROFILE:");
      expect(turn2Args).not.toContain("Original persona v1");

      // Turn 3 (User edited bot.md in Team & Bots Studio): re-injects updated [BOT PROFILE] ONCE
      const turn3Args = fs.readFileSync(path.join(scratchDir, "turn3.txt"), "utf-8");
      expect(turn3Args).toContain("--session ses_resume99");
      expect(turn3Args).toContain("[BOT PROFILE: Test Dedup Bot");
      expect(turn3Args).toContain("Updated persona v2 with new rules");

      // Turn 4 (Unchanged v2): goes right back to silent clean user prompt!
      const turn4Args = fs.readFileSync(path.join(scratchDir, "turn4.txt"), "utf-8");
      expect(turn4Args).toContain("--session ses_resume99");
      expect(turn4Args).toContain("Turn 4 clean follow-up");
      expect(turn4Args).not.toContain("[BOT PROFILE:");
    } finally {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 60_000);
});
