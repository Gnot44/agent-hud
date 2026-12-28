import { describe, expect, it } from "vitest";
import {
  chiefProcessTagForActivity,
  deriveMissionSummary,
  deriveWorkshopState,
  formatLocalTime,
  getProcessTagForTask,
  mapToolToAction,
  PROCESS_TAG_CLASS,
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
} from "../src/lib/workshop-state";
import { DEMO_STEPS, createInitialDemoState } from "../src/lib/demo-scenario";
import type { AgentTask, HeartbeatMetrics, HudSnapshot } from "../src/lib/types";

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
    started_at: "2026-11-30T08:00:00.000Z",
    finished_at: null,
    duration_ms: null,
    ...over,
  };
}

function baseSnapshot(): HudSnapshot {
  const now = "2026-11-30T08:00:00.000Z";
  return {
    tasks: [],
    telemetry: [],
    heartbeats: {
      antigravity: {
        agent_name: "antigravity",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 64 },
        last_seen_at: now,
      },
      aiva: {
        agent_name: "aiva",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 64, active_pid: null },
        last_seen_at: now,
      },
      aiva_chief: {
        agent_name: "aiva_chief",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 64, session_source: "opencode_desktop" },
        last_seen_at: now,
      },
      aiva_qa: {
        agent_name: "aiva_qa",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 64, active_pid: null },
        last_seen_at: now,
      },
      aiva_critic: {
        agent_name: "aiva_critic",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 64, active_pid: null },
        last_seen_at: now,
      },
    },
    maxTelemetryId: 0,
    serverTime: now,
  };
}

