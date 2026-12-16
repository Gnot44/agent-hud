# Phase F: Streamlined Dual-Mode HUD, Active Workers Bar, Bot Edit Studio & Cloud-Leak Airlock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Follow `aiva-3role-zero-overlap` (`AIVA -Role Builder` implements Tasks 1–3 in `agent-hud`, `AIVA -Role QA` verifies read-only, and Active PM/Chief applies Task 4 in Master Vault + runs Live Visual QA and git commits). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 5 permanent `IDLE` bottom cards with a human-readable `Active Workers Bar` (supporting custom department bots), add full `✏️ Edit Bot` CRUD + per-bot exclusive skill discovery + 2-way model sync, declutter the HUD into `📡 Monitor` (2-column 50:50) vs `🏢 Team & Bots` (full-width studio) with universal multi-department handoffs and direct `@bot` `working_dir` dispatch, and enforce the `[CLOUD-LEAK AIRLOCK]` hard-block for `local_only` bots and private projects.

**Architecture:** Pure state derivation in `src/lib/workshop-state.ts` (`deriveActiveWorkers`) and `src/lib/handoff-brief.ts` drives the 3D stage overlay and multi-hop cross-team handoffs without touching SQLite schemas. Bot file helpers in `src/lib/bots.ts` + `src/lib/db.ts` (`upsertRoleConfig`) keep Obsidian `06-Bots-Roster/<slug>/bot.md` (including `<slug>/skills/*/SKILL.md` and extra frontmatter scalars like `icon`/`engine_role`) in 2-way sync with `agent_role_configs`, while `dispatch-runner.ts` and `invoke-aiva.ps1` enforce `[CLOUD-LEAK AIRLOCK]` via parent-process ancestry verification.

**Tech Stack:** Next.js 15 (App Router), React 19, TypeScript 5.7, Tailwind CSS 4, Three.js, Node 24 `node:sqlite` (WAL), Vitest 3, PowerShell 5.1 (pure ASCII, WatchGuard EDR-safe).

**Spec:** `docs/superpowers/specs/2026-12-16-phase-f-streamlined-ux-design.md`

## Global Constraints

- Preserve all 5 core 3D avatars + up to 24 custom roster Chibi avatars on the 3D Pastel Office floor; only the 2D bottom overlay cards become active-only.
- Cap 3D render loop at `30 FPS` (`15 FPS` when host RAM `>= 90%`, paused when hidden or `Eco 3D` is active), zero runtime texture allocations on theme switch, and keep `/mobile` strictly Zero-3D (`< 10 kB`).
- Never display raw stdout dumps (`ORIGIN_MAIN_COMMITS: 1...`, `Task exited with code 0`) in `Active Workers Bar` descriptions, and never leak private (`office-ops` / `is_private` / `local_only`) titles, prompts, or file paths.
- Enforce `[LOCAL-ONLY GUARD]` (`400 local_only_requires_local_model`) and `scanForInjection` across all bot create, edit, markdown import, and model-switch paths.
- Open-source public repository hygiene: zero secrets, tokens, personal usernames, corporate names, or internal LAN IPs anywhere in code, tests, or docs.
- Builder must NOT run `git commit`, `git push`, `git reset --hard`, or `git checkout --`.

## Review Focus

