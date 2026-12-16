# Agent HUD — Hybrid Tactical Multi-Agent Observability & Global-Rule Guardrail Dashboard

- **Date:** 2026-11-26
- **Project Directory:** `D:\agent-hud` (standalone repo, separate from `D:\rut956`)
- **Scope Size:** Project (Next.js App Router Frontend/API + Local SQLite + Python Live Collector/Guardrail)

---

## 1. Intent & Why

The user runs a two-agent workflow daily on a corporate Windows PC protected by **WatchGuard EDR (WES 360)**:
- **Antigravity (Cloud Orchestrator / Planner)** — plans, reviews, and delegates tasks.
- **AIVA (Local AI Worker via `opencode-cli.exe`)** — executes local commands, edits files, runs scripts, and connects to devices.

Reading raw terminal output or JSONL transcripts while both agents work makes it hard to see at a glance:
1. What each agent is doing right now and how work is being handed off.
2. Whether any queued or running command is about to violate **Global Corporate WatchGuard EDR Security Rules** (e.g., forbidden PowerShell patterns, temp scripts, ping sweeps, `route.exe`, unapproved destructive actions).

This project delivers a **lightweight, low-RAM, real-time Hybrid Tactical Anime HUD** running on `http://localhost:3000` (started via `npm` scripts — **no `.bat` files**) backed by **100% local SQLite** so corporate commands, IPs, and logs never leave the machine.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Real-Time Live Visibility:** Show Antigravity (Left) and AIVA (Right) live status, current tool category, speech summary, handoff orb, and execution waterfall timeline with < 1.5s latency.
- **Global-Rule / WatchGuard EDR Guardrail:** Scan commands and prompts against a configurable JSON ruleset (`rules/global-rules.json`) and surface `SAFE` / `MEDIUM` / `HIGH` alerts immediately, with a Human-in-the-Loop **Approval Gate** (`Approve`, `Edit & Run`, `Reject`) and live **Force Kill** (`taskkill /PID <pid> /T /F`) for active AIVA processes.
- **Low-RAM Anime Visual Clarity:** Stylized 2D SVG Chibi characters with crisp state poses and lightweight CSS transitions (no heavy particle loops or WebGL) so the dashboard can stay open all day.
- **Zero-Setup Demo Simulator:** Built-in **"Simulate Scenario"** button that replays a full multi-agent sequence (Solo Plan -> Handoff -> Global-Rule High-Risk Pause -> Approval -> Script Run -> Error/Retry -> Completion) without needing live agent activity.
- **Local-Only Privacy:** All telemetry stored in local SQLite (`D:\agent-hud\data\agent_hud.db`, WAL mode). Zero cloud uploads.

### Non-Goals
- No cloud hosting or Neon PostgreSQL connection in v1 (schema remains PostgreSQL-compatible in naming so optional future sync is straightforward).
- No `.bat` launcher scripts — everything runs cleanly via `npm run dev` / `npm run start` / `npm run hud` on `localhost`.
- No remote multi-user authentication (local single-user workstation dashboard).

### Anti-Goals (Failure even if technically working)
- High RAM/CPU usage from heavy Framer Motion particle effects or uncontrolled polling.
- Triggering WatchGuard EDR (`Goodware program blocked` / `Smart ARP`) from the collector or guardrail scanner itself (e.g., forbidden strings must live in `rules/global-rules.json` read by Python/Node, never interpolated into `powershell.exe` command-line arguments).
- Breaking or slowing down normal Antigravity / AIVA runs when the HUD is closed (collector hook must fail-open / non-blocking when HUD is offline, except when explicit approval gate mode is enabled).

---

## 3. Constraints

1. **Corporate WatchGuard EDR Compliance:**
   - Never pass forbidden AMSI keywords into `powershell.exe` command lines, prompts, or comments.
   - Store guardrail detection regexes in `rules/global-rules.json` (Base64 or split-token pattern metadata optional if needed; evaluated purely inside Python/Node memory).
   - Never write temporary `.ps1` / `.sh` / `.exe` files into `$env:TEMP`.
   - Never run multi-IP/port ping sweeps.
2. **Low RAM Footprint:**
   - Use **Server-Sent Events (SSE)** (`/api/stream`) or light 1.5s polling with delta `since_id` (capped to last 200 log rows in browser state) so browser memory stays flat.
   - Use SVG + CSS keyframe/transform transitions (and minimal Framer Motion only for discrete state changes like Task Orb handoff or modal reveal — zero `requestAnimationFrame` particle loops).
3. **No `.bat` Files:**
   - Single entry point via `package.json` scripts (e.g., `npm run hud` starts Next.js on `http://localhost:3000` and `python collector/aiva_monitor.py` concurrently via Node `child_process` / `concurrently`).
