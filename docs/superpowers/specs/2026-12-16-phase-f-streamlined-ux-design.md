# Phase F: Streamlined Dual-Mode HUD, Active Workers Bar & Bot Edit Studio — Design Specification

- **Date:** 2026-12-16
- **Status:** Approved by Human Partner (Approach A + Per-Bot Exclusive Skills + Universal Handoff + `[CLOUD-LEAK AIRLOCK]`)
- **Scope:** `src/lib/db.ts`, `src/lib/workshop-state.ts`, `src/lib/handoff-brief.ts`, `src/lib/bots.ts`, `src/lib/dispatch-runner.ts`, `src/app/api/bots/route.ts`, `src/app/api/models/route.ts`, `src/app/api/memory/route.ts`, `src/components/workshop-3d-stage.tsx`, `src/components/mission-status-bar.tsx`, `src/components/guardrail-gate.tsx`, `src/components/waterfall-timeline.tsx`, `src/components/split-terminal.tsx`, `src/components/phase-a-panels.tsx`, `src/app/page.tsx`, `tests/phase-f-streamlined-ux.test.ts` (+ Vault `bin/invoke-aiva.ps1`)

---

## 1. Intent & Why

As Agent Workshop 3D HUD grew across Phases A–E (Bots Roster, Mobile QR, Voice TTS, Routines, 4-Pod Pastel Modern Office Campus, Dynamic Custom Departments, and Multi-Provider Models), every feature was stacked onto a single screen and inside a narrow 33%-width left scrollbox. In daily monitoring this created five concrete friction points:

1. **Bottom strip of the 3D stage always showed 5 `IDLE` cards** (`ANTIGRAVITY`, `AIVA CHIEF`, `AIVA CRITIC`, `AIVA QA`, `AIVA BUILDER`), hiding custom roster bots (`@marketing-strategist`, `@personal-secretary`, `@ap-ar-invoice-controller`, etc.) and leaking raw stdout tails (such as `ORIGIN_MAIN_COMMITS: 1...`) instead of explaining in plain human language what a working bot is actually doing.
2. **`Bots & Memory` lacked `Edit Bot`** — users could only create a new bot or delete an existing one, and had no way to load an existing `bot.md` back into a form to edit its persona, skills, hat, team, or model.
3. **5x duplicate status banners** repeated `"Idle / Standby / กำลังทำ"` across `MissionStatusBar`, the 3D bottom cards, `Work Orders`, `Guardrail & Approval Gate`, and `Live Console`.
4. **Permanent 33% center `Guardrail & Approval Gate` column** sat empty (`ALL CLEAR`) or listed historical completed tasks 99% of the time, squeezing `Work Orders` and `Live Console` into narrow columns.
5. **Duplicated per-bot model lists and 10+ top header buttons** made it easy to click `Simulate Scenario` by accident and forced cramped scrolling inside `Bots & Memory`.

**Core Design Goal:** Keep daily live monitoring calm, spacious, and immediately understandable at a glance (`📡 Monitor`), while giving team, bot, department, memory, and routine management a full-width workspace (`🏢 Team & Bots`).

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **`Active Workers Bar` on the 3D Stage (`Workshop3DStage`):**
   - Display **only** bots/roles that are currently active (`working` / `running`), `awaiting_approval` / `awaiting_input`, or in a live connection/task `error` state — covering **both** the 5 core roles and **custom roster bots** (`@<slug>`).
   - Every active card includes a **human-readable activity description strip** (`แถบอธิบายว่ากำลังทำอะไรอยู่`), project badge (`📁 <project>` + `🔒` when private), process tag, and live elapsed duration (`⏱ 12s`).
   - Collapse to a single compact floating pill at the bottom-left (`🟢 พร้อมรับคำสั่ง • All Standby (5 Core + N Bots)`) when everyone is idle so the 3D Pastel Office Campus is unobstructed.
2. **Complete Bot CRUD (`Create` + `✏️ Edit` + `Delete`), Per-Bot Exclusive Skill Assignment & Inline Model Switching:**
   - Return full `persona` markdown body (plus `description`, `team`, `team_label`, `hat`, `color`, `model`, `working_dir`, `local_only`, `memory_policy`, `skills`, `exclusive_skills`) from `listBots()` and `GET /api/bots` (including optional `?slug=<slug>` lookup), preserving any extra frontmatter keys (such as `icon` or `engine_role`) across UI edits.
   - Support **Per-Bot Exclusive Skills** (`<botsRoot>/<slug>/skills/<skill-slug>/SKILL.md`) alongside shared catalog skills (`02-Custom-Skills`, `03-Shared-Skills`, `~/.agents/skills`, `~/.gemini/config/skills`, `~/.config/opencode/skills`) + background auto-refresh in `TeamBotsStudio` every 8s (paused while editing a form) so assigning or installing a skill for a specific bot from Chat immediately surfaces on that bot's UI card without refreshing the browser.
   - Add an **`✏️ Edit`** action and an **inline Model Selector** directly on each Bot Roster card, syncing 2-way with `06-Bots-Roster/<slug>/bot.md` and `agent_role_configs` (`bot:<slug>`).