describe("deriveWorkshopState", () => {
  it("maps tool categories to 3D workshop actions", () => {
    expect(mapToolToAction("plan")).toBe("blueprint");
    expect(mapToolToAction("file")).toBe("blueprint");
    expect(mapToolToAction("script")).toBe("weld");
    expect(mapToolToAction("powershell")).toBe("weld");
    expect(mapToolToAction("deploy")).toBe("weld");
    expect(mapToolToAction("network")).toBe("radar");
    expect(mapToolToAction("sql")).toBe("radar");
    expect(mapToolToAction(null)).toBe("idle");
  });

  it("returns idle mode when both agents are idle", () => {
    const state = deriveWorkshopState(baseSnapshot());
    expect(state.mode).toBe("idle");
    expect(state.antigravityAtCenter).toBe(false);
    expect(state.aivaActive).toBe(false);
    expect(state.alertSeverity).toBe("none");
  });

  it("moves Antigravity to the center machine during antigravity_solo work", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.status = "working";
    snap.heartbeats.antigravity.metrics.active_tool = "powershell";
    snap.telemetry.push({
      id: 1,
      task_id: "t1",
      source_agent: "antigravity",
      target_agent: "antigravity",
      event_type: "solo_work",
      speech_summary: "Compiling and running vitest directly",
      raw_payload: {},
      created_at: snap.serverTime,
    });

    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("antigravity_solo");
    expect(state.antigravityAtCenter).toBe(true);
    expect(state.antigravityAction).toBe("weld");
    expect(state.aivaActive).toBe(false);
    expect(state.antigravitySpeech).toContain("vitest");
  });

  it("activates conveyor handoff when latest telemetry is handoff", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva.status = "working";
    snap.telemetry.push({
      id: 2,
      task_id: "t2",
      source_agent: "antigravity",
      target_agent: "aiva",
      event_type: "handoff",
      speech_summary: "Dispatching crate to AIVA",
      raw_payload: {},
      created_at: snap.serverTime,
    });

    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("handoff");
    expect(state.handoffActive).toBe(true);
    expect(state.aivaActive).toBe(true);

    // Once AIVA finishes and returns to idle, a stale historical handoff row must NOT keep Builder working
    snap.heartbeats.aiva.status = "idle";
    const afterDone = deriveWorkshopState(snap);
    expect(afterDone.mode).toBe("idle");
    expect(afterDone.handoffActive).toBe(false);
    expect(afterDone.aivaActive).toBe(false);
  });

  it("activates AIVA heavy bay when AIVA is working solo", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva.status = "working";
    snap.heartbeats.aiva.metrics.active_tool = "network";
    snap.heartbeats.aiva.metrics.active_pid = 9001;

    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("aiva_working");
    expect(state.antigravityAtCenter).toBe(false);
    expect(state.aivaActive).toBe(true);
    expect(state.aivaAction).toBe("radar");
    expect(state.aivaPid).toBe(9001);
  });

  it("activates both_working when both Antigravity and AIVA work simultaneously", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.status = "working";
    snap.heartbeats.aiva.status = "working";

    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("both_working");
    expect(state.antigravityAtCenter).toBe(true);
    expect(state.aivaActive).toBe(true);
    expect(state.machineEnergy).toBe(1.0);
  });

  it("triggers high-severity alert mode when a task awaits approval", () => {
    const snap = baseSnapshot();
    snap.tasks.push({
      id: "risk-1",
      parent_task_id: null,
      title: "Risky Delete",
      executor: "aiva",
      tool_category: "powershell",
      command_payload: "rm -rf /etc",
      status: "awaiting_approval",
      risk_level: "high",
      matched_rules: [{ id: "DATA-01", title: "Recursive Delete", severity: "high" }],
      pid: 4242,
      started_at: snap.serverTime,
      finished_at: null,
      duration_ms: null,
    });

    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("alert");
    expect(state.alertSeverity).toBe("high");
    expect(state.alertRuleLabel).toBe("DATA-01");
  });

  it("reports AIVA offline and connection error states clearly", () => {
    const offSnap = baseSnapshot();
    offSnap.heartbeats.aiva.status = "offline";
    offSnap.heartbeats.aiva_qa.status = "offline";
    offSnap.heartbeats.aiva_critic.status = "offline";
    const offState = deriveWorkshopState(offSnap);
    expect(offState.aivaConnState).toBe("offline");
    expect(offState.aivaSpeech).toContain("ออฟไลน์");

    const errSnap = baseSnapshot();
    errSnap.heartbeats.aiva.status = "error";
    errSnap.heartbeats.aiva.metrics.last_error = "ECONNRESET from AIVA server";
    const errState = deriveWorkshopState(errSnap);
    expect(errState.aivaConnState).toBe("error");
    expect(errState.aivaBuilderConnState).toBe("error");
    expect(errState.aivaQaConnState).toBe("online");
    expect(errState.aivaErrorReason).toContain("ECONNRESET");
  });

  it("per-role connStates isolate: QA error never reddens Builder or Critic", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva_qa.status = "error";
    snap.heartbeats.aiva_qa.metrics.last_error = "QA audit ECONNRESET";
    const state = deriveWorkshopState(snap);
    expect(state.aivaQaConnState).toBe("error");
    expect(state.aivaBuilderConnState).toBe("online");
    expect(state.aivaCriticConnState).toBe("online");
    expect(state.aivaConnState).toBe("error");
    expect(state.aivaErrorReason).toBe("QA audit ECONNRESET");
    expect(state.aivaSpeech).not.toContain("ECONNRESET");
    expect(state.aivaCriticSpeech).not.toContain("ECONNRESET");
  });

  it("offline Critic greys only Critic (banner stays online, siblings unaffected)", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva_critic.status = "offline";
    const state = deriveWorkshopState(snap);
    expect(state.aivaCriticConnState).toBe("offline");
    expect(state.aivaBuilderConnState).toBe("online");
    expect(state.aivaQaConnState).toBe("online");
    expect(state.aivaConnState).toBe("online");
    expect(state.aivaQaSpeech).not.toContain("ออฟไลน์");
    expect(state.aivaSpeech).not.toContain("ออฟไลน์");
  });

  it("banner goes offline only when all 3 AIVA roles are offline", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva.status = "offline";
    snap.heartbeats.aiva_qa.status = "offline";
    snap.heartbeats.aiva_critic.status = "offline";
    const state = deriveWorkshopState(snap);
    expect(state.aivaConnState).toBe("offline");
    expect(state.aivaBuilderConnState).toBe("offline");
    expect(state.aivaQaConnState).toBe("offline");
    expect(state.aivaCriticConnState).toBe("offline");
  });

  it("activates aiva_qa_auditing mode when AIVA #2 QA is inspecting", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva_qa.status = "working";
    snap.heartbeats.aiva_qa.metrics.active_tool = "file";
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("aiva_qa_auditing");
    expect(state.aivaQaActive).toBe(true);
    expect(state.aivaActive).toBe(false);
  });

  it("activates brainstorming huddle when AIVA Critic works even alongside Antigravity", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.status = "working";
    snap.heartbeats.aiva_critic.status = "working";
    snap.heartbeats.aiva_critic.metrics.active_tool = "plan";
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("brainstorming");
    expect(state.aivaCriticActive).toBe(true);
    expect(state.aivaCriticTool).toBe("plan");
    expect(state.antigravityAtCenter).toBe(false);
    expect(state.aivaActive).toBe(false);
    expect(state.aivaQaActive).toBe(false);
  });

  it("falls back to both_working when Critic works alongside Builder", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva_critic.status = "working";
    snap.heartbeats.aiva.status = "working";
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("both_working");
    expect(state.aivaCriticActive).toBe(true);
  });

  it("runs handoff choreography when latest telemetry targets the Critic", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva_critic.status = "working";
    snap.telemetry.push({
      id: 5,
      task_id: "t5",
      source_agent: "antigravity",
      target_agent: "aiva_critic",
      event_type: "handoff",
      speech_summary: "Ch ขอมุมมองที่สองจาก Critic",
      raw_payload: {},
      created_at: snap.serverTime,
    });
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("handoff");
    expect(state.handoffActive).toBe(true);
    expect(state.aivaCriticActive).toBe(true);
  });

  it("reports Critic standby, offline and alert-awaiting states", () => {
    const idle = deriveWorkshopState(baseSnapshot());
    expect(idle.mode).toBe("idle");
    expect(idle.aivaCriticActive).toBe(false);
    expect(idle.aivaCriticStatus).toBe("idle");

    const offSnap = baseSnapshot();
    offSnap.heartbeats.aiva.status = "offline";
    offSnap.heartbeats.aiva_critic.status = "offline";
    const off = deriveWorkshopState(offSnap);
    expect(off.aivaCriticStatus).toBe("offline");
    expect(off.aivaCriticSpeech).toContain("ออฟไลน์");

    const alertSnap = baseSnapshot();
    alertSnap.heartbeats.aiva_critic.status = "awaiting_approval";
    expect(deriveWorkshopState(alertSnap).mode).toBe("alert");
  });

  it("does not latch a red alert from an expired (stale) rule_alert row", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "guardrail",
      target_agent: "aiva",
      event_type: "rule_alert",
      speech_summary: "[EDR-01] blocked command",
      raw_payload: { rule_id: "EDR-01", risk_level: "high" },
      created_at: "2026-11-30T07:59:00.000Z", // 60s before serverTime → expired
    });
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("idle");
    expect(state.alertSeverity).toBe("none");
    expect(state.alertRuleLabel).toBeNull();
  });

  it("keeps rule_alert active within the 15s TTL (boundary inclusive)", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "guardrail",
      target_agent: "aiva",
      event_type: "rule_alert",
      speech_summary: "[EDR-01] blocked command",
      raw_payload: { rule_id: "EDR-01", risk_level: "high" },
      created_at: "2026-11-30T07:59:45.000Z", // exactly 15s → still active
    });
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("alert");
    expect(state.alertSeverity).toBe("high");
    expect(state.alertRuleLabel).toBe("EDR-01");
  });

  it("stale rule_alert + awaiting approval falls back to APPROVAL REQUIRED", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "guardrail",
      target_agent: "aiva",
      event_type: "rule_alert",
      speech_summary: "[EDR-01] old alert",
      raw_payload: { rule_id: "EDR-01", risk_level: "high" },
      created_at: "2026-11-30T07:00:00.000Z", // long expired
    });
    snap.heartbeats.aiva.status = "awaiting_approval";
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("alert");
    expect(state.alertSeverity).toBe("medium");
    expect(state.alertRuleLabel).toBe("APPROVAL REQUIRED");
  });

  it("awaitingTask alerts regardless of rule_alert age", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "guardrail",
      target_agent: "aiva",
      event_type: "rule_alert",
      speech_summary: "[EDR-01] ancient",
      raw_payload: { rule_id: "EDR-01", risk_level: "high" },
      created_at: "2026-11-29T07:00:00.000Z",
    });
    snap.tasks.push({
      id: "risk-9",
      parent_task_id: null,
      title: "Risky Delete",
      executor: "aiva",
      tool_category: "powershell",
      command_payload: "rm -rf /etc",
      status: "awaiting_approval",
      risk_level: "high",
      matched_rules: [{ id: "DATA-01", title: "Recursive Delete", severity: "high" }],
      pid: 4242,
      started_at: snap.serverTime,
      finished_at: null,
      duration_ms: null,
    });
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("alert");
    expect(state.alertSeverity).toBe("high");
  });

  it("unparseable timestamps fail open (alert stays active)", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "guardrail",
      target_agent: "aiva",
      event_type: "rule_alert",
      speech_summary: "[EDR-01] broken clock",
      raw_payload: { rule_id: "EDR-01", risk_level: "medium" },
      created_at: "not-a-timestamp",
    });
    expect(deriveWorkshopState(snap).mode).toBe("alert");
  });

  it("skips decorative separator-only speech lines in favor of the last real line", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "antigravity",
      target_agent: "antigravity",
      event_type: "solo_work",
      speech_summary: "walking to blueprint table",
      raw_payload: {},
      created_at: "2026-11-30T07:59:00.000Z",
    });
    snap.telemetry.push({
      id: 2,
      task_id: null,
      source_agent: "antigravity",
      target_agent: "antigravity",
      event_type: "solo_work",
      speech_summary: "==================", // invoke-aiva banner junk
      raw_payload: {},
      created_at: "2026-11-30T07:59:59.000Z",
    });
    expect(deriveWorkshopState(snap).antigravitySpeech).toBe("walking to blueprint table");
  });

  it("falls back to default speech when every line is decorative separators", () => {
    const snap = baseSnapshot();
    snap.telemetry.push({
      id: 1,
      task_id: null,
      source_agent: "antigravity",
      target_agent: "antigravity",
      event_type: "solo_work",
      speech_summary: "--------",
      raw_payload: {},
      created_at: "2026-11-30T07:59:59.000Z",
    });
    expect(deriveWorkshopState(snap).antigravitySpeech).toBe(
      "พร้อมวางแผนหรือลงมือสร้างเองที่แท่นกลาง"
    );
  });
});

