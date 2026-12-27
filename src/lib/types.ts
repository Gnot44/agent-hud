export type AgentName = "antigravity" | "aiva" | "aiva_chief" | "aiva_qa" | "aiva_critic";
export type SourceAgent = AgentName | "user" | "guardrail";
export type TargetAgent = AgentName | "user";

export type ToolCategory =
  | "plan"
  | "sql"
  | "api"
  | "powershell"
  | "script"
  | "file"
  | "network"
  | "deploy";

export type TaskStatus =
  | "pending"
  | "awaiting_approval"
  | "running"
  | "completed"
  | "failed"
  | "rejected"
  | "killed";

export type RiskLevel = "low" | "medium" | "high";

export type EventType =
  | "solo_work"
  | "handoff"
  | "dialogue"
  | "log_stream"
  | "approval_req"
  | "rule_alert"
  | "error";

export type HeartbeatStatus =
  | "idle"
  | "working"
  | "awaiting_approval"
  | "error"
  | "offline";

export type TaskActionType = "approve" | "edit" | "reject" | "kill";

export interface MatchedRule {
  id: string;
  title: string;
  severity: "medium" | "high";
  reason?: string;
}

export interface AgentTask {
  id: string;
  parent_task_id: string | null;
  title: string;
  executor: AgentName;
  tool_category: ToolCategory;
  command_payload: string;
  status: TaskStatus;
  risk_level: RiskLevel;
  matched_rules: MatchedRule[];
  pid: number | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  bot_id?: string | null;
}

export interface TelemetryPayload {
  stdout?: string;
  stderr?: string;
  pid?: number;
  exit_code?: number;
  working_dir?: string;
  rule_id?: string;
  risk_level?: RiskLevel;
  latency_ms?: number;
  tokens_in?: number;
  tokens_out?: number;
  project_name?: string | null;
  activity_label?: string | null;
  session_source?: "antigravity" | "opencode_desktop" | null;
  is_private?: boolean;
  bot_id?: string | null;
}

export interface AgentTelemetry {
  id: number;
  task_id: string | null;
  source_agent: SourceAgent;
  target_agent: TargetAgent;
  event_type: EventType;
  speech_summary: string;
  raw_payload: TelemetryPayload;
  created_at: string;
}

export interface MissionStep {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

export interface HeartbeatMetrics {
  ram_used_pct?: number;
  cpu_pct?: number;
  active_pid?: number | null;
  rule_alerts_count?: number;
  db_latency_ms?: number;
  active_tool?: ToolCategory | null;
  conversation_id?: string | null;
  last_error?: string | null;
  server_reachable?: boolean;
  server_url?: string | null;
  fallback_mode?: "antigravity_solo" | null;
  mission_steps?: MissionStep[];
  mission_focus?: string | null;
  session_source?: "antigravity" | "opencode_desktop" | null;
  project_name?: string | null;
  activity_label?: string | null;
  is_private?: boolean;
  session_id?: string | null;
  awaiting_desktop_input?: boolean;
}

export interface AgentHeartbeat {
  agent_name: AgentName;
  status: HeartbeatStatus;
  current_task_id: string | null;
  metrics: HeartbeatMetrics;
  last_seen_at: string;
}

export type MissionSourceChannel = "orbit_ui" | "antigravity" | "opencode";

export type MissionLifecycleStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "killed";

export interface WikiRecalledNoteMeta {
  id: string;
  slug?: string;
  title: string;
  project: string;
  type: string;
  privacy_tier: "local_only" | "cloud_safe";
  hop: 0 | 1;
}

export type SaveAdviceDestination = "wiki" | "skill" | "note";

export interface MissionSaveAdvice {
  destination: SaveAdviceDestination;
  /** For `wiki`: one of `fact | decision | pricing | spec | competitor | playbook`. */
  wiki_type?: string;
  /** For `skill`: suggested kebab-case skill slug. */
  skill_slug?: string;
  title: string;
  reason: string;
}

export interface MissionTrailStep {
  step: number;
  kind: "lead_plan" | "consult" | "synthesize" | "ide_rollup";
  actor: string;
  model?: string | null;
  status: "running" | "done" | "failed";
  summary: string;
  question?: string | null;
  answer?: string | null;
  recalled_notes?: WikiRecalledNoteMeta[];
  recalled_count?: number;
  local_tainted?: boolean;
  save_advice?: MissionSaveAdvice | null;
  started_at?: string;
  finished_at?: string | null;
}

export interface MissionNextHandoff {
  target: string;
  reason: string;
}

export interface AgentMission {
  id: string;
  root_task_id: string | null;
  source_channel: MissionSourceChannel;
  title: string;
  user_prompt: string;
  lead_target: string;
  lead_bot_id: string | null;
  lead_executor: AgentName;
  lead_model: string;
  project_name: string | null;
  working_dir: string;
  auto_consult: boolean;
  status: MissionLifecycleStatus;
  current_step: number;
  total_steps: number;
  step_label: string;
  steps: MissionTrailStep[];
  report_md: string;
  next_handoffs: MissionNextHandoff[];
  is_private: boolean;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
}

export interface HudSnapshot {
  tasks: AgentTask[];
  telemetry: AgentTelemetry[];
  heartbeats: Record<AgentName, AgentHeartbeat>;
  maxTelemetryId: number;
  serverTime: string;
  roleConfigs?: Record<string, string>;
  scoreSummary?: Record<string, { avgScore: number; count: number }>;
  missions?: AgentMission[];
}

export type RoutineScheduleKind = "daily" | "weekdays" | "weekly" | "interval";

/** Phase C C.2: paused-by-default scheduled routine row. */
export interface AgentRoutine {
  id: string;
  name: string;
  target: string;
  prompt: string;
  working_dir: string;
  schedule_kind: RoutineScheduleKind;
  time_hm: string;
  weekday: number;
  interval_minutes: number;
  enabled: boolean;
  is_private: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string | null;
  last_task_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Active mobile session row (Phase B B.1a pairing). session_id_hash is never exposed. */
export interface MobileSessionInfo {
  idPrefix: string;
  device_label: string;
  client_ip: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
}