3. **Approach A — Dual-Mode Top-Level Workspace (`📡 Monitor` vs `🏢 Team & Bots`):**
   - **`📡 Monitor` (default):** 3D Stage + conditional Guardrail Approval Drawer (0 px when all clear) + spacious **2-column 50:50** operational deck (`Work Orders / Changes & Undo` on the left; `Activity Feed / Console Log` + `@bot Quick Dispatch` on the right).
   - **`🏢 Team & Bots`:** 3D Stage (compact height with collapse toggle for live 3D Chibi preview while editing hats/colors/departments) + **100% full-width studio** with 4 sub-tabs (`🤖 Bot Roster`, `🏛️ Department Architect`, `🧠 Memory & Core Models`, `⏰ Routines`).
4. **Decluttered Header, Universal Multi-Department Handoff & Direct 1-to-1 `@bot` Project Dispatch:**
   - Group secondary/test controls (`Simulate Scenario`, `LIVE/DEMO` switch, `Desktop Popup`, `Clear View`) inside a `⚙️` Settings/Tools popover.
   - Auto-hide `MissionStatusBar` when idle with zero multi-step mission steps; remove redundant `"กำลังทำ / กำลังรัน"` banners inside `WaterfallTimeline` and `SplitTerminal`.
   - Upgrade `buildCrossTeamHandoffBrief` (`src/lib/handoff-brief.ts`), `crossTeamDelivery` (`src/lib/workshop-state.ts`), and `↪ ส่งต่อ` buttons so handoffs work across **any** chain of departments (`Engineering ↪ Marketing ↪ Office/Secretary (Draft-Only) ↪ Custom Dept`), while `@bot Quick Dispatch` also supports an optional `📁 Working Dir` input for talking directly 1-to-1 with `@builder` (or any single bot) on any target project folder without passing through other departments.

### Non-Goals
- **No removal of 3D Chibi avatars from the 3D scene:** All 5 core avatars and up to 24 custom roster Chibi avatars continue standing on their 3D team pods/rugs on standby; only the 2D bottom overlay cards become active-only.
- **No SQLite schema migration required:** Existing tables (`agent_tasks`, `agent_telemetry`, `agent_heartbeats`, `agent_role_configs`, `agent_scores`, `agent_turn_snapshots`, `agent_routines`) already store all required fields (`bot_id`, `executor`, `title`, `started_at`, `pid`, `role_key`).
- **No change to `/mobile`:** The mobile companion route (`src/app/mobile/page.tsx`) remains strictly Zero-3D (`< 10 kB`).

### Anti-Goals (Failure Conditions Even If Functional)
- **Never display raw command stdout dumps** (e.g., `ORIGIN_MAIN_COMMITS: 1...` or `Task exited with code 0`) inside an `Active Workers Bar` activity description.
- **Never leak private project (`office-ops` / `is_private`) prompts, titles, or file paths** in active worker cards, voice TTS, or cross-team handoff briefs (`Metadata-Only` invariant).
- **Never allow `local_only: true` bots to select or save cloud models** (`[LOCAL-ONLY GUARD]` enforced in both inline Bot Card model selectors, Edit Bot form, `POST /api/bots`, and `POST /api/models`).
- **Never duplicate a custom bot job as two simultaneous bottom cards** (when a running task belongs to `bot_id: "marketing-strategist"` on executor `aiva`, show the `@marketing-strategist` card rather than an extra generic `AIVA BUILDER` card unless a separate non-bot Builder task is also running).

---

## 3. Constraints

- **Low-RAM 3D Rules:** Preserve 30 FPS cap, 15 FPS auto-throttle at host RAM `>= 90%`, pause when `document.hidden` or `Eco 3D` is active, and zero runtime texture allocations on theme toggle.
- **Security & Guardrail Invariants:** Preserve `verifyLocalMutationRequest`, `verifyLanReadOrLoopback`, `scanForInjection` across full markdown on `POST /api/bots` (create, edit, and markdown import) and `POST /api/memory`, and Desktop-only (`403` on LAN) restrictions on routines mutations.
- **Open-Source Public Repository Hygiene:** Zero hardcoded secrets, tokens, personal usernames, corporate names, or internal LAN IPs anywhere in code, tests, or documentation.

---

## 4. Approaches Considered & User Selection

| Approach | Layout & UX Model | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Approach A (Selected)** | **Dual-Mode Switcher (`📡 Monitor` \| `🏢 Team & Bots`)** — Daily monitoring shows only the 3D Stage + 2 wide 50:50 panels (`Work Orders / Undo` + `Feed / Console / Dispatch`), with `GuardrailGate` auto-expanding only when an approval or killable risky process is active. Bot CRUD (`New / ✏️ Edit / Delete / Model`), `Department Architect`, `Memory`, and `Routines` live in the full-width `🏢 Team & Bots` studio. | Cleanest daily monitoring screen (+50% width per log panel, 33% dead center column reclaimed) and full-width comfort when editing `bot.md` personas or designing departments; 1 click to switch modes (auto-switches back to `📡 Monitor` on `@bot` dispatch prefill). | **Selected by user (`"โอเคเลือกแนวทาง A"`)** |
| **Approach B** | **Single-Screen + Slide-Over Drawer** — Keep single screen and open a right-side slide-over drawer for `Bots & Edit`, `Department Architect`, and `Routines`. | No top-level mode switch, but the slide-over drawer covers the 3D stage and Live Console while open. | Not selected |

