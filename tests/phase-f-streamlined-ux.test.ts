import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { GET as botsGet, POST as botsPost } from "@/app/api/bots/route";
import { POST as modelsPost } from "@/app/api/models/route";
import { POST as memoryPost } from "@/app/api/memory/route";
import { getDb } from "@/lib/db";
import { PRESET_BOTS, updateBotMarkdownModel } from "@/lib/bots";
import { buildCrossTeamHandoffBrief } from "@/lib/handoff-brief";
import {
  deriveActiveWorkers,
  deriveCoreRigActivity,
  deriveMissionSummary,
  deriveWorkshopState,
  humanizeWorkerActivity,
} from "@/lib/workshop-state";
import type { AgentTask, HudSnapshot } from "@/lib/types";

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

function task(over: Partial<AgentTask>): AgentTask {
  return {
    id: "t1",
    parent_task_id: null,
    title: "job",
    executor: "aiva",
    tool_category: "script",
    command_payload: "",
    status: "running",
    risk_level: "low",
    matched_rules: [],
    pid: null,
    started_at: "2026-12-16T08:00:00.000Z",
    finished_at: null,
    duration_ms: null,
    ...over,
  };
}

function baseSnapshot(): HudSnapshot {
  const now = "2026-12-16T08:00:00.000Z";
  return {
    tasks: [],
    telemetry: [],
    heartbeats: {
      antigravity: {
        agent_name: "antigravity",
        status: "idle",
        current_task_id: null,
        metrics: {},
        last_seen_at: now,
      },
      aiva: {
        agent_name: "aiva",
        status: "idle",
        current_task_id: null,
        metrics: {},
        last_seen_at: now,
      },
      aiva_chief: {
        agent_name: "aiva_chief",
        status: "idle",
        current_task_id: null,
        metrics: {},
        last_seen_at: now,
      },
      aiva_qa: {
        agent_name: "aiva_qa",
        status: "idle",
        current_task_id: null,
        metrics: {},
        last_seen_at: now,
      },
      aiva_critic: {
        agent_name: "aiva_critic",
        status: "idle",
        current_task_id: null,
        metrics: {},
        last_seen_at: now,
      },
    },
    maxTelemetryId: 0,
    serverTime: now,
  };
}