4. **Windows UTF-8 Support:**
   - All Python subprocesses and log readers enforce UTF-8 (`PYTHONIOENCODING=utf-8`, Thai text renders cleanly in Speech Bubbles and Terminal).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **Approach 1: Single-Process Python (`FastAPI` + Static HTML/SVG + SQLite)** | One Python process (~40–60 MB RAM) serves API, SSE, and static HUD. | Lowest RAM, but doesn't use Next.js / TypeScript / shadcn/ui and harder to scale UI modularity. | Not chosen |
| **Approach 2: Next.js (App Router, TS, Tailwind, shadcn/ui) + Local SQLite + Python Collector (`aiva_monitor.py`)** | Next.js serves the Hybrid Tactical HUD & API on `http://localhost:3000`; lightweight Python collector tails Antigravity transcripts + monitors `invoke-aiva.ps1` / `opencode-cli.exe` and writes to local SQLite (WAL). Started via `npm` scripts (no `.bat`). | Slightly higher RAM (~150–250 MB in prod mode) than pure Python, but matches the exact Next.js/TS/shadcn stack and keeps UI components clean and extensible. | **Chosen by User** |

---

## 5. System Architecture & Data Flow

```text
+-----------------------------------+       +-----------------------------------+
| Antigravity (Cloud Orchestrator)  |       | AIVA (Local AI via opencode-cli)  |
|  ~/.gemini/antigravity/brain/     |       |  invoke-aiva.ps1 / opencode-cli   |
|  <conv>/...logs/transcript.jsonl  |       |  stdout/stderr + PID              |
+-----------------+-----------------+       +-----------------+-----------------+
                  | (read-only tail)                          | (stdout/stderr + gate)
                  v                                           v
         +-------------------------------------------------------------+
         |  Python Collector & Guardrail (collector/aiva_monitor.py)   |
         |  - Tails latest transcript.jsonl (tool calls, handoffs)     |
         |  - Evaluates commands vs rules/global-rules.json            |
         |  - Updates agent_heartbeats every 5s (RAM %, status)        |
         |  - Watches task status='killed' -> taskkill /PID <p> /T /F  |
         |  - Optional pre-run gate for invoke-aiva wrapper            |
         +------------------------------+------------------------------+
                                        | SQLite WAL (500ms batched writes)
                                        v
                     +------------------------------------+
                     |  Local SQLite (data/agent_hud.db)  |
                     |  - agent_tasks                     |
                     |  - agent_telemetry                 |
                     |  - agent_heartbeats                |
                     +------------------+-----------------+
                                        | better-sqlite3 (read/write)
                                        v
         +-------------------------------------------------------------+
         |  Next.js App Router (http://localhost:3000)                 |
         |  - GET  /api/telemetry?since_id=...&agent=...               |
         |  - GET  /api/stream (SSE live push every 500ms on change)   |
         |  - POST /api/tasks/[id]/action (approve|edit|reject|kill)   |
         |  - Hybrid Tactical HUD UI (Top 35% Stage / Bottom 65% Deck) |
         +-------------------------------------------------------------+
```

---

## 6. Database Schema (`db/schema.sql` — SQLite WAL, Neon-Compatible Naming)

1. **`agent_tasks`**
   - `id` TEXT PRIMARY KEY (UUID)
   - `parent_task_id` TEXT NULL (self-reference for subtasks)
   - `title` TEXT NOT NULL
   - `executor` TEXT CHECK (`'antigravity' | 'aiva'`) — UI aliases: `Antigravity (Cloud)` / `AIVA (Local AI)`
   - `tool_category` TEXT CHECK (`'plan' | 'sql' | 'api' | 'powershell' | 'script' | 'file' | 'network' | 'deploy'`)
   - `command_payload` TEXT
   - `status` TEXT CHECK (`'pending' | 'awaiting_approval' | 'running' | 'completed' | 'failed' | 'rejected' | 'killed'`)
   - `risk_level` TEXT CHECK (`'low' | 'medium' | 'high'`)
   - `matched_rules` TEXT (JSON array of triggered Global Rule IDs, e.g. `["EDR-01", "NET-04"]`)
   - `pid` INTEGER NULL (tracked Windows process ID for Force Kill)
   - `started_at` TEXT, `finished_at` TEXT, `duration_ms` INTEGER