1. **Completed task with stale uppercase stdout telemetry (`ORIGIN_MAIN_COMMITS: 1...`) while agent is idle or starting a new plan:** `deriveActiveWorkers` returns `[]` when idle, and when working uses `mission_focus` / running task `title` / humanized tool fallback — never the raw stdout telemetry line.
2. **Custom department bot task (`bot_id: "marketing-strategist"`) running on executor `aiva` while `heartbeats.aiva.status === "working"`:** `deriveActiveWorkers` emits **one** `@marketing-strategist` card (`🩷 Marketing`) and suppresses the duplicate generic `AIVA BUILDER` card unless a second non-bot `aiva` task is concurrently running.
3. **Editing an existing `bot.md` that contains extra frontmatter keys (`icon: briefcase`, `engine_role: Builder`) and multi-section Markdown body (`## Role`, `## Rules`):** `GET /api/bots` returns full `persona`, and `POST /api/bots` edit round-trip preserves `icon`, `engine_role`, `skills`, `local_only`, and `persona` without dropping fields or duplicating headers.
4. **Switching per-bot model via `POST /api/models` (`role_key: "bot:<slug>"`) when `<slug>/bot.md` has no prior `model:` key vs an existing `model:` key:** `updateBotMarkdownModel` surgically updates or inserts `model:` inside YAML frontmatter while keeping all other keys and body byte-intact, and still rejects cloud models when `localOnly === true`.
5. **Triggering `↪ ส่งต่อ` or `ปรึกษา AIVA Critic` while inside `🏢 Team & Bots` (where `SplitTerminal` is unmounted):** `AgentHudPage` captures `pendingPrefill`, switches `viewMode` to `"monitor"`, and passes `prefill` into the newly mounted `SplitTerminal` so the `@bot Quick Dispatch Bar` is populated with zero lost events.

---

### Task 1: Bot CRUD Round-Trip (`persona`, `exclusive_skills`, Extra Frontmatter, 2-Way Model Sync & `LocalHud` Caller Tag)

**Files:**
- Modify: `src/lib/db.ts`
- Modify: `src/lib/bots.ts`
- Modify: `src/app/api/bots/route.ts`
- Modify: `src/app/api/models/route.ts`
- Modify: `src/app/api/memory/route.ts`
- Modify: `src/lib/dispatch-runner.ts`
- Create: `tests/phase-f-streamlined-ux.test.ts`

**Interfaces:**
- Produces in `src/lib/db.ts`:
  - `export function upsertRoleConfig(roleKey: string, model: string, dbPath?: string): void`
- Produces in `src/lib/bots.ts`:
  - `BotSummary` extended with `persona: string` and `exclusive_skills: string[]`
  - `buildBotMarkdown` extended with `extraFrontmatter?: Record<string, string>`
  - `export function extractExtraBotFrontmatter(front: Record<string, string | string[] | undefined>): Record<string, string>` (collects scalar keys outside the managed form set: e.g. `icon`, `engine_role`)
  - `export function updateBotMarkdownModel(content: string, model: string): string`
- Produces in `src/app/api/bots/route.ts`:
  - `GET /api/bots?slug=<slug>` -> `200 { bot: BotSummary }` | `404 { error: "bot not found" }` | `400 { error: "invalid slug" }`
  - `POST /api/bots` -> `{ ok: true, mode: "create" | "update" | "import", updated?: boolean, slug, name }`
- Produces in `src/lib/dispatch-runner.ts`:
  - Spawns `invoke-aiva.ps1` with `"-CallerSource", "LocalHud"` before `"-WorkingDirectory"`.

- [ ] **Step 1: Create `tests/phase-f-streamlined-ux.test.ts` with failing tests for Bot Edit round-trip, extra frontmatter preservation, bot-exclusive skills, `updateBotMarkdownModel`, 2-way `/api/models` <-> `bot.md` sync, and `GET /api/bots?slug=`**

Include tests verifying:
1. Existing `bot.md` containing `icon: briefcase`, `engine_role: Builder`, and markdown persona body round-trips through `GET /api/bots?slug=exec-sec` (`bot.persona` contains the markdown body) and `POST /api/bots` edit (updating `description`, `hat`, `skills`, `persona`, `model` while keeping `icon: briefcase` and `engine_role: Builder` in `bot.md` and syncing `agent_role_configs['bot:exec-sec']`).
2. Exclusive skill file at `<botsRoot>/exec-sec/skills/vip-travel-booking/SKILL.md` appears in `exec-sec`'s `bot.exclusive_skills` and `bot.skills`, and does NOT appear on sibling bots.
3. `updateBotMarkdownModel` updates `model:` when present and inserts `model:` before closing `---` when absent without altering `icon`, `skills`, or body; `POST /api/models` with `role_key: "bot:exec-sec"` updates `exec-sec/bot.md` on disk while still rejecting `google/gemini-2.5-pro` with `400 local_only_requires_local_model` when `local_only: true`.
4. A custom bot saved with `memory_policy: "zero_memory"` is rejected by `POST /api/memory` (`scope: "bot"`) with `400` (`Zero-memory bot`), and auditor presets (`security-auditor`, `e2e-qa-tester`) carry `memoryPolicy: "zero_memory"` by default.

