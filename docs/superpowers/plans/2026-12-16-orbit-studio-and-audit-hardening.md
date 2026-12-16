# Orbit Studio UX Polish & Full-System Audit Hardening Implementation Plan

> **For agentic workers:** Implement this plan task-by-task in `<workspace-root>\agent-hud` as `AIVA -Role Builder`. Do NOT run `git commit`, `git push`, `git reset --hard`, or `git checkout --`. Keep all `.ps1` files 100% pure ASCII and introduce ZERO personal usernames, corporate names, internal LAN IPs, or hardcoded `<workspace-root>` paths in tracked files.

**Goal:** Rebrand the HUD header to **Orbit Studio**, declutter the 3D stage counter pills, add a safe 1-click **Workspace Picker Dropdown**, surface clear Thai offline/API-key failure diagnostics & provider connection badges, and remediate all critical/medium findings from the 6-Dimension Full-System Audit (`1-Click Undo` contract mismatch, `Force Kill` & `120s Reaper` on `@bot` dispatch, `AGENT_HUD_URL` port forwarding, LAN security guards, duplicate `/api/bots` polling, preset overwrite protection, and `starter-vault` / `init-vault.mjs` safety).

**Architecture:** Cohesive surgical hardening across Next.js 15 API routes (`src/app/api/**`), shared libraries (`src/lib/**`), React 19 UI components (`src/components/**`, `src/app/page.tsx`), `scripts/run-hud.mjs` + `scripts/init-vault.mjs`, `starter-vault/**`, and the Python passive collector (`collector/aiva_monitor.py`, `collector/opencode_poller.py`), backed by deterministic Vitest (`tests/phase-g-orbit-studio-hardening.test.ts`) and Python (`collector/tests/test_monitor.py`, `collector/tests/test_opencode_poller.py`) regression tests.

**Tech Stack:** Next.js 15 App Router, React 19, TypeScript, Vanilla Three.js, Node 24 `node:sqlite`, Python 3 (`unittest`), PowerShell 5.1 (pure ASCII), Vitest.

## Global Constraints

1. **Zero Secrets & Public Repo Hygiene:** Never add secrets, tokens, personal usernames, corporate/client names, internal LAN IPs, or hardcoded `<workspace-root>` paths into any file in `agent-hud`.
2. **Pure ASCII PowerShell:** `starter-vault/bin/invoke-aiva.ps1` must contain zero non-ASCII bytes (`[^\x00-\x7F]`) and zero WatchGuard EDR forbidden tokens.
3. **Backward-Compatible Tests:** Existing `92` Python tests and `173` Vitest tests must keep passing (update only assertions whose UI brand title intentionally changed to `"Orbit Studio"` if any test checks header text).
4. **Zero-3D `/mobile`:** `src/app/mobile/page.tsx` must NEVER import `three`, `workshop-scene`, or `workshop-3d-stage`.

---

### Task 1: `Orbit Studio` Rebrand, Decluttered 3D Canvas, `team_label` Display & Single `/api/bots` Poller

**Files:**
- Modify: `src/app/layout.tsx`
- Modify: `src/app/page.tsx`
- Modify: `src/app/mobile/page.tsx`
- Modify: `src/components/approval-alert-banner.tsx`
- Modify: `src/components/workshop-3d-stage.tsx`
- Modify: `src/lib/workshop-scene.ts`
- Modify: `src/components/phase-a-panels.tsx`
- Create: `src/lib/bots-client-cache.ts`

**Requirements:**
1. **`Orbit Studio` Brand Header:**
   - In `src/app/page.tsx`: replace `AGENT WORKSHOP 3D × GLOBAL-RULE HUD` with `Orbit Studio` (clean modern title styling: `Orbit` bold slate-100 + `Studio` cyan-400, normal Title Case — NOT screaming all-caps) and replace subtitle `Pastel Modern Multi-Team Campus • Antigravity & AIVA Co-Op • SQLite WAL` with `Multi-team AI workspace`.
   - In `src/app/layout.tsx`: update `metadata.title` to `"Orbit Studio — Multi-team AI workspace"`.
   - In `src/components/approval-alert-banner.tsx`: update `defaultTitle` (`"Orbit Studio"`) and flashing tab titles (`"⚠ [AIVA ERROR] Orbit Studio"`, `"🔌 [AIVA OFFLINE] Orbit Studio"`, `"⚠ [ALLOW] Orbit Studio"`).
   - In `src/app/mobile/page.tsx`: if the header shows `"Agent Workshop"` / `"AGENT HUD"`, update the brand title to `"Orbit Studio Mobile"` (`"Multi-team companion"`).