2. **`agent_telemetry`**
   - `id` INTEGER PRIMARY KEY AUTOINCREMENT
   - `task_id` TEXT NULL REFERENCES `agent_tasks(id)`
   - `source_agent` TEXT CHECK (`'antigravity' | 'aiva' | 'user' | 'guardrail'`)
   - `target_agent` TEXT CHECK (`'antigravity' | 'aiva' | 'user'`)
   - `event_type` TEXT CHECK (`'solo_work' | 'handoff' | 'dialogue' | 'log_stream' | 'approval_req' | 'rule_alert' | 'error'`)
   - `speech_summary` TEXT (concise 1-line Thai/English summary for speech bubble)
   - `raw_payload` TEXT (JSON: `stdout`, `stderr`, `pid`, `exit_code`, `working_dir`, `rule_id`, `risk_level`, `latency_ms`)
   - `created_at` TEXT DEFAULT CURRENT_TIMESTAMP
3. **`agent_heartbeats`**
   - `agent_name` TEXT PRIMARY KEY (`'antigravity' | 'aiva'`)
   - `status` TEXT CHECK (`'idle' | 'working' | 'awaiting_approval' | 'error' | 'offline'`)
   - `current_task_id` TEXT NULL
   - `metrics` TEXT (JSON: `ram_used_pct`, `cpu_pct`, `active_pid`, `rule_alerts_count`, `db_latency_ms`)
   - `last_seen_at` TEXT

---

## 7. Frontend Design (Hybrid Tactical HUD — Low-RAM Edition)

Dark-mode Tactical Anime Dev Studio palette (`#0B0F17` canvas, `#121826` panels, cyan `#22D3EE` for Antigravity, amber/orange `#F59E0B` for AIVA, emerald `#10B981` for SAFE, rose `#F43F5E` for HIGH RISK / STDERR).

### Top Section (35% Viewport Height): 2D Interactive Anime Stage
- **Left Character (`Antigravity` — Cloud Orchestrator):** Chibi SVG at a holographic command desk. States: `idle`, `planning` (soft cyan ring), `reviewing`, `handoff` (launches Task Orb), `alert`.
- **Right Character (`AIVA` — Local Executor):** Chibi SVG at a multi-monitor workstation. Tool-specific clean SVG pose swaps (zero heavy particle loops):
  - `powershell`: Mechanical keyboard glow + blue/orange status bar
  - `script`: Wrench/code gear icon
  - `file`: Document/folder scan icon
  - `network`: Radar pulse ring (simple CSS `@keyframes`)
  - `deploy`: Shield/anvil badge with progress bar
  - `awaiting_approval`: Pauses and holds up pulsing `!` warning card
  - `error` / `rule_alert`: Red HUD border flash + floating `Exit Code` / `RULE ALERT` badge
- **Agent-to-Agent Choreography:** Concise 1-line **Speech Bubbles** (`speech_summary`) + single lightweight CSS-animated **Task Orb** crossing between characters on `handoff`.
- **Top RPG Health / Status Bars:**
  - Left (Antigravity): Connection status, active conversation, tasks delegated, Guardrail status (`SAFE` / `ALERT`).
  - Right (AIVA): Online/Offline heartbeat, System RAM %, active PID, current tool category.
- **Click-to-Inspect:** Clicking either character filters the bottom console to that agent.
- **Header Controls:** Mode toggle (`LIVE` vs `DEMO`), **"Simulate Scenario"** button (replays full sequence including a Global Rule violation pause), and **"Clear View"** button.

### Bottom Section (65% Viewport Height): Deep Monitoring & Control Deck
1. **Execution Waterfall (Dual-Lane Timeline):** Parallel tracks for `Antigravity` and `AIVA` showing solo blocks, handoff connectors, risk color-coding, and `duration_ms`.
2. **Global-Rule Guardrail & Approval Gate Panel:**
   - Highlights any `awaiting_approval` or `rule_alert` item with matched Global Rule ID, Risk Badge (`HIGH` / `MEDIUM`), and syntax-highlighted command payload.
   - Actions: **Approve**, **Edit & Run**, **Reject**, plus **Force Kill** button for any `running` task with an active PID.
3. **Split-Stream Terminal:**
   - Color-coded `STDOUT` (emerald/slate) and `STDERR` (rose) with `PID`, `Working Dir`, `Exit Code`, and timestamps.
   - Capped ring buffer (latest 200 entries) to keep browser RAM flat.

---

## 8. Python Collector & Guardrail (`collector/aiva_monitor.py`)

1. **Integration Boundary (v1 — Decided by User: Passive Monitor + Force Kill):**
   - **Zero edits** to existing `invoke-aiva.ps1` or `invoke-aiva-opencode.ps1`.
   - Collector passively tails live Antigravity transcripts and task logs, emits real-time `rule_alert` events on Global Rule matches, and executes real **Force Kill** (`taskkill /PID <pid> /T /F`) on active `opencode-cli.exe` processes when requested from the HUD.
   - Full interactive **Approval Gate** (`Approve` / `Edit & Run` / `Reject`) is available in the built-in **DEMO Simulator** (and ready in the API/schema for future v2 wrapper gating).