- [ ] **Step 2: Run Vitest on `tests/phase-f-streamlined-ux.test.ts` to confirm red failure**

Run: `npx vitest run tests/phase-f-streamlined-ux.test.ts`
Expected: FAIL (missing `updateBotMarkdownModel`, `persona`, `exclusive_skills`, `?slug=` handler).

- [ ] **Step 3: Implement `upsertRoleConfig`, `bots.ts` extensions, `/api/bots`, `/api/models`, and `dispatch-runner.ts` `-CallerSource LocalHud`**

Key rules:
- In `POST /api/bots`, call `upsertRoleConfig("bot:" + slug, model)` inside `try { ... } catch {}` only when `model` is non-empty and `!(process.env.VITEST && !process.env.AGENT_HUD_DB)`.
- In `listAvailableSkills(vaultHome)`, scan user home skill roots (`~/.agents/skills`, `~/.gemini/config/skills`, `~/.config/opencode/skills`) only when `!process.env.VITEST` so isolated unit tests remain deterministic.
- In `dispatch-runner.ts`, add `"-CallerSource", "LocalHud"` to the `powershell.exe` argument array after `INVOKE_SCRIPT`.

- [ ] **Step 4: Re-run Vitest on `tests/phase-f-streamlined-ux.test.ts` + existing Phase A/D/E suites**

Run: `npx vitest run tests/phase-f-streamlined-ux.test.ts tests/phase-a-features.test.ts tests/phase-d-teams-handoff.test.ts tests/phase-e-departments-models.test.ts`
Expected: PASS (`0` failures).

---

### Task 2: `deriveActiveWorkers`, Human-Readable Activity Strip & Universal Multi-Department Handoff

**Files:**
- Modify: `src/lib/handoff-brief.ts`
- Modify: `src/lib/workshop-state.ts`
- Modify: `tests/phase-f-streamlined-ux.test.ts`

**Interfaces:**
- Produces in `src/lib/handoff-brief.ts`:
  - `buildCrossTeamHandoffBrief(input: { sourceLabel: string; targetBotSlug: string; targetTeam?: string | null; projectName?: string | null; featureTitle: string; technicalSummary?: string | null; filesChanged?: number | null; isPrivate?: boolean }): string`
- Produces in `src/lib/workshop-state.ts`:
  - `export interface ActiveWorkerItem` (exact fields per Spec §5.1)
  - `export function humanizeWorkerActivity(text: string | null | undefined): string | null`
  - `export function deriveActiveWorkers(snapshot: HudSnapshot, sceneState?: WorkshopSceneState): ActiveWorkerItem[]`

- [ ] **Step 1: Add failing unit tests in `tests/phase-f-streamlined-ux.test.ts` for `deriveActiveWorkers`, `humanizeWorkerActivity`, `buildCrossTeamHandoffBrief` (Office/Secretary Draft-Only vs Marketing vs Engineering), and multi-hop `crossTeamDelivery` (`marketing -> office`)**

Cover all 5 Review Focus cases:
1. All-idle snapshot (even with completed tasks and `ORIGIN_MAIN_COMMITS: 1 PUBLIC_LEAK_MATCHES: 0` telemetry) -> `deriveActiveWorkers` returns `[]`.
2. Active Antigravity with stale uppercase stdout telemetry -> `activityText` uses `mission_focus` or Thai tool fallback (`กำลังวางแผนและวิเคราะห์โครงสร้าง`), never raw stdout.
3. Active custom bot task (`bot_id: "marketing-strategist"`, `executor: "aiva"`, `heartbeats.aiva.status = "working"`) -> returns 1 worker (`id: "bot:marketing-strategist"`, `teamBadge: "🩷 Marketing"`), zero duplicate `role:aiva` card; adding a second concurrent non-bot `aiva` task returns both cards.
4. Private task (`[office-ops]` or `is_private: true`) -> `isPrivate: true` and `activityText` contains `🔒 Metadata-Only` with zero leaked payload text.
5. `buildCrossTeamHandoffBrief` targeting `executive-secretary` (`office`) produces a `Draft-Only` instruction (`ห้ามกด Send เองเด็ดขาด`), preserves Marketing text for `marketing-strategist`, and `deriveWorkshopState` sets `crossTeamDelivery` `{ fromTeam: "marketing", toTeam: "office", targetSlug: "executive-secretary" }` when a task titled `[ใบส่งมอบงานข้ามทีมจาก Marketing Strategist]` targets `executive-secretary`.