beforeEach(() => {
  baseDir = mkdtempSync(
    join(tmpdir(), `agent-hud-phase-f-${Date.now()}-${Math.random().toString(36).slice(2)}`)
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
  getDb(dbFile);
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

// ─────────────────────────────────────────────────────────────────────────────
// Task 1 — Bot CRUD round-trip, exclusive skills, 2-way model sync, zero-memory
// ─────────────────────────────────────────────────────────────────────────────

describe("Phase F — Bot Edit round-trip (extra frontmatter + persona)", () => {
  function seedExecSec(): void {
    mkdirSync(join(botsRoot, "exec-sec"), { recursive: true });
    writeFileSync(
      join(botsRoot, "exec-sec", "bot.md"),
      [
        "---",
        "name: Executive Secretary",
        "description: Original description",
        "icon: briefcase",
        "engine_role: Builder",
        "local_only: true",
        "model: aiva/qwen3.8-flash-next",
        "---",
        "",
        "## Role",
        "ร่างอีเมลและจัดตารางประชุม",
        "",
      ].join("\n"),
      "utf-8"
    );
  }

  it("GET /api/bots?slug= returns the full persona markdown body", async () => {
    seedExecSec();
    const res = await botsGet(getReq("/api/bots?slug=exec-sec"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { bot: { persona: string; slug: string } };
    expect(body.bot.slug).toBe("exec-sec");
    expect(body.bot.persona).toContain("ร่างอีเมลและจัดตารางประชุม");
  });

  it("GET /api/bots?slug= rejects invalid slugs (400) and missing bots (404)", async () => {
    const bad = await botsGet(getReq("/api/bots?slug=../evil"));
    expect(bad.status).toBe(400);
    const missing = await botsGet(getReq("/api/bots?slug=no-such-bot"));
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe("bot not found");
  });

  it("POST /api/bots edit preserves icon/engine_role and syncs agent_role_configs", async () => {
    seedExecSec();
    const res = await botsPost(
      localReq("/api/bots", {
        method: "POST",
        body: {
          slug: "exec-sec",
          name: "Executive Secretary",
          description: "Updated description",
          hat: "headset",
          skills: ["outlook-inbox-triage-reply"],
          persona: "Updated persona body",
          model: "aiva/qwen3.8-flash-next",
          local_only: true,
        },
      })
    );
    expect(res.status).toBe(200);
    const postBody = (await res.json()) as { ok: boolean; mode: string; updated: boolean };
    expect(postBody.ok).toBe(true);
    expect(postBody.mode).toBe("update");
    expect(postBody.updated).toBe(true);

    const md = readFileSync(join(botsRoot, "exec-sec", "bot.md"), "utf-8");
    expect(md).toContain("icon: briefcase");
    expect(md).toContain("engine_role: Builder");
    expect(md).toContain("description: Updated description");
    expect(md).toContain("Updated persona body");
    expect(md).toContain("hat: headset");

    // 2-way sync: agent_role_configs['bot:exec-sec'] mirrors the bot.md model
    const db = getDb();
    const row = db
      .prepare(`SELECT model FROM agent_role_configs WHERE role_key = ?`)
      .get("bot:exec-sec") as { model: string } | undefined;
    expect(row?.model).toBe("aiva/qwen3.8-flash-next");
  });

  it("discovers <slug>/skills/*/SKILL.md as exclusive skills on that bot only", async () => {
    seedExecSec();
    mkdirSync(join(botsRoot, "exec-sec", "skills", "vip-travel-booking"), {
      recursive: true,
    });
    writeFileSync(
      join(botsRoot, "exec-sec", "skills", "vip-travel-booking", "SKILL.md"),
      "# VIP Travel Booking\n",
      "utf-8"
    );
    mkdirSync(join(botsRoot, "other-bot"), { recursive: true });
    writeFileSync(
      join(botsRoot, "other-bot", "bot.md"),
      "---\nname: Other Bot\n---\n",
      "utf-8"
    );

    const res = await botsGet(getReq("/api/bots"));
    const body = (await res.json()) as {
      bots: Array<{ slug: string; skills: string[]; exclusive_skills: string[] }>;
    };
    const sec = body.bots.find((b) => b.slug === "exec-sec");
    const other = body.bots.find((b) => b.slug === "other-bot");
    expect(sec?.exclusive_skills).toContain("vip-travel-booking");
    expect(sec?.skills).toContain("vip-travel-booking");
    expect(other?.skills).not.toContain("vip-travel-booking");
    expect(other?.exclusive_skills).toEqual([]);
  });

  it("updateBotMarkdownModel surgically updates or inserts the model key", () => {
    const withModel = [
      "---",
      "name: X",
      "icon: briefcase",
      "skills:",
      "  - a",
      "model: old/model",
      "---",
      "",
      "Body stays.",
    ].join("\n");
    const updated = updateBotMarkdownModel(withModel, "new/model");
    expect(updated).toContain("model: new/model");
    expect(updated).not.toContain("old/model");
    expect(updated).toContain("icon: briefcase");
    expect(updated).toContain("  - a");
    expect(updated).toContain("Body stays.");

    const noModel = ["---", "name: X", "icon: briefcase", "---", "", "Body."].join("\n");
    const inserted = updateBotMarkdownModel(noModel, "ins/model");
    expect(inserted).toContain("model: ins/model");
    expect(inserted).toContain("icon: briefcase");
    expect(inserted).toContain("Body.");
    // model: is inserted immediately before the closing ---
    expect(/---\r?\n[\s\S]*model: ins\/model\r?\n---/.test(inserted)).toBe(true);
  });

  it("POST /api/models bot:<slug> syncs bot.md on disk and keeps the LOCAL-ONLY guard", async () => {
    seedExecSec();
    const res = await modelsPost(
      localReq("/api/models", {
        method: "POST",
        body: { role_key: "bot:exec-sec", model: "aiva/qwen3.8-flash-next" },
      })
    );
    expect(res.status).toBe(200);
    const md = readFileSync(join(botsRoot, "exec-sec", "bot.md"), "utf-8");
    expect(md).toContain("model: aiva/qwen3.8-flash-next");

    const bad = await modelsPost(
      localReq("/api/models", {
        method: "POST",
        body: { role_key: "bot:exec-sec", model: "google/gemini-2.5-pro" },
      })
    );
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("local_only_requires_local_model");
  });

  it("rejects memory writes for zero_memory bots and presets auditors as zero-memory", async () => {
    const res = await botsPost(
      localReq("/api/bots", {
        method: "POST",
        body: {
          slug: "fresh-auditor",
          name: "Fresh Auditor",
          memory_policy: "zero_memory",
          local_only: true,
        },
      })
    );
    expect(res.status).toBe(200);

    const mem = await memoryPost(
      localReq("/api/memory", {
        method: "POST",
        body: { scope: "bot", slug: "fresh-auditor", content: "- lesson" },
      })
    );
    expect(mem.status).toBe(400);
    expect((await mem.json()).error).toMatch(/Zero-memory bot/);

    for (const slug of ["security-auditor", "e2e-qa-tester"]) {
      const preset = PRESET_BOTS.find((p) => p.slug === slug);
      expect(preset?.memoryPolicy).toBe("zero_memory");
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Task 2 — deriveActiveWorkers, humanizeWorkerActivity & universal handoff
// ─────────────────────────────────────────────────────────────────────────────

describe("Phase F — deriveActiveWorkers (Active Workers Bar)", () => {
  it("returns [] when everything is idle even with stale stdout telemetry", () => {
    const snap = baseSnapshot();
    snap.tasks.push(
      task({
        id: "done-1",
        status: "completed",
        finished_at: snap.serverTime,
        title: "งานที่เสร็จแล้ว",
      })
    );
    snap.telemetry.push({
      id: 1,
      task_id: "done-1",
      source_agent: "aiva",
      target_agent: "aiva",
      event_type: "log_stream",
      speech_summary: "ORIGIN_MAIN_COMMITS: 1 PUBLIC_LEAK_MATCHES: 0",
      raw_payload: {},
      created_at: snap.serverTime,
    });
    expect(deriveActiveWorkers(snap)).toEqual([]);
  });

  it("humanizes antigravity activity from mission_focus, never raw stdout", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.status = "working";
    snap.heartbeats.antigravity.metrics.mission_focus = "โฟกัส: ปรับปรุง Active Workers Bar";
    snap.heartbeats.antigravity.metrics.active_tool = "plan";
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "antigravity",
      target_agent: "antigravity",
      event_type: "solo_work",
      speech_summary: "ORIGIN_MAIN_COMMITS: 1 PUBLIC_LEAK_MATCHES: 0",
      raw_payload: {},
      created_at: snap.serverTime,
    });
    const workers = deriveActiveWorkers(snap);
    expect(workers).toHaveLength(1);
    expect(workers[0].id).toBe("role:antigravity");
    expect(workers[0].activityText).toContain("ปรับปรุง Active Workers Bar");
    expect(workers[0].activityText).not.toContain("ORIGIN_MAIN_COMMITS");
  });

  it("falls back to the Thai tool description when no mission focus exists", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.status = "working";
    snap.heartbeats.antigravity.metrics.active_tool = "plan";
    const workers = deriveActiveWorkers(snap);
    expect(workers).toHaveLength(1);
    expect(workers[0].activityText).toBe("กำลังวางแผนและวิเคราะห์โครงสร้าง");
  });

  it("de-duplicates a custom bot task against the generic role card", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva.status = "working";
    snap.tasks.push(
      task({
        id: "bot-1",
        bot_id: "marketing-strategist",
        executor: "aiva",
        status: "running",
        title: "ทำสไลด์แคมเปญเปิดตัวสินค้า",
      })
    );
    let workers = deriveActiveWorkers(snap);
    expect(workers).toHaveLength(1);
    expect(workers[0].id).toBe("bot:marketing-strategist");
    expect(workers[0].kind).toBe("bot");
    expect(workers[0].teamBadge).toBe("🩷 Marketing");
    expect(workers[0].activityText).toContain("ทำสไลด์แคมเปญ");

    // A second concurrent non-bot aiva task re-enables the generic role card
    snap.tasks.push(
      task({ id: "core-1", executor: "aiva", status: "running", title: "แก้บั๊ก API" })
    );
    workers = deriveActiveWorkers(snap);
    expect(workers).toHaveLength(2);
    expect(workers.map((w) => w.id).sort()).toEqual([
      "bot:marketing-strategist",
      "role:aiva",
    ]);
  });

  it("enforces 🔒 Metadata-Only redaction on private tasks", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva.status = "working";
    snap.tasks.push(
      task({
        id: "priv-1",
        bot_id: "executive-secretary",
        executor: "aiva",
        status: "running",
        title: "[office-ops] จัดตารางประชุมลับ",
      })
    );
    const workers = deriveActiveWorkers(snap);
    expect(workers).toHaveLength(1);
    expect(workers[0].isPrivate).toBe(true);
    expect(workers[0].activityText).toContain("🔒 Metadata-Only");
    expect(workers[0].activityText).not.toContain("จัดตารางประชุมลับ");
  });
});

describe("Phase F — humanizeWorkerActivity", () => {
  it("rejects raw stdout dumps, bookkeeping noise and decorative separators", () => {
    expect(humanizeWorkerActivity("ORIGIN_MAIN_COMMITS: 1 PUBLIC_LEAK_MATCHES: 0")).toBeNull();
    expect(humanizeWorkerActivity("Task exited with code 0")).toBeNull();
    expect(humanizeWorkerActivity("update_steps")).toBeNull();
    expect(humanizeWorkerActivity("==================")).toBeNull();
    expect(humanizeWorkerActivity(null)).toBeNull();
    expect(humanizeWorkerActivity("   ")).toBeNull();
  });

  it("strips leading @bot / [BOT-...] prefixes and collapses whitespace", () => {
    expect(humanizeWorkerActivity("@builder กำลังแก้บั๊ก API")).toBe("กำลังแก้บั๊ก API");
    expect(humanizeWorkerActivity("[BOT-abc123] ตรวจรับงาน")).toBe("ตรวจรับงาน");
    expect(humanizeWorkerActivity("  หลาย   ช่องว่าง  ")).toBe("หลาย ช่องว่าง");
  });
});

describe("Phase F — Universal cross-team handoff (any department chain)", () => {
  it("produces a Draft-Only brief for office/secretary targets", () => {
    const brief = buildCrossTeamHandoffBrief({
      sourceLabel: "Builder",
      targetBotSlug: "executive-secretary",
      projectName: "agent-hud",
      featureTitle: "Active Workers Bar",
      technicalSummary: "เพิ่มแถบสถานะพนักงานที่ทำงานอยู่",
    });
    expect(brief).toContain("Draft-Only");
    expect(brief).toContain("ห้ามกด Send เองเด็ดขาด");
  });

  it("preserves the Marketing wording byte-for-byte", () => {
    const brief = buildCrossTeamHandoffBrief({
      sourceLabel: "Builder",
      targetBotSlug: "marketing-strategist",
      projectName: "agent-hud",
      featureTitle: "Multi-Team Bot Metadata",
      technicalSummary: "Added team/color/hat metadata to bots API.",
      filesChanged: 4,
    });
    expect(brief).toContain(
      "ช่วยแปลงเป็นจุดขายคุณค่าธุรกิจ 3 มุมมอง + ร่างข้อความเปิดตัวสั้นกระชับให้เลือก"
    );
  });

  it("animates the 3D parcel from marketing to office on a secretary handoff task", () => {
    const snap = baseSnapshot();
    snap.tasks.push(
      task({
        id: "x2",
        bot_id: "executive-secretary",
        status: "running",
        title: "[ใบส่งมอบงานข้ามทีมจาก Marketing Strategist] ร่างอีเมลแจ้งลูกค้า",
      })
    );
    const state = deriveWorkshopState(snap);
    expect(state.crossTeamDelivery).toMatchObject({
      active: true,
      fromTeam: "marketing",
      toTeam: "office",
      targetSlug: "executive-secretary",
    });
  });

  it("keeps Antigravity Chibi avatar idle on standby when AIVA Chief works solo or with Builder/Critic in OpenCode Desktop", () => {
    // 1) AIVA Chief solo in OpenCode Desktop -> ONLY Chief walks to the table, Antigravity stays idle
    const soloChiefSnap = baseSnapshot();
    soloChiefSnap.heartbeats.aiva_chief.status = "working";
    soloChiefSnap.heartbeats.aiva_chief.metrics = {
      project_name: "agent-hud",
      activity_label: "Inspecting Code",
    };
    const soloChiefState = deriveWorkshopState(soloChiefSnap);
    const soloRigs = deriveCoreRigActivity(soloChiefState);
    expect(soloChiefState.chiefAvatarRole).toBe("aiva_chief");
    expect(soloRigs.chiefWorking).toBe(true);
    expect(soloRigs.agWorking).toBe(false);
    expect(soloRigs.agBrain).toBe(false);

    // 2) AIVA Chief + AIVA Builder working together -> Antigravity & Critic stay idle
    const chiefPlusBuilderSnap = baseSnapshot();
    chiefPlusBuilderSnap.heartbeats.aiva_chief.status = "working";
    chiefPlusBuilderSnap.heartbeats.aiva.status = "working";
    const chiefPlusBuilderState = deriveWorkshopState(chiefPlusBuilderSnap);
    const coopRigs = deriveCoreRigActivity(chiefPlusBuilderState);
    expect(chiefPlusBuilderState.mode).toBe("both_working");
    expect(coopRigs.chiefWorking).toBe(true);
    expect(coopRigs.builderWorking).toBe(true);
    expect(coopRigs.agWorking).toBe(false);
    expect(coopRigs.criticCoop).toBe(false);

    // 3) AIVA Chief + AIVA Critic brainstorming -> Chief huddles with Critic, Antigravity stays idle
    const chiefBrainSnap = baseSnapshot();
    chiefBrainSnap.heartbeats.aiva_chief.status = "working";
    chiefBrainSnap.heartbeats.aiva_critic.status = "working";
    const chiefBrainState = deriveWorkshopState(chiefBrainSnap);
    const brainRigs = deriveCoreRigActivity(chiefBrainState);
    expect(chiefBrainState.mode).toBe("brainstorming");
    expect(brainRigs.chiefBrain).toBe(true);
    expect(brainRigs.chiefWorking).toBe(true);
    expect(brainRigs.criticWorking).toBe(true);
    expect(brainRigs.agWorking).toBe(false);
    expect(brainRigs.agBrain).toBe(false);

    // 4) True Dual-PM (Antigravity + AIVA Chief working concurrently) -> BOTH walk to their own desk sides
    const dualSnap = baseSnapshot();
    dualSnap.heartbeats.antigravity.status = "working";
    dualSnap.heartbeats.aiva_chief.status = "working";
    const dualState = deriveWorkshopState(dualSnap);
    const dualRigs = deriveCoreRigActivity(dualState);
    expect(dualState.dualPmActive).toBe(true);
    expect(dualRigs.agWorking).toBe(true);
    expect(dualRigs.chiefWorking).toBe(true);
    expect(dualRigs.chiefDual).toBe(true);
  });

  it("keeps AIVA Builder idle on standby and flies handoff directly from command when dispatching a Marketing bot", () => {
    const snap = baseSnapshot();
    // Simulate legacy/direct-api heartbeat marking aiva as working while ONLY a marketing bot runs
    snap.heartbeats.aiva.status = "working";
    snap.tasks.push(
      task({
        id: "mkt-1",
        bot_id: "marketing-strategist",
        executor: "aiva",
        status: "running",
        title: "Dispatch task to Marketing Strategist bot",
      })
    );
    snap.telemetry.push({
      id: 10,
      task_id: "mkt-1",
      source_agent: "antigravity",
      target_agent: "aiva",
      event_type: "handoff",
      speech_summary: "Dispatch task to Marketing Strategist bot",
      raw_payload: { bot_id: "marketing-strategist" },
      created_at: snap.serverTime,
    });

    const state = deriveWorkshopState(snap);
    const rigs = deriveCoreRigActivity(state);
    expect(state.aivaActive).toBe(false);
    expect(state.handoffActive).toBe(false);
    expect(rigs.builderWorking).toBe(false);
    expect(state.rosterBots.find((b) => b.slug === "marketing-strategist")?.status).toBe(
      "working"
    );
    expect(state.crossTeamDelivery).toMatchObject({
      active: true,
      fromTeam: "command",
      toTeam: "marketing",
      targetSlug: "marketing-strategist",
    });

    const mission = deriveMissionSummary(snap, state);
    expect(mission.overallStatus).toBe("in_progress");
    expect(mission.activeActors.some((a) => a.agent === "aiva")).toBe(false);

    // Adding a real core Builder task (no bot_id) concurrently DOES wake up Builder
    snap.tasks.push(
      task({
        id: "core-builder-1",
        executor: "aiva",
        status: "running",
        title: "Build backend API",
      })
    );
    const bothState = deriveWorkshopState(snap);
    expect(bothState.aivaActive).toBe(true);
    expect(deriveCoreRigActivity(bothState).builderWorking).toBe(true);
  });
});