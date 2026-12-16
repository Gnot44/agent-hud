/**
 * Phase B B.2b — Voice TTS announcement tests + mobile bundle static
 * security invariants (zero 3D imports, zero raw HTML injection).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  deriveVoiceAnnouncements,
  isConfidentialTask,
} from "../src/lib/voice-tts";
import type {
  AgentHeartbeat,
  AgentName,
  AgentTask,
  AgentTelemetry,
  HeartbeatStatus,
  HudSnapshot,
} from "../src/lib/types";

const NOW = "2026-12-15T08:00:00.000Z";
const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function hb(agent: AgentName, status: HeartbeatStatus = "idle"): AgentHeartbeat {
  return {
    agent_name: agent,
    status,
    current_task_id: null,
    metrics: {},
    last_seen_at: NOW,
  };
}

function task(over: Partial<AgentTask>): AgentTask {
  return {
    id: "t1",
    parent_task_id: null,
    title: "งานทั่วไป",
    executor: "aiva",
    tool_category: "script",
    command_payload: "",
    status: "running",
    risk_level: "low",
    matched_rules: [],
    pid: null,
    started_at: NOW,
    finished_at: null,
    duration_ms: null,
    ...over,
  };
}

function snapshot(over: Partial<HudSnapshot> = {}): HudSnapshot {
  return {
    tasks: [],
    telemetry: [],
    heartbeats: {
      antigravity: hb("antigravity"),
      aiva: hb("aiva"),
      aiva_chief: hb("aiva_chief"),
      aiva_qa: hb("aiva_qa"),
      aiva_critic: hb("aiva_critic"),
    },
    maxTelemetryId: 0,
    serverTime: NOW,
    ...over,
  };
}

function telemetry(over: Partial<AgentTelemetry> = {}): AgentTelemetry {
  return {
    id: 1,
    task_id: null,
    source_agent: "aiva",
    target_agent: "user",
    event_type: "log_stream",
    speech_summary: "กำลังทำงาน",
    raw_payload: {},
    created_at: NOW,
    ...over,
  };
}

describe("deriveVoiceAnnouncements — boot silence", () => {
  it("returns [] when prev is null (no speech on boot)", () => {
    const snap = snapshot({
      tasks: [task({ id: "a", status: "awaiting_approval" })],
    });
    expect(deriveVoiceAnnouncements(null, snap)).toEqual([]);
  });
});

describe("deriveVoiceAnnouncements — awaiting approval", () => {
  it("announces a public awaiting task from the builder", () => {
    const prev = snapshot({ tasks: [task({ id: "a", status: "running" })] });
    const next = snapshot({
      tasks: [task({ id: "a", status: "awaiting_approval" })],
    });
    expect(deriveVoiceAnnouncements(prev, next)).toEqual([
      "มีคำสั่งรออนุมัติจาก บิวเดอร์",
    ]);
  });

  it("announces a public custom-bot approval with the bot label", () => {
    const prev = snapshot({
      tasks: [
        task({ id: "b", status: "running", bot_id: "executive-secretary" }),
      ],
    });
    const next = snapshot({
      tasks: [
        task({
          id: "b",
          status: "awaiting_approval",
          bot_id: "executive-secretary",
        }),
      ],
    });
    expect(deriveVoiceAnnouncements(prev, next)).toEqual([
      "มีคำสั่งรออนุมัติจาก บอท executive secretary",
    ]);
  });
});

describe("deriveVoiceAnnouncements — confidential privacy gate", () => {
  it("masks office-ops titled tasks and never leaks the title", () => {
    const prev = snapshot({
      tasks: [task({ id: "c", status: "running", title: "[office-ops] Secret Inbox" })],
    });
    const next = snapshot({
      tasks: [
        task({
          id: "c",
          status: "awaiting_approval",
          title: "[office-ops] Secret Inbox",
        }),
      ],
    });
    const lines = deriveVoiceAnnouncements(prev, next);
    expect(lines).toEqual(["มีคำสั่งในโปรเจกต์ชั้นความลับ รออนุมัติ"]);
    expect(lines.join(" ")).not.toContain("Secret Inbox");
  });

  it("masks tasks flagged private via telemetry raw_payload.is_private", () => {
    const privTelemetry = telemetry({
      id: 7,
      task_id: "d",
      raw_payload: { is_private: true },
    });
    const prev = snapshot({
      tasks: [task({ id: "d", status: "running" })],
      telemetry: [privTelemetry],
    });
    const next = snapshot({
      tasks: [task({ id: "d", status: "awaiting_approval" })],
      telemetry: [telemetry({ id: 8, task_id: "d", raw_payload: { is_private: true } })],
    });
    const lines = deriveVoiceAnnouncements(prev, next);
    expect(lines).toEqual(["มีคำสั่งในโปรเจกต์ชั้นความลับ รออนุมัติ"]);
    expect(lines.join(" ")).not.toContain("Secret Inbox");
    expect(isConfidentialTask(task({ id: "d" }), next)).toBe(true);
  });

  it("masks confidential running => completed transitions", () => {
    const prev = snapshot({
      tasks: [
        task({
          id: "e",
          status: "running",
          title: "[office-ops] Secret Inbox",
          command_payload: "Get-Content D:\\office-ops\\inbox.txt",
        }),
      ],
    });
    const next = snapshot({
      tasks: [
        task({
          id: "e",
          status: "completed",
          title: "[office-ops] Secret Inbox",
          command_payload: "Get-Content D:\\office-ops\\inbox.txt",
        }),
      ],
    });
    const lines = deriveVoiceAnnouncements(prev, next);
    expect(lines).toContain("งานในโปรเจกต์ชั้นความลับ เสร็จสมบูรณ์");
    expect(lines.join(" ")).not.toContain("Secret Inbox");
    expect(lines.join(" ")).not.toContain("inbox.txt");
  });
});

describe("deriveVoiceAnnouncements — delegated task transitions", () => {
  it("announces running => completed for delegated work", () => {
    const prev = snapshot({ tasks: [task({ id: "f", status: "running" })] });
    const next = snapshot({
      tasks: [task({ id: "f", status: "completed" })],
    });
    expect(deriveVoiceAnnouncements(prev, next)).toEqual([
      "บิวเดอร์ ทำงานเสร็จสมบูรณ์",
    ]);
  });

  it("announces running => failed for delegated work", () => {
    const prev = snapshot({ tasks: [task({ id: "g", status: "running" })] });
    const next = snapshot({ tasks: [task({ id: "g", status: "failed" })] });
    expect(deriveVoiceAnnouncements(prev, next)).toEqual([
      "แจ้งเตือน บิวเดอร์ พบข้อผิดพลาด",
    ]);
  });

  it("stays silent for plain antigravity solo tasks (no bot)", () => {
    const prev = snapshot({
      tasks: [task({ id: "h", status: "running", executor: "antigravity" })],
    });
    const next = snapshot({
      tasks: [task({ id: "h", status: "completed", executor: "antigravity" })],
    });
    expect(deriveVoiceAnnouncements(prev, next)).toEqual([]);
  });

  it("alerts when the AIVA heartbeat drops idle => offline", () => {
    const prev = snapshot();
    const next = snapshot({
      heartbeats: { ...prev.heartbeats, aiva: hb("aiva", "offline") },
    });
    expect(deriveVoiceAnnouncements(prev, next)).toEqual([
      "แจ้งเตือน ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ เอไอวีเอ ได้",
    ]);
  });
});

describe("mobile bundle static security invariants", () => {
  // Concatenated on purpose so this test file never contains the raw
  // HTML-injection API name either.
  const rawHtmlInjection = "dangerously" + "SetInnerHTML";
  const mobileFiles = [
    path.join(repoRoot, "src", "app", "mobile", "page.tsx"),
    path.join(repoRoot, "src", "components", "mobile-pair-modal.tsx"),
  ];

  for (const file of mobileFiles) {
    it(`keeps ${path.relative(repoRoot, file)} free of 3D imports and raw HTML injection`, () => {
      const src = fs.readFileSync(file, "utf-8");
      expect(src).not.toMatch(/from\s+["']three["']/);
      expect(src).not.toMatch(/import\s+["']three["']/);
      expect(src).not.toMatch(/require\(\s*["']three["']\s*\)/);
      expect(src).not.toContain("workshop-scene");
      expect(src).not.toContain("workshop-3d-stage");
      expect(src).not.toContain(rawHtmlInjection);
    });
  }
});
