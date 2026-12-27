import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { applyTaskAction, getDb, getHudSnapshot } from "../src/lib/db";
import { getEphemeralDirectReply } from "../src/lib/direct-api-runner";
import {
  clearDispatchDedupCache,
  executeDispatch,
} from "../src/lib/dispatch-runner";
import {
  cleanCliStdout,
  setMissionTurnExecutorForTest,
  waitForMission,
  type MissionTurnInput,
} from "../src/lib/mission-runner";
import {
  compileMissionMarkdownReport,
  deriveUnifiedMissionItems,
  parseConsultDirective,
  parseNextStepDirectives,
  stripMissionDirectives,
} from "../src/lib/mission-view";
import { POST as postBot } from "../src/app/api/bots/route";

describe("Round 11 — Autonomous Lead-Consult Missions, Anti-Double-Submit & Mission Board Roll-Up", () => {
  let tmpRoot: string;
  let fleetDir: string;
  let prevEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-missions-"));
    // Workspace directory must reside outside %TEMP% because isSafeWorkingDirectory blocks %TEMP%
    fleetDir = path.join(
      process.cwd(),
      "data",
      `.test-ws-fleet-pm-${process.pid}-${Date.now()}`
    );
    const keys = [
      "AGENT_HUD_DB",
      "AGENT_HUD_BOTS_ROOT",
      "AI_KNOWLEDGE_VAULT",
      "AGENT_HUD_MEMORY_ROOT",
      "AGENT_HUD_PROVIDERS_FILE",
      "AGENT_HUD_PROJECTS_FILE",
      "AGENT_HUD_ROLE_CONFIGS_FILE",
    ];
    prevEnv = {};
    for (const k of keys) prevEnv[k] = process.env[k];

    const botsRoot = path.join(tmpRoot, "bots");
    const vaultRoot = path.join(tmpRoot, "vault");
    const memRoot = path.join(tmpRoot, "memory");
    fs.mkdirSync(botsRoot, { recursive: true });
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(memRoot, { recursive: true });
    fs.mkdirSync(fleetDir, { recursive: true });

    process.env.AGENT_HUD_DB = path.join(tmpRoot, "missions.db");
    process.env.AGENT_HUD_BOTS_ROOT = botsRoot;
    process.env.AI_KNOWLEDGE_VAULT = vaultRoot;
    process.env.AGENT_HUD_MEMORY_ROOT = memRoot;
    process.env.AGENT_HUD_PROVIDERS_FILE = path.join(tmpRoot, "providers.json");
    process.env.AGENT_HUD_PROJECTS_FILE = path.join(tmpRoot, "projects.json");
    process.env.AGENT_HUD_ROLE_CONFIGS_FILE = path.join(tmpRoot, "roles.json");
    clearDispatchDedupCache();
  });

  afterEach(() => {
    setMissionTurnExecutorForTest(null);
    clearDispatchDedupCache();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      fs.rmSync(fleetDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup race
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL lock race
    }
  });

  it("parses [[CONSULT:...]] and [[NEXT_STEP:...]] directives and compiles a clean .md report", () => {
    const consult = parseConsultDirective(
      "ต้องเช็กสเปกก่อนครับ\n[[CONSULT: @qa | ขอฟีเจอร์จริงของระบบ Fleet Management ในโปรเจกต์นี้]]"
    );
    expect(consult).toEqual({
      target: "qa",
      question: "ขอฟีเจอร์จริงของระบบ Fleet Management ในโปรเจกต์นี้",
    });

    const rawFinal = [
      "## กลยุทธ์เจาะตลาด Fleet ไทย",
      "- เน้นคุมต้นทุนซ่อมบำรุงและแจ้งเตือนภาษี/พรบ. ล่วงหน้า",
      "[[NEXT_STEP: @creative-visual-producer | สร้างโครงสไลด์ Sales Deck 8 หน้า]]",
      "[[NEXT_STEP: @content-copywriter | เขียนคำขายหน้าเว็บและ LINE OA]]",
    ].join("\n");

    const nextSteps = parseNextStepDirectives(rawFinal);
    expect(nextSteps).toEqual([
      {
        target: "creative-visual-producer",
        reason: "สร้างโครงสไลด์ Sales Deck 8 หน้า",
      },
      {
        target: "content-copywriter",
        reason: "เขียนคำขายหน้าเว็บและ LINE OA",
      },
    ]);

    const stripped = stripMissionDirectives(rawFinal);
    expect(stripped).not.toContain("[[NEXT_STEP");
    expect(stripped).toContain("กลยุทธ์เจาะตลาด Fleet ไทย");

    const md = compileMissionMarkdownReport({
      title: "วางกลยุทธ์การขาย Fleet Management",
      userPrompt: "หาตลาดและวางกลยุทธ์ขายให้หน่อย",
      leadDisplay: "@marketing-strategist",
      leadModel: "opencode/deepseek-v4.1-flash-free",
      projectName: "fleet-pm",
      workingDir: "D:\\Pro-manage\\fleet-pm",
      startedAt: "2026-12-21T08:00:00Z",
      finishedAt: "2026-12-21T08:00:45Z",
      durationMs: 45_000,
      finalBody: rawFinal,
      steps: [
        {
          step: 1,
          kind: "lead_plan",
          actor: "@marketing-strategist",
          model: "opencode/deepseek-v4.1-flash-free",
          status: "done",
          summary: "สอบถามสเปกสินค้าจริงจาก @qa",
          question: "ขอฟีเจอร์จริงใน fleet-pm",
        },
        {
          step: 2,
          kind: "consult",
          actor: "@qa (Read-Only)",
          model: "aiva/qwen3.8-flash-next",
          status: "done",
          summary: "ค้น README.md และโค้ดจริงส่งกลับ",
          question: "ขอฟีเจอร์จริงใน fleet-pm",
          answer: "Baseline V1.56.1 มี Atomic Driver Swap + แจ้งเตือน PM/พรบ.",
        },
      ],
      nextHandoffs: nextSteps,
      isPrivate: false,
    });

    expect(md).toContain("# วางกลยุทธ์การขาย Fleet Management");
    expect(md).toContain("@marketing-strategist");
    expect(md).toContain("Baseline V1.56.1 มี Atomic Driver Swap");
    expect(md).toContain("- **@creative-visual-producer:** สร้างโครงสไลด์ Sales Deck 8 หน้า");
    expect(md).not.toContain("[[NEXT_STEP");

    // Private missions strictly produce zero Markdown persistence
    expect(
      compileMissionMarkdownReport({
        title: "Secret",
        userPrompt: "Secret",
        leadDisplay: "@executive-secretary",
        leadModel: "aiva/qwen3.8-flash-next",
        startedAt: "2026-12-21T08:00:00Z",
        finalBody: "Confidential body",
        steps: [],
        nextHandoffs: [],
        isPrivate: true,
      })
    ).toBe("");
  });

  it("debounces accidental double/triple Send clicks within 4 seconds with 409 duplicate_dispatch_debounced", async () => {
    await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "marketing-strategist",
          name: "Marketing Strategist",
          team: "marketing",
          local_only: false,
          model: "opencode/deepseek-v4.1-flash-free",
        }),
      })
    );

    const first = executeDispatch({
      target: "marketing-strategist",
      prompt: "หาตลาด Fleet ในไทย",
      working_dir: fleetDir,
      dry_run: true,
      enforce_dedup: true,
    });
    expect(first.status).toBe(200);

    const duplicate = executeDispatch({
      target: "marketing-strategist",
      prompt: "หาตลาด Fleet ในไทย",
      working_dir: fleetDir,
      dry_run: true,
      enforce_dedup: true,
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.payload.error).toBe("duplicate_dispatch_debounced");
    expect(duplicate.payload.existing_task_id).toBe(first.payload.task_id);

    // Different prompt or different target goes through immediately
    const different = executeDispatch({
      target: "marketing-strategist",
      prompt: "โจทย์ใหม่คนละเรื่อง",
      working_dir: fleetDir,
      dry_run: true,
      enforce_dedup: true,
    });
    expect(different.status).toBe(200);
  });

  it("executes a full multi-hop @marketing-strategist <-> @qa Read-Only consultation loop and compiles .md report", async () => {
    for (const bot of [
      {
        slug: "marketing-strategist",
        name: "Marketing Strategist",
        team: "marketing",
        local_only: false,
        model: "opencode/deepseek-v4.1-flash-free",
      },
      {
        slug: "creative-visual-producer",
        name: "Creative Visual Producer",
        team: "marketing",
        local_only: false,
        model: "opencode/deepseek-v4.1-flash-free",
      },
    ]) {
      const r = await postBot(
        new NextRequest("http://localhost:3000/api/bots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bot),
        })
      );
      expect(r.status).toBe(200);
    }

    const turnCalls: Array<{ slug: string; model: string; promptSnippet: string }> = [];
    setMissionTurnExecutorForTest(async (turn: MissionTurnInput) => {
      turnCalls.push({
        slug: turn.targetSlug,
        model: turn.model,
        promptSnippet: turn.prompt.slice(0, 120),
      });

      if (turn.targetSlug === "marketing-strategist" && turnCalls.length === 1) {
        return {
          ok: true,
          exitCode: 0,
          replyText:
            "[[CONSULT: @qa | ขอฟีเจอร์หลักที่สร้างเสร็จแล้วจริงในโปรเจกต์ fleet-pm และจุดที่ต่างจาก GPS ทั่วไป]]",
        };
      }
      if (turn.targetSlug === "qa") {
        expect(turn.prompt).toContain("Read-Only");
        return {
          ok: true,
          exitCode: 0,
          replyText:
            "ยืนยันจาก README.md: ระบบ Fleet V1.56.1 มี 1) Atomic Driver Swap 2) แจ้งเตือน PM ซ่อมบำรุงและภาษี/พรบ. 3) สรุปต้นทุนรายคัน",
        };
      }
      // Synthesis turn on @marketing-strategist after receiving @qa's facts
      expect(turn.prompt).toContain("Atomic Driver Swap");
      return {
        ok: true,
        exitCode: 0,
        replyText: [
          "## กลยุทธ์การขายระบบ Fleet Management (V1.56.1)",
          "- เจาะกลุ่มธุรกิจรถขนส่ง 10-80 คัน โดยชูจุดขายคุมต้นทุนซ่อมบำรุงและกันภาษีขาด แทนการแข่งราคากล่อง GPS 250 บาท",
          "[[NEXT_STEP: @creative-visual-producer | สร้างสไลด์ Sales Deck 8 หน้านำเสนอผู้บริหาร]]",
        ].join("\n"),
      };
    });

    const dispatched = executeDispatch({
      target: "marketing-strategist",
      prompt: "หาตลาดและวางกลยุทธ์ในการขายให้หน่อยของโปรเจกต์ Fleet Management",
      working_dir: fleetDir,
      auto_consult: true,
    });
    expect(dispatched.status).toBe(202);
    const missionId = String(dispatched.payload.mission_id);
    await waitForMission(missionId);

    expect(turnCalls.map((c) => c.slug)).toEqual([
      "marketing-strategist",
      "qa",
      "marketing-strategist",
    ]);
    expect(turnCalls[0].model).toBe("opencode/deepseek-v4.1-flash-free");

    const db = getDb();
    const snap = getHudSnapshot(db);
    const mission = snap.missions?.find((m) => m.id === missionId);
    expect(mission).toBeTruthy();
    expect(mission?.status).toBe("completed");
    expect(mission?.steps.length).toBe(3);
    expect(mission?.steps[1].kind).toBe("consult");
    expect(mission?.steps[1].answer).toContain("Atomic Driver Swap");
    expect(mission?.next_handoffs).toEqual([
      {
        target: "creative-visual-producer",
        reason: "สร้างสไลด์ Sales Deck 8 หน้านำเสนอผู้บริหาร",
      },
    ]);
    expect(mission?.report_md).toContain("กลยุทธ์การขายระบบ Fleet Management");
    expect(mission?.report_md).toContain("Atomic Driver Swap");
    expect(mission?.report_md).toContain("@creative-visual-producer");
  });

  it("caps infinite [[CONSULT:...]] loops at 3 hops and rolls up noisy Antigravity/OpenCode tasks into 1 session card each", async () => {
    await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "looping-lead",
          name: "Looping Lead",
          team: "marketing",
          local_only: false,
          model: "aiva/qwen3.8-flash-next",
        }),
      })
    );

    let qaCount = 0;
    setMissionTurnExecutorForTest(async (turn: MissionTurnInput) => {
      if (turn.targetSlug === "qa") {
        qaCount += 1;
        return { ok: true, exitCode: 0, replyText: `ข้อมูลรอบที่ ${qaCount}` };
      }
      // Always asks a new question to try forcing an infinite loop
      return {
        ok: true,
        exitCode: 0,
        replyText: `[[CONSULT: @qa | คำถามไม่รู้จบรอบที่ ${qaCount + 1}]]\nสรุปผลสุดท้ายเมื่อครบโควตา`,
      };
    });

    const res = executeDispatch({
      target: "looping-lead",
      prompt: "ทดสอบเพดานป้องกันการวนลูป",
      working_dir: fleetDir,
      auto_consult: true,
    });
    const missionId = String(res.payload.mission_id);
    await waitForMission(missionId);
    expect(qaCount).toBe(3);

    // Also verify noisy Antigravity & OpenCode tasks roll up cleanly in deriveUnifiedMissionItems
    const db = getDb();
    for (let i = 1; i <= 12; i++) {
      db.prepare(
        `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
         VALUES (?, ?, 'antigravity', 'file', '', 'completed', 'low')`
      ).run(`ag-step-${i}`, `read_file -> file-${i}.ts`);
    }
    for (let i = 1; i <= 6; i++) {
      db.prepare(
        `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level)
         VALUES (?, ?, 'aiva_chief', 'file', '', 'running', 'low')`
      ).run(`oc-step-${i}`, `[rut956] Editing Files ${i}`);
    }

    const snap = getHudSnapshot(db);
    const unified = deriveUnifiedMissionItems({
      missions: snap.missions,
      tasks: snap.tasks,
      telemetry: snap.telemetry,
      heartbeats: snap.heartbeats,
      roleConfigs: snap.roleConfigs,
    });

    const agCards = unified.filter((m) => m.sourceChannel === "antigravity");
    const ocCards = unified.filter((m) => m.sourceChannel === "opencode");
    const uiCards = unified.filter((m) => m.sourceChannel === "orbit_ui");
    expect(agCards.length).toBe(1);
    expect(agCards[0].subTaskCount).toBe(12);
    expect(ocCards.length).toBe(1);
    expect(ocCards[0].subTaskCount).toBe(6);
    expect(uiCards.length).toBe(1);
  });

  it("flips running mission steps to failed (no stuck spinner) and preserves full user_prompt when killed", async () => {
    await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "sales-lead",
          name: "Sales Lead",
          team: "marketing",
          local_only: false,
          model: "opencode/deepseek-v4.1-flash-free",
        }),
      })
    );

    let resolveHangingTurn: (() => void) | null = null;
    setMissionTurnExecutorForTest(
      () =>
        new Promise((resolve) => {
          resolveHangingTurn = () =>
            resolve({ ok: false, exitCode: 1, replyText: "" });
        })
    );

    const longPrompt =
      '[Department Architect] ประเมินการเปิดแผนกใหม่: "Sales"\n1) เป้าหมายธุรกิจ: คิดราคา ต้นทุน ค่าเสื่อม และแพ็กเกจขาย';
    const d = executeDispatch({
      target: "sales-lead",
      prompt: longPrompt,
      working_dir: fleetDir,
      auto_consult: true,
    });
    expect(d.status).toBe(202);
    const rootTaskId = String(d.payload.task_id);
    const missionId = String(d.payload.mission_id);

    const db = getDb();
    applyTaskAction(db, rootTaskId, "kill");
    (resolveHangingTurn as (() => void) | null)?.();
    await waitForMission(missionId);

    const snap = getHudSnapshot(db);
    const killedMission = snap.missions?.find((m) => m.id === missionId);
    expect(killedMission?.status).toBe("killed");
    expect(killedMission?.user_prompt).toBe(longPrompt);
    expect(killedMission?.steps.every((s) => s.status !== "running")).toBe(true);
  });

  it("stores local_only OpenCode mission replies in ephemeral RAM (zero SQLite leak) and suppresses shadow oc-* cards", async () => {
    await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "cost-pricing-analyst",
          name: "Cost & Pricing Analyst",
          team: "commercial-pricing",
          local_only: true,
          model: "aiva/qwen3.8-flash-next",
        }),
      })
    );

    const secretPricingSheet = [
      "## [INTERNAL ONLY] ตารางต้นทุน Landed Cost & กำไรภายใน",
      "| รายการ | ต้นทุน (บาท) |",
      "| --- | --- |",
      "| FOB + อากรขาเข้า + RMA 4% | 3,420 |",
      "",
      "## [CUSTOMER-FACING DRAFT] ตารางราคาขายแพ็กเกจ HaaS",
      "- แพ็กเกจ Pro 24 เดือน: 890 บาท/คัน/เดือน",
    ].join("\n");

    setMissionTurnExecutorForTest(async () => ({
      ok: true,
      exitCode: 0,
      replyText: secretPricingSheet,
    }));

    const d = executeDispatch({
      target: "cost-pricing-analyst",
      prompt: "คำนวณ FOB 2600 บาท และออกแบบแพ็กเกจ HaaS 24 เดือน",
      working_dir: fleetDir,
      auto_consult: true,
    });
    expect(d.status).toBe(202);
    expect(d.payload.is_private).toBe(true);
    const rootTaskId = String(d.payload.task_id);
    const missionId = String(d.payload.mission_id);
    await waitForMission(missionId);

    // 1. Ephemeral RAM buffer holds the full pricing sheet for Desktop viewing/download
    const eph = getEphemeralDirectReply(rootTaskId);
    expect(eph).toBeTruthy();
    expect(eph?.text).toContain("[INTERNAL ONLY]");
    expect(eph?.text).toContain("3,420");
    expect(eph?.text).toContain("[CUSTOMER-FACING DRAFT]");

    // 2. Zero confidential bytes persisted to SQLite
    const db = getDb();
    const snap = getHudSnapshot(db);
    const m = snap.missions?.find((row) => row.id === missionId);
    expect(m?.is_private).toBe(true);
    expect(m?.report_md).toBe("");
    expect(m?.user_prompt).toBe("");
    const serializedDb = JSON.stringify(snap);
    expect(serializedDb).not.toContain("3,420");
    expect(serializedDb).not.toContain("FOB 2600");

    // 3. Simulate shadow `oc-*` row inserted by opencode_poller during the same mission
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, bot_id, started_at)
       VALUES ('oc-shadow-cost', '[agent-hud] Editing Files', 'aiva', 'file', '', 'completed', 'low', 'cost-pricing-analyst', ?)`
    ).run(m!.started_at);

    const snap2 = getHudSnapshot(db);
    const unified = deriveUnifiedMissionItems({
      missions: snap2.missions,
      tasks: snap2.tasks,
      telemetry: snap2.telemetry,
      heartbeats: snap2.heartbeats,
      roleConfigs: snap2.roleConfigs,
    });

    const uiItem = unified.find((x) => x.id === missionId);
    expect(uiItem?.ephemeralAvailable).toBe(true);
    // Shadow `oc-shadow-cost` card is suppressed rather than duplicating under OpenCode
    expect(unified.some((x) => x.sourceChannel === "opencode")).toBe(false);
  });

  it("strips Cloud bots from NEXT_STEP and consultants when running a local_only / private mission", async () => {
    for (const bot of [
      {
        slug: "executive-secretary",
        name: "Executive Secretary",
        team: "office",
        local_only: true,
        model: "aiva/qwen3.8-flash-next",
      },
      {
        slug: "marketing-strategist",
        name: "Marketing Strategist",
        team: "marketing",
        local_only: false,
        model: "opencode/deepseek-v4.1-flash-free",
      },
      {
        slug: "cloud-auditor",
        name: "Cloud Auditor",
        team: "marketing",
        local_only: false,
        memory_policy: "zero_memory",
        model: "opencode/deepseek-v4.1-flash-free",
      },
    ]) {
      const r = await postBot(
        new NextRequest("http://localhost:3000/api/bots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bot),
        })
      );
      expect(r.status).toBe(200);
    }

    let capturedLeadPrompt = "";
    setMissionTurnExecutorForTest(async (turn: MissionTurnInput) => {
      capturedLeadPrompt = turn.prompt;
      return { ok: true, exitCode: 0, replyText: "ตรวจ Inbox เรียบร้อย" };
    });

    const dispatched = executeDispatch({
      target: "executive-secretary",
      prompt: "เช็คเมลวันนี้",
      working_dir: fleetDir,
      auto_consult: true,
    });
    expect(dispatched.status).toBe(202);
    await waitForMission(String(dispatched.payload.mission_id));

    expect(capturedLeadPrompt).toContain("เช็คเมลวันนี้");
    expect(capturedLeadPrompt).not.toContain("@marketing-strategist");
    expect(capturedLeadPrompt).not.toContain("@cloud-auditor");
    expect(capturedLeadPrompt).not.toContain("NEXT_STEP");
  });

  it("cleanCliStdout strips intermediate OpenCode tool calls, raw JSON dumps, and CLI noise while preserving final Markdown and fenced JSON", () => {
    const noisyStdout = [
      "====================",
      "Delegating Task to AIVA ...",
      "> build · aiva/qwen3.8-flash-next",
      "$ node check-inbox.mjs",
      "{",
      '  "status": "OK",',
      '  "messages": [{"sender": "Outlook", "body": "raw dump 1"}]',
      "}",
      "Today there are 3 new items, I'll read them first:",
      "$ node read-detail.mjs",
      "{",
      '  "status": "OK",',
      '  "key": "AAQk123",',
      '  "messages": [{"index": 0, "body": "huge raw body"}]',
      "}",
      "Columns auto-sized.",
      "I've read everything through — here's the summary:",
      "",
      "### Inbox Summary",
      "- Item 1: Approved",
      "",
      "```json",
      '{"kept": true}',
      "```",
    ].join("\n");

    const cleaned = cleanCliStdout(noisyStdout);
    expect(cleaned).not.toContain("raw dump 1");
    expect(cleaned).not.toContain("AAQk123");
    expect(cleaned).not.toContain("Columns auto-sized.");
    expect(cleaned).not.toContain("Today there are 3 new items");
    expect(cleaned).toContain("I've read everything through — here's the summary:");
    expect(cleaned).toContain("### Inbox Summary\n- Item 1: Approved");
    expect(cleaned).toContain('```json\n{"kept": true}\n```');
  });

  it("auto-reconciles orphan running agent_missions in getHudSnapshot when root_task_id is already terminal", () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, started_at, finished_at, duration_ms)
       VALUES ('reaped-root-1', 'Rut956 Wiki Map', 'aiva', 'powershell', '', 'failed', 'low', '2026-12-27T13:19:42Z', '2026-12-27T13:23:09Z', 207000)`
    ).run();
    db.prepare(
      `INSERT INTO agent_missions (id, root_task_id, source_channel, title, user_prompt, lead_target, lead_executor, lead_model, status, step_label, steps_json, started_at)
       VALUES ('orphan-mission-1', 'reaped-root-1', 'orbit_ui', 'Rut956 Wiki Map', 'scan rut956', 'builder', 'aiva', 'aiva/qwen3.8-flash-next', 'running', '@builder กำลังดำเนินการ...', ?, '2026-12-27T13:19:42Z')`
    ).run(
      JSON.stringify([
        {
          step: 1,
          kind: "synthesize",
          actor: "@builder",
          status: "running",
          summary: "@builder กำลังดำเนินการ...",
        },
      ])
    );

    const snap = getHudSnapshot(db);
    const healed = snap.missions?.find((m) => m.id === "orphan-mission-1");
    expect(healed?.status).toBe("failed");
    expect(healed?.finished_at).toBe("2026-12-27T13:23:09Z");
    expect(healed?.steps.every((s) => s.status !== "running")).toBe(true);
  });
});