---

## 5. Detailed Component & API Specification

### 5.1 `deriveActiveWorkers` & Human-Readable Activity (`src/lib/workshop-state.ts`)

Add pure, unit-tested types and helpers:

```ts
export interface ActiveWorkerItem {
  id: string; // e.g. "bot:marketing-strategist" or "role:antigravity"
  kind: "core" | "bot";
  role: AgentName; // underlying executor/agent for click-to-filter
  slug: string | null; // custom bot slug when kind === "bot"
  displayName: string; // e.g. "Marketing Strategist" or "ANTIGRAVITY"
  subtitle: string; // e.g. "@marketing-strategist" or "IDE PM"
  team: RosterTeamId;
  teamBadge: string; // e.g. "🩷 Marketing"
  accentColor: string;
  status: "working" | "awaiting_approval" | "awaiting_input" | "error";
  processTag: string; // e.g. "BUILD", "PLAN", "QA AUDIT", "APPROVAL", "INPUT", "ERROR"
  activityText: string; // plain human-readable explanation of current work
  projectName: string | null;
  isPrivate: boolean;
  startedAt: string | null; // ISO timestamp for live elapsed timer
  pid: number | null;
  killTaskId: string | null; // set when a running local AIVA task has a killable PID
  canRetryAiva: boolean; // true when an AIVA core role is in connState === "error"
}
```

**Derivation Rules (`deriveActiveWorkers(snapshot, sceneState)`):**
1. **Custom Roster Bots First (De-duplication Tracked per Executor):**
   - Scan `snapshot.tasks` with non-empty `bot_id` sorted newest-first (`started_at` desc).
   - For each unique `bot_id`:
     - Include if it has an active task (`status === "running"` or `status === "awaiting_approval"`), or a task that ended in `failed` / `rejected` within `30_000 ms` of `snapshot.serverTime`.
     - Match against `sceneState.rosterBots` (falling back to `resolveRosterTeamMeta({ slug: bot_id })`) for `displayName`, `team`, `teamBadge`, and `accentColor`.
     - Set `killTaskId = (task.status === "running" || task.status === "awaiting_approval") && task.pid !== null && task.executor !== "aiva_chief" ? task.id : null`.
2. **Core Roles (`antigravity`, `aiva_chief`, `aiva_critic`, `aiva_qa`, `aiva`) — Exact 3-Clause Inclusion Rule:**
   - For each `role` in `["antigravity", "aiva_chief", "aiva_critic", "aiva_qa", "aiva"]`:
     - `hasBotActiveOnRole = snapshot.tasks.some((t) => t.executor === role && Boolean(t.bot_id) && (t.status === "running" || t.status === "awaiting_approval"))`
     - `hasUncoveredCoreTask = snapshot.tasks.some((t) => t.executor === role && !t.bot_id && (t.status === "running" || t.status === "awaiting_approval"))`
     - `roleHeartbeatActive`:
       - `antigravity`: `agHb.status === "working" || agHb.status === "awaiting_approval"`
       - `aiva_chief`: `sceneState.aivaChiefActive` (`working` or `aivaChiefAwaitingInput`)
       - `aiva_critic`: `sceneState.aivaCriticActive || criticHb.status === "awaiting_approval"`
       - `aiva_qa`: `sceneState.aivaQaActive || qaHb.status === "awaiting_approval"`
       - `aiva`: `sceneState.aivaActive || aivaHb.status === "awaiting_approval"`
     - `roleConnError`: `false` for `antigravity`; `sceneState.aivaChiefConnState === "error"` for `aiva_chief`; respective `aiva*ConnState === "error"` for `aiva_critic` / `aiva_qa` / `aiva`.
     - **Emit Core Role Card if and only if:** `roleConnError || hasUncoveredCoreTask || (roleHeartbeatActive && !hasBotActiveOnRole)`.
   - Attach `canRetryAiva: roleConnError && role !== "antigravity" && role !== "aiva_chief"` and `killTaskId` / `pid` from the newest uncovered active task on that role when `pid !== null && role !== "aiva_chief"`.
   - Idle `offline` core roles do **not** spawn permanent cards; instead `sceneState.aivaConnState === "offline"` is surfaced subtly inside the All-Standby pill with a 1-click `Check` button.
3. **`projectName` & `isPrivate` Derivation (Confidentiality Gate):**
   - For `aiva_chief`: use `sceneState.aivaChiefProject` and `sceneState.aivaChiefPrivate`.
   - For any task-backed card: `isPrivate = isConfidentialTask(task, snapshot) || isRedactedOrPrivateText(task.title)`.
   - Extract `projectName` from: (a) matching telemetry `raw_payload.project_name` (`t.task_id === task.id`, non-empty string), else (b) leading `[project]` prefix in `task.title` when not `[BOT-...]` and not `[REDACTED...]`, else `null`. When `isPrivate` is true, omit any non-whitelisted `projectName` (show `🔒 PRIVATE` badge unless `projectName` is the whitelisted private project slug such as `office-ops`).