describe("deriveMissionSummary & demo lifecycle", () => {
  it("APPROVAL outranks working actors and in-progress steps", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.status = "working";
    snap.heartbeats.antigravity.metrics.mission_steps = [
      { title: "ขั้นกลาง", status: "in_progress" },
    ];
    snap.tasks.push(
      task({
        status: "awaiting_approval",
        risk_level: "high",
        matched_rules: [{ id: "DATA-01", title: "Recursive Delete", severity: "high" }],
      })
    );
    const m = deriveMissionSummary(snap);
    expect(m.overallStatus).toBe("awaiting_approval");
    expect(m.overallLabel).toBe("รออนุมัติ • APPROVAL");
  });

  it("IN PROGRESS from a single working actor or an in_progress step", () => {
    const snapA = baseSnapshot();
    snapA.heartbeats.aiva_qa.status = "working";
    expect(deriveMissionSummary(snapA).overallStatus).toBe("in_progress");

    const snapB = baseSnapshot();
    snapB.heartbeats.antigravity.metrics.mission_steps = [
      { title: "กำลังประกอบ", status: "in_progress" },
    ];
    expect(deriveMissionSummary(snapB).overallStatus).toBe("in_progress");
  });

  it("FAILED only when a step failed and nothing is working", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.metrics.mission_steps = [
      { title: "เสร็จ", status: "done" },
      { title: "พัง", status: "failed" },
    ];
    expect(deriveMissionSummary(snap).overallStatus).toBe("failed");
    expect(deriveMissionSummary(snap).overallLabel).toBe("พบข้อผิดพลาด • FAILED");

    snap.tasks.push(task({ id: "t-run" }));
    expect(deriveMissionSummary(snap).overallStatus).toBe("in_progress");
  });

  it("COMPLETED from all non-skipped steps done (skipped allowed)", () => {
    const snap = baseSnapshot();
    snap.heartbeats.antigravity.metrics.mission_steps = [
      { title: "a", status: "done" },
      { title: "b", status: "skipped" },
      { title: "c", status: "done" },
    ];
    const m = deriveMissionSummary(snap);
    expect(m.overallStatus).toBe("completed");
    expect(m.stepsDone).toBe(2);
    expect(m.stepsTotal).toBe(3);
    expect(m.overallLabel).toBe("เสร็จสมบูรณ์ • COMPLETED");
  });

  it("COMPLETED via recent finished task when no mission steps exist; IDLE when stale", () => {
    const snap = baseSnapshot();
    snap.tasks.push(
      task({ status: "completed", finished_at: "2026-11-30T07:59:30.000Z" })
    );
    expect(deriveMissionSummary(snap).overallStatus).toBe("completed");

    const stale = baseSnapshot();
    stale.tasks.push(
      task({ status: "completed", finished_at: "2026-11-30T07:50:00.000Z" })
    );
    const m = deriveMissionSummary(stale);
    expect(m.overallStatus).toBe("idle");
    expect(m.overallLabel).toBe("พร้อมรับงาน • STANDBY");
    expect(m.stepsTotal).toBe(0);
    expect(m.activeStepTitle).toBeNull();
    expect(m.missionFocus).toBeNull();
  });

  it("activeActors come from sceneState with crisp role labels & process tags", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva_qa.status = "working";
    snap.tasks.push(
      task({ id: "qa-1", executor: "aiva_qa", tool_category: "file", title: "ตรวจรับ" })
    );
    snap.heartbeats.antigravity.metrics.mission_focus = "โฟกัส: QA ก่อน Ship";
    snap.heartbeats.antigravity.metrics.mission_steps = [
      { title: "ขั้นเดียวที่ทำอยู่", status: "in_progress" },
      { title: "รอทำ", status: "pending" },
    ];
    const m = deriveMissionSummary(snap);
    expect(m.activeActors.map((a) => a.agent)).toEqual(["aiva_qa"]);
    expect(m.activeActors[0].label).toBe("AIVA QA");
    expect(m.activeActors[0].processTag).toBe("QA AUDIT");
    expect(m.activeActors[0].summary).not.toBe("");
    expect(m.activeStepTitle).toBe("ขั้นเดียวที่ทำอยู่");
    expect(m.currentProcessLabel).toBe("ขั้นเดียวที่ทำอยู่");
    expect(m.missionFocus).toBe("โฟกัส: QA ก่อน Ship");
    expect(m.stepsDone).toBe(0);
  });

  it("getProcessTagForTask maps crisp stage tags", () => {
    expect(getProcessTagForTask(task({ status: "awaiting_approval" }))).toBe("APPROVAL");
    expect(
      getProcessTagForTask(task({ executor: "aiva_critic", tool_category: "plan" }))
    ).toBe("BRAINSTORM");
    expect(
      getProcessTagForTask(task({ executor: "aiva_qa", tool_category: "file" }))
    ).toBe("QA AUDIT");
    expect(getProcessTagForTask(task({ executor: "aiva", tool_category: "script" }))).toBe(
      "BUILD"
    );
    expect(
      getProcessTagForTask(task({ executor: "antigravity", tool_category: "plan" }))
    ).toBe("PLAN");
    expect(
      getProcessTagForTask(task({ executor: "antigravity", tool_category: "script" }))
    ).toBe("COMMAND");
    expect(getProcessTagForTask(task({ executor: "aiva", tool_category: "deploy" }))).toBe(
      "DEPLOY"
    );
    expect(getProcessTagForTask(task({ executor: "aiva", tool_category: "network" }))).toBe(
      "NETWORK"
    );
    expect(
      getProcessTagForTask(
        task({ executor: "aiva", tool_category: "file", status: "completed" })
      )
    ).toBe("FILE");
  });

  it("demo scenario walks the full mission lifecycle to 4/4 COMPLETED", () => {
    const mid = DEMO_STEPS.slice(0, 3).reduce(
      (s, d) => d.apply(s),
      createInitialDemoState()
    );
    const midSteps = mid.heartbeats.antigravity.metrics.mission_steps ?? [];
    expect(midSteps.some((s) => s.status === "in_progress" && s.title.includes("Critic"))).toBe(
      true
    );

    const final = DEMO_STEPS.reduce((s, d) => d.apply(s), createInitialDemoState());
    const m = deriveMissionSummary(final);
    expect(m.stepsTotal).toBe(4);
    expect(m.stepsDone).toBe(4);
    expect(m.overallStatus).toBe("completed");

    // The demo chief step must close cleanly so the final snapshot is idle, not stuck working
    const finalScene = deriveWorkshopState(final);
    expect(finalScene.aivaChiefActive).toBe(false);
    expect(finalScene.aivaChiefStatus).toBe("idle");
    expect(finalScene.mode).toBe("idle");
  });
});