2. **Remove 3D Canvas Top-Left Mode & Task Counter Pills (`workshop-3d-stage.tsx`):**
   - Remove the `badge` (`WORKSHOP STANDBY` / mode pill) AND the `stats` counter pill (`AG: ... | Chief: ... | Builder: ... | QA: ... | Critic: ... | Alerts: ...`) completely from `Workshop3DStage`!
   - Move the Floating Team Pod Zoom Bar (`All Campus`, `🩵 Command`, `🧡 Engineering`, `💚 Office`, `🩷 Marketing`, plus dynamic custom departments) up from `top-12 left-3` to `top-3 left-3`, placing any active `PRIVATE • METADATA-ONLY`, `alertRuleLabel`, and `crossTeamDelivery` pills cleanly inline on that single row!
   - Inside `src/app/page.tsx`'s `⚙️ Tools` dropdown popover, you may optionally keep a tiny 1-line read-only `"Recent tasks in window: <rawSnapshot.tasks.length>"` note (or omit the misleading 60-row role breakdown completely).
3. **Honor `team_label` Across UI Badges, 3D Zoom Pills & 3D South-Annex Pod Rug:**
   - In `src/components/phase-a-panels.tsx` (`BotRoster` row): when `typeof bot.team_label === "string" && bot.team_label.trim()`, display `bot.team_label.trim()` on the team pill instead of the slug-derived fallback label.
   - In `src/components/workshop-3d-stage.tsx` (`teamZones` memo): for custom departments, prefer the first matching `bot.teamLabel` (if different from generic slug title) so `"Warehouse & Logistics"` displays on the 3D zoom button (`🏢 Warehouse & Logistics`).
   - In `src/lib/workshop-scene.ts` (`rebuildDynamicLayout`): include `teamLabel` in `extraLayoutSignature` and pass the custom department's `teamLabel` (uppercased or trimmed cleanly) to the South-Annex floor rug label instead of always formatting the raw `team` slug!
4. **Deduplicate 8-Second `/api/bots` Polling (`src/lib/bots-client-cache.ts`):**
   - Create a tiny client helper `fetchBotsCached(maxAgeMs = 3000)` with in-flight promise coalescing + `invalidateBotsCache()` wired to `"agent-hud:bots-updated"`, and use it in `Workshop3DStage`, `BotsStudioCore` (`phase-a-panels.tsx`), and `SplitTerminal` so mounting `Workshop3DStage` + `TeamBotsStudio` together fires **at most 1** `GET /api/bots` HTTP request per 8-second tick!
5. **UI Nits (`phase-a-panels.tsx`):**
   - Change `STUDIO_TABS` routine tab label from `"🏢 ตั้งเวลาอัตโนมัติ"` to `"⏰ ตั้งเวลาอัตโนมัติ"`.
   - On `<input type="color">`, pass `value={/^#[0-9a-fA-F]{6}$/.test(form.color) ? form.color : "#34d399"}` so typing partial hex strings into the text input never triggers browser console warnings.

---

### Task 2: Safe `Workspace Picker Dropdown` + Path Containment & LAN Security Hardening

**Files:**
- Create: `src/lib/workspaces.ts`
- Create: `src/app/api/workspaces/route.ts`
- Modify: `src/components/split-terminal.tsx`
- Modify: `src/app/api/dispatch/route.ts`
- Modify: `src/lib/dispatch-runner.ts`
- Modify: `src/lib/routines.ts`
- Modify: `src/app/api/bots/route.ts`
- Modify: `src/app/api/aiva/health/route.ts`
- Modify: `src/app/api/tasks/[id]/action/route.ts`
- Modify: `src/lib/db.ts`