4. **Human-Readable `activityText` (`humanizeWorkerActivity`):**
   - **Privacy First:** If `isPrivate` is true (or text matches `isRedactedOrPrivateText`), output strictly whitelisted metadata:
     - `aiva_chief`: `aivaChiefActivity ? "🔒 Metadata-Only • " + aivaChiefActivity : "🔒 Metadata-Only • กำลังทำงานในโปรเจกต์ลับ"`
     - Others: `"🔒 Metadata-Only • กำลังประมวลผลคำสั่งในโปรเจกต์ลับ"`
   - **Clean Human Task Summary (Non-Private):**
     - Strip internal prefixes (`^@[\w-]+\s*`, `^\[BOT-[\w-]+\]\s*` case-insensitive, decorative `====` dividers) and collapse whitespace.
     - Reject bookkeeping tool names (`update_steps`, `update_focus`, `manage_task`, `send_message`) and raw stdout patterns (`Task exited with code \d+`, `^[A-Z0-9_]{4,}:\s*\S+`).
     - Priority for `antigravity`: awaiting task title -> active `in_progress` `mission_steps` title -> `mission_focus` -> uncovered running task `title` -> fresh (<20s) dialogue/plan `speech_summary` -> tool-based Thai description (`plan`: `"กำลังวางแผนและวิเคราะห์โครงสร้าง"`, `file`: `"กำลังอ่านและแก้ไขไฟล์ในโปรเจกต์"`, `powershell`/`script`: `"กำลังรันคำสั่งตรวจสอบระบบ"`, default: `"กำลังประสานงานที่แท่นกลาง"`).
     - Priority for `aiva_chief`: `aivaChiefAwaitingInput` (`"รอการตอบกลับจากผู้ใช้บน OpenCode Desktop"`) -> `aivaChiefActivity` -> uncovered running task title -> `"กำลังทำงานบน OpenCode Desktop"`.
     - Priority for `aiva`, `aiva_qa`, `aiva_critic`, and custom `@<slug>` bots: `roleConnError` (`last_error` reason) -> active/awaiting task `title` (cleaned, max 110 chars) -> fresh (<20s) non-stdout telemetry `speech_summary` -> role-specific Thai action label (`aiva`: `"กำลังเขียนโค้ดและประกอบฟีเจอร์"`, `aiva_qa`: `"กำลังรันชุดทดสอบและตรวจรับคุณภาพ (Read-Only)"`, `aiva_critic`: `"กำลังวิเคราะห์สถาปัตยกรรมและให้มุมมองที่สอง"`).

### 5.2 `Workshop3DStage` Bottom Overlay (`src/components/workshop-3d-stage.tsx`)

- Add optional props `compact?: boolean` (uses `h-[260px]` when true in `🏢 Team & Bots` mode vs existing `h-[430px]` in `📡 Monitor` mode) and `onKillTask?: (taskId: string) => Promise<void>` (wired in `page.tsx` to `(taskId) => triggerAction(taskId, "kill")`).
- Maintain a lightweight 1-second `nowMs` state ticker **only while `activeWorkers.length > 0`** (`0` timers when idle!).
- **When `activeWorkers.length === 0`:**
  - Render a compact floating pill at `absolute bottom-3 left-3`:
    - `🟢 พร้อมรับคำสั่ง • All Standby (5 Core + N Bots)`
    - If `sceneState.aivaConnState === "offline"`: inline `• AIVA Offline` badge + `🔄 Check` button.
    - If `selectedAgent`: inline `Filter: ${ROLE_LABELS[selectedAgent]} ×` reset button.
- **When `activeWorkers.length > 0`:**
  - Render active cards at `absolute inset-x-3 bottom-3 flex flex-wrap items-stretch gap-2`:
    - Each card (`max-w-xl flex-1 min-w-[260px]`) shows:
      - **Header Row:** Team/Role color dot + `displayName` + `subtitle` (`@slug` or role tag) + `teamBadge` + optional `📁 projectName` (`🔒` if private) + `ModelScorePills` (for core AIVA roles) + right-aligned `processTag` badge + live `⏱ Xs` elapsed badge + optional `🔄 Check` (on error) or `⏹ Stop` (when `killTaskId` & `onKillTask` exist).
      - **Activity Strip Row (`แถบอธิบายว่ากำลังทำอะไรอยู่`):** High-contrast pill box (`bg-slate-900/90 border-l-2` tinted with `accentColor`) showing `กำลังทำ: ${worker.activityText}` + subtle animated progress pulse bar when `status === "working"`.
    - Clicking a card toggles `onSelectAgent(selectedAgent === worker.role ? null : worker.role)`.

### 5.3 Complete Bot CRUD (`✏️ Edit Bot`) & 2-Way Model Sync (`src/lib/db.ts`, `src/lib/bots.ts`, `src/app/api/bots/route.ts`, `src/app/api/models/route.ts`)

