# AIVA Chief (OpenCode Desktop), Activity Clarity & Metadata-Only Privacy Implementation Plan

> **For agentic workers:** Implemented via Zero-Overlap 3+1 workflow (`PM = Antigravity`, `Executor = AIVA #1 Builder`, `Verifier = AIVA #2 QA Read-Only`, `PM Sign-off & Migration`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade Agent Workshop 3D HUD to monitor OpenCode Desktop (`AIVA Chief` + Chief-spawned `QA`/`Critic`) in real time, show who/what/which project on the 3D Stage & Mission Status Bar, enforce strict Metadata-Only Privacy + Auto-Redaction (starting with `office-ops`) with historical scrub, and migrate the workspace from `D:\agent-hud` Junction to a real directory at `D:\Pro-manage\agent-hud`.

**Architecture:** Approach 1 Hybrid (**B-Data + A-Display**). Add `'aiva_chief'` as a first-class SQLite executor/heartbeat identity with typed metrics (`session_source`, `project_name`, `activity_label`, `is_private`, `session_id`, `awaiting_desktop_input`), fed by a read-only (`?mode=ro`) OpenCode SQLite poller (`collector/opencode_poller.py`) and protected by whitelist-only privacy choke points in both Python (`collector/privacy.py`) and TypeScript (`src/lib/privacy.ts`). Keep the clean 4-card / 4-avatar 1080p layout by morphing the AIVA avatar/card into `AIVA CHIEF` when Chief is active (`Builder > Chief` precedence), while `MissionStatusBar` and the 3D back-wall telemetry board always show Chief's project, activity, and lock badge.

**Tech Stack:** Python 3 (`sqlite3` WAL `?mode=ro`, `pytest`), Next.js 15 App Router, React 19, TypeScript, Vanilla Three.js (`CanvasTexture`), Node 24 `node:sqlite`, Vitest.

**Spec:** [2026-12-03-aiva-chief-opencode-privacy-design.md](../specs/2026-12-03-aiva-chief-opencode-privacy-design.md)

## Global Constraints

- **Low-RAM 3D:** Vanilla `three` + `CanvasTexture` only; 30 FPS cap (15 FPS at RAM >= 90%); zero external assets; preserve `h-11` MissionStatusBar and `h-[430px]` 3D Stage for zero 1080p overflow.
- **SQLite CHECK parity:** `db/schema.sql`, `src/lib/db.ts`, and `collector/aiva_monitor.py` MUST all include `('antigravity', 'aiva', 'aiva_chief', 'aiva_qa', 'aiva_critic')` and auto-migrate legacy DBs safely via transactional rebuild.
- **Monitor-Only Desktop:** Poller-created tasks (`aiva_chief`, Chief-spawned `aiva_qa`/`aiva_critic`) MUST have `pid = NULL` (never kill `opencode-cli.exe serve --service`).
- **Whitelist-Only Privacy:** Private projects (`rules/privacy-config.json`, default `["office-ops"]`) NEVER persist raw session titles, prompts, tool arguments, `stdout`, `stderr`, or `mission_focus`/`mission_steps` titles in `agent_hud.db`.
- **Guardrail SafePrompt Preservation:** `GET /api/guardrail/check` returns `command_payload: ""` for private projects so `invoke-aiva.ps1` keeps its original `$SafePrompt` intact.
- **Zero `.bat` / EDR-Safe:** Pure ASCII PowerShell if touched; never use `Remove-Item -Recurse` on Windows Junctions (use `cmd /c rmdir`).

## Review Focus

1. **Path-boundary false positives/negatives:** `D:\Pro-manage\my-office-ops-archive` must NOT match `office-ops`, while `D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs`, `D:\PRO-MANAGE\OFFICE-OPS`, and `D:\agent-hud` running a command referencing `office-ops` MUST match (`collector/tests/test_privacy.py`, `tests/guardrail-api.test.ts`).
2. **`invoke-aiva.ps1` dedup vs Chief-spawned QA/Critic:** `[AIVA-QA] fleet-pm` busy in `opencode.db` MUST be skipped when Antigravity already has a running `aiva_qa` task, MUST be tracked as `aiva_qa` when Antigravity does NOT, and plain Desktop sessions (including `title=NULL`) MUST map to `aiva_chief` (`collector/tests/test_opencode_poller.py`).
3. **Stale `time_busy` & `seq` gaps & missing/locked `opencode.db`:** A session with `time_busy > time_idle` older than 15 min must NOT stay stuck working; non-contiguous `session_message.seq` (e.g. 10 → 2065) must advance watermark cleanly; missing/locked DB must return cleanly without crashing (`collector/tests/test_opencode_poller.py`).
4. **Guardrail private round-trip & legacy scrub:** `POST /api/guardrail/check` with private `working_dir` and medium/high risk text must still pause for approval while storing `command_payload=""` and zero secret bytes; `scrub_private_rows()` must sanitize pre-existing dirty rows (`tests/guardrail-api.test.ts`, `collector/tests/test_privacy.py`).
5. **Concurrent Antigravity Builder + AIVA Chief display & SSE push:** `deriveWorkshopState()` must give 3D avatar to Builder (`Builder > Chief`) while `MissionStatusBar` & wallboard still surface Chief; `/api/stream` signature must include `aiva_chief` heartbeat so Chief-only updates push over SSE (`tests/workshop-state.test.ts`, `tests/api.test.ts`).

---

## Batch 1: Backend, Schema, Privacy Engine & OpenCode Poller (Tasks 1–3)

### Task 1: Privacy Config & Dual-Language Privacy Choke Point

**Files:**
- Create: `rules/privacy-config.json`
- Create: `collector/privacy.py`
- Create: `src/lib/privacy.ts`
- Test: `collector/tests/test_privacy.py`
- Test: `tests/privacy.test.ts`

**Interfaces:**
- Produces (Python `collector/privacy.py`):
  - `PrivacyConfig(private_projects: tuple[str, ...], private_path_keywords: tuple[str, ...], redacted_placeholder: str)`
  - `load_privacy_config(path: Path = DEFAULT_PRIVACY_CONFIG) -> PrivacyConfig`
  - `extract_project_name(path_str: Optional[str]) -> Optional[str]`
  - `is_private_target(cfg: PrivacyConfig, directory: Optional[str] = None, text: Optional[str] = None) -> tuple[bool, Optional[str]]`
  - `classify_activity(project_name: Optional[str], tool_name: Optional[str], raw_hint: Optional[str] = None) -> tuple[str, str]` (returns `(activity_label, tool_category)`)
  - `sanitize_task_fields(cfg: PrivacyConfig, *, title: str, command_payload: str, directory: Optional[str] = None, tool_name: Optional[str] = None, activity_label: Optional[str] = None) -> dict` (returns `{is_private, project_name, activity_label, title, command_payload}`)
  - `sanitize_telemetry_fields(cfg: PrivacyConfig, *, speech_summary: str, raw_payload: dict, role_label: str, directory: Optional[str] = None, activity_label: Optional[str] = None, session_source: Optional[str] = None, force_private: bool = False) -> tuple[str, dict, bool]`
  - `scrub_private_rows(conn: sqlite3.Connection, cfg: PrivacyConfig) -> tuple[int, int]` (returns `(tasks_scrubbed, telemetry_scrubbed)`)
- Produces (TypeScript `src/lib/privacy.ts`):
  - `loadPrivacyConfig(): PrivacyConfig`
  - `isPrivateTarget(directory?: string | null, text?: string | null): { isPrivate: boolean; projectName: string | null }`
  - `redactTaskPayloadForDb(directory: string | null | undefined, title: string, commandPayload: string): { isPrivate: boolean; projectName: string | null; title: string; commandPayload: string }`

- [ ] **Step 1:** Create `rules/privacy-config.json` with `version: 1`, `private_projects: ["office-ops"]`, `private_path_keywords: ["outlook-inbox.mjs", "run-weekly-draft.mjs", "aiva-edge-profile"]`, `redacted_placeholder: "[REDACTED: private project — metadata only]"`.
- [ ] **Step 2:** Write failing Python tests in `collector/tests/test_privacy.py` covering path-boundary matching (`D:\Pro-manage\office-ops`, `D:/Pro-manage/office-ops/inbox`, negative `D:\Pro-manage\my-office-ops-archive`), activity classification (`outlook-inbox.mjs --list` → `Scanning Inbox`, `--read` → `Reading Thread`, `--reply-draft` → `Creating Reply Draft`, `run-weekly-draft.mjs` → `Weekly Report`, `pytest` → `Running Tests`, `edit` → `Editing Files`), whitelist sanitization (asserting `"CONFIDENTIAL_EMAIL_BODY_12345"` never appears in output), and `scrub_private_rows()` on a seeded SQLite DB.
- [ ] **Step 3:** Implement `collector/privacy.py` and verify `pytest collector/tests/test_privacy.py -v` passes.
- [ ] **Step 4:** Write failing Vitest tests in `tests/privacy.test.ts` and implement `src/lib/privacy.ts` with matching path-boundary logic; verify `npx vitest run tests/privacy.test.ts` passes.

---

### Task 2: SQLite `aiva_chief` Schema Migration & API Privacy/SSE Integration

**Files:**
- Modify: `db/schema.sql:10,25-26,34`
- Modify: `src/lib/types.ts:1-126`
- Modify: `src/lib/db.ts:30-55,166-255`
- Modify: `src/app/api/guardrail/check/route.ts:22-141`
- Modify: `src/app/api/stream/route.ts:9-33`
- Modify: `src/app/api/telemetry/route.ts:15-21`
- Modify: `collector/aiva_monitor.py:561-599`
- Test: `tests/db.test.ts`, `tests/guardrail-api.test.ts`, `tests/api.test.ts`

**Interfaces:**
- Consumes: `src/lib/privacy.ts` (`isPrivateTarget`, `redactTaskPayloadForDb`).
- Produces:
  - `AgentName = "antigravity" | "aiva" | "aiva_chief" | "aiva_qa" | "aiva_critic"`
  - `HeartbeatMetrics` extended with `session_source?: "antigravity" | "opencode_desktop" | null`, `project_name?: string | null`, `activity_label?: string | null`, `is_private?: boolean`, `session_id?: string | null`, `awaiting_desktop_input?: boolean`
  - `TelemetryPayload` extended with `project_name?: string | null`, `activity_label?: string | null`, `session_source?: "antigravity" | "opencode_desktop" | null`, `is_private?: boolean`

- [ ] **Step 1:** Update `db/schema.sql` `CHECK` constraints to include `'aiva_chief'`.
- [ ] **Step 2:** Update `src/lib/types.ts` (`AgentName`, `HeartbeatMetrics`, `TelemetryPayload`).
- [ ] **Step 3:** Update `src/lib/db.ts`:
  - Trigger schema auto-migration when `agent_tasks` SQL lacks `'aiva_chief'`.
  - Include `aiva_chief` in `getHudSnapshot()` heartbeats initialization and row mapping.
  - In `applyTaskAction()`: if task is private (matched via `isPrivateTarget` or empty redacted payload + `[office-ops]` prefix), keep summary generic without echoing payload.
- [ ] **Step 4:** Update `src/app/api/guardrail/check/route.ts`:
  - Accept `"aiva_chief"` as a valid `executor`.
  - Scan `commandPayload` in-memory first; if `isPrivateTarget(body.working_dir, commandPayload).isPrivate`, persist redacted `title` (`"[{project}] Guardrail Check"`), `command_payload = ""` (so `GET` returns `""` and `invoke-aiva.ps1` keeps `$SafePrompt`), and metadata-only `raw_payload` (`rule_id`, `risk_level`, `project_name`, `is_private: true` — zero `working_dir` subpaths or prompt text).
- [ ] **Step 5:** Update `src/app/api/stream/route.ts` and `src/app/api/telemetry/route.ts` to accept all 5 `AgentName` values, and include `aiva_chief`, `aiva_qa`, `aiva_critic` `status` + `last_seen_at` in SSE `sig` so Chief updates stream immediately.
- [ ] **Step 6:** Add Vitest tests in `tests/db.test.ts` (migration from 4-agent DB → 5-agent DB), `tests/guardrail-api.test.ts` (private project leak test + empty `command_payload` on `GET`), and `tests/api.test.ts` (`agent=aiva_chief` filter). Run `npx vitest run tests/db.test.ts tests/guardrail-api.test.ts tests/api.test.ts`.

---

### Task 3: OpenCode Desktop Poller & Collector Privacy Choke Point

**Files:**
- Create: `collector/opencode_poller.py`
- Modify: `collector/aiva_monitor.py:32-40,293-339,561-599,602-1537`
- Test: `collector/tests/test_opencode_poller.py`
- Test: `collector/tests/test_monitor.py`

**Interfaces:**
- Consumes: `collector/privacy.py` (`PrivacyConfig`, `load_privacy_config`, `extract_project_name`, `is_private_target`, `classify_activity`, `sanitize_task_fields`, `sanitize_telemetry_fields`, `scrub_private_rows`).
- Produces (`collector/opencode_poller.py`):
  - `DEFAULT_OPENCODE_DB = Path.home() / ".local" / "share" / "opencode" / "opencode.db"`
  - `class OpenCodePoller`:
    - `__init__(self, hud_conn: sqlite3.Connection, privacy_cfg: PrivacyConfig, opencode_db_path: Path = DEFAULT_OPENCODE_DB, stale_busy_sec: float = 900.0)`
    - `poll(self, now_ms: Optional[int] = None) -> dict` (returns snapshot state for `aiva_chief` plus any Chief-spawned `aiva_qa`/`aiva_critic`: `{chief_status, chief_task_id, chief_metrics, active_roles}`)

- [ ] **Step 1:** Write failing tests in `collector/tests/test_opencode_poller.py` with an in-temp-dir mock `opencode.db` (`session_v2`, `session_message`, `project`) testing:
  1. Direct OpenCode Desktop session in `D:/Pro-manage/office-ops` running `outlook-inbox.mjs --list` with secret email text in `session_v2.title` and `session_message.data` → creates `aiva_chief` task (`pid=None`, `title="[office-ops] Scanning Inbox"`, `command_payload=""`), telemetry with `is_private=True` and **zero bytes** of secret text in `agent_hud.db`, heartbeat `status="working"` with `project_name="office-ops"`, `activity_label="Scanning Inbox"`, `session_source="opencode_desktop"`, `is_private=True`.
  2. Transitions to `Reading Thread` (`--read`), `Creating Reply Draft` (`--reply-draft`), `Weekly Report` (`run-weekly-draft.mjs`), and `idle` (`time_idle >= time_busy`, `idle_outcome="succeeded"` → task `completed`).
  3. Non-private project (`D:/Pro-manage/fleet-pm`) running `pytest` → `activity_label="Running Tests"`, `is_private=False`.
  4. Dedup: `[AIVA-QA] fleet-pm` busy in `opencode.db` while Antigravity ALREADY has a running `aiva_qa` task (`pid IS NOT NULL` or transcript-originated) → skipped (zero duplicate task). When Antigravity has NO running `aiva_qa` task → tracked as `aiva_qa` (`pid=None`, `session_source="opencode_desktop"`).
  5. Stale busy session (`now_ms - max(time_busy, time_updated) > 900_000`) → treated as idle, not working.
  6. Non-contiguous `session_message.seq` (e.g. `10`, `2065`) → watermark tracks `MAX(seq)` cleanly.
  7. Pending `question` tool call → sets `awaiting_desktop_input=True` and `activity_label="Awaiting User Input"`.
  8. Missing or unreadable `opencode.db` → returns clean idle state without raising.
- [ ] **Step 2:** Implement `collector/opencode_poller.py` (strict `?mode=ro`, short per-poll connection closed in `finally`, table allow-list `sqlite_master`/`session_v2`/`session_message`/`project`, ISO-ms timestamp conversion, subagent `parent_id` rollup, deterministic UUID5 task IDs keyed by `session_id|busy_ts`).
- [ ] **Step 3:** Wire `OpenCodePoller` + `PrivacyConfig` into `collector/aiva_monitor.py`:
  - Update `_migrate_schema_for_aiva_qa` → check `"aiva_chief"` in `agent_tasks` SQL.
  - Run `scrub_private_rows(conn, privacy_cfg)` on collector startup and log `[agent-hud] Privacy scrub: sanitized N task(s), M telemetry row(s)`.
  - Route `TranscriptTailer._apply_event()`, `poll_task_logs()`, and `update_heartbeats()` through `collector/privacy.py` choke points (redacting private tasks, `poll_task_logs` stdout/stderr, and private `mission_steps`/`mission_focus`).
  - Poll `OpenCodePoller.poll()` every `1.0s` inside `run_collector()` (CLI flag `--opencode-db`, `--privacy-config`).
  - Persist `agent_heartbeats` row for `'aiva_chief'` inside `update_heartbeats()` with typed metrics (`session_source`, `project_name`, `activity_label`, `is_private`, `session_id`, `awaiting_desktop_input`, `ram_used_pct`, `server_reachable`, `server_url`).
  - Ensure `effective_server_reachable` also treats active `aiva_chief` as online proof, and `sweep_stale_running_tasks()` ignores `aiva_chief` and `pid IS NULL` OpenCode-poller tasks.
- [ ] **Step 4:** Add collector leak tests in `collector/tests/test_monitor.py` (Antigravity transcript + `poll_task_logs` touching `office-ops` stores zero sensitive bytes in `agent_tasks`/`agent_telemetry`/`agent_heartbeats`). Run `npm run test:py`.

---

## Batch 2: State Machine, 3D Stage & HUD UI (Tasks 4–5)

### Task 4: Workshop State Machine, Demo Scenario & 3D Scene Morphing

**Files:**
- Modify: `src/lib/workshop-state.ts`
- Modify: `src/lib/demo-scenario.ts`
- Modify: `src/lib/workshop-scene.ts`
- Test: `tests/workshop-state.test.ts`
- Test: `tests/demo-scenario.test.ts`

**Interfaces:**
- Consumes: `src/lib/types.ts` (`AgentName`, `HeartbeatMetrics`, `TelemetryPayload`).
- Produces (`src/lib/workshop-state.ts`):
  - `WorkshopMode` adds `"aiva_chief_active"`
  - `WorkshopSceneState` adds `aivaChiefActive`, `aivaChiefStatus`, `aivaChiefConnState`, `aivaChiefProject`, `aivaChiefActivity`, `aivaChiefPrivate`, `aivaChiefAwaitingInput`, `aivaChiefSpeech`, `aivaAvatarRole: "aiva" | "aiva_chief"`, `activeProject`, `activeProjectPrivate`, `activeActivityLabel`
  - `MissionSummaryActor` adds `projectName?: string | null`, `isPrivate?: boolean`
  - `MissionSummary` adds `activeProject: string | null`, `activeProjectPrivate: boolean`, `activeActivityLabel: string | null`
  - `ROLE_LABELS.aiva_chief = "AIVA CHIEF"`, `ROLE_BADGE_CLASS.aiva_chief`, `PROCESS_TAG_CLASS` tags for `INBOX`, `THREAD`, `DRAFT`, `REPORT`, `CHIEF`, `INPUT`

- [ ] **Step 1:** Write failing Vitest tests in `tests/workshop-state.test.ts` for:
  - `aiva_chief` working in `office-ops` (`Scanning Inbox`, `is_private: true`) → `mode === "aiva_chief_active"`, `aivaAvatarRole === "aiva_chief"`, `aivaActive === true`, `activeProject === "office-ops"`, `activeProjectPrivate === true`, `MissionSummary` includes `AIVA CHIEF` with `INBOX` tag and `activeProject: "office-ops"`.
  - Concurrent `aiva` (Builder) + `aiva_chief` → `mode === "both_working"`, `aivaAvatarRole === "aiva"` (`Builder > Chief` precedence), `MissionSummary.activeActors` includes BOTH `aiva` AND `aiva_chief`.
  - Concurrent `antigravity` + `aiva_chief` → `mode === "both_working"`, both visible in `activeActors`.
  - Legacy 4-heartbeat snapshot (missing `aiva_chief`) → degrades safely without crash.
- [ ] **Step 2:** Implement `src/lib/workshop-state.ts` updates and update `src/lib/demo-scenario.ts` to include `aiva_chief` heartbeat (plus an optional `AIVA Chief • office-ops • Scanning Inbox` privacy-safe demo step).
- [ ] **Step 3:** Update `src/lib/workshop-scene.ts`:
  - Update `createWallBoardUpdater()` cache key & rendering: show `AIVA CHIEF • <PROJECT>` + activity label + `LOCKED: METADATA-ONLY` badge when `aivaChiefActive` (and show Chief status clearly in `both_working`).
  - Add a `createStatusPillSprite("AIVA CHIEF", "#0e7490", "#f59e0b", "#fef3c7")` above the AIVA engineer (toggled visible when `st.aivaAvatarRole === "aiva_chief"`), shift AIVA's suit/visor/halo tint to Cyan+Gold when `aivaAvatarRole === "aiva_chief"`, and park/aim overhead crane cleanly in `aiva_chief_active`.
- [ ] **Step 4:** Run `npx vitest run tests/workshop-state.test.ts tests/demo-scenario.test.ts` and `npm run typecheck`.

---

### Task 5: HUD UI Components (MissionStatusBar, 3D Stage Cards, Work Orders, Live Console, Guardrail Gate)

**Files:**
- Modify: `src/components/mission-status-bar.tsx`
- Modify: `src/components/workshop-3d-stage.tsx`
- Modify: `src/components/waterfall-timeline.tsx`
- Modify: `src/components/split-terminal.tsx`
- Modify: `src/components/guardrail-gate.tsx`

**Interfaces:**
- Consumes: `WorkshopSceneState`, `MissionSummary`, `ROLE_LABELS`, `ROLE_BADGE_CLASS`, `processTagClass` from `src/lib/workshop-state.ts`.

- [ ] **Step 1:** Update `src/components/mission-status-bar.tsx`:
  - Add `aiva_chief` entry in `AGENT_PILL` (distinct cyan-amber styling).
  - Render compact Project Pill (`Folder` icon + `summary.activeProject`) and `Lock` badge (`PRIVATE`) whenever `summary.activeProjectPrivate` is true, keeping `h-11` single-line layout.
- [ ] **Step 2:** Update `src/components/workshop-3d-stage.tsx`:
  - Add `aiva_chief_active` entry to `MODE_BADGE` (`AIVA CHIEF • OPENCODE`).
  - Add `Chief: {stats.chiefJobs}` counter in top-left stats pill + `🔒 PRIVATE • METADATA-ONLY` badge when `sceneState.activeProjectPrivate`.
  - Morph the 4th bottom card between `AIVA BUILDER` and `AIVA CHIEF` when `sceneState.aivaAvatarRole === "aiva_chief"` (showing `OpenCode Desktop`, project pill, lock icon if private, activity badge, and `INPUT NEEDED` pill if `aivaChiefAwaitingInput`; clicking toggles filter on `"aiva_chief"` vs `"aiva"`).
- [ ] **Step 3:** Update `src/components/waterfall-timeline.tsx` & `src/components/split-terminal.tsx` & `src/components/guardrail-gate.tsx`:
  - Support `aiva_chief` role styling in badges and borders.
  - For private tasks/telemetry (`command_payload === ""` on private-tagged `[office-ops]` titles or `raw_payload.is_private === true`): show `🔒 METADATA-ONLY` pill and never render expandable raw payload or `stdout`/`stderr`.
  - Add one-line Monitor-Only note in `GuardrailGate` info bar for OpenCode Desktop.
- [ ] **Step 4:** Run `npm run check` (`typecheck` + `test:py` + `vitest`) to verify local Builder readiness before QA handoff.

---

## Batch 3: Independent QA Verification, Sign-Off & Physical Migration (Tasks 6–7)

### Task 6: Independent Read-Only QA Audit (`AIVA #2 QA`) & PM Sign-Off

- [ ] **Step 1:** Invoke `invoke-aiva.ps1 -WorkingDirectory "D:\Pro-manage\agent-hud" -Role QA` (Read-Only, Line-1 Invocation Rule) to run:
  - `npm run check` (`typecheck` + `pytest` + `vitest`)
  - `npm run build`
  - Privacy leak verification & zero-PII/EDR audit across changed files
  - Live `npm run hud` startup smoke check (confirm `[agent-hud] Privacy scrub`, `[agent-hud] OpenCode poller`, `[agent-hud] Collector started`, `✓ Ready`, and clean HTTP 200 on `/api/telemetry`), then cleanly stop the smoke server.
- [ ] **Step 2:** PM reviews QA's concise 5–10 line evidence report, signs off, scores Builder & QA (`0–100`), and sends feedback.

---

### Task 7: Safe Directory Migration (`D:\agent-hud` → `D:\Pro-manage\agent-hud`) & Doc Updates

- [ ] **Step 1:** Commit all feature changes cleanly inside the repo (`git status` clean) and record `HEAD` SHA.
- [ ] **Step 2:** Update path references & fix doc drift:
  - `AGENTS.md`: `D:\agent-hud` → `D:\Pro-manage\agent-hud`, `data/hud.db` → `data/agent_hud.db`, document `aiva_chief` + `rules/privacy-config.json` + OpenCode poller.
  - `D:\Pro-manage\README.md`: update `agent-hud` table row from `Junction → D:\agent-hud` to `Folder จริง`.
  - `%USERPROFILE%\.gemini\config\skills\agent-hud-3d-workshop\SKILL.md`: update reference path to `<workspace>\agent-hud`.
  - Commit doc updates inside `agent-hud`.
- [ ] **Step 3:** Safe Junction → Real Directory swap (ensuring zero running `node`/`python` processes in `agent-hud`):
  1. `cmd /c rmdir D:\Pro-manage\agent-hud` (removes ONLY the Junction reparse point — NEVER `Remove-Item -Recurse`!).
  2. `robocopy D:\agent-hud D:\Pro-manage\agent-hud /MIR /XD node_modules .next` (verify exit code `< 8`).
  3. Copy `data\agent_hud.db*` cleanly if not already mirrored, run `npm ci` inside `D:\Pro-manage\agent-hud`.
  4. Verify `git -C D:\Pro-manage\agent-hud status`, `git fsck`, and `npm run check` inside the real `D:\Pro-manage\agent-hud`.
  5. Rename `D:\agent-hud` → `D:\agent-hud.pre-move` (rollback safety net) so `D:\Pro-manage\agent-hud` is the single true home!
