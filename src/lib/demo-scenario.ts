import type {
  AgentTask,
  AgentTelemetry,
  HudSnapshot,
  MissionStep,
  TaskActionType,
} from "./types";

export interface DemoStep {
  delayMs: number;
  label: string;
  apply: (prev: HudSnapshot) => HudSnapshot;
}

export function createInitialDemoState(): HudSnapshot {
  const now = new Date().toISOString();
  return {
    tasks: [],
    telemetry: [],
    heartbeats: {
      antigravity: {
        agent_name: "antigravity",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 42, rule_alerts_count: 0, conversation_id: "demo-session" },
        last_seen_at: now,
      },
      aiva: {
        agent_name: "aiva",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 42, active_pid: null, rule_alerts_count: 0 },
        last_seen_at: now,
      },
      aiva_chief: {
        agent_name: "aiva_chief",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 42, rule_alerts_count: 0, session_source: "opencode_desktop" },
        last_seen_at: now,
      },
      aiva_qa: {
        agent_name: "aiva_qa",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 42, active_pid: null, rule_alerts_count: 0 },
        last_seen_at: now,
      },
      aiva_critic: {
        agent_name: "aiva_critic",
        status: "idle",
        current_task_id: null,
        metrics: { ram_used_pct: 42, active_pid: null, rule_alerts_count: 0 },
        last_seen_at: now,
      },
    },
    maxTelemetryId: 0,
    serverTime: now,
  };
}

function appendTel(
  prev: HudSnapshot,
  entry: Omit<AgentTelemetry, "id" | "created_at">
): { telemetry: AgentTelemetry[]; maxTelemetryId: number } {
  const nextId = prev.maxTelemetryId + 1;
  const item: AgentTelemetry = {
    ...entry,
    id: nextId,
    created_at: new Date().toISOString(),
  };
  return {
    telemetry: [...prev.telemetry, item].slice(-200),
    maxTelemetryId: nextId,
  };
}

function upsertTask(tasks: AgentTask[], task: AgentTask): AgentTask[] {
  const idx = tasks.findIndex((t) => t.id === task.id);
  if (idx === -1) return [task, ...tasks];
  const copy = [...tasks];
  copy[idx] = task;
  return copy;
}

const MISSION_FOCUS = "ส่งมอบ OnSite Parallel Testing Kit ให้ผ่าน QA ก่อน Deploy";
const MISSION_TITLES = [
  "วางแผน & ตรวจสเปก CPN/SDR",
  "Critic 2nd Opinion ที่โต๊ะ Blueprint",
  "AIVA Build + QA Audit",
  "อนุมัติคำสั่งเสี่ยง & Sign-off",
];

function missionSteps(statuses: MissionStep["status"][]): MissionStep[] {
  return MISSION_TITLES.map((title, i) => ({ title, status: statuses[i] }));
}