1. **`src/lib/db.ts`:**
   - Export `upsertRoleConfig(roleKey: string, model: string): void` encapsulating the `INSERT INTO agent_role_configs (role_key, model, updated_at) VALUES (?, ?, ?) ON CONFLICT(role_key) DO UPDATE SET model = excluded.model, updated_at = excluded.updated_at` statement so both `/api/models` and `/api/bots` share a single helper.
2. **`src/lib/bots.ts`:**
   - Add `persona: string` and `exclusive_skills?: string[]` to `BotSummary`:
     - `persona` is populated in `listBots()` from `body.trim()` returned by `parseBotMarkdown`.
     - Scan `<botsRoot>/<slug>/skills/<skill-slug>/SKILL.md` (if present) into `exclusive_skills: string[]` and merge any discovered bot-exclusive skill slugs into `skills` (deduplicated) so skills installed exclusively inside a single bot's folder from Chat appear automatically on that bot's UI card and inside its `✏️ Edit` skill checkboxes without polluting other bots!
   - Expand `listAvailableSkills(vaultHome)` (optional second param `extraRoots?: string[]`) to also discover valid `SKILL.md` directories installed via CLI in `~/.agents/skills`, `~/.gemini/config/skills`, and `~/.config/opencode/skills` (when `AI_KNOWLEDGE_VAULT` / `AGENT_HUD_SKILLS_EXTRA` is not isolating tests — specifically: scan user home skill roots only when `!process.env.VITEST`, keeping unit tests 100% deterministic!).
   - Preserve extra YAML frontmatter keys (`extraFrontmatter?: Record<string, string>`, e.g. `icon`, `engine_role`) when editing an existing `bot.md`: in `POST /api/bots`, if `path.join(dir, "bot.md")` already exists on disk, read existing scalar keys not managed by the UI form (`icon`, `engine_role`) and carry them forward in `buildBotMarkdown` so editing an existing bot never drops `icon` or `engine_role`.
   - Export surgical frontmatter helper `updateBotMarkdownModel(content: string, model: string): string`:
     - If `content` matches `^---\r?\n([\s\S]*?)\r?\n---(\r?\n?[\s\S]*)$`, replace an existing `^model:\s*.*$` line inside the frontmatter block with `model: ${model}`; if no `model:` line exists, append `model: ${model}` immediately before the closing `---`. All other frontmatter keys (including comments, lists, `local_only`, `team`, `skills`) and the entire markdown body stay byte-preserved.
3. **`src/app/api/bots/route.ts`:**
   - In `GET`: if `req.nextUrl.searchParams.get("slug")` is provided, validate `SLUG_RE`, find the bot in `listBots(root)`, and return `NextResponse.json({ bot })` (or `404 { error: "bot not found" }`). Otherwise return the full roster payload as today (every bot in `bots` now carries `persona`).
   - In `POST` (structured create/update mode):
     - Check whether `path.join(dir, "bot.md")` existed prior to write (`const existed = fs.existsSync(path.join(dir, "bot.md"))`).
     - Keep all existing `scanForInjection(persona)`, `[LOCAL-ONLY GUARD]`, and `scanForInjection(markdown)` checks intact.
     - If `model` is non-empty and `!(process.env.VITEST && !process.env.AGENT_HUD_DB)` (protecting tests that do not isolate `AGENT_HUD_DB` from touching `data/agent_hud.db`), best-effort sync `upsertRoleConfig("bot:" + slug, model)` inside `try { ... } catch {}`.
     - Return `{ ok: true, mode: existed ? "update" : "create", updated: existed, slug, name }`.
4. **`src/app/api/models/route.ts`:**
   - Use `upsertRoleConfig(roleKey, model)`.
   - When `roleKey` matches `^bot:([a-z0-9][a-z0-9_-]{0,48})$`, after `[LOCAL-ONLY GUARD]` passes and `upsertRoleConfig` succeeds, check `safeBotDir(root, botSlug)`: **if and only if** `path.join(botDir, "bot.md")` already exists on disk, read it, transform via `updateBotMarkdownModel(raw, model)`, verify `scanForInjection(updated).length === 0`, and write it back inside `try { ... } catch {}`. Non-existent test slugs continue working in SQLite without touching disk.

### 5.4 Streamlined Panels & Studio (`src/app/page.tsx`, `phase-a-panels.tsx`, `waterfall-timeline.tsx`, `split-terminal.tsx`, `guardrail-gate.tsx`, `mission-status-bar.tsx`)