**Requirements:**
1. **`src/lib/workspaces.ts` + `GET /api/workspaces`:**
   - `isSafeWorkingDirectory(rawPath: string): { ok: boolean; normalized: string; reason?: string }`:
     - Rejects empty strings, relative paths (`!path.isAbsolute`), paths containing `\r`, `\n`, or `\0`, drive roots (`path.parse(resolved).root === resolved`), and dangerous OS/temp directories (case-insensitive prefix check on Windows & POSIX: `C:\Windows`, `Program Files`, `Program Files (x86)`, `ProgramData`, `\AppData\Local\Temp`, `os.tmpdir()`, `/etc`, `/bin`, `/sbin`, `/usr`, `/System`).
   - `discoverAllowedWorkspaces(): Array<{ name: string; path: string; isPrivate: boolean; source: "current" | "sibling" | "bot" }>`:
     - Includes `process.cwd()`, immediate child directories of `path.dirname(process.cwd())` (1 level only, max 30 dirs, only directories that pass `isSafeWorkingDirectory` and contain `.git`, `package.json`, `AGENTS.md`, `pyproject.toml`, or `README.md`), plus valid `working_dir` paths from `listBots(resolveBotsRoot().root)`.
     - Deduplicates by case-insensitive normalized path and flags `isPrivate: isPrivateTarget(p).isPrivate`.
   - `GET /api/workspaces`: strictly desktop-only via `rejectIfLanRequest(req)` (`403` over LAN; do NOT add `/api/workspaces` to `scripts/run-hud.mjs` `isLanAllowedPath`). Returns `{ workspaces }`.
2. **`Workspace Picker Dropdown` in `SplitTerminal` (`src/components/split-terminal.tsx`):**
   - Fetch `/api/workspaces` once on mount (gracefully falling back to empty list if offline).
   - Also fetch bot `localOnly` map from `fetchBotsCached()` so the UI knows whether the selected `dispatchTarget` is a `local_only` bot (core roles `builder`/`qa`/`critic` run local AIVA by default; custom bots check `bot.localOnly`).
   - Render a compact `<select aria-label="เลือกโฟลเดอร์โปรเจกต์ (Workspace)">` beside `FolderOpen`:
     - `value=""`: `"📌 ใช้ไดเรกทอรีประจำตัวของบอท (ค่าเริ่มต้น)"`
     - Each discovered workspace `w`: label `${w.isPrivate ? "🔒" : "📁"} ${w.name} (${w.path})`, disabling `w.isPrivate` workspaces when `dispatchTarget` is a custom bot with `localOnly === false` (`title="โปรเจกต์ลับ — ใช้ได้เฉพาะบอท Local-Only"`).
     - If `workingDir` is set to a custom path not in `workspaces`, or user picks `"__custom__"` (`"✏️ พิมพ์ Path โปรเจกต์เอง..."`), render the compact validated custom path `<input>` right next to the dropdown with a quick `"×"` clear button!
3. **LAN & Guardrail Security Fixes (`X-1`, `X-2`, `X-5`, `PM-2`, `H-3`):**
   - `POST /api/dispatch` (`src/app/api/dispatch/route.ts`): if `isLanGatewayRequest(req)` and `typeof body.working_dir === "string" && body.working_dir.trim() !== ""`, return `403 { error: "working_dir_override_desktop_only" }`.
   - `executeDispatch` (`src/lib/dispatch-runner.ts`):
     - If `body.working_dir` is provided and non-empty, validate with `isSafeWorkingDirectory(body.working_dir)` -> if `!ok`, return `{ status: 400, payload: { error: "unsafe_working_dir", reason } }` AND verify `fs.existsSync(safe.normalized)` -> `400` if missing.
     - If a custom bot has `botLocalOnly === false` and `isPrivateTarget(workDir, cleanPrompt).isPrivate === true` AND the bot's configured model is a Cloud model (`!isLocalModelId(botModel)`), return `{ status: 400, payload: { error: "cloud_bot_cannot_target_private_workspace" } }`!
     - Scan `cleanPrompt` with `scanForInjection(cleanPrompt)` -> if `reasons.length > 0`, return `{ status: 400, payload: { error: "unsafe_prompt", reasons } }`.
   - `createRoutine` (`src/lib/routines.ts`): validate `prompt` with `scanForInjection(prompt)` (throw `Error("unsafe_routine_prompt: ...")`) and if `workingDir` is non-empty, validate with `isSafeWorkingDirectory(workingDir)`.
   - `GET /api/bots` (`src/app/api/bots/route.ts`): when `isLanGatewayRequest(req)` is true:
     - On `?slug=`: return `403` over LAN.
     - On listing: return `{ mode, botsRoot: "", vaultHome: null, bots: listBots(root).map((b) => ({ ...b, working_dir: "", persona: "" })), availableSkills: [], presets: [], departmentBlueprints: [] }`.
   - `POST /api/aiva/health` (`src/app/api/aiva/health/route.ts`): reject `body.test_url` with `403 { error: "test_url_forbidden_outside_test" }` whenever `!process.env.VITEST && process.env.NODE_ENV !== "test"`.
   - `POST /api/tasks/[id]/action` (`src/app/api/tasks/[id]/action/route.ts`) & `applyTaskAction` (`src/lib/db.ts`):
     - Reject `body.action === "edit"` when `isLanGatewayRequest(req)` is true (`403 { error: "edit_action_desktop_only" }`).
     - In `applyTaskAction`, when `action === "edit"` and `!isPrivateTask && typeof editedPayload === "string" && editedPayload.trim()`:
       - Run `scanForInjection(editedPayload)` and `scanCommandText(editedPayload)`!
       - If injection patterns match or `scan.risk_level === "high"`, do NOT flip `status` to `"running"` — keep `nextStatus = "awaiting_approval"`, update `risk_level = "high"` and `matched_rules = JSON.stringify(scan.matched_rules)`, and emit a `rule_alert` / warning summary so a user cannot smuggle a high-risk WatchGuard EDR command past a medium-risk edit!