2. **Antigravity Live Transcript Watcher (`transcript.jsonl` Exact Format):**
   - Auto-discovers the most recently modified `transcript.jsonl` under `%USERPROFILE%\.gemini\antigravity\brain\*\.system_generated\logs\transcript.jsonl`.
   - Tails new JSONL lines incrementally (tracks byte offset, never re-reads entire file):
     - `type == "PLANNER_RESPONSE"`: reads `tool_calls[].name`, `tool_calls[].args` (`CommandLine`, `toolSummary`, `Path`), `input_tokens`, `output_tokens`, `created_at`. Maps `run_command` containing `invoke-aiva` to a `handoff` (`antigravity -> aiva`), and other tool calls to `solo_work` with appropriate `tool_category`.
     - `type == "GENERIC"` (`status == "RUNNING"`): parses `Task id: <conv>/task-<N>` and `Task logs are available at: file:///.../tasks/task-<N>.log` to correlate the Antigravity handoff with the live AIVA task log.
     - `type == "SYSTEM_MESSAGE"`: parses `Command exited with code <N>` to mark task `completed` / `failed` and compute `duration_ms`.
3. **AIVA Live Output & OS-Level Process Watcher:**
   - Tails correlated `task-*.log` (plain UTF-8 text) in 500ms batches into `agent_telemetry` (`log_stream`), splitting error lines (`Error`, `Exception`, `FATAL`, `Access denied`, `blocked`) for the Split-Stream Terminal.
   - Discovers active `opencode-cli.exe` PIDs using Windows `ctypes` (`CreateToolhelp32Snapshot` — zero `powershell.exe` spawns, 100% EDR-safe) so **Force Kill** works cleanly in passive mode.
4. **Global-Rule Guardrail Scanner (`rules/global-rules.json`):**
   - Stores rule patterns as Base64-encoded regex strings on disk (decoded only in Python memory at startup) so plaintext WatchGuard AMSI trigger strings never sit on disk or pass through `powershell.exe`.
   - Covers both **Corporate WatchGuard EDR rules** (Section 1 of `GEMINI.md`) and **general destructive commands** (`rm -rf`, `DROP TABLE`, `TRUNCATE`, `git push --force`).
   - Severity behavior: `HIGH` -> red `rule_alert` banner + character alert state + 1-click Force Kill highlight; `MEDIUM` -> amber warning badge in Guardrail Feed.
5. **Kill Switch & Heartbeat Loop:**
   - Polls `agent_tasks` for `status = 'killed'` every 1s; if a tracked `opencode-cli.exe` `pid` is alive, executes `taskkill /PID <pid> /T /F` and logs confirmation.
   - Updates `agent_heartbeats` every 5s with host RAM % via `ctypes.windll.kernel32.GlobalMemoryStatusEx` (stdlib-only, zero external binaries).

---

## 9. Demo Isolation & UI Controls

- **DEMO Mode (`Simulate Scenario`):** Runs **100% in frontend React memory** (never writes to `data/agent_hud.db`, never creates fake PIDs in SQLite, so it can never pollute real audit history or trigger the Python kill-switch loop). Supports full interactive `Approve`, `Edit & Run`, `Reject`, and `Force Kill` during playback.
- **`Clear View` Button:** **UI-only** — advances the browser's display cursor to clear the screen without deleting any rows from `data/agent_hud.db`.

---

## 10. Decisions Made & Builder Calls

### Decided by User
- Real-time monitoring of actual Antigravity + AIVA workflow + Global Rule violation detection.
- Lightweight visual effects (low RAM, clear at a glance).
- 100% Local-Only (`SQLite` on disk, `http://localhost:3000`).
- Tech stack: Next.js (App Router, TypeScript, Tailwind CSS, shadcn/ui) + Python collector.
- Launch via `npm` scripts on `localhost` (**no `.bat` files**).
- v1 Integration boundary: **Passive Read-Only Monitor + Global Rule Alerts + Real Force Kill** (do not modify existing `invoke-aiva.ps1`).

### Builder Calls (Settled for Planning — Override Anytime)
- Project folder location: `D:\agent-hud`.
- Local SQLite driver in Next.js: prefer Node built-in `node:sqlite` (Node 22+) or `better-sqlite3` / `sql.js` depending on local Node version (avoids requiring C++ build tools on Windows).
- Real-time transport: SSE (`/api/stream`) with 1.5s fallback poll, capped at 200 terminal rows in browser memory.
- Guardrail patterns stored Base64-encoded in `rules/global-rules.json` (decoded in memory) covering WatchGuard EDR + destructive commands (`rm -rf`, `DROP TABLE`, `git push --force`).
- `DEMO` mode is purely in-memory in React; `Clear View` is UI-only (preserves SQLite audit history).