1. **`src/app/page.tsx` & Zero-Race Dispatch Prefill:**
   - Add `viewMode: "monitor" | "studio"` state (default `"monitor"`), `toolsOpen: boolean` popover state, `guardrailManualOpen: boolean` (default `false`), `compact3dCollapsed: boolean` (default `false`, used only in `"studio"` view), and `pendingPrefill: { target?: string; prompt?: string; nonce: number } | null` (default `null`).
   - Listen for `window` `"agent-hud:prefill-dispatch"` at the `AgentHudPage` root: capture `{ target, prompt, nonce: Date.now() }` into `pendingPrefill` **and** call `setViewMode("monitor")`. Pass `prefill={pendingPrefill}` and `onConsumePrefill={() => setPendingPrefill(null)}` into `<SplitTerminal />` so prefill never races or drops when switching from `🏢 Team & Bots` (where `SplitTerminal` was unmounted) back to `📡 Monitor`!
   - **Header Controls:**
     - Primary segmented toggle: **`📡 Monitor`** | **`🏢 Team & Bots`**.
     - Live badge (`LIVE • ON` or `DEMO — Back to Live`).
     - Guardrail status pill: `🛡️ All Clear` (emerald, clicking toggles `guardrailManualOpen` in `📡 Monitor`) vs `⚠ N Approval` (pulsing rose when pending approvals exist, clicking focuses `📡 Monitor`).
     - `☀️ Pastel Office` / `🌙 Dark HUD`, `🔊 Sound`, `🗣️ Voice`, `📱 Mobile QR`.
     - **`⚙️` Tools Popover:** `▶ Simulate Scenario`, `LIVE / DEMO` switch, `🔔 Enable Popup` / `Popup ON`, and `🗑️ Clear View`.
   - **Auto-Hide `MissionStatusBar`:** Render `<MissionStatusBar />` only when `missionSummary.stepsTotal > 0 || missionSummary.overallStatus === "awaiting_approval" || missionSummary.overallStatus === "failed" || Boolean(selectedAgent)`.
   - **Unified `isLiveGuardrailTask` Auto-Collapse (`src/components/guardrail-gate.tsx`):**
     - Export `isLiveGuardrailTask(t: AgentTask): boolean` from `guardrail-gate.tsx`:
       `t.executor !== "aiva_chief" && (t.status === "awaiting_approval" || (t.status === "running" && (t.pid !== null || t.risk_level !== "low")))`.
     - In `📡 Monitor` view, render `<GuardrailGate />` above the 2-column grid **only** when `rawSnapshot.tasks.some(isLiveGuardrailTask) || guardrailManualOpen` is true. Inside `GuardrailGate`, default to listing `isLiveGuardrailTask` items, with an optional `"ดูประวัติคำสั่งเสี่ยงที่จบแล้ว (N)"` toggle chip when opened manually via `guardrailManualOpen`.
   - **`📡 Monitor` Grid:** `grid-cols-1 lg:grid-cols-12` with `WaterfallTimeline` (`lg:col-span-6`) and `SplitTerminal` (`lg:col-span-6`).
   - **`🏢 Team & Bots` Studio:** Compact `Workshop3DStage` (`compact`, with `ซ่อน/แสดงเวที 3D` toggle) + full-width `<TeamBotsStudio />`.

2. **`src/components/waterfall-timeline.tsx`:**
   - Keep strictly **2 operational tabs**: `📋 Work Orders` (`orders`) and `⏪ Changes & Undo` (`changes`).
   - Remove the redundant `"กำลังทำ: ..."` sub-banner inside `orders` (replaced by `Active Workers Bar` right above).