---

### Task 3: Bot Offline / Model API Failure Diagnostics, Provider Connection Badges, Port Forwarding & Bot CRUD Hygiene

**Files:**
- Modify: `scripts/run-hud.mjs`
- Modify: `src/lib/dispatch-runner.ts`
- Modify: `src/components/phase-a-panels.tsx`
- Modify: `src/components/waterfall-timeline.tsx`
- Modify: `src/lib/bots.ts`
- Modify: `src/app/api/bots/route.ts`
- Modify: `src/lib/db.ts`

**Requirements:**
1. **Always Forward `AGENT_HUD_URL` & `HUD_PORT` (`scripts/run-hud.mjs`):**
   - Unconditionally set `webEnv.HUD_PORT = String(port)` and `webEnv.AGENT_HUD_URL = "http://127.0.0.1:" + port` before spawning `next` (and pass `AGENT_HUD_URL` to `collector` env too) so `executeDispatch` -> `invoke-aiva.ps1` ALWAYS hits the real active HUD port (`3000`, `3200`, or `19300`)!
   - Also in `src/lib/dispatch-runner.ts`: pass `"-HudUrl", process.env.AGENT_HUD_URL || ("http://127.0.0.1:" + (process.env.HUD_PORT || "3000"))` explicitly in `args` when spawning `invoke-aiva.ps1`, AND pass `"-SkipHudGuardrail"` when `executeDispatch` has already verified `scanCommandText(cleanPrompt).risk_level === "low"` (preventing a redundant round-trip; when `scan.risk_level !== "low"`, do NOT pass `-SkipHudGuardrail` and avoid creating two separate `running` + `awaiting_approval` rows — or mark the dispatch row with the scanned `risk_level` & `matched_rules`).
2. **Surface Clear Thai Bot / Network / Model API Failure Diagnostics in `LIVE CONSOLE` (`src/lib/dispatch-runner.ts`):**
   - Export a pure helper `classifyDispatchFailure(code: number | null, outputTail: string, opts: { isPrivate: boolean; botLocalOnly: boolean; model?: string; target: string }): { summary: string; detail: string }`:
     - Detects internal LAN / AIVA offline (`ECONNREFUSED`, `ETIMEDOUT`, `ECONNRESET`, `unreachable`, `socket hang up`, `Unable to connect`):
       - If `opts.botLocalOnly || opts.isPrivate`: `"🔌 @" + opts.target + " ไม่สามารถเชื่อมต่อ Local AIVA ได้ (บอทนี้ล็อก 🔒 LOCAL-ONLY เพื่อปกป้องข้อมูลลับ — กรุณาเชื่อมต่อเครือข่ายภายใน/VPN)"`
       - Else: `"🔌 @" + opts.target + " ไม่สามารถเชื่อมต่อ Local AIVA ได้ — กรุณาต่อเครือข่ายภายใน/VPN หรือสลับโมเดลของบอทในหน้า Team & Bots ไปใช้ Cloud AI ที่เชื่อม API Key แล้ว"`
     - Detects Cloud / Model API errors (`401`, `403`, `429`, `API key`, `api_key`, `Unauthorized`, `quota`, `insufficient`, `ProviderModelNotFound`, `model_not_found`, ` authentication`, `billing`):
       - `"🔑 @" + opts.target + " เรียกใช้ API ของโมเดลไม่สำเร็จ (ยังไม่ได้ตั้งค่า API Key / คีย์ไม่ถูกต้อง / โควตาเต็ม) — ตรวจสอบคีย์ใน OpenCode หรือสลับไปใช้โมเดลที่ขึ้นสถานะ 🟢 พร้อมใช้"`
     - Detects `[LOCAL-ONLY GUARD]` (`code === 2` & `LOCAL-ONLY GUARD`) and `[CLOUD-LEAK AIRLOCK]` (`code === 5`).
     - Fallback: `"⚠ @" + opts.target + " ทำงานไม่สำเร็จ (exit code " + (code ?? "error") + ") — เปิดแท็บ >_ ดู Log จริง เพื่อดูรายละเอียด"`
     - **Privacy Rule:** When `opts.isPrivate` is `true`, `detail` MUST be `""` (strict Metadata-Only — NEVER persist raw `outputTail` for private tasks!). When `opts.isPrivate` is `false`, `detail` strips ANSI codes and caps at `1200` chars.
   - In `finalize(code)`:
     - Check current DB status of `taskId` first: if `status === "killed"` or `status === "rejected"`, do NOT overwrite `status` with `"completed"`/`"failed"`!
     - When `code !== 0` (or when `outputTail` contains an explicit fatal provider/auth error while `code !== 0`): insert an `'error'` row into `agent_telemetry` (`task_id = taskId`, `source_agent = executor`, `target_agent = 'user'`, `event_type = 'error'`, `speech_summary = failure.summary`, `raw_payload = JSON.stringify({ bot_id: botId, is_private: isPriv, exit_code: code, ...(failure.detail ? { stderr: failure.detail } : {}) })`) so the operator IMMEDIATELY sees why the bot failed in `LIVE CONSOLE`!
