import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { GET as botsGet, POST as botsPost } from "@/app/api/bots/route";
import { GET as modelsGet, POST as modelsPost } from "@/app/api/models/route";
import { getDb } from "@/lib/db";
import {
  DEPARTMENT_BLUEPRINTS,
  buildDepartmentConsultPrompt,
  getDepartmentTheme,
  isCoreTeamId,
  normalizeTeamId,
} from "@/lib/department-blueprints";
import { isLocalModelId } from "@/lib/models-catalog";
import { resolveRosterTeamMeta } from "@/lib/workshop-state";

let baseDir: string;
let botsRoot: string;
let vaultRoot: string;
let memoryRoot: string;
let dbFile: string;

function localReq(url: string, init: { method: string; body?: unknown }): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method: init.method,
    headers: { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function getReq(url: string): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"));
}

beforeEach(() => {
  baseDir = mkdtempSync(
    join(tmpdir(), `agent-hud-phase-e-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  );
  botsRoot = join(baseDir, "bots");
  vaultRoot = join(baseDir, "vault");
  memoryRoot = join(baseDir, "memory");
  mkdirSync(botsRoot, { recursive: true });
  mkdirSync(vaultRoot, { recursive: true });
  mkdirSync(memoryRoot, { recursive: true });
  process.env.AGENT_HUD_BOTS_ROOT = botsRoot;
  process.env.AI_KNOWLEDGE_VAULT = vaultRoot;
  process.env.AGENT_HUD_MEMORY_ROOT = memoryRoot;
  dbFile = join(baseDir, "agent_hud.db");
  process.env.AGENT_HUD_DB = dbFile;
  getDb(dbFile); // initialize schema
});

afterEach(() => {
  delete process.env.AGENT_HUD_BOTS_ROOT;
  delete process.env.AI_KNOWLEDGE_VAULT;
  delete process.env.AGENT_HUD_MEMORY_ROOT;
  delete process.env.AGENT_HUD_DB;
  try {
    rmSync(baseDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("Phase E — Custom Departments & Team Meta", () => {
  it("normalizeTeamId slugs free-form input and rejects reserved/invalid ids", () => {
    expect(normalizeTeamId("  Accounting  ")).toBe("accounting");
    expect(normalizeTeamId("My Team")).toBe("my-team");
    expect(normalizeTeamId("Legal & PDPA")).toBe("legal--pdpa"); // & stripped, spaces→dashes
    expect(normalizeTeamId("all")).toBe(""); // reserved 3D camera zone
    expect(normalizeTeamId("!!!")).toBe("");
    expect(normalizeTeamId("a".repeat(40))).toBe(""); // > 32 chars
    expect(normalizeTeamId(null)).toBe("");
  });

  it("isCoreTeamId keeps the 4 legacy teams and rejects custom slugs", () => {
    expect(isCoreTeamId("command")).toBe(true);
    expect(isCoreTeamId("engineering")).toBe(true);
    expect(isCoreTeamId("office")).toBe(true);
    expect(isCoreTeamId("marketing")).toBe(true);
    expect(isCoreTeamId("accounting")).toBe(false);
    expect(isCoreTeamId("all")).toBe(false);
  });

  it("resolveRosterTeamMeta preserves explicit custom departments", () => {
    const meta = resolveRosterTeamMeta({ slug: "acct-bot", team: "accounting" });
    expect(meta.team).toBe("accounting");
    expect(meta.color).toBe("#eab308"); // accounting blueprint color
    expect(meta.hat).toBe("glasses");
    // Keyword heuristic still applies when no usable team is given
    const fallback = resolveRosterTeamMeta({ slug: "marketing-helper" });
    expect(fallback.team).toBe("marketing");
  });

  it("getDepartmentTheme returns byte-identical core visuals and blueprint themes", () => {
    const command = getDepartmentTheme("command");
    expect(command.badge).toBe("🩵 Command");
    expect(command.color).toBe("#38bdf8");
    expect(command.pillCls).toBe("border-cyan-500/40 bg-cyan-950/50 text-cyan-300");

    const accounting = getDepartmentTheme("accounting");
    expect(accounting.badge).toBe("💛 Accounting");
    expect(accounting.color).toBe("#eab308");
    expect(accounting.hat).toBe("glasses");
    expect(accounting.prop).toBe("clipboard");

    // Unknown slugs get a deterministic fallback palette + titleCase label
    const unknownA = getDepartmentTheme("zzz-unknown");
    const unknownB = getDepartmentTheme("zzz-unknown");
    expect(unknownA).toEqual(unknownB);
    expect(unknownA.badge).toContain("🏢");
  });

  it("DEPARTMENT_BLUEPRINTS carries the 6 Phase E departments", () => {
    const ids = DEPARTMENT_BLUEPRINTS.map((b) => b.id);
    expect(ids).toEqual(["accounting", "sales", "hr", "procurement", "legal", "support"]);
    for (const bp of DEPARTMENT_BLUEPRINTS) {
      expect(bp.recommendedBots.length).toBeGreaterThan(0);
      expect(bp.recommendedSkills.length).toBeGreaterThan(0);
      expect(bp.whyImportant.length).toBeGreaterThan(0);
    }
  });
});

describe("Phase E — Department Architect consult prompt", () => {
  it("builds the Thai 5-point brief within the 1100-char cap", () => {
    const prompt = buildDepartmentConsultPrompt({
      departmentId: "accounting",
      businessGoal: "ลดเวลา 3-Way Match จาก 3 วัน เหลือ 1 วัน",
      existingTeams: ["command", "office"],
      existingBots: ["acct-bot"],
    });
    expect(prompt).toContain("[Department Architect]");
    expect(prompt).toContain("1) เป้าหมายธุรกิจ");
    expect(prompt).toContain("2) ความสำคัญ");
    expect(prompt).toContain("3) บอทที่แนะนำ");
    expect(prompt).toContain("4) Skill ที่แนะนำ");
    expect(prompt).toContain("5) กระแสส่งต่อ");
    expect(prompt).toContain("ap-ar-invoice-controller");
    expect(prompt).not.toMatch(/^@/); // chief target has no @ prefix
    expect(prompt.length).toBeLessThanOrEqual(1100);
  });

  it("prefixes @critic for the Critic advisor and stays clean for Chief", () => {
    const critic = buildDepartmentConsultPrompt({
      departmentId: "hr",
      targetAdvisor: "critic",
    });
    expect(critic.startsWith("@critic ")).toBe(true);

    const chief = buildDepartmentConsultPrompt({
      departmentId: "hr",
      targetAdvisor: "chief",
    });
    expect(chief.startsWith("@")).toBe(false);
  });

  it("sanitizes privacy-marked business goals to [Metadata-Only Context]", () => {
    const prompt = buildDepartmentConsultPrompt({
      departmentId: "legal",
      businessGoal: "[office-ops] แผนลับสัญญาฉบับเต็ม",
      departmentLabel: "[REDACTED] confidential",
    });
    expect(prompt).toContain("[Metadata-Only Context]");
    expect(prompt).not.toContain("แผนลับสัญญาฉบับเต็ม");
    expect(prompt).not.toContain("confidential");
    expect(prompt).not.toContain("office-ops");
  });
});

describe("Phase E — Multi-Provider Model Catalog", () => {
  it("isLocalModelId recognizes on-prem prefixes only", () => {
    expect(isLocalModelId("aiva/qwen3.8-flash-next")).toBe(true);
    expect(isLocalModelId("ollama/llama3")).toBe(true);
    expect(isLocalModelId("vllm/qwen")).toBe(true);
    expect(isLocalModelId("local/model-x")).toBe(true);
    expect(isLocalModelId("google/gemini-2.5-pro")).toBe(false);
    expect(isLocalModelId("openrouter/google/gemini-2.5-pro")).toBe(false);
    expect(isLocalModelId("anthropic/claude-sonnet-4")).toBe(false);
  });

  it("GET /api/models returns providers/catalog without any secret values", async () => {
    const res = await modelsGet(getReq("/api/models"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.default_model).toBe("aiva/qwen3.8-flash-next");
    expect(body.providers).toBeTypeOf("object");
    expect(body.providers.aiva).toContain("aiva/qwen3.8-flash-next");
    expect(Array.isArray(body.catalog)).toBe(true);
    for (const m of body.catalog) {
      expect(typeof m.id).toBe("string");
      expect(["local", "cloud"]).toContain(m.tier);
      expect(typeof m.label).toBe("string");
    }
    expect(Array.isArray(body.connected_providers)).toBe(true);
    // Zero-secret guarantee: no credential-looking keys in the payload
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/api[_-]?key/i);
    expect(serialized).not.toMatch(/"token"/i);
    expect(serialized).not.toMatch(/sk-[A-Za-z0-9]/);
  });
});

describe("Phase E — LOCAL-ONLY guards", () => {
  it("POST /api/bots round-trips a custom-department local-only bot", async () => {
    const res = await botsPost(
      localReq("/api/bots", {
        method: "POST",
        body: {
          slug: "acct-bot",
          name: "Acct Bot",
          team: "accounting",
          team_label: "บัญชี",
          local_only: true,
          model: "aiva/qwen3.8-flash-next",
        },
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);

    const getRes = await botsGet(getReq("/api/bots"));
    const body = await getRes.json();
    const found = body.bots.find((b: { slug: string }) => b.slug === "acct-bot");
    expect(found).toBeTruthy();
    expect(found.team).toBe("accounting");
    expect(found.team_label).toBe("บัญชี");
    expect(found.localOnly).toBe(true);
  });

  it("POST /api/bots rejects local_only bots on cloud models with 400", async () => {
    const res = await botsPost(
      localReq("/api/bots", {
        method: "POST",
        body: {
          slug: "cloud-bot",
          name: "Cloud Bot",
          local_only: true,
          model: "google/gemini-2.5-pro",
        },
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("local_only_requires_local_model");

    // Explicit local_only:false allows the same cloud model
    const ok = await botsPost(
      localReq("/api/bots", {
        method: "POST",
        body: {
          slug: "cloud-bot-ok",
          name: "Cloud Bot OK",
          local_only: false,
          model: "google/gemini-2.5-pro",
        },
      })
    );
    expect(ok.status).toBe(200);
  });

  it("POST /api/models guards bot:<slug> keys against cloud models for local-only bots", async () => {
    // Seed a local-only accounting bot
    const seed = await botsPost(
      localReq("/api/bots", {
        method: "POST",
        body: {
          slug: "acct-bot",
          name: "Acct Bot",
          team: "accounting",
          local_only: true,
          model: "aiva/qwen3.8-flash-next",
        },
      })
    );
    expect(seed.status).toBe(200);

    const bad = await modelsPost(
      localReq("/api/models", {
        method: "POST",
        body: { role_key: "bot:acct-bot", model: "google/gemini-2.5-pro" },
      })
    );
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("local_only_requires_local_model");

    const good = await modelsPost(
      localReq("/api/models", {
        method: "POST",
        body: { role_key: "bot:acct-bot", model: "aiva/qwen3.8-flash-next" },
      })
    );
    expect(good.status).toBe(200);

    // Core role keys are not local-only constrained
    const core = await modelsPost(
      localReq("/api/models", {
        method: "POST",
        body: { role_key: "aiva", model: "google/gemini-2.5-pro" },
      })
    );
    expect(core.status).toBe(200);

    // Saved role configs persist for GET /api/models
    const getRes = await modelsGet(getReq("/api/models"));
    const body = await getRes.json();
    expect(body.saved["bot:acct-bot"]).toBe("aiva/qwen3.8-flash-next");
    expect(body.saved.aiva).toBe("google/gemini-2.5-pro");
  });
});