3. **`src/components/split-terminal.tsx` & `src/lib/handoff-brief.ts` (Universal Handoff + Direct 1-to-1 `@bot` Project Dispatch):**
   - Simplify `SplitTerminal` from 4 tabs (`Team Feed / Clean / Alerts / Raw All`) to **2 clear tabs** (defaulting to `"feed"`):
     - **`💬 สรุปงาน & ส่งต่อ`** (`feed` — readable handoff/dialogue/completion cards with `↪ ส่งต่อ`)
     - **`>_ ดู Log จริง`** (`console` — clean stdout/stderr stream with two inline filter chips: `⚠ เฉพาะแจ้งเตือน/Error` and `Raw`)
   - Accept optional `prefill?: { target?: string; prompt?: string; nonce: number } | null` and `onConsumePrefill?: () => void` props (applying the prefill and focusing `inputRef` on mount/update whenever `prefill` is non-null, in addition to the existing window event listener for standalone mounts).
   - Remove the redundant `"● กำลังรัน: ..."` sub-banner inside `SplitTerminal`.
   - **Universal Any-Department `buildCrossTeamHandoffBrief` (`src/lib/handoff-brief.ts`):**
     - Add optional `targetTeam?: string` parameter (inferred from `targetBotSlug` if omitted: `secretary|office|inbox|calendar` -> `"office"`, `market|content|copy|slide|visual|creative` -> `"marketing"`, `acct|invoice|tax|cost` -> `"accounting"`, `qa|audit` -> `"qa"`, `critic` -> `"critic"`, `builder|aiva|eng` -> `"engineering"`).
     - Keep existing Marketing prompt wording byte-compatible when target is Marketing (`ช่วยแปลงเป็นจุดขายคุณค่าธุรกิจ 3 มุมมอง + ร่างข้อความเปิดตัวสั้นกระชับให้เลือก`), while tailoring Clause `4) โจทย์สำหรับทีมคุณ` for other target teams:
       - `office` (e.g. `@executive-secretary` / `@personal-secretary`): `"ช่วยเตรียมร่างอีเมล/เอกสารแจ้งลูกค้าแบบ Draft-Only (ห้ามกด Send เองเด็ดขาด รอผู้ใช้อนุมัติขั้นสุดท้าย) โดยสรุปประเด็นสำคัญและแนบลิงก์ผลงานให้ครบถ้วน"`
       - `engineering` (`@builder`): `"ช่วยดำเนินการปรับปรุงโค้ด/ฟังก์ชันตามรายละเอียดด้านบน พร้อมรันตรวจความถูกต้องเบื้องต้น"`
       - `qa` (`@qa`): `"ช่วยตรวจสอบคุณภาพและรันชุดทดสอบแบบ Read-Only ตามรายการเปลี่ยนแปลงด้านบน"`
       - Other/custom departments: `"ช่วยดำเนินการต่อในส่วนรับผิดชอบของแผนกคุณตามข้อมูลจริงด้านบน และสรุปผลลัพธ์เพื่อรอผู้ใช้อนุมัติ"`
     - In `SplitTerminal.prefillHandoffFromTelemetry`, if the currently selected `dispatchTarget` chip is different from the source agent, use `dispatchTarget` as the handoff target (falling back to `preferredMarketingBot` only when `dispatchTarget` is the same role as the source), and when the user clicks a different `@bot` chip while a `[ใบส่งมอบงานข้ามทีม...]` prompt is in `dispatchInput`, update the leading `@<slug>` target seamlessly!
     - In `src/lib/workshop-state.ts` (`crossTeamDelivery`), resolve `fromTeam` from `[ใบส่งมอบงานข้ามทีมจาก <source>]` against `rosterBots` / team keywords (`marketing`, `office`, `accounting`, `sales`, `engineering`, `command`) so 3D parcel flight animates accurately across multi-hop chains like `Engineering ↪ Marketing ↪ Office`.
   - **Direct 1-to-1 Project Dispatch (`📁 Working Dir` in `@bot Quick Dispatch Bar`):**
     - Add a compact toggleable/inline `📁 Working Dir` text input (persisted in `localStorage` under `"agent_hud_dispatch_workdir"`, placeholder `"โฟลเดอร์โปรเจกต์ (ว่าง = ค่าเริ่มต้นของบอท)"`) in `@bot Quick Dispatch Bar`. When non-empty, send `working_dir` in `POST /api/dispatch` so operators can command `@builder` (or any single bot) 1-to-1 on any external repository without going through other bots or departments.

4. **`src/components/phase-a-panels.tsx` (`TeamBotsStudio` & `BotsMemoryPanel`):**
   - Export `TeamBotsStudio` (full-width 4-tab studio: `🤖 Bot Roster`, `🏛️ Department Architect`, `🧠 Memory & Core Models`, `⏰ Routines`) while keeping `BotsMemoryPanel` exported as an alias/wrapper for backward compatibility.
   - **Bot Roster Cards (`🤖 Bot Roster`):**
     - Auto-refresh `loadAll()` every 8 seconds when `!document.hidden && !showNewBot && !editingSlug && !showImport` (plus on `"agent-hud:bots-updated"`), so when a user assigns or installs a new skill to a specific bot in Chat (`bot.md` or `<slug>/skills/<skill>/SKILL.md`), the new skill chip appears live on that bot's UI card within seconds without reloading the page.
     - Show bot name, `@slug`, department badge, 3D hat badge, `🔒 LOCAL-ONLY` badge (if local-only), **Memory Policy badge** (`🧼 ZERO-MEMORY` for `memory_policy === "zero_memory"` vs `🧠 MEMORY ≤2KB`), description summary, skill chips (highlighting bot-exclusive skills in `<slug>/skills/` with a `★` or subtle accent badge), **inline Model Selector `<select>`** (filtered to local models when `local_only` is true, calling `handleRoleSwitch("bot:" + bot.slug, model)`), **`✏️ Edit`** button, and `🗑️ Delete` button.
   - **Create / `✏️ Edit` Bot Form & Per-Bot Zero-Memory Enforcement:**
     - Add `memoryPolicy?: "persistent" | "capped" | "zero_memory"` to `PresetBot` (defaulting auditor/QA presets `security-auditor` and `e2e-qa-tester` to `"zero_memory"`), and label the UI memory selector clearly in Thai (`🧠 มีความจำบทเรียน ≤ 2 KB (สายลงมือทำ)` vs `🧼 Strict Zero-Memory ไร้ความจำสะสม (ผู้ตรวจสอบ/กันอคติ)`).
     - In `POST /api/memory` (`src/app/api/memory/route.ts`), when `scope === "bot"`, check `listBots(resolveBotsRoot().root).find(b => b.slug === slug)`: if `bot?.memory_policy === "zero_memory"`, reject writes with `400 { error: "Zero-memory bot has no memory files" }` (matching the core `QA`/`Critic` Zero-Memory lock) and show a clear notice in `Capped Memory Editor`.
     - Track `editingSlug: string | null`.
     - Clicking **`✏️ Edit`** on a bot card populates `form` with `slug` (read-only input in edit mode), `name`, `description`, `working_dir`, `model` / `customModel`, `local_only`, `memory_policy`, `skills` (union of `availableSkills` + any custom/exclusive skills already assigned to this bot, plus a small `+ Add skill slug` input for assigning newly installed skills directly), `persona`, `team` / `customTeam`, `teamLabel`, `hat`, and `color` (hex color input + preset swatch), opens the editor panel, and saves via `POST /api/bots`.
     - Clicking a recommended `bot.md` chip in `🏛️ Department Architect` switches directly to the `🤖 Bot Roster` sub-tab with the New Bot form open and prefilled.
   - **Unified Model Switching (`🧠 Memory & Core Models`):**
     - `Core Role Model Switcher` displays **only** `Builder`, `QA`, and `Critic` (+ recent score badges), removing the duplicate per-bot dropdown list from the bottom of that section.