function chiefSnapshot(overMetrics: Partial<HeartbeatMetrics> = {}): HudSnapshot {
  const snap = baseSnapshot();
  snap.heartbeats.aiva_chief = {
    agent_name: "aiva_chief",
    status: "working",
    current_task_id: "chief-1",
    metrics: {
      session_source: "opencode_desktop",
      project_name: "office-ops",
      activity_label: "Scanning Inbox",
      is_private: true,
      session_id: "ses-chief-1",
      awaiting_desktop_input: false,
      ...overMetrics,
    },
    last_seen_at: snap.serverTime,
  };
  return snap;
}

describe("AIVA Chief (OpenCode Desktop) & Monitor-Only privacy", () => {
  it("exposes chief role labels, cyan-amber badge and office-ops process tags", () => {
    expect(ROLE_LABELS.aiva_chief).toBe("AIVA CHIEF");
    expect(ROLE_BADGE_CLASS.aiva_chief).toContain("cyan");
    for (const tag of ["INBOX", "THREAD", "DRAFT", "REPORT", "CHIEF", "INPUT", "OFFICE", "DEV"]) {
      expect(PROCESS_TAG_CLASS[tag]).toBeTruthy();
    }
    expect(chiefProcessTagForActivity("Scanning Inbox")).toBe("INBOX");
    expect(chiefProcessTagForActivity("Reading Thread")).toBe("THREAD");
    expect(chiefProcessTagForActivity("Creating Reply Draft")).toBe("DRAFT");
    expect(chiefProcessTagForActivity("Weekly Report")).toBe("REPORT");
    expect(chiefProcessTagForActivity("Awaiting User Input")).toBe("INPUT");
    expect(chiefProcessTagForActivity("Office Ops Task")).toBe("OFFICE");
    expect(chiefProcessTagForActivity("Running Tests")).toBe("DEV");
    expect(chiefProcessTagForActivity("Editing src/app/page.tsx")).toBe("DEV");
    expect(chiefProcessTagForActivity("Running Command")).toBe("DEV");
    expect(chiefProcessTagForActivity("Browser Automation")).toBe("NETWORK");
    expect(chiefProcessTagForActivity(null)).toBe("CHIEF");
    expect(chiefProcessTagForActivity("Some Unknown Task")).toBe("CHIEF");
  });

  it("runs aiva_chief_active solo: Zone A Chief slot morphs to AIVA CHIEF while Builder stays idle", () => {
    const snap = chiefSnapshot();
    snap.tasks.push(
      task({
        id: "chief-1",
        executor: "aiva_chief",
        title: "[office-ops] Scanning Inbox",
        command_payload: "",
        pid: null,
      })
    );
    snap.telemetry.push({
      id: 1,
      task_id: "chief-1",
      source_agent: "aiva_chief",
      target_agent: "user",
      event_type: "solo_work",
      speech_summary: "[office-ops] AIVA CHIEF • Scanning Inbox",
      raw_payload: {
        session_source: "opencode_desktop",
        project_name: "office-ops",
        activity_label: "Scanning Inbox",
        is_private: true,
      },
      created_at: snap.serverTime,
    });
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("aiva_chief_active");
    expect(state.aivaChiefActive).toBe(true);
    expect(state.aivaChiefStatus).toBe("working");
    expect(state.aivaChiefConnState).toBe("online");
    expect(state.aivaChiefProject).toBe("office-ops");
    expect(state.aivaChiefActivity).toBe("Scanning Inbox");
    expect(state.aivaChiefPrivate).toBe(true);
    expect(state.aivaChiefAwaitingInput).toBe(false);
    expect(state.aivaChiefSpeech).toBe("[office-ops] AIVA CHIEF • Scanning Inbox");
    expect(state.chiefAvatarRole).toBe("aiva_chief");
    expect(state.antigravityAtCenter).toBe(true);
    expect(state.aivaActive).toBe(false);
    expect(state.activeProject).toBe("office-ops");
    expect(state.activeProjectPrivate).toBe(true);
    expect(state.activeActivityLabel).toBe("Scanning Inbox");

    const m = deriveMissionSummary(snap, state);
    expect(m.activeActors[0].agent).toBe("aiva_chief");
    expect(m.activeActors[0].label).toBe("AIVA CHIEF");
    expect(m.activeActors[0].processTag).toBe("INBOX");
    expect(m.activeActors[0].projectName).toBe("office-ops");
    expect(m.activeActors[0].isPrivate).toBe(true);
    expect(m.activeProject).toBe("office-ops");
    expect(m.activeProjectPrivate).toBe(true);
    expect(m.activeActivityLabel).toBe("Scanning Inbox");
    expect(m.currentProcessLabel).toBe("[office-ops] AIVA CHIEF • Scanning Inbox");
  });

  it("Chief (Slot 1) + Builder (Slot 4) work side-by-side with zero avatar collision", () => {
    const snap = chiefSnapshot();
    snap.heartbeats.aiva.status = "working";
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("both_working");
    expect(state.aivaActive).toBe(true);
    expect(state.aivaChiefActive).toBe(true);
    expect(state.chiefAvatarRole).toBe("aiva_chief");
    expect(state.antigravityAtCenter).toBe(true);
    const m = deriveMissionSummary(snap, state);
    expect(m.activeActors.map((a) => a.agent)).toEqual(["aiva_chief", "aiva"]);
  });

  it("Antigravity wins Slot 1 when both Antigravity and AIVA Chief work simultaneously", () => {
    const snap = chiefSnapshot();
    snap.heartbeats.antigravity.status = "working";
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("both_working");
    expect(state.antigravityAtCenter).toBe(true);
    expect(state.chiefAvatarRole).toBe("antigravity");
  });

  it("Dual-PM: dualPmActive is true and Chief speech falls back to project-qualified text", () => {
    const snap = chiefSnapshot({ activity_label: "Weekly Report" });
    snap.heartbeats.antigravity.status = "working";
    const state = deriveWorkshopState(snap);
    expect(state.dualPmActive).toBe(true);
    expect(state.mode).toBe("both_working");
    // Slot #1 stays ANTIGRAVITY — the dedicated 5th Chief avatar joins instead
    expect(state.chiefAvatarRole).toBe("antigravity");
    // No aiva_chief telemetry rows: must NEVER show idle standby text while working
    expect(state.aivaChiefSpeech).toBe("[office-ops] AIVA CHIEF • Weekly Report");
  });

  it("Dual-PM: currentProcessLabel joins Chief + Antigravity when no step/focus", () => {
    const snap = chiefSnapshot();
    snap.heartbeats.antigravity.status = "working";
    const state = deriveWorkshopState(snap);
    const m = deriveMissionSummary(snap, state);
    expect(state.dualPmActive).toBe(true);
    expect(m.activeActors.map((a) => a.agent)).toEqual(["aiva_chief", "antigravity"]);
    expect(m.currentProcessLabel).toBe(
      "[office-ops] AIVA CHIEF • Scanning Inbox | ANTIGRAVITY • พร้อมวางแผนหรือลงมือสร้างเองที่แท่นกลาง"
    );
  });

  it("Solo Chief: stale Antigravity mission_focus and 3/3 done steps never override the Chief's own summary", () => {
    const snap = chiefSnapshot();
    snap.heartbeats.antigravity.metrics.mission_focus = "โฟกัสเก่าจากงาน Antigravity";
    snap.heartbeats.antigravity.metrics.mission_steps = [
      { title: "Step 1", status: "done" },
      { title: "Step 2", status: "done" },
      { title: "Step 3", status: "done" },
    ];
    const state = deriveWorkshopState(snap);
    expect(state.aivaChiefActive).toBe(true);
    expect(state.dualPmActive).toBe(false);
    const m = deriveMissionSummary(snap, state);
    expect(m.overallStatus).toBe("in_progress");
    expect(m.currentProcessLabel).toBe("[office-ops] AIVA CHIEF • Scanning Inbox");
  });

  it("Monitor-Only: chief awaiting_approval heartbeat/task NEVER fires the red alert", () => {
    const snap = chiefSnapshot({ awaiting_desktop_input: true });
    snap.heartbeats.aiva_chief.status = "awaiting_approval";
    snap.tasks.push(
      task({
        id: "chief-1",
        executor: "aiva_chief",
        status: "awaiting_approval",
        title: "[office-ops] Awaiting User Input",
      })
    );
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("aiva_chief_active");
    expect(state.alertSeverity).toBe("none");
    expect(state.alertRuleLabel).toBeNull();
    expect(state.aivaChiefAwaitingInput).toBe(true);
    expect(state.aivaChiefActive).toBe(true);
  });

  it("sibling builder awaiting_approval still alerts even while chief awaits desktop input", () => {
    const snap = chiefSnapshot({ awaiting_desktop_input: true });
    snap.tasks.push(
      task({
        id: "risk-1",
        executor: "aiva",
        status: "awaiting_approval",
        risk_level: "high",
        matched_rules: [{ id: "DATA-01", title: "Recursive Delete", severity: "high" }],
      })
    );
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("alert");
    expect(state.alertSeverity).toBe("high");
    expect(state.aivaChiefAwaitingInput).toBe(true);
  });

  it("awaiting_desktop_input alone signals INPUT NEEDED without an alert", () => {
    const snap = chiefSnapshot({ awaiting_desktop_input: true });
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("aiva_chief_active");
    expect(state.alertSeverity).toBe("none");
    expect(state.aivaChiefAwaitingInput).toBe(true);
  });

  it("chief idle or offline stays out of chief mode", () => {
    const idle = chiefSnapshot();
    idle.heartbeats.aiva_chief.status = "idle";
    const idleState = deriveWorkshopState(idle);
    expect(idleState.aivaChiefActive).toBe(false);
    expect(idleState.chiefAvatarRole).toBe("antigravity");
    expect(idleState.mode).toBe("idle");

    const off = chiefSnapshot();
    off.heartbeats.aiva_chief.status = "offline";
    off.heartbeats.aiva_chief.metrics.last_error = "OpenCode Desktop ปิดอยู่";
    const offState = deriveWorkshopState(off);
    expect(offState.aivaChiefActive).toBe(false);
    expect(offState.aivaChiefConnState).toBe("offline");
    expect(offState.aivaChiefSpeech).toContain("ออฟไลน์");
    expect(offState.mode).toBe("idle");
    // Banner aggregation stays Builder/QA/Critic-only (Chief is a separate OpenCode Desktop connection)
    expect(offState.aivaConnState).toBe("online");
  });

  it("degrades safely on legacy snapshots without an aiva_chief heartbeat", () => {
    const snap = baseSnapshot();
    delete (snap.heartbeats as Partial<typeof snap.heartbeats>).aiva_chief;
    const state = deriveWorkshopState(snap);
    expect(state.mode).toBe("idle");
    expect(state.aivaChiefActive).toBe(false);
    expect(state.aivaChiefStatus).toBe("idle");
    expect(state.aivaChiefConnState).toBe("online");
    expect(state.aivaChiefProject).toBeNull();
    expect(state.aivaChiefActivity).toBeNull();
    expect(state.aivaChiefPrivate).toBe(false);
    expect(state.aivaChiefAwaitingInput).toBe(false);
    expect(state.chiefAvatarRole).toBe("antigravity");
    expect(state.activeProject).toBeNull();
    expect(state.activeProjectPrivate).toBe(false);
    expect(state.activeActivityLabel).toBeNull();
  });

  it("parses the [project] prefix from a chief task title when metrics lack it", () => {
    const snap = chiefSnapshot({ project_name: null, is_private: false });
    snap.tasks.push(
      task({ id: "chief-1", executor: "aiva_chief", title: "[cpn-sdr] Editing config" })
    );
    const state = deriveWorkshopState(snap);
    expect(state.aivaChiefProject).toBe("cpn-sdr");
    expect(state.activeProject).toBe("cpn-sdr");
    expect(state.activeProjectPrivate).toBe(false);
  });

  it("getProcessTagForTask gives chief tasks the CHIEF tag", () => {
    expect(getProcessTagForTask(task({ executor: "aiva_chief", tool_category: "script" }))).toBe(
      "CHIEF"
    );
    expect(
      getProcessTagForTask(task({ executor: "aiva_chief", status: "awaiting_approval" }))
    ).toBe("APPROVAL");
  });
});