export const DEMO_STEPS: DemoStep[] = [
  {
    delayMs: 300,
    label: "Antigravity Solo Plan",
    apply: (prev) => {
      const now = new Date().toISOString();
      const task: AgentTask = {
        id: "demo-plan-1",
        parent_task_id: null,
        title: "วิเคราะห์สคริปต์ CPN/SDR และตรวจสอบ Global Rules",
        executor: "antigravity",
        tool_category: "plan",
        command_payload: "inspect OnSite_Parallel_Testing_Kit/00_Config/onsite-config.ps1",
        status: "running",
        risk_level: "low",
        matched_rules: [],
        pid: null,
        started_at: now,
        finished_at: null,
        duration_ms: 420,
      };
      const tel = appendTel(prev, {
        task_id: task.id,
        source_agent: "antigravity",
        target_agent: "antigravity",
        event_type: "solo_work",
        speech_summary: "กำลังวางแผนและตรวจสเปก CPN/SDR ก่อนส่งต่อให้ AIVA",
        raw_payload: { tokens_in: 1850, tokens_out: 210 },
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(prev.tasks, task),
        heartbeats: {
          ...prev.heartbeats,
          antigravity: {
            ...prev.heartbeats.antigravity,
            status: "working",
            current_task_id: task.id,
            metrics: {
              ...prev.heartbeats.antigravity.metrics,
              active_tool: "plan",
              mission_focus: MISSION_FOCUS,
              mission_steps: missionSteps(["in_progress", "pending", "pending", "pending"]),
            },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 1800,
    label: "Antigravity Solo Build (Direct Execution)",
    apply: (prev) => {
      const now = new Date().toISOString();
      const tasks = prev.tasks.map((t) =>
        t.id === "demo-plan-1"
          ? { ...t, status: "completed" as const, finished_at: now, duration_ms: 950 }
          : t
      );
      const soloBuildTask: AgentTask = {
        id: "demo-ag-solo-1",
        parent_task_id: "demo-plan-1",
        title: "Antigravity ลงมือแก้โค้ดและรัน Unit Test เอง (ไม่ Assign AIVA)",
        executor: "antigravity",
        tool_category: "script",
        command_payload: "vitest run src/lib/__tests__/workshop-state.test.ts",
        status: "running",
        risk_level: "low",
        matched_rules: [],
        pid: null,
        started_at: now,
        finished_at: null,
        duration_ms: 680,
      };
      const tel = appendTel(prev, {
        task_id: soloBuildTask.id,
        source_agent: "antigravity",
        target_agent: "antigravity",
        event_type: "solo_work",
        speech_summary: "Antigravity เดินเข้าแท่นกลาง เชื่อมประกอบและรัน Unit Test เอง (AIVA Standby)",
        raw_payload: { stdout: "PASS src/lib/__tests__/workshop-state.test.ts (7 tests)" },
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(tasks, soloBuildTask),
        heartbeats: {
          ...prev.heartbeats,
          antigravity: {
            ...prev.heartbeats.antigravity,
            status: "working",
            current_task_id: soloBuildTask.id,
            metrics: {
              ...prev.heartbeats.antigravity.metrics,
              active_tool: "script",
              mission_steps: missionSteps(["done", "pending", "pending", "pending"]),
            },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 1800,
    label: "Critic Brainstorming Huddle (2nd Opinion)",
    apply: (prev) => {
      const now = new Date().toISOString();
      const criticTask: AgentTask = {
        id: "demo-critic-1",
        parent_task_id: "demo-plan-1",
        title: "AIVA Critic ขอฮuddle ที่โต๊ะ Blueprint ให้มุมมองที่สองก่อนส่งเข้าสายพาน",
        executor: "aiva_critic",
        tool_category: "plan",
        command_payload: "invoke-aiva.ps1 -Role Critic -TaskPrompt 'Second opinion on CPN/SDR plan'",
        status: "running",
        risk_level: "low",
        matched_rules: [],
        pid: 17301,
        started_at: now,
        finished_at: null,
        duration_ms: null,
      };
      const tel = appendTel(prev, {
        task_id: criticTask.id,
        source_agent: "antigravity",
        target_agent: "aiva_critic",
        event_type: "dialogue",
        speech_summary: "เรียก AIVA Critic (หมวกม่วง) มาดู Blueprint ด้วยกัน ขอ 2nd Opinion",
        raw_payload: { latency_ms: 9 },
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(prev.tasks, criticTask),
        heartbeats: {
          ...prev.heartbeats,
          antigravity: {
            ...prev.heartbeats.antigravity,
            status: "working",
            metrics: {
              ...prev.heartbeats.antigravity.metrics,
              active_tool: "plan",
              mission_steps: missionSteps(["done", "in_progress", "pending", "pending"]),
            },
            last_seen_at: now,
          },
          aiva_critic: {
            ...prev.heartbeats.aiva_critic,
            status: "working",
            current_task_id: criticTask.id,
            metrics: { ...prev.heartbeats.aiva_critic.metrics, active_tool: "plan", active_pid: 17301 },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 2200,
    label: "Handoff to AIVA",
    apply: (prev) => {
      const now = new Date().toISOString();
      const tasks = prev.tasks.map((t) =>
        t.id === "demo-ag-solo-1"
          ? { ...t, status: "completed" as const, finished_at: now, duration_ms: 1120 }
          : t
      );
      const aivaTask: AgentTask = {
        id: "demo-aiva-1",
        parent_task_id: "demo-plan-1",
        title: "รันตรวจสอบ AST และขนาดสคริปต์ Web UI (< 10 KB)",
        executor: "aiva",
        tool_category: "script",
        command_payload: "powershell -NoProfile -File D:\\rut956\\_tools\\verify-onsite-kit-updates.ps1",
        status: "running",
        risk_level: "low",
        matched_rules: [],
        pid: 18420,
        started_at: now,
        finished_at: null,
        duration_ms: null,
      };
      const tel = appendTel(prev, {
        task_id: aivaTask.id,
        source_agent: "antigravity",
        target_agent: "aiva",
        event_type: "handoff",
        speech_summary: "ส่งงานให้ AIVA ตรวจ syntax และขนาดไฟล์ทั้งหมด",
        raw_payload: { latency_ms: 18, pid: 18420, working_dir: "D:\\rut956" },
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(tasks, aivaTask),
        heartbeats: {
          ...prev.heartbeats,
          antigravity: {
            ...prev.heartbeats.antigravity,
            status: "idle",
            metrics: {
              ...prev.heartbeats.antigravity.metrics,
              mission_steps: missionSteps(["done", "done", "in_progress", "pending"]),
            },
            last_seen_at: now,
          },
          aiva: {
            ...prev.heartbeats.aiva,
            status: "working",
            current_task_id: aivaTask.id,
            metrics: { ...prev.heartbeats.aiva.metrics, active_pid: 18420, active_tool: "script", ram_used_pct: 48 },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 1600,
    label: "Global-Rule HIGH Risk Approval Pause",
    apply: (prev) => {
      const now = new Date().toISOString();
      const riskyTask: AgentTask = {
        id: "demo-risk-1",
        parent_task_id: "demo-aiva-1",
        title: "ลบไฟล์ชั่วคราวและรีเซ็ตการตั้งค่า (ตรวจพบคำสั่งเสี่ยง)",
        executor: "aiva",
        tool_category: "powershell",
        command_payload: "rm -rf /etc/config/onsite_backup && git push --force origin main",
        status: "awaiting_approval",
        risk_level: "high",
        matched_rules: [
          { id: "DATA-01", title: "Recursive Force Delete", severity: "high", reason: "Irreversible recursive deletion requires explicit approval" },
          { id: "DATA-04", title: "Git Force Push", severity: "high", reason: "Force pushing rewrites shared history" },
        ],
        pid: 18420,
        started_at: now,
        finished_at: null,
        duration_ms: null,
      };
      const tel = appendTel(prev, {
        task_id: riskyTask.id,
        source_agent: "guardrail",
        target_agent: "aiva",
        event_type: "rule_alert",
        speech_summary: "⚠ หยุดรอการอนุมัติ! พบคำสั่งล้ำเส้น Global Rule [DATA-01, DATA-04]",
        raw_payload: {
          rule_id: "DATA-01",
          risk_level: "high",
          pid: 18420,
          stderr: "[SECURITY RULE ALERT] Blocked recursive delete & force push — awaiting operator approval.",
        },
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(prev.tasks, riskyTask),
        heartbeats: {
          ...prev.heartbeats,
          aiva: {
            ...prev.heartbeats.aiva,
            status: "awaiting_approval",
            current_task_id: riskyTask.id,
            metrics: { ...prev.heartbeats.aiva.metrics, rule_alerts_count: 1, active_tool: "powershell" },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 2200,
    label: "AIVA Log Stream & Retry Recovery",
    apply: (prev) => {
      const now = new Date().toISOString();
      const tel = appendTel(prev, {
        task_id: "demo-aiva-1",
        source_agent: "aiva",
        target_agent: "aiva",
        event_type: "log_stream",
        speech_summary: "PASS 6/6 PowerShell AST | custom_script = 8,652 B (< 10 KB)",
        raw_payload: {
          pid: 18420,
          working_dir: "D:\\rut956",
          stdout: "=== [A] PowerShell AST parse: 6/6 PASS ===\n=== [B] Web-UI script size: 8,652 B PASS ===\n=== [E] Credential-free check: PASS ===",
          exit_code: 0,
        },
      });
      return {
        ...prev,
        ...tel,
        tasks: prev.tasks.map((t) =>
          t.id === "demo-aiva-1"
            ? { ...t, status: "completed" as const, finished_at: now, duration_ms: 2450 }
            : t
        ),
        serverTime: now,
      };
    },
  },
  {
    delayMs: 1500,
    label: "AIVA Chief Office Ops (OpenCode Desktop • Metadata-Only)",
    apply: (prev) => {
      const now = new Date().toISOString();
      const chiefTask: AgentTask = {
        id: "demo-chief-1",
        parent_task_id: null,
        title: "[office-ops] Scanning Inbox",
        executor: "aiva_chief",
        tool_category: "script",
        // Metadata-Only privacy: the payload column stays empty — commands are never stored
        command_payload: "",
        status: "running",
        risk_level: "low",
        matched_rules: [],
        pid: null,
        started_at: now,
        finished_at: null,
        duration_ms: null,
      };
      const tel = appendTel(prev, {
        task_id: chiefTask.id,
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
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(prev.tasks, chiefTask),
        heartbeats: {
          ...prev.heartbeats,
          aiva_chief: {
            ...prev.heartbeats.aiva_chief,
            status: "working",
            current_task_id: chiefTask.id,
            metrics: {
              ...prev.heartbeats.aiva_chief.metrics,
              session_source: "opencode_desktop",
              project_name: "office-ops",
              activity_label: "Scanning Inbox",
              is_private: true,
              session_id: "ses-demo-chief",
              awaiting_desktop_input: false,
              active_tool: "script",
            },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 1600,
    label: "AIVA QA Independent Audit",
    apply: (prev) => {
      const now = new Date().toISOString();
      const qaTask: AgentTask = {
        id: "demo-qa-1",
        parent_task_id: "demo-aiva-1",
        title: "AIVA QA ตรวจรับ AST + ทดสอบ Edge Cases (Read-Only)",
        executor: "aiva_qa",
        tool_category: "file",
        command_payload: "invoke-aiva.ps1 -Role QA -TaskPrompt 'Verify AST & 1-topic CDM config'",
        status: "running",
        risk_level: "low",
        matched_rules: [],
        pid: 19204,
        started_at: now,
        finished_at: null,
        duration_ms: 820,
      };
      const tel = appendTel(prev, {
        task_id: qaTask.id,
        source_agent: "antigravity",
        target_agent: "aiva_qa",
        event_type: "handoff",
        speech_summary: "ส่งงานให้ AIVA QA (หมวกเขียว) ตรวจรับอิสระแบบ Read-Only",
        raw_payload: { latency_ms: 12, pid: 19204 },
      });
      return {
        ...prev,
        ...tel,
        tasks: upsertTask(
          prev.tasks.map((t) =>
            t.id === "demo-critic-1"
              ? { ...t, status: "completed" as const, finished_at: now, duration_ms: 1650 }
              : t
          ),
          qaTask
        ),
        heartbeats: {
          ...prev.heartbeats,
          aiva_qa: {
            ...prev.heartbeats.aiva_qa,
            status: "working",
            current_task_id: qaTask.id,
            metrics: { ...prev.heartbeats.aiva_qa.metrics, active_tool: "file", active_pid: 19204 },
            last_seen_at: now,
          },
          aiva_critic: {
            ...prev.heartbeats.aiva_critic,
            status: "idle",
            current_task_id: null,
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
  {
    delayMs: 1800,
    label: "Mission Complete & Review",
    apply: (prev) => {
      const now = new Date().toISOString();
      const tel = appendTel(prev, {
        task_id: "demo-qa-1",
        source_agent: "aiva_qa",
        target_agent: "antigravity",
        event_type: "dialogue",
        speech_summary: "AIVA QA ตรวจรับครบทุกจุดแล้วครับ (100/100) — พร้อมใช้งานจริง!",
        raw_payload: { exit_code: 0, latency_ms: 14 },
      });
      const nextTasks = prev.tasks.map((t) =>
        t.id === "demo-qa-1" || t.id === "demo-risk-1" || t.id === "demo-chief-1"
          ? {
              ...t,
              status: "completed" as const,
              finished_at: now,
              duration_ms: t.id === "demo-qa-1" ? 1450 : t.id === "demo-chief-1" ? 2100 : 300,
            }
          : t
      );
      return {
        ...prev,
        ...tel,
        tasks: nextTasks,
        heartbeats: {
          ...prev.heartbeats,
          antigravity: {
            ...prev.heartbeats.antigravity,
            status: "idle",
            metrics: {
              ...prev.heartbeats.antigravity.metrics,
              mission_steps: missionSteps(["done", "done", "done", "done"]),
            },
            last_seen_at: now,
          },
          aiva: {
            ...prev.heartbeats.aiva,
            status: nextTasks.some((t) => t.status === "awaiting_approval")
              ? "awaiting_approval"
              : "idle",
            last_seen_at: now,
          },
          aiva_qa: { ...prev.heartbeats.aiva_qa, status: "idle", last_seen_at: now },
          aiva_chief: {
            ...prev.heartbeats.aiva_chief,
            status: "idle",
            current_task_id: null,
            metrics: { ...prev.heartbeats.aiva_chief.metrics, awaiting_desktop_input: false },
            last_seen_at: now,
          },
        },
        serverTime: now,
      };
    },
  },
];

export function applyDemoAction(
  state: HudSnapshot,
  taskId: string,
  action: TaskActionType,
  editedPayload?: string
): HudSnapshot {
  const now = new Date().toISOString();
  const target = state.tasks.find((t) => t.id === taskId);
  if (!target) return state;

  let nextStatus = target.status;
  let nextPayload = target.command_payload;
  let summary = "";

  if (action === "approve") {
    nextStatus = "completed";
    summary = "Operator approved task (DEMO in-memory)";
  } else if (action === "edit") {
    nextStatus = "completed";
    if (editedPayload && editedPayload.trim()) nextPayload = editedPayload;
    summary = "Operator edited command & approved (DEMO in-memory)";
  } else if (action === "reject") {
    nextStatus = "rejected";
    summary = "Operator rejected high-risk command (DEMO in-memory)";
  } else if (action === "kill") {
    nextStatus = "killed";
    summary = "Operator Force Killed process tree (DEMO in-memory)";
  }

  const nextTasks = state.tasks.map((t) =>
    t.id === taskId
      ? { ...t, status: nextStatus, command_payload: nextPayload, finished_at: now }
      : t
  );

  const tel = appendTel(state, {
    task_id: taskId,
    source_agent: "user",
    target_agent: target.executor,
    event_type: "dialogue",
    speech_summary: summary,
    raw_payload: { stdout: `[DEMO ACTION] ${action.toUpperCase()} -> ${nextStatus}` },
  });

  return {
    ...state,
    ...tel,
    tasks: nextTasks,
    heartbeats: {
      ...state.heartbeats,
      [target.executor]: {
        ...state.heartbeats[target.executor],
        status: nextStatus === "killed" ? "error" : "idle",
        last_seen_at: now,
      },
    },
    serverTime: now,
  };
}