- [ ] **Step 2: Run Vitest to confirm red failure**

Run: `npx vitest run tests/phase-f-streamlined-ux.test.ts`
Expected: FAIL (`deriveActiveWorkers` not exported yet).

- [ ] **Step 3: Implement universal `buildCrossTeamHandoffBrief`, `humanizeWorkerActivity`, `deriveActiveWorkers`, and multi-department `crossTeamDelivery` `fromTeam` resolution**

Follow the exact 3-clause core-role inclusion formula (`roleConnError || hasUncoveredCoreTask || (roleHeartbeatActive && !hasBotActiveOnRole)`) and confidentiality gate (`isConfidentialTask(task, snapshot) || isRedactedOrPrivateText(...)`) in Spec §5.1.

- [ ] **Step 4: Run Vitest across `phase-f-streamlined-ux.test.ts`, `workshop-state.test.ts`, and `phase-d-teams-handoff.test.ts`**

Run: `npx vitest run tests/phase-f-streamlined-ux.test.ts tests/workshop-state.test.ts tests/phase-d-teams-handoff.test.ts`
Expected: PASS (`0` failures).

---

### Task 3: Streamlined Dual-Mode HUD UI (`Active Workers Bar`, `🏢 Team & Bots Studio`, `✏️ Edit Bot` & Decluttered `📡 Monitor`)

**Files:**
- Modify: `src/components/workshop-3d-stage.tsx`
- Modify: `src/components/guardrail-gate.tsx`
- Modify: `src/components/waterfall-timeline.tsx`
- Modify: `src/components/split-terminal.tsx`
- Modify: `src/components/phase-a-panels.tsx`
- Modify: `src/app/page.tsx`

**Interfaces:**
- `Workshop3DStageProps`: add `compact?: boolean` and `onKillTask?: (taskId: string) => Promise<void>`
- `GuardrailGate`: export `isLiveGuardrailTask(task: AgentTask): boolean`
- `SplitTerminalProps`: add `prefill?: { target?: string; prompt?: string; nonce: number } | null` and `onConsumePrefill?: () => void`
- `phase-a-panels.tsx`: export `TeamBotsStudio` (full-width 4-tab studio) and keep `BotsMemoryPanel` exported

- [ ] **Step 1: Replace the 5 permanent bottom cards in `src/components/workshop-3d-stage.tsx` with `Active Workers Bar`**

- Use `deriveActiveWorkers(snapshot, sceneState)`.
- Run a 1s `nowMs` interval **only** when `activeWorkers.length > 0` to render live `⏱ Xs` / `Xm Ys` elapsed badges.
- When `activeWorkers.length === 0`: render compact floating pill at `bottom-3 left-3` (`🟢 พร้อมรับคำสั่ง • All Standby (5 Core + ${rosterBots.length} Bots)` + inline `AIVA Offline` / `🔄 Check` when `sceneState.aivaConnState === "offline"` + `Filter Reset` chip when `selectedAgent !== null`).
- When `activeWorkers.length > 0`: render active worker cards with team/role badge, `@slug`, `📁 projectName` (`🔒` if `isPrivate`), `ModelScorePills` (for core AIVA roles), `processTag`, `⏱ elapsed`, `🔄 Check` (when `canRetryAiva`), `⏹ Stop` (when `killTaskId && onKillTask`), and the `กำลังทำ: ${worker.activityText}` strip.
- Support `compact` height (`h-[260px]` when `compact` else `h-[430px]`).