3. **Provider Connection Status (`connected_providers`) & Default Model in `TeamBotsStudio` (`src/components/phase-a-panels.tsx`) + Retry Button (`src/components/waterfall-timeline.tsx`):**
   - In `BotsStudioCore` (`phase-a-panels.tsx`):
     - Store `connectedProviders` (`Set<string>`) from `modelsData.connected_providers` (`GET /api/models`). A model `m` (`"<provider>/<name>"`) is considered connected if `connectedProviders.has(provider)` or (`provider === "local" || provider === "ollama"` when configured).
     - Initialize `form.model` to `DEFAULT_LOCAL_MODEL` (`"aiva/qwen3.8-flash-next"`) when opening `+ New Bot` so `Save Bot` is NEVER silently disabled!
     - Format `<option>` labels in both the inline per-bot switcher and `+ New Bot` model dropdown as:
       `${isConnected ? "🟢" : "⚠️"} ${m}${isConnected ? "" : " (ยังไม่เชื่อม API Key)"}`
     - When a user selects an unconnected provider model, show an amber inline hint (`"⚠️ Provider นี้ยังไม่ได้ผูก API Key ใน OpenCode — บอทจะรันไม่ผ่านจนกว่าจะตั้งค่าคีย์ หรือสลับกลับไปโมเดล 🟢"`).
   - In `WaterfallTimeline` (`src/components/waterfall-timeline.tsx`): on `failed` `@bot` tasks (`task.status === "failed" && task.bot_id && !isPrivate`), render a compact `🔄 ลองใหม่` button that dispatches `"agent-hud:prefill-dispatch"` with `{ target: task.bot_id, prompt: "@" + task.bot_id + " " + (task.command_payload || task.title) }` so the user can review/switch model and re-send in 1 click (never auto-sending without human confirmation!).
4. **Preset Overwrite Guard, Role-Config Cleanup & YAML Newline Sanitization (`src/lib/bots.ts`, `src/app/api/bots/route.ts`, `src/lib/db.ts`):**
   - Add `deleteRoleConfig(roleKey: string, dbPath?: string): void` in `src/lib/db.ts`.
   - In `DELETE /api/bots`: call `deleteRoleConfig("bot:" + slug)` (guarded by `!(process.env.VITEST && !process.env.AGENT_HUD_DB)`) so deleting a bot NEVER leaves orphan `bot:<slug>` keys in `GET /api/models`!
   - In `POST /api/bots` (`mode === "import_markdown"`): if `importedModel`, also call `upsertRoleConfig("bot:" + slug, importedModel)`.
   - In `POST /api/bots`: accept `create_only?: boolean`; when `body.create_only === true && existed`, return `409 { error: "bot_already_exists", message: "Bot slug already exists. Edit the existing bot or choose a different slug." }`. Pass `create_only: editingSlug === null` from `handleSaveBot()` in `phase-a-panels.tsx` (and show an inline warning if `!editingSlug && bots.some((b) => b.slug === form.slug.trim())`).
   - In `src/lib/bots.ts`:
     - Strip `[\r\n]+` from `model`, `workingDir`, `team`, `teamLabel`, `color`, `hat`, `memoryPolicy`, and `extraFrontmatter` values in `buildBotMarkdown` and `updateBotMarkdownModel` so newline frontmatter key-injection is impossible (`B-2`)!
     - Rename the conflicting preset slug in `PRESET_BOTS` from `"marketing-strategist"` to `"growth-campaign-strategist"` (and give `"content-creator"` distinct color `"#f43f5e"`) so no preset collides with the 4 real active Vault bots (`S-1`, `S-5`).

