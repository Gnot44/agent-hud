-- Agent HUD Local SQLite Schema (WAL Mode, Neon PostgreSQL-Compatible Naming)
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  parent_task_id TEXT NULL REFERENCES agent_tasks(id),
  title TEXT NOT NULL,
  executor TEXT NOT NULL CHECK (executor IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic')),
  tool_category TEXT NOT NULL CHECK (tool_category IN ('plan', 'sql', 'api', 'powershell', 'script', 'file', 'network', 'deploy')),
  command_payload TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'awaiting_approval', 'running', 'completed', 'failed', 'rejected', 'killed')),
  risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
  matched_rules TEXT NOT NULL DEFAULT '[]',
  pid INTEGER NULL,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT NULL,
  duration_ms INTEGER NULL,
  bot_id TEXT NULL
);

CREATE TABLE IF NOT EXISTS agent_telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NULL REFERENCES agent_tasks(id),
  source_agent TEXT NOT NULL CHECK (source_agent IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic', 'user', 'guardrail')),
  target_agent TEXT NOT NULL CHECK (target_agent IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic', 'user')),
  event_type TEXT NOT NULL CHECK (event_type IN ('solo_work', 'handoff', 'dialogue', 'log_stream', 'approval_req', 'rule_alert', 'error')),
  speech_summary TEXT NOT NULL DEFAULT '',
  raw_payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS agent_heartbeats (
  agent_name TEXT PRIMARY KEY CHECK (agent_name IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic')),
  status TEXT NOT NULL CHECK (status IN ('idle', 'working', 'awaiting_approval', 'error', 'offline')),
  current_task_id TEXT NULL,
  metrics TEXT NOT NULL DEFAULT '{}',
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS agent_role_configs (
  role_key TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  local_only INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Soft task_id (NO hard REFERENCES): prune_old_rows must never fail on FK enforcement
CREATE TABLE IF NOT EXISTS agent_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NULL,
  role TEXT NOT NULL,
  bot_id TEXT NULL,
  project_name TEXT NULL,
  model TEXT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  note TEXT NOT NULL DEFAULT '',
  is_private INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Soft task_id (NO hard REFERENCES): turn snapshots survive task pruning for audit/undo
CREATE TABLE IF NOT EXISTS agent_turn_snapshots (
  id TEXT PRIMARY KEY,
  task_id TEXT NULL,
  executor TEXT NOT NULL,
  bot_id TEXT NULL,
  project_name TEXT NOT NULL,
  project_dir TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  file_count INTEGER NOT NULL DEFAULT 0,
  lines_added INTEGER NOT NULL DEFAULT 0,
  lines_deleted INTEGER NOT NULL DEFAULT 0,
  files_json TEXT NOT NULL DEFAULT '[]',
  diff_preview TEXT NOT NULL DEFAULT '',
  backups_json TEXT NOT NULL DEFAULT '{}',
  undoable INTEGER NOT NULL DEFAULT 0,
  undo_reason TEXT NOT NULL DEFAULT '',
  reverted_at TEXT NULL,
  created_at TEXT NOT NULL
);

-- Mobile pairing & session tables (Phase B B.1a): additive, FK-free
CREATE TABLE IF NOT EXISTS agent_pairing_tokens (
  token_hash TEXT PRIMARY KEY,
  short_code TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_mobile_sessions (
  session_id_hash TEXT PRIMARY KEY,
  device_label TEXT NOT NULL,
  client_ip TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_pair_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_ip TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  succeeded INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_pair_attempts_ip_time ON agent_pair_attempts(client_ip, attempted_at DESC);

CREATE INDEX IF NOT EXISTS idx_telemetry_task_id ON agent_telemetry(task_id);
CREATE INDEX IF NOT EXISTS idx_telemetry_created ON agent_telemetry(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON agent_tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_started ON agent_tasks(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_scores_role ON agent_scores(role);
CREATE INDEX IF NOT EXISTS idx_scores_created ON agent_scores(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_turn_snapshots_created ON agent_turn_snapshots(created_at DESC);

-- Phase C C.2: agent routines (Paused-by-Default scheduler; additive, FK-free)
CREATE TABLE IF NOT EXISTS agent_routines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  target TEXT NOT NULL,
  prompt TEXT NOT NULL,
  working_dir TEXT NOT NULL DEFAULT '',
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('daily', 'weekdays', 'weekly', 'interval')),
  time_hm TEXT NOT NULL DEFAULT '08:30',
  weekday INTEGER NOT NULL DEFAULT 1,
  interval_minutes INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 0,
  is_private INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  next_run_at TEXT,
  last_status TEXT,
  last_task_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_routines_due ON agent_routines(enabled, next_run_at);

-- Round 11: Autonomous Lead-Consult Missions & Deliverable Reports (additive, FK-free)
CREATE TABLE IF NOT EXISTS agent_missions (
  id TEXT PRIMARY KEY,
  root_task_id TEXT NULL,
  source_channel TEXT NOT NULL DEFAULT 'orbit_ui' CHECK (source_channel IN ('orbit_ui', 'antigravity', 'opencode')),
  title TEXT NOT NULL,
  user_prompt TEXT NOT NULL DEFAULT '',
  lead_target TEXT NOT NULL,
  lead_bot_id TEXT NULL,
  lead_executor TEXT NOT NULL,
  lead_model TEXT NOT NULL DEFAULT '',
  project_name TEXT NULL,
  working_dir TEXT NOT NULL DEFAULT '',
  auto_consult INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('running', 'awaiting_approval', 'completed', 'failed', 'killed')),
  current_step INTEGER NOT NULL DEFAULT 1,
  total_steps INTEGER NOT NULL DEFAULT 1,
  step_label TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  report_md TEXT NOT NULL DEFAULT '',
  next_handoffs_json TEXT NOT NULL DEFAULT '[]',
  is_private INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT NULL,
  duration_ms INTEGER NULL
);

CREATE INDEX IF NOT EXISTS idx_missions_started ON agent_missions(started_at DESC);
