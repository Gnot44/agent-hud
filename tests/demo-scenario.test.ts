import { describe, it, expect } from "vitest";
import {
  applyDemoAction,
  createInitialDemoState,
  DEMO_STEPS,
} from "../src/lib/demo-scenario";
import { deriveWorkshopState } from "../src/lib/workshop-state";

describe("In-memory Demo Simulator", () => {
  it("replays a Critic brainstorming huddle step (Antigravity + AIVA Critic)", () => {
    let state = createInitialDemoState();
    let huddle = null;
    for (const step of DEMO_STEPS) {
      state = step.apply(state);
      if (state.tasks.some((t) => t.executor === "aiva_critic" && t.status === "running")) {
        huddle = deriveWorkshopState(state);
        break;
      }
    }
    expect(huddle).not.toBeNull();
    expect(huddle!.mode).toBe("brainstorming");
    expect(huddle!.aivaCriticActive).toBe(true);
    expect(huddle!.antigravityAtCenter).toBe(false);
  });

  it("replays handoff, high-risk approval pause, and completion purely in memory", () => {
    let state = createInitialDemoState();
    // Replay up to (and incl.) the log-stream step; the final step auto-resolves the approval to finish the mission
    for (const step of DEMO_STEPS.slice(0, 6)) {
      state = step.apply(state);
    }

    expect(state.telemetry.some((t) => t.event_type === "handoff")).toBe(true);
    const risky = state.tasks.find((t) => t.status === "awaiting_approval");
    expect(risky).toBeDefined();
    expect(risky?.risk_level).toBe("high");
    expect(risky?.matched_rules.length).toBeGreaterThan(0);

    const edited = applyDemoAction(state, risky!.id, "edit", "git status");
    const updated = edited.tasks.find((t) => t.id === risky!.id);
    expect(updated?.command_payload).toBe("git status");
    expect(updated?.status).toBe("completed");
    // Original state must remain immutable
    expect(state.tasks.find((t) => t.id === risky!.id)?.status).toBe("awaiting_approval");

    const killed = applyDemoAction(state, risky!.id, "kill");
    expect(killed.tasks.find((t) => t.id === risky!.id)?.status).toBe("killed");
  });

  it("replays the privacy-safe AIVA Chief office-ops step (metadata-only)", () => {
    let state = createInitialDemoState();
    let chiefSnap = null;
    for (const step of DEMO_STEPS) {
      state = step.apply(state);
      if (state.tasks.some((t) => t.executor === "aiva_chief" && t.status === "running")) {
        chiefSnap = state;
        break;
      }
    }
    expect(chiefSnap).not.toBeNull();

    const chiefTask = chiefSnap!.tasks.find((t) => t.executor === "aiva_chief")!;
    // Metadata-Only: the payload column must stay empty forever
    expect(chiefTask.command_payload).toBe("");
    expect(chiefTask.title).toBe("[office-ops] Scanning Inbox");

    const hb = chiefSnap!.heartbeats.aiva_chief;
    expect(hb.status).toBe("working");
    expect(hb.metrics.session_source).toBe("opencode_desktop");
    expect(hb.metrics.project_name).toBe("office-ops");
    expect(hb.metrics.activity_label).toBe("Scanning Inbox");
    expect(hb.metrics.is_private).toBe(true);

    const st = deriveWorkshopState(chiefSnap!);
    expect(st.aivaChiefActive).toBe(true);
    expect(st.aivaChiefPrivate).toBe(true);

    // Chief telemetry carries only whitelisted metadata — never stdout/stderr
    const chiefTel = chiefSnap!.telemetry.filter((t) => t.source_agent === "aiva_chief");
    expect(chiefTel.length).toBeGreaterThan(0);
    expect(chiefTel.every((t) => !t.raw_payload.stdout && !t.raw_payload.stderr)).toBe(true);
  });

  it("every demo snapshot (initial + each step) carries an aiva_chief heartbeat", () => {
    let state = createInitialDemoState();
    expect(state.heartbeats.aiva_chief.status).toBe("idle");
    for (const step of DEMO_STEPS) {
      state = step.apply(state);
      expect(state.heartbeats.aiva_chief).toBeDefined();
    }
  });
});
