# Agent Workshop 3D HUD — AIVA Chief (OpenCode Desktop), Activity Clarity & Privacy Design Spec

**Date:** 2026-12-03  
**Project:** `D:\Pro-manage\agent-hud` (migrating from `D:\agent-hud` Junction → Real Directory)  
**Selected Architecture:** **Approach 1 — Hybrid (B-Data + A-Display)**  
**Status:** Draft for User Approval (Pre-Plan)

---

## 1. Intent & Why

Previously, Agent Workshop 3D HUD only monitored **Antigravity IDE** (`transcript.jsonl` + `task-*.log`) and AIVA jobs delegated through `invoke-aiva.ps1`. When the operator works directly in **OpenCode Desktop** using **AIVA Self-Orchestrating Chief Mode** (especially in `D:\Pro-manage\office-ops` for Inbox Triage, Thread Analysis, Reply Drafts, and Weekly Reports — where External AI is prohibited from touching email data), the 3D HUD stayed completely blind (`WORKSHOP STANDBY`).

This upgrade brings OpenCode Desktop sessions into the 3D Workshop HUD while **strictly protecting private project content** (emails, prompts, stdout/stderr, session titles) from ever entering `agent_hud.db` or the browser UI, and completes the physical migration from `D:\agent-hud` to `D:\Pro-manage\agent-hud`.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Live OpenCode Desktop Detection:** Passively monitor `~/.local/share/opencode/opencode.db` (SQLite WAL, strictly `?mode=ro`) in `collector/aiva_monitor.py` to detect direct AIVA Chief sessions AND Chief-spawned `QA` / `Critic` sessions without double-counting Antigravity-delegated runs.
2. **Clear Who / What / Which Project Display:** Show active role (`AIVA CHIEF` / `AIVA BUILDER` / `AIVA QA` / `AIVA CRITIC` / `ANTIGRAVITY`), active project name (e.g. `office-ops`, `agent-hud`, `fleet-pm`), and high-level activity label (e.g. `Scanning Inbox`, `Reading Thread`, `Creating Reply Draft`, `Weekly Report`, `Running Tests`, `Editing Files`, `Dev Task`) on both **Mission Status Bar** and **3D Stage** (back-wall telemetry board + bottom cards + 3D morphing halo/badge).
3. **Defense-in-Depth Metadata-Only Privacy + Auto-Redaction:** Enforce whitelist-only metadata capture for configured private projects (default: `office-ops` in `rules/privacy-config.json`) across **every** DB write path, scrub existing dirty `office-ops` rows in `agent_hud.db` on first boot, and verify with automated leak tests.
4. **Safe Directory Migration:** Convert `D:\Pro-manage\agent-hud` from a Windows Directory Junction to a real directory after implementation & QA pass, updating all project docs and skill paths.