- [ ] **Step 2: Export `isLiveGuardrailTask` in `src/components/guardrail-gate.tsx` and streamline `src/components/waterfall-timeline.tsx` & `src/components/split-terminal.tsx`**

- `guardrail-gate.tsx`: export `isLiveGuardrailTask(t)`; show live items by default plus an optional toggle chip `"ดูประวัติคำสั่งเสี่ยงที่จบแล้ว (N)"` for completed medium/high-risk tasks when inspected manually.
- `waterfall-timeline.tsx`: keep strictly 2 tabs (`📋 Work Orders` and `⏪ Changes & Undo`); remove redundant `"กำลังทำ: ..."` banner.
- `split-terminal.tsx`:
  - Keep 2 clear tabs: `💬 สรุปงาน & ส่งต่อ` (`feed`, default) and `>_ ดู Log จริง` (`console`, with inline `⚠ เฉพาะแจ้งเตือน/Error` and `Raw` toggle chips); remove redundant `"● กำลังรัน: ..."` banner.
  - Consume `prefill` + `onConsumePrefill` props cleanly on mount/update.
  - Make `↪ ส่งต่อ` target the selected `dispatchTarget` (falling back to `preferredMarketingBot` only when `dispatchTarget` matches the source executor), rewrite leading `@slug` when clicking another `@bot` chip on a handoff brief, and add the compact optional `📁 Working Dir` input (`localStorage` `"agent_hud_dispatch_workdir"`) sent as `working_dir` in `POST /api/dispatch`.

- [ ] **Step 3: Build `TeamBotsStudio` + `✏️ Edit Bot` + Inline Model Switcher + 8s Auto-Sync in `src/components/phase-a-panels.tsx`**