### 5.5 `[CLOUD-LEAK AIRLOCK]` Technical Hard-Block (`src/lib/dispatch-runner.ts` + `invoke-aiva.ps1`)

To guarantee that confidential `local_only: true` bots and `private_projects` never leak `stdout` back into a Cloud AI IDE terminal even if a Cloud AI agent attempts to call `invoke-aiva.ps1`:

1. **`src/lib/dispatch-runner.ts`:**
   - Pass `"-CallerSource", "LocalHud"` when spawning `invoke-aiva.ps1`. Because `dispatch-runner.ts` runs locally on `127.0.0.1` and never returns `outputTail` in HTTP responses or SQLite rows for private tasks, local HUD dispatches and routines remain 100% air-gapped from Cloud AI contexts.
2. **`invoke-aiva.ps1` (Master Vault `bin/invoke-aiva.ps1`):**
   - Accept `[string]$CallerSource = ""`.
   - Compute `$isPrivateCtx` from `$botLocalOnly` OR segment/keyword match against `rules/privacy-config.json` (`private_projects` + `private_path_keywords`).
   - When `$isPrivateCtx` is `$true`, inspect up to 6 parent process hops via `Get-CimInstance Win32_Process`:
     - **Allow** when an ancestor is `OpenCode.exe` / `opencode-cli.exe` (`AIVA Chief` running 100% locally in OpenCode Desktop — including local `Chief -> Critic / Builder / QA / Bot` workflows).
     - **Allow** when `$CallerSource -eq 'LocalHud'` AND immediate Hop-1 parent is `node.exe` running the Next.js / HUD server (`CommandLine` matches `(next|start-server|run-hud)` and does not match `(-e|--eval)`).
     - **Block with `exit 5` (`[CLOUD-LEAK AIRLOCK]`)** before spawning `opencode-cli.exe` whenever any ancestor matches a Cloud AI host (`agy.exe`, `Antigravity IDE.exe`, `claude.exe`, `codex.exe`, `cursor.exe`, `language_server_windows*`).
   - Also auto-discover `<botDir>\skills\<skill-slug>\SKILL.md` for `-Bot <slug>` so bot-exclusive skills are injected with their exact local `SKILL.md` paths at runtime without global pollution.

---

## 6. Verification & Builder Boundaries

- **Unit & API Tests (`tests/phase-f-streamlined-ux.test.ts`):**
  1. `deriveActiveWorkers` returns `[]` when all 5 core roles and custom bots are idle (even if historical completed tasks or stale stdout telemetry exist).
  2. `deriveActiveWorkers` surfaces a running custom roster bot (`bot_id: "marketing-strategist"`) with its department badge/color and de-duplicates the generic `AIVA BUILDER` card when no other Builder task is running.
  3. `deriveActiveWorkers` humanizes `antigravity` and `aiva` activity descriptions, stripping raw stdout dumps (`ORIGIN_MAIN_COMMITS: 1...`) and enforcing `🔒 Metadata-Only` redaction on private projects (`office-ops`).
  4. `GET /api/bots` and `GET /api/bots?slug=<slug>` return `persona` markdown body; editing a bot via `POST /api/bots` updates `bot.md` fields (`name`, `description`, `team`, `hat`, `color`, `skills`, `persona`, `model`), syncs `agent_role_configs` (`bot:<slug>`), and preserves `scanForInjection` + `[LOCAL-ONLY GUARD]`.
  5. `POST /api/models` with `role_key: "bot:<slug>"` syncs `model:` back into `<slug>/bot.md` when the bot exists on disk while still rejecting cloud models for `local_only: true` bots with `400 local_only_requires_local_model`.
  6. Bot-exclusive skills placed under `<botsRoot>/<slug>/skills/<skill-slug>/SKILL.md` are discovered ONLY on `<slug>`'s `BotSummary` (`skills` + `exclusive_skills`) and extra frontmatter fields (`icon`, `engine_role`) survive `POST /api/bots` edit round-trips.
  7. `buildCrossTeamHandoffBrief` generates a Draft-Only brief when targeting `@executive-secretary` (`office`), preserves Marketing wording for `@marketing-strategist`, and `crossTeamDelivery` animates `marketing -> office` 3D parcel handoffs as well as `engineering -> marketing`.
- **Full Regression Gates:** `npm run typecheck`, `npm run test:py`, `npm test`, `npm run build` (`/mobile` remains Zero-3D), and Live Chrome Visual QA (`T1 == T0` clean rollback after testing `✏️ Edit Bot`).