### Non-Goals
- **No Remote Gating or Killing of OpenCode Desktop:** HUD is strictly **Monitor-Only** for OpenCode Desktop sessions (surfaces awaiting-input/permission indicator if detected, never blocks Desktop and never runs `taskkill` on Desktop's `opencode-cli.exe serve --service` daemon).
- **No Fake Plan-Step Parity for Chief:** OpenCode 2.3.0 (`session_message`) does not emit Antigravity's `update_steps` checklist; AIVA Chief displays live **Activity Phase** derived from active tool calls rather than fabricated step percentages.
- **No External AI Email Access:** Collector runs locally in Python and classifies private tool calls strictly in-memory, immediately discarding raw arguments before writing to SQLite.

### Anti-Goals (Failure Conditions)
- Any email subject, email body, sender name, recipient, raw `-TaskPrompt`, raw `session_v2.title`, `stdout`, or `stderr` from a private project persisting in `agent_hud.db` or rendering in Live Console / Work Orders.
- Double-rendering an Antigravity `invoke-aiva.ps1` job as both `aiva` (Builder) and `aiva_chief`.
- Breaking `invoke-aiva.ps1` approval flow by returning `"[REDACTED]"` as an edited `command_payload` on `GET /api/guardrail/check`.
- Deleting real files in `D:\agent-hud` during Junction removal (never use PowerShell `Remove-Item -Recurse` on a Junction).

---

## 3. Architecture Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Approach 1: Hybrid (B-Data + A-Display)** | Add `aiva_chief` executor to SQLite `CHECK` constraints (separate heartbeat row & task attribution); keep 4-card / 4-avatar 1080p layout where the AIVA Builder slot/avatar morphs into **AIVA CHIEF** when Chief is active (`Builder > Chief` avatar precedence; Mission Bar & Wallboard always show Chief). | Eliminates all heartbeat-clobbering & concurrent Antigravity+Desktop races while keeping 1080p stage uncluttered and Low-RAM. | **Selected** |
| Approach 2: Pure 4-Executor | Reuse `executor='aiva'` with `session_source` flag in metrics JSON. | Concurrent Antigravity + OpenCode Desktop causes lost-update metrics clobbering every 5s and Builder/Chief state flapping. | Rejected |
| Approach 3: Full 5-Engineer | Add `aiva_chief` in SQLite AND add a 5th 3D avatar + 5th bottom status card. | Crowds the 1080p bottom strip and adds 3D draw/geometry overhead for a role that rarely needs simultaneous 3D animation beside Builder. | Rejected |

---

## 4. Detailed Technical Design

### 4.1 Data Layer & Schema (`db/schema.sql`, `src/lib/db.ts`, `collector/aiva_monitor.py`, `src/lib/types.ts`)

1. **Executor Identity (`aiva_chief`):**
   - Update `CHECK` constraints in all 3 places (`db/schema.sql`, `src/lib/db.ts`, `collector/aiva_monitor.py`) to include `'aiva_chief'`:
     - `agent_tasks.executor IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic')`
     - `agent_telemetry.source_agent IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic', 'user', 'guardrail')`
     - `agent_telemetry.target_agent IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic', 'user')`
     - `agent_heartbeats.agent_name IN ('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic')`
   - Update auto-migration check in both `src/lib/db.ts` (`migrateSchemaForAivaQa` → `migrateSchemaIfNeeded`) and `collector/aiva_monitor.py` (`_migrate_schema_if_needed`) to trigger whenever `agent_tasks` table SQL lacks `'aiva_chief'`.
   - Update `AgentName` union in `src/lib/types.ts`:
     `"antigravity" | "aiva" | "aiva_chief" | "aiva_qa" | "aiva_critic"`.
   - `getHudSnapshot()` in `src/lib/db.ts` initializes and returns all 5 heartbeat entries (`antigravity`, `aiva`, `aiva_chief`, `aiva_qa`, `aiva_critic`).

2. **Typed Metrics & Telemetry Contracts (`src/lib/types.ts`):**
   - Extend `HeartbeatMetrics`:
     - `session_source?: "antigravity" | "opencode_desktop" | null`
     - `project_name?: string | null`
     - `activity_label?: string | null`
     - `is_private?: boolean`
     - `session_id?: string | null`
     - `awaiting_desktop_input?: boolean`
   - Extend `TelemetryPayload`:
     - `project_name?: string | null`
     - `activity_label?: string | null`
     - `session_source?: "antigravity" | "opencode_desktop" | null`
     - `is_private?: boolean`

---

### 4.2 OpenCode Desktop Session Poller (`collector/opencode_poller.py` or class in `collector/aiva_monitor.py`)

Modularize cleanly (either a dedicated `collector/opencode_poller.py` imported by `collector/aiva_monitor.py`, keeping `aiva_monitor.py` readable and independently unit-testable):

1. **Read-Only Connection & Resilience:**
   - Default path: `Path.home() / ".local" / "share" / "opencode" / "opencode.db"` (overridable via `--opencode-db` CLI arg / unit-test fixture).
   - Open per-poll short read-only connection: `sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True, timeout=2.0)` and close promptly after each poll cycle (every `1.0s`) so WAL checkpointing by OpenCode Desktop is never stalled.
   - **Table Allow-List:** Query ONLY `sqlite_master`, `session_v2`, `session_message`, `project` (NEVER touch `account`, `control_account`, `credential`, `blob`, `kv`).
   - Feature-detect `session_v2` / `session_message` via `sqlite_master` on startup; if DB is missing, locked, or schema changes, back off gracefully (`5s`) without crashing the Antigravity collector.

2. **Session Busy / Idle / Stale Detection:**
   - Timestamps in `session_v2` are INTEGER epoch-ms; convert to UTC ISO-8601 ms strings (`strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'`) before writing to `agent_hud.db` so `isWithinTtl()` never receives `NaN`.
   - A session is **active (busy)** iff:
     - `time_archived IS NULL` (except `[AIVA-QA]`/`[AIVA-Critic]` sessions spawned by Chief, which use `--archived`! See dedup rule below)
     - `(time_busy or 0) > (time_idle or 0)`
     - `now_ms - max(time_busy or 0, time_updated or 0) < 15 * 60 * 1000` (15-min staleness cap prevents phantom "working forever" after hard crash/restart).
   - Map `idle_outcome`: `'succeeded'` → `completed`, `'failed'` → `failed`, `'interrupted'` → `completed` (idle, not red connection error).

3. **Role Attribution & Deterministic Deduplication (`invoke-aiva.ps1` vs OpenCode Desktop):**
   - `opencode.db` stores BOTH direct Desktop chats AND `invoke-aiva.ps1` CLI runs.
   - **Role Classification of `session_v2` rows:**
     - Title starts with `[AIVA-QA]` → candidate `aiva_qa`
     - Title starts with `[AIVA-Critic]` → candidate `aiva_critic`
     - Title starts with `[AIVA-Builder]` → candidate `aiva`
     - Any other non-archived session (including `title IS NULL` or auto-generated user title) → **`aiva_chief`**
     - Subagent child sessions (`parent_id IS NOT NULL`): roll activity up to parent session rather than spawning phantom roles.
   - **Deduplication Rule (Zero Double-Counting):**
     - **Primary (Antigravity-tracked active check):** If an `[AIVA-Builder]`, `[AIVA-QA]`, or `[AIVA-Critic]` session is busy in `opencode.db` AND `agent_tasks` ALREADY has an active (`running` or `awaiting_approval`) task for that same executor created by the Antigravity `TranscriptTailer` (source != `opencode_desktop`), **skip** creating a duplicate task in the poller!
     - **Secondary (Session-Claim Marker in `invoke-aiva.ps1` — Optional Enhancement / Clean Join Key):** When `invoke-aiva.ps1` calls `POST /api/guardrail/check`, it already passes `executor` + `working_dir` + `title`; if HUD records a lightweight in-memory/heartbeat claim (or checks active `TranscriptTailer` tasks + recent `invoke-aiva` timestamp window), Antigravity-spawned sessions are never double-counted, while **Chief-spawned** `[AIVA-QA]` / `[AIVA-Critic]` sessions (where Antigravity has NO running task for `aiva_qa`/`aiva_critic`) ARE picked up cleanly by the poller!
   - **Kill-Switch Safety:** All poller-created tasks (`aiva_chief` and Chief-spawned `aiva_qa`/`aiva_critic`) MUST insert `pid = NULL` (Monitor-Only). `sweep_stale_running_tasks()` ignores `aiva_chief` (lifecycle is driven directly by `opencode.db` busy/idle + staleness cap, not `opencode-cli.exe` PID).

4. **Incremental Message Watermark & In-Memory Activity Classifier:**
   - Maintain in-memory dict `_session_watermarks: Dict[str, int]` keyed by `session_id` storing `MAX(seq)` processed (never row count, since `seq` has gaps).
   - Only read `SELECT seq, type, time_updated, data FROM session_message WHERE session_id = ? AND seq > ? ORDER BY seq ASC` for **currently active / recently transitioned** sessions.
   - Extract the latest tool call from `data.content[]` where `item.type == "tool"`: inspect `(project_name, tool_name, input_signature)` **strictly in-memory** and map to a fixed **Activity Label** + `tool_category`:
     - **`office-ops` (and any `outlook-inbox.mjs` / `run-weekly-draft.mjs` match):**
       - `outlook-inbox.mjs` + `--list` → `Scanning Inbox` (`api`)
       - `outlook-inbox.mjs` + `--read` → `Reading Thread` (`api`)
       - `outlook-inbox.mjs` + `--reply-draft` → `Creating Reply Draft` (`file`)
       - `run-weekly-draft.mjs` / `weekly-reports` → `Weekly Report` (`script`)
       - `chrome-devtools` / `19333` / `webfetch` → `Browser Automation` (`network`)
       - `skill` → `Loading Skill` (`plan`)
       - `question` (pending/running) → `Awaiting User Input` (`plan`, sets `awaiting_desktop_input: true`)
       - fallback → `Office Ops Task` (`plan`)
     - **General / Dev Projects (`agent-hud`, `fleet-pm`, `rut956`, etc.):**
       - `pytest` / `vitest` / `npm test` / `npm run check` → `Running Tests` (`script`)
       - `npm run build` / `typecheck` / `tsc` → `Building Project` (`deploy`)
       - `git ` → `Git Operation` (`deploy`)
       - `read` / `grep` / `glob` / `search` → `Inspecting Code` (`file`)
       - `edit` / `write` → `Editing Files` (`file`)
       - `shell` / `execute` → `Running Command` (`powershell`)
       - `skill` → `Loading Skill` (`plan`)
       - `question` → `Awaiting User Input` (`plan`, sets `awaiting_desktop_input: true`)
       - fallback → `Dev Task` (`plan`)
   - **Desktop Permission Detection:** If an active Chief session has a pending `question` tool call (status not `completed`/`error`) or non-null active permission prompt in `session_v2.permission` while idle/paused, expose `awaiting_desktop_input: true` in `aiva_chief` heartbeat metrics so the HUD displays a soft amber info badge (`OpenCode Desktop รอคุณตอบ/อนุญาต`) — **without** triggering the red EDR safety siren or kill switch.

---

### 4.3 Privacy-First Metadata-Only Engine (`rules/privacy-config.json` + Choke Points)

1. **Configuration (`rules/privacy-config.json`):**
   ```json
   {
     "version": 1,
     "private_projects": ["office-ops"],
     "private_path_keywords": ["outlook-inbox.mjs", "run-weekly-draft.mjs", "aiva-edge-profile"],
     "redacted_placeholder": "[REDACTED: private project — metadata only]"
   }
   ```
   - **Path-Boundary Matcher (`is_private_project` in Python & `isPrivateProject` in TS):**
     - Normalize paths: lowercase (`casefold`), convert `/` → `\`, strip trailing slashes.
     - Match if ANY path segment equals a configured `private_projects` name (e.g. `D:\Pro-manage\office-ops`, `D:/Pro-manage/office-ops/inbox`, `office-ops`) — NOT blind substring matching (so `my-office-ops-archive` is not falsely matched, while `D:\Pro-manage\office-ops\...` ALWAYS matches regardless of slashes or drive casing).
     - Also inspect command text in-memory against `private_path_keywords` (e.g. `outlook-inbox.mjs`) or normalized path references to any `private_projects` segment so even a task launched from another working directory that touches `office-ops` is caught!

2. **Single Redaction Choke Point (Whitelist-Only):**
   - **Python (`collector/privacy.py` imported by `aiva_monitor.py` & `opencode_poller.py`):**
     - `sanitize_task_record(...)` & `sanitize_telemetry_record(...)` & `sanitize_heartbeat_metrics(...)` wrap **ALL** DB inserts/updates in the collector (OpenCode poller, Antigravity `TranscriptTailer`, `poll_task_logs`, `update_heartbeats`).
     - When `is_private == True`:
       - `title` = `f"[{project_name}] {activity_label}"` (strictly whitelisted label — NEVER raw `session_v2.title`, NEVER Antigravity `toolSummary`, NEVER file names inside `inbox/runs/`).
       - `command_payload` = `""` (empty string or fixed non-sensitive metadata marker `"[REDACTED: metadata-only]"` — NEVER raw prompt/args/flags).
       - `speech_summary` = `f"[{project_name}] {role_display} • {activity_label}"`.
       - `raw_payload` = **whitelist keys only**: `{"project_name": project_name, "activity_label": activity_label, "session_source": source, "is_private": True}` — **explicitly strip `stdout`, `stderr`, `working_dir` subpaths, and prompt snippets**.
       - `agent_heartbeats.metrics`: strip `mission_steps` titles / `mission_focus` if Antigravity's active transcript is referencing a private project (replace with fixed `"[office-ops] Metadata-Only Mode"`).
   - **TypeScript (`src/lib/privacy.ts` used by `src/lib/db.ts`, `/api/guardrail/check`, `/api/aiva/health`):**
     - Mirror the exact same `rules/privacy-config.json` loader and path-boundary matcher.
     - In `POST /api/guardrail/check`: scan `commandPayload` **in-memory** for EDR rules FIRST; if `isPrivateProject(working_dir, commandPayload)` is true, persist ONLY redacted `title` (`"[office-ops] Guardrail Check"`), `command_payload = ""` (so `GET /api/guardrail/check` returns `""` and `invoke-aiva.ps1` keeps its original `$SafePrompt` intact instead of overwriting it with `[REDACTED]`!), and metadata-only `raw_payload` (`rule_id`, `risk_level`, `is_private: true` — zero prompt/stdout).
     - In `applyTaskAction()` (`src/lib/db.ts`): if task is private, emit fixed safe dialogue summary without echoing payload.

3. **One-Time Startup Scrub of Existing Dirty Rows:**
   - On collector startup (`scrub_private_rows(conn, privacy_cfg)`), run an idempotent scrub across existing `agent_tasks` and `agent_telemetry` rows matching private project segments (`office-ops`) or private keywords (`outlook-inbox`, `run-weekly-draft`):
     - Replace `agent_tasks.title` → `"[office-ops] Redacted Historical Task"`, `command_payload` → `""`.
     - Replace `agent_telemetry.speech_summary` → `"[office-ops] Metadata-only (redacted)"`, `raw_payload` → `'{"project_name":"office-ops","is_private":true,"redacted":true}'`.
   - Log a single clean startup count: `[agent-hud] Privacy scrub: sanitized N task(s), M telemetry row(s)`.

---

### 4.4 3D Stage, State Machine & UI Upgrades

1. **Pure State Machine (`src/lib/workshop-state.ts`):**
   - Add `"aiva_chief_active"` to `WorkshopMode`.
   - Read `chiefHb = snapshot.heartbeats.aiva_chief` (with safe default fallback for old snapshots/tests).
   - Expose new fields on `WorkshopSceneState`:
     - `aivaChiefActive: boolean`
     - `aivaChiefStatus: HeartbeatStatus`
     - `aivaChiefConnState: "online" | "offline" | "error"`
     - `aivaChiefProject: string | null`
     - `aivaChiefActivity: string | null`
     - `aivaChiefPrivate: boolean`
     - `aivaChiefAwaitingInput: boolean`
     - `aivaChiefSpeech: string`
     - `activeProject: string | null` (from highest-priority active actor)
     - `activeProjectPrivate: boolean`
     - `activeActivityLabel: string | null`
   - **Mode Priority:**
     `alert > handoff > brainstorming > both_working (2+ active workers including chief) > aiva_qa_auditing > aiva_chief_active > antigravity_solo > aiva_working > idle`.
   - **3D Avatar Ownership Rule (Approach 1 Hybrid):**
     - Keep 4 engineers on the 3D floor.
     - When `aivaChiefActive && !aivaWorking`: the AIVA engineer walks to the **Center Machine / Command Station** (`x = +2.25` facing Center Machine) wearing a distinct **Chief Cyan-Gold Halo + `AIVA CHIEF` 3D status pill**; `aivaActive` triggers animation while `aivaDisplayMode = "chief"`.
     - When BOTH `aivaWorking` (Antigravity Builder) AND `aivaChiefActive` run simultaneously: Builder owns the 3D avatar (`Builder > Chief`), while `mode = "both_working"`, the **Back-Wall Telemetry Board** AND **Mission Status Bar** clearly display both `AIVA BUILDER` and `AIVA CHIEF • [project] • [activity]`.
   - **`deriveMissionSummary()`:**
     - Include `aiva_chief` in `activeActors` with label `"AIVA CHIEF"`, processTag derived from activity (e.g. `INBOX`, `THREAD`, `DRAFT`, `REPORT`, `CHIEF`, `DEV`, `INPUT`), `projectName`, and `isPrivate`.
     - Populate `activeProject`, `activeProjectPrivate`, and `currentProcessLabel` cleanly (e.g. `[office-ops] AIVA CHIEF • Scanning Inbox`).

2. **Mission Status Bar (`src/components/mission-status-bar.tsx`):**
   - Keep compact `h-11` single-row height (zero 1080p overflow).
   - Add crisp **Project Pill** (`📁 office-ops`) + **`🔒 PRIVATE`** emerald/amber lock badge whenever `summary.activeProjectPrivate` is true.
   - Display `AIVA CHIEF` actor pill (distinct cyan-amber gradient/border) + Activity tag (`Scanning Inbox`, `Reading Thread`, `Creating Reply Draft`, `Weekly Report`, etc.).

3. **3D Stage (`src/components/workshop-3d-stage.tsx` + `src/lib/workshop-scene.ts`):**
   - **Back-Wall Telemetry Board (`createWallBoardUpdater`):**
     - Include `aivaChiefActive`, `aivaChiefProject`, `aivaChiefActivity`, `aivaChiefPrivate` in the redraw cache key.
     - In `aiva_chief_active`: title reads `AIVA CHIEF • <PROJECT>` (e.g. `AIVA CHIEF • OFFICE-OPS`), subtitle/box shows active activity (`SCANNING INBOX`, `WEEKLY REPORT`, etc.) + `LOCKED: METADATA-ONLY` badge when private!
   - **Top-Left Mode Badge & Stats:** Add `aiva_chief_active` badge (`AIVA CHIEF • OPENCODE`) + `Chief: N` counter in stats bar + `🔒 PRIVATE` pill when active project is private.
   - **Bottom 4th Card (Morphing Hybrid):**
     - Normally shows `AIVA BUILDER`.
     - When `aivaChiefActive && !aivaWorking`: morphs header to **`AIVA CHIEF`** with `OpenCode Desktop` subtitle, active project pill (`office-ops`), `🔒` icon if private, and current activity label (`Scanning Inbox`). Clicking filters by `aiva_chief` (or `aiva` when Builder).
     - When `aivaChiefAwaitingInput`: shows subtle amber pill `INPUT NEEDED (DESKTOP)`.

4. **Work Orders (`waterfall-timeline.tsx`) & Live Console (`split-terminal.tsx`):**
   - Add `aiva_chief` badge styling (`ROLE_LABELS["aiva_chief"] = "AIVA CHIEF"`).
   - For private tasks/telemetry (`raw_payload.is_private === true` or empty redacted payload): show `🔒 METADATA-ONLY` badge and hide the expandable raw payload drawer (never render `stdout`/`stderr`).

---

### 4.5 Safe Directory Migration (`D:\agent-hud` → `D:\Pro-manage\agent-hud`)

Executed **after** all code changes are implemented, tested, QA-verified, and committed cleanly:

1. Commit all pending changes (including the 3 currently dirty files + the new feature) so `git status` is 100% clean; record HEAD SHA.
2. Stop any running HUD server/collector (`npm run hud`).
3. Remove ONLY the Junction reparse point using `cmd /c rmdir D:\Pro-manage\agent-hud` (**NEVER** `Remove-Item -Recurse`!).
4. Copy real files via `robocopy D:\agent-hud D:\Pro-manage\agent-hud /MIR /XD node_modules .next` (exit code `< 8`).
5. Run `npm ci` inside `D:\Pro-manage\agent-hud` and verify `git status`, `git fsck`, and `npm run check`.
6. Rename `D:\agent-hud` → `D:\agent-hud.pre-move` (rollback safety net for a few days) and optionally create temporary reverse junction `cmd /c mklink /J D:\agent-hud D:\Pro-manage\agent-hud` (or leave clean — see note below; we'll verify zero remaining references).
7. Update all path references in one pass:
   - `D:\Pro-manage\agent-hud\AGENTS.md` (update `D:\agent-hud` → `D:\Pro-manage\agent-hud`, fix `data/hud.db` typo → `data/agent_hud.db`, document `aiva_chief` + `rules/privacy-config.json`).
   - `D:\Pro-manage\README.md` (update `agent-hud` row from `Junction → D:\agent-hud` to `Folder จริง`).
   - `$HOME\.gemini\config\skills\agent-hud-3d-workshop\SKILL.md` (update reference path).

---

## 5. Verification & Acceptance Criteria

1. **Automated Privacy Leak Tests (Pytest + Vitest):**
   - Feed synthetic sensitive email strings (`"CONFIDENTIAL_EMAIL_BODY_12345"`, `"Subject: Secret Quote"`, `"--body secret"`) through:
     - OpenCode Desktop poller (`office-ops` session with sensitive `title`, `shell` command args, and message text)
     - Antigravity `TranscriptTailer` + `poll_task_logs` touching `office-ops`
     - `POST /api/guardrail/check` with `working_dir = "D:\\Pro-manage\\office-ops"`
   - Assert **zero bytes** of the synthetic sensitive strings exist anywhere in `agent_tasks`, `agent_telemetry`, or `agent_heartbeats`, AND assert `GET /api/guardrail/check` returns `command_payload === ""` (preserving `invoke-aiva.ps1`'s `$SafePrompt`).
   - Assert `scrub_private_rows()` removes dirty pre-existing `office-ops` payloads/stdout from a seeded legacy SQLite DB.
2. **OpenCode Poller & Dedup Tests (Pytest):**
   - Mock `opencode.db` (`session_v2`, `session_message`) verifying:
     - Direct Chief session → `aiva_chief` working with `Scanning Inbox` / `Reading Thread` / `Creating Reply Draft` / `Weekly Report` / `Dev Task`, `pid=NULL`.
     - Chief-spawned `[AIVA-QA]` / `[AIVA-Critic]` → tracked as `aiva_qa` / `aiva_critic` when Antigravity has no active task.
     - Antigravity-delegated `[AIVA-Builder]`/`[AIVA-QA]` → deduplicated (no duplicate task).
     - Stale `time_busy` (> 15 min without `time_idle`) → NOT stuck working.
     - `seq` gaps in `session_message` handled cleanly via `MAX(seq)` watermark.
     - Missing/locked `opencode.db` degrades gracefully without crashing collector.
3. **State Machine & UI Tests (Vitest + TypeScript + Build):**
   - `deriveWorkshopState()` & `deriveMissionSummary()` tests for `aiva_chief_active`, concurrent `antigravity + aiva_chief`, concurrent `aiva (Builder) + aiva_chief` (`Builder > Chief` precedence), and `isPrivate` badge propagation.
   - `npm run check` (`typecheck` + `test:py` + `vitest`) + `npm run build` pass with zero errors.
4. **Live Smoke Verification:**
   - Start `npm run hud`, inspect startup logs (`Privacy scrub`, `OpenCode poller`, `✓ Ready`), verify UI renders cleanly on `http://localhost:3000`.