---

### Task 4: Fix `1-Click Undo` Snapshot Contract (`PM-7` & `B-3`) + Collector `Force Kill` & `120s Reaper` (`H-1`, `B-1`, `PM-4`, `D-1`, `B-4`)

**Files:**
- Modify: `src/app/api/snapshots/route.ts`
- Modify: `src/app/api/snapshots/[id]/undo/route.ts`
- Modify: `collector/aiva_monitor.py`
- Modify: `collector/opencode_poller.py`
- Modify: `src/lib/privacy.ts`
- Modify: `src/lib/guardrail.ts`

**Requirements:**
1. **`POST /api/snapshots` Dual-Contract Normalization (`src/app/api/snapshots/route.ts`):**
   - Support BOTH:
     - **Contract A (existing TS/Vitest callers):** `body.files` array of `{ path, action, before, after }` + `body.is_private?: boolean | number`.
     - **Contract B (`invoke-aiva.ps1` `Send-TurnSnapshot`):** `body.files_json` (JSON string or array of `{ path, kind | action, after_sha256, before_sha256 }`) + `body.backups_json` (JSON string or object mapping `relPath -> { sha256?, base64?, encoding?, content? }`) + `body.lines_added`, `body.lines_deleted`, `body.undoable`, `body.undo_reason`, `body.is_private` (`true | 1 | "1"`).
   - When `body.files` is absent/empty and `body.files_json` is provided:
     - Parse `files_json` & `backups_json` safely, reject any entry failing `isUnsafePath` or `isSensitivePath`, map `kind -> action` (`"added" | "modified" | "deleted"`), normalize each backup entry to `{ encoding: "base64", content: entry.base64 }` (or `{ encoding: "utf8", content: entry.content }`), enforce the `512 KB` byte cap on `backupsJson`, run `isPrivateTarget(projectDir, joinedFiles + " " + diffPreview)` (plus `Boolean(body.is_private === true || Number(body.is_private) === 1)`), and set `undoable = 0, undoReason = "no_files_changed"` whenever `normalizedCount === 0`!
   - Also for Contract A: if `files.length === 0`, set `undoable = 0, undoReason = "no_files_changed"` so empty 0-file snapshots never display an active `"1-Click Undo"` button!
2. **`POST /api/snapshots/[id]/undo` Zero-Byte Truncation Guard & Atomic Rollback (`src/app/api/snapshots/[id]/undo/route.ts`):**
   - Accept `action` OR `kind` on `SnapshotFileEntry`, and accept `{ encoding: "base64" | "utf8", content: string }` OR `{ base64: string }` on `BackupEntry`.
   - In **Phase 1 pre-check**: for every `"modified"` or `"deleted"` entry, verify a valid backup buffer exists (`typeof backup?.content === "string"` or `typeof backup?.base64 === "string"`). If missing, push `{ path: rel, reason: "missing_backup" }` to `conflicts` (`409 undo_conflict` with **ZERO disk writes** — NEVER fall back to `Buffer.alloc(0)`!).
   - In **Phase 2 restore**: snapshot previous on-disk bytes of each target in memory before mutating so if any file write/unlink throws midway, restore all already-mutated files in `catch` before returning `500`!