describe("formatLocalTime", () => {
  it("converts a valid UTC ISO timestamp to zero-padded 24-hour local time", () => {
    const iso = "2026-12-03T08:05:09.000Z";
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(formatLocalTime(iso)).toBe(
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    );
  });

  it("returns the placeholder for null, undefined, empty or invalid input", () => {
    expect(formatLocalTime(null)).toBe("--:--:--");
    expect(formatLocalTime(undefined)).toBe("--:--:--");
    expect(formatLocalTime("")).toBe("--:--:--");
    expect(formatLocalTime("not-a-date")).toBe("--:--:--");
  });
});

describe("deriveWorkshopState — multi-team roster (D.2a)", () => {
  it("maps customBotsInput into rosterBots with team, hat and live status", () => {
    const snap = baseSnapshot();
    snap.tasks.push(
      task({
        id: "b1",
        bot_id: "marketing-strategist",
        status: "running",
        title: "ทำสไลด์แคมเปญ",
      })
    );
    const state = deriveWorkshopState(snap, [
      { slug: "executive-secretary", name: "Executive Secretary" },
      { slug: "marketing-strategist", name: "Marketing Strategist" },
    ]);
    const sec = state.rosterBots.find((b) => b.slug === "executive-secretary");
    const mkt = state.rosterBots.find((b) => b.slug === "marketing-strategist");
    expect(sec?.team).toBe("office");
    expect(sec?.hat).toBe("headset");
    expect(sec?.status).toBe("idle");
    expect(mkt?.team).toBe("marketing");
    expect(mkt?.hat).toBe("beret");
    expect(mkt?.status).toBe("working");
    expect(mkt?.speech).toBe("ทำสไลด์แคมเปญ");
  });

  it("activates crossTeamDelivery from engineering to marketing on a handoff task", () => {
    const snap = baseSnapshot();
    snap.tasks.push(
      task({
        id: "x1",
        bot_id: "marketing-strategist",
        status: "running",
        title: "[ใบส่งมอบงานข้ามทีมจาก Engineering] ทำสไลด์",
      })
    );
    const state = deriveWorkshopState(snap);
    expect(state.crossTeamDelivery).toEqual({
      active: true,
      fromTeam: "engineering",
      toTeam: "marketing",
      targetSlug: "marketing-strategist",
      label: "Handoff => @marketing-strategist",
      color: "#f472b6",
    });
  });

  it("returns empty roster and no delivery when called with a single argument", () => {
    const state = deriveWorkshopState(baseSnapshot());
    expect(state.rosterBots).toEqual([]);
    expect(state.crossTeamDelivery).toBeNull();
  });

  it("distinguishes awaiting_approval, working, completed, error, and idle across custom bots & core roles, plus custom-dept parcel flight", () => {
    const snap = baseSnapshot();
    const nowIso = snap.serverTime;
    snap.tasks.push(
      task({
        id: "t-await",
        bot_id: "cost-pricing-analyst",
        status: "awaiting_approval",
        title: "รออนุมัติคำนวณต้นทุน",
      }),
      task({
        id: "t-done",
        bot_id: "market-price-scout",
        status: "completed",
        started_at: nowIso,
        finished_at: nowIso,
        title: "สืบราคาเสร็จ",
      }),
      task({
        id: "t-err",
        bot_id: "content-copywriter",
        status: "failed",
        started_at: nowIso,
        finished_at: nowIso,
        title: "API error",
      }),
      task({
        id: "t-core-await",
        executor: "aiva",
        status: "awaiting_approval",
        title: "Core Builder Guardrail",
      }),
      task({
        id: "t-qa-done",
        executor: "aiva_qa",
        status: "completed",
        started_at: nowIso,
        finished_at: nowIso,
        title: "QA Pass",
      })
    );
    const state = deriveWorkshopState(snap, [
      {
        slug: "cost-pricing-analyst",
        name: "Cost Analyst",
        team: "commercial-pricing",
        color: "#10b981",
        hat: "glasses",
      },
      {
        slug: "market-price-scout",
        name: "Market Scout",
        team: "commercial-pricing",
        color: "#10b981",
        hat: "headset",
      },
      {
        slug: "content-copywriter",
        name: "Copywriter",
        team: "marketing",
        color: "#f472b6",
        hat: "glasses",
      },
      {
        slug: "executive-secretary",
        name: "Secretary",
        team: "office",
        color: "#34d399",
        hat: "headset",
      },
    ]);

    expect(
      state.rosterBots.find((b) => b.slug === "cost-pricing-analyst")?.status
    ).toBe("awaiting_approval");
    expect(
      state.rosterBots.find((b) => b.slug === "market-price-scout")?.status
    ).toBe("completed");
    expect(
      state.rosterBots.find((b) => b.slug === "content-copywriter")?.status
    ).toBe("error");
    expect(
      state.rosterBots.find((b) => b.slug === "executive-secretary")?.status
    ).toBe("idle");

    expect(state.aivaAwaiting).toBe(true);
    expect(state.aivaQaCompleted).toBe(true);
    expect(state.crossTeamDelivery?.toTeam).toBe("commercial-pricing");
  });

  it("marks roster bots using aiva/* models as offline when AIVA server is offline while keeping Cloud-backed roster bots idle/online", () => {
    const snap = baseSnapshot();
    snap.heartbeats.aiva.status = "offline";
    snap.heartbeats.aiva_qa.status = "offline";
    snap.heartbeats.aiva_critic.status = "offline";
    snap.roleConfigs = {
      "bot:cost-pricing-analyst": "aiva/qwen3.8-flash-next",
      "bot:marketing-strategist": "opencode/deepseek-v4.1-flash-free",
    };

    const state = deriveWorkshopState(snap, [
      {
        slug: "executive-secretary",
        name: "เลขาส่วนตัว",
        team: "office",
        model: "aiva/qwen3.8-flash-next",
        local_only: true,
      },
      {
        slug: "cost-pricing-analyst",
        name: "นักวิเคราะห์ต้นทุน",
        team: "commercial-pricing",
        model: "aiva/qwen3.8-flash-next",
      },
      {
        slug: "marketing-strategist",
        name: "นักกลยุทธ์การตลาด",
        team: "marketing",
        model: "opencode/deepseek-v4.1-flash-free",
        local_only: false,
      },
    ]);

    expect(state.aivaConnState).toBe("offline");
    expect(
      state.rosterBots.find((b) => b.slug === "executive-secretary")?.status
    ).toBe("offline");
    expect(
      state.rosterBots.find((b) => b.slug === "cost-pricing-analyst")?.status
    ).toBe("offline");
    expect(
      state.rosterBots.find((b) => b.slug === "marketing-strategist")?.status
    ).toBe("idle");
  });
});