- Add `editingSlug: string | null`, `description` field, `color` picker/hex input, clear Thai memory policy labels (`🧠 มีความจำบทเรียน ≤ 2 KB` vs `🧼 Strict Zero-Memory ไร้ความจำสะสม — ผู้ตรวจสอบ/กันอคติ`), and `+ Add skill slug` quick-assign input to the Bot editor form; show `🧼 ZERO-MEMORY` vs `🧠 MEMORY` badge on every Bot Card and disable `Capped Memory Editor` save when a selected bot has `memory_policy === "zero_memory"`.
- Clicking **`✏️ Edit`** on any Bot Card loads all fields from `BotRow` (`slug` locked read-only, `name`, `description`, `working_dir`, `model`, `local_only`, `memory_policy`, `skills`, `persona`, `team`, `team_label`, `hat`, `color`).
- Put an inline Model `<select>` on every Bot Card (filtered to `isLocalModelId` when `local_only` is true, calling `handleRoleSwitch("bot:" + bot.slug, nextModel)`), and keep `Core Role Model Switcher` strictly for `Builder`, `QA`, and `Critic`.
- Poll `loadAll()` every 8s when `!document.hidden && !showNewBot && !editingSlug && !showImport`.
- Export `TeamBotsStudio` with 4 spacious sub-tabs: `🤖 จัดการบอท`, `🏛️ ออกแบบแผนกใหม่` (clicking a recommended `bot.md` chip switches straight to `🤖 จัดการบอท` with the form prefilled; `ChangesUndoPanel`'s `↪ ส่งต่อ` uses `buildCrossTeamHandoffBrief`), `🧠 ความจำ & โมเดลหลัก`, and `⏰ ตั้งเวลาอัตโนมัติ` (`RoutinesPanel`).

- [ ] **Step 4: Wire Dual-Mode `📡 Monitor | 🏢 Team & Bots`, `⚙️` Tools Popover, Auto-Collapse Bars & Zero-Race Prefill in `src/app/page.tsx`**

- Header primary controls: `LIVE • ON` badge, **`📡 Monitor` | `🏢 Team & Bots`** segmented toggle, `🛡️ All Clear` / `⚠ N Approval` pill, `☀️ Pastel Office` / `🌙 Dark HUD`, `🔊 Sound`, `🗣️ Voice`, `📱 Mobile QR`, and **`⚙️` Tools Popover** (`Simulate Scenario`, `LIVE / DEMO`, `Desktop Popup`, `Clear View`).
- Auto-hide `MissionStatusBar` unless `missionSummary.stepsTotal > 0 || missionSummary.overallStatus === "awaiting_approval" || missionSummary.overallStatus === "failed" || Boolean(selectedAgent)`.
- Render `GuardrailGate` above the 2-column `📡 Monitor` grid (`lg:col-span-6` + `lg:col-span-6`) only when `rawSnapshot.tasks.some(isLiveGuardrailTask) || guardrailManualOpen`.
- In `🏢 Team & Bots`, render collapsible compact `Workshop3DStage` (`compact`) + `<TeamBotsStudio />`.
- Capture `agent-hud:prefill-dispatch` into `pendingPrefill` and auto-switch `viewMode` to `"monitor"`.

- [ ] **Step 5: Run TypeScript check and touched unit tests**

Run: `npm run typecheck` and `npx vitest run tests/phase-f-streamlined-ux.test.ts`
Expected: `0` TypeScript errors and all tests PASS.

---

### Task 4: Master Vault `[CLOUD-LEAK AIRLOCK]` & Per-Bot Exclusive Skill Injection (`bin/invoke-aiva.ps1`) + Full QA & Live Visual Sign-Off

**Files (Master Vault — executed by Active PM/Chief after Builder & QA complete Tasks 1–3):**
- Modify: `<vault-root>/bin/invoke-aiva.ps1`
- Modify: `<vault-root>/02-Custom-Skills/3-Dashboard-3D-Workshop/agent-hud-3d-workshop/SKILL.md`
- Modify: `AGENTS.md`

- [ ] **Step 1: Add `-CallerSource` & `[CLOUD-LEAK AIRLOCK]` + `<botDir>\skills\*\SKILL.md` path injection to `<vault-root>/bin/invoke-aiva.ps1`**

- Add `[string]$CallerSource = ""` to `param(...)`.
- Check `$isPrivateCtx` against `$botLocalOnly` and `rules\privacy-config.json` (`private_projects` + `private_path_keywords`, fallback `office-ops`).
- When `$isPrivateCtx` is `$true`, walk up to 6 parent process hops via `Get-CimInstance Win32_Process`:
  - Allow if any ancestor is `OpenCode.exe` or `opencode-cli.exe` (`AIVA Chief` 100% local mode).
  - Allow if `$CallerSource -eq 'LocalHud'` and Hop-1 immediate parent is `node.exe` whose `CommandLine` matches `(next|start-server|run-hud)` and does not match `(-e|--eval)`.
  - If any ancestor matches Cloud AI host processes (`^(agy|antigravity.*|claude|codex|cursor)\.exe$` or `language_server_windows`), print `[CLOUD-LEAK AIRLOCK]` message and `exit 5` before `opencode-cli.exe` runs.
- Discover `<botDir>\skills\*\SKILL.md` when `-Bot` is set and append `[Bot-Exclusive Skill Files: <paths>]` to the `[BOT PROFILE]` block.

- [ ] **Step 2: Validate PowerShell AST, sync Vault via `sync-agent-kit.ps1`, and verify `exit 5` Airlock live from Antigravity**

Run: PowerShell AST parser check on `invoke-aiva.ps1`, sync to `$HOME\.gemini\bin\invoke-aiva.ps1`, and test invoking `-Bot executive-secretary` from Antigravity to verify it exits immediately with code `5` (`[CLOUD-LEAK AIRLOCK]`) and leaks zero data.

- [ ] **Step 3: Independent `AIVA -Role QA` 6-Gate Verification + Live Chrome Visual QA (`T1 == T0`)**

Verify `npm run typecheck`, `npm run test:py`, `npm test`, `npm run build` (`/mobile` Zero-3D `< 10 kB`), public-repo zero-secret/zero-PII scan, and Live Chrome Visual QA (`All Standby` pill, active worker human-readable strip, `📡 Monitor` 50:50 layout, `🏢 Team & Bots` `✏️ Edit Bot` round-trip reverted cleanly `T1 == T0`).