3. **Collector `Force Kill` & `120s Reaper` + Clean Log Deduplication (`collector/aiva_monitor.py` & `collector/opencode_poller.py`):**
   - In `verify_and_kill_pid` (`collector/aiva_monitor.py`): accept `allowed_exes: Tuple[str, ...] = ("opencode-cli.exe", "powershell.exe")` (still checking `is_protected_fn(pid)` first so OpenCode Desktop daemon is NEVER touched, and `taskkill /PID <pid> /T /F` kills the dispatched `powershell.exe` wrapper + child `opencode-cli.exe` tree!).
   - In `process_kill_requests` (`collector/aiva_monitor.py:1351-1365`): ONLY clear `UPDATE agent_tasks SET pid = NULL WHERE id = ?` when `ok` is `True` OR `"not running"` in `msg.lower()` (do NOT destroy `pid` if a kill attempt was refused!).
   - In `sweep_stale_running_tasks` (`collector/aiva_monitor.py:369-417`): accept optional `pid_lookup_fn: Callable[[int], Optional[str]] = get_process_name_by_pid`; when `pid is not None`, treat the task as still alive if `str(pid) in alive` OR (`int(pid) > 0 and pid_lookup_fn(int(pid)) is not None` when using real OS lookup — keep unit tests passing by checking `str(pid) in alive` first and only calling `pid_lookup_fn` when `aiva_pids` came from live OS or make `pid_lookup_fn` default to `None` in pure unit tests and pass `get_process_name_by_pid` from `run_collector`!). Wait — making `pid_lookup_fn: Optional[Callable[[int], Optional[str]]] = None` and passing `pid_lookup_fn=get_process_name_by_pid` from `run_collector` guarantees 100% backward compatibility with every existing `test_monitor.py` fake-PID unit test while fixing live `powershell.exe` premature reaping!
   - Remove line `1648-1650` (`UPDATE agent_tasks SET executor = 'antigravity' WHERE executor = 'aiva' AND (tool_category = 'file' ...)` in `run_collector`) so historical bot file-inspection tasks are never misattributed to `antigravity` on restart (`B-1`)!
   - Prevent duplicate consecutive `Task exited with code ...` telemetry inserts for the same `(task_id, speech_summary)` in `TranscriptTailer` (`collector/aiva_monitor.py`).
   - In `collector/opencode_poller.py` (`_is_busy`, line 171): allow `time_archived is not None` when `self._role_of(session) in ("aiva_qa", "aiva_critic") or self._bot_id_of(session) is not None` so `--archived` `zero_memory` bots stay visible while busy (`PM-4`)!
   - In `src/lib/privacy.ts` (`loadPrivacyConfig`): when `Array.isArray(raw.private_projects) && raw.private_projects.length > 0`, use it, else fall back to `FALLBACK_CONFIG.privateProjects` (matching `collector/privacy.py`'s non-empty fallback `D-1`!).
   - In `src/lib/guardrail.ts` (`loadGlobalRules`): wrap `fs.readFileSync`/`JSON.parse` in `try/catch` returning `[]` on missing/corrupt file instead of crashing with `500` (`B-4`).

---

### Task 5: Sync `starter-vault` & Harden `scripts/init-vault.mjs` Against Clobbering Real Vaults

**Files:**
- Modify: `starter-vault/bin/invoke-aiva.ps1`
- Modify: `starter-vault/01-Global-Rules/GLOBAL-RULES.md`
- Modify: `starter-vault/06-Bots-Roster/personal-secretary/bot.md`
- Modify: `starter-vault/06-Bots-Roster/security-auditor/bot.md`
- Modify: `scripts/init-vault.mjs`
- Modify: `README.md`
- Modify: `AGENTS.md`

**Requirements:**
1. **`starter-vault/bin/invoke-aiva.ps1` (Pure ASCII, Zero Personal/Corporate Paths):**
   - Update line 460 `[LOCAL-ONLY GUARD]` regex from `'^(aiva|local)/'` to `'^(aiva|local|vllm|ollama)/'` (matching `src/lib/models-catalog.ts` and deployed wrapper `P-1`).
   - Add script-relative/parent sibling `rules\privacy-config.json` discovery (`Join-Path (Split-Path $PSScriptRoot -Parent) '..\agent-hud\rules\privacy-config.json'` resolved safely if it exists) without hardcoding any drive letter or username!
   - Ensure `Read-BotDefinition` defaults `local_only = $true` when the `local_only:` frontmatter key is omitted so `invoke-aiva.ps1` and `src/lib/bots.ts:492` agree 100% (`S-4`).
2. **`starter-vault` Markdown Templates:**
   - Update `starter-vault/01-Global-Rules/GLOBAL-RULES.md` to document `[LOCAL-ONLY GUARD]`, `[CLOUD-LEAK AIRLOCK]` (`exit 5`), and `Zero-Memory` auditor roles cleanly.
   - Update `starter-vault/06-Bots-Roster/personal-secretary/bot.md` frontmatter to include `slug: personal-secretary`, `name: Personal Secretary`, `team: office`, `hat: headset`, `color: "#34d399"`, `local_only: true`, `memory_policy: persistent`.
   - Update `starter-vault/06-Bots-Roster/security-auditor/bot.md` frontmatter to include `slug: security-auditor`, `name: Security Auditor`, `engine_role: QA`, `team: engineering`, `hat: glasses`, `color: "#2dd4bf"`, `local_only: true`, `memory_policy: zero_memory`.
3. **Harden `scripts/init-vault.mjs` (`P-2` — Idempotent & Non-Destructive by Default):**
   - Support `--force` flag (default `false`).
   - In `copyTree(src, dest, dry, counter, force)`: when `!force && fs.existsSync(d)`, **skip overwriting existing files** (`counter.skipped += 1`) instead of clobbering customized `GLOBAL-RULES.md` or `bot.md`!
   - Before overwriting `opts.pointerPath` (`~/.gemini/bin/.vault-path`): if `!opts.force && fs.existsSync(opts.pointerPath)`, read the existing pointer path; if it points to a DIFFERENT existing directory that contains `01-Global-Rules/GLOBAL-RULES.md`, **do NOT overwrite `.vault-path`** (fail safely with `"Refusing to overwrite active vault pointer (<existing>) with <target>. Pass --force or --target <existing>."`) so running `npm run vault:init` never accidentally orphans a user's real vault!
4. **Docs Update (`README.md` & `AGENTS.md`):**
   - Note the **Orbit Studio** UI header name, the 1-click **Workspace Picker Dropdown**, provider connection indicators (`🟢 / ⚠️`), and `[CLOUD-LEAK AIRLOCK]` / LAN security boundaries concisely.

---

### Task 6: Comprehensive Regression Test Suite (`tests/phase-g-orbit-studio-hardening.test.ts` + Python Collector Tests)

**Files:**
- Create: `tests/phase-g-orbit-studio-hardening.test.ts`
- Modify: `collector/tests/test_monitor.py`
- Modify: `collector/tests/test_opencode_poller.py`

**Required Test Assertions:**
1. `POST /api/snapshots` + `POST /api/snapshots/[id]/undo`:
   - Accepts PowerShell `Send-TurnSnapshot` contract (`files_json` with `kind`, `backups_json` with `base64`, `is_private: 0 | 1`) and restores modified/added files byte-for-byte via `/undo`!
   - `0`-file snapshots set `undoable === 0` (`"no_files_changed"`).
   - Missing backup entry in `/undo` returns `409 undo_conflict` (`missing_backup`) and NEVER truncates the file to `0 bytes`!
2. `Workspace Picker` & Path Containment (`isSafeWorkingDirectory` + `GET /api/workspaces` + `POST /api/dispatch`):
   - Rejects `C:\Windows\System32`, `$env:TEMP`, and `D:\` drive root (`400 unsafe_working_dir`), blocks `GET /api/workspaces` and `working_dir` overrides over LAN (`403`), and blocks injection prompts in `executeDispatch` / `createRoutine` (`400`).
3. Security Guards (`PM-2`, `X-1`, `X-5`, `B-2`, `S-1`, `PM-5`):
   - `applyTaskAction("edit")` with a high-risk command pattern keeps `status === "awaiting_approval"` and upgrades `risk_level === "high"` (and `POST /api/tasks/[id]/action` blocks `edit` from LAN with `403`).
   - `GET /api/bots` over LAN strips `botsRoot`, `vaultHome`, `working_dir`, and `persona`.
   - `POST /api/bots` with `create_only: true` returns `409` on existing slug (`S-1`), strips `\r\n` from frontmatter fields (`B-2`), and `DELETE /api/bots` removes `bot:<slug>` from `agent_role_configs` (`PM-5`).
4. Failure Classification (`classifyDispatchFailure`):
   - Produces clear Thai offline diagnostic for `ECONNREFUSED` (distinguishing `local_only` vs switchable bot), clear Thai API-key/quota diagnostic for `401`/`429`, and redacts `detail` to `""` when `isPrivate: true`.
5. `scripts/init-vault.mjs`:
   - Refuses to overwrite an existing customized `GLOBAL-RULES.md` or hijack an active `.vault-path` pointing to another vault without `--force`.
6. Python Collector (`test_monitor.py` & `test_opencode_poller.py`):
   - `verify_and_kill_pid` terminates `powershell.exe` wrapper PID while still refusing protected OpenCode Desktop daemon, `process_kill_requests` preserves `pid` on refusal, `sweep_stale_running_tasks` with `pid_lookup_fn` does NOT reap an alive `powershell.exe` PID, and `OpenCodePoller` tracks `--archived` `[BOT-<slug>]` `zero_memory` sessions while busy.
