# Orbit Studio (`agent-hud`) — Project Rules (`AGENTS.md`)

> **Global Rules:** ปฏิบัติตาม Global Corporate WatchGuard EDR Security Rules, `[SECURITY RULE ALERT]` (Risk Level สูง/กลาง/ต่ำ + รอ Allow/Deny), และ Orchestrator/AIVA Workflow (เขียนโจทย์ด้วย IDE `write_file` ลง `.aiva-prompt.md` แล้วส่งงานผ่าน `& "$HOME\.gemini\bin\invoke-aiva.ps1" -WorkingDirectory "D:\Pro-manage\agent-hud" -Role <Builder|QA|Critic> -FreshSession -TaskPromptFile "D:\Pro-manage\agent-hud\.aiva-prompt.md" -DeletePromptFile` — ห้ามยัดโจทย์ยาวหรือโค้ด/HTML ใน `-TaskPrompt` บนบรรทัดคำสั่ง `powershell.exe` เด็ดขาด) อย่างเคร่งครัดเสมอ

When editing, testing, or extending `D:\Pro-manage\agent-hud`, follow these project-specific rules:

## 1. Architecture & Low-RAM Constraints
- **Stack:** Next.js 15 (App Router) + React 19 + Vanilla `three` (`OrbitControls`, procedural `RoomEnvironment`) + Node 24 built-in `node:sqlite` (WAL mode, `data/agent_hud.db`) + Python 3 passive transcript collector (`collector/aiva_monitor.py`) & OpenCode Desktop read-only poller (`collector/opencode_poller.py`).
- **Launch & Zero `.bat` Policy:** Start via `npm run hud` (never add `.bat` wrapper files).
- **Low-RAM 3D Rules:**
  - Cap render loop at `30 FPS`, auto-throttle to `15 FPS` when host RAM `>= 90%`, pause when `document.hidden` or `Eco 3D` is enabled.
  - Keep `src/lib/workshop-scene.ts` lean (procedural `CanvasTexture`, zero external HDRI/GLB downloads).
- **5-Identity Permanent 3D Choreography & Dual-PM Support (5 Permanent Avatars + 5 Permanent Status Cards):**
  - **Avatar #1 — Zone A Right (`ANTIGRAVITY` / IDE PM, `antigravity`):** Standby `(-4.15, 0, 1.35)`; walks to Center Machine `(-2.45, 0, 1.3)` when working or Blueprint Desk right `(-4.45, 0, 0.35)` during `brainstorming`.
  - **Avatar #2 — Zone A Center (`AIVA CHIEF` / OpenCode Desktop PM, `aiva_chief`, Monitor-Only):** Permanent 5th avatar standing at `(-5.65, 0, 2.25)` on standby; walks to Center Machine `(-2.45, 0, 1.3)` when active solo, or directs from Blueprint Desk `(-5.15, 0, 1.75)` during **Dual-PM** (`dualPmActive = agWorking && aivaChiefActive`) so Antigravity and AIVA Chief run two projects simultaneously with zero avatar collision.
  - **Avatar #3 — Zone A Left (`CRITIC` / 2nd Opinion, `aiva_critic`):** Standby `(-7.25, 0, 2.75)`; huddles at Blueprint Desk `(-6.35, 0, 1.85)` during `brainstorming`, or faces Center Machine from `(-3.65, 0, 2.65)` during multi-agent `both_working` (clear of Center PM sightline).
  - **Avatar #4 — Zone B Front (`QA / AUDITOR`, `aiva_qa`):** Standby `(6.85, 0, 2.75)`; walks to front-center `(-0.15, 0, 2.85)` during `aiva_qa_auditing`.
  - **Avatar #5 — Zone B (`BUILDER` / Heavy Fab, `aiva`):** Standby `(5.65, 0, 1.65)`, active `(3.1, 0, 1.55)` (`handoffActive` requires `aivaWorking || qaWorking || criticWorking`).
  - **Global `rawSnapshot` vs Filtered Panels:** `MissionStatusBar`, `ApprovalAlertBanner`, and `Workshop3DStage` consume unfiltered `rawSnapshot`, while `WaterfallTimeline`, `GuardrailGate`, and `SplitTerminal` filter by `selectedAgent`.
- **SQLite, Privacy & Guardrail Safety:**
  - All `CHECK` constraints in `db/schema.sql`, `src/lib/db.ts`, and `collector/aiva_monitor.py` must include `'antigravity'`, `'aiva'`, `'aiva_chief'`, `'aiva_qa'`, `'aiva_critic'`.
  - Private projects configured in `rules/privacy-config.json` (default: `office-ops`) enforce whitelist-only metadata capture (`collector/privacy.py` & `src/lib/privacy.ts`) — zero prompts, session titles, or stdout/stderr persisted; `GET /api/guardrail/check` returns `command_payload: ""` for private tasks so `invoke-aiva.ps1` preserves `$SafePrompt`.
  - OpenCode Desktop poller (`collector/opencode_poller.py`) MUST open `opencode.db` strictly read-only (`?mode=ro`), query only `sqlite_master`/`session_v2`/`session_message`/`project`, insert `pid = NULL` (Monitor-Only; never kill Desktop daemon), use **project-aware dedup** (`_has_antigravity_task(role, project_name)`), and reconcile superseded/orphan `oc-%` tasks every poll.
  - `list_processes_by_name("opencode-cli.exe")` and `verify_and_kill_pid()` MUST exclude/refuse OpenCode Desktop's `serve --service` daemon (`OpenCode.exe` 2-hop ancestor check via pure Win32 Toolhelp32 snapshot).
  - `prune_old_rows()` must clear FK references before deleting from `agent_tasks`.
  - Keep FIFO queues (`_pending_ide_queue`, `_pending_cmd_queue`) intact for parallel IDE-ALLOW prompts.
  - Keep PowerShell `.ps1` scripts pure ASCII (no UTF-8 em-dash without BOM).

## 2. Phase 0 + Phase A + Phase B + Phase C + Phase D + Phase E + Phase F Rules (2-Repo Ecosystem, Bots Roster, Mobile QR, Voice TTS, Routines, Multi-Team Pastel Campus, Dynamic Custom Departments, Multi-Provider Model Guard, Streamlined Dual-Mode HUD & Cloud-Leak Airlock)
- **Standalone-Capable 2-Repo Ecosystem:** `agent-hud` (Repo นี้ — Open-Source-Ready) ต้องรันได้แบบ Standalone โดยไม่มี Vault: ใช้ **Sanitized `AIVA_BASE_URL` env config** (ห้ามฮาร์ดคอด URL/IP/โทเคนจริงในโค้ด) + `starter-vault/` + **1-Click Vault Init** (`npm run vault:init` หรือ `POST /api/vault/init`)
- **Auto-Coupling:** ถ้าพบ `~/.gemini/bin/.vault-path` ให้ผูก `06-Bots-Roster/<slug>/bot.md` จาก Repo 1 (`ai-knowledge-vault`, Private) อัตโนมัติ; ถ้าไม่พบให้ตกไปใช้ **Standalone Fallback `~/.gemini/bots/`** — ห้ามฟีเจอร์ใดมี Hard Dependency ต่อ Vault
- **Bots Roster 2-Way Sync:** `+ New Bot` UI / 9 Presets (4 Teams: `command`, `engineering`, `office`, `marketing`) / Safe Importer ต้อง Sync 2 ทางกับ Obsidian `bot.md` (รวม `team`, `hat`, `color` — เขียนกลับเป็น Markdown เสมอ — Zero Drift)
- **Capped Memory:** `~/.gemini/memory/` — Builder & Persistent Bots ≤ 2 KB/ไฟล์; **QA & Critic = Strict Zero-Memory** (ห้ามเขียนเด็ดขาด)
- **1-Click Undo:** `agent_turn_snapshots` — Atomic + **512 KB Cap** + **SHA-256 Conflict Guard**; โปรเจกต์ลับต้องผ่าน **Metadata-Only Redaction** เสมอ
- **Model Switcher + Score Ledger:** `agent_role_configs` (Role/Bot ↔ Model) + `agent_scores` — ห้ามแก้สคริปต์เพื่อเปลี่ยนโมเดล
- **Team Feed & @bot Dispatch:** Team Feed = **Read-Only (Monitor-Only)**; `@bot Quick Dispatch Bar` → `POST /api/dispatch` → ส่ง **UTF-8 stdin** → `invoke-aiva.ps1 -TaskPromptStdin` ใน Session แยก — **Zero Bot-to-Bot Group Chatter** และทุก Dispatch ต้องผ่าน Human Gate
- **Phase B Opt-In `--lan` Gateway & `/mobile` QR Pairing:** `next` ต้องล็อก `127.0.0.1` เสมอ (ห้ามให้ `HUD_HOST` เปิด Next สู่ `0.0.0.0` ตรงๆ); โหมด `npm run hud:lan` ใช้ `node:http` LAN Gateway คัดกรอง Path Allowlist + ฝัง `x-hud-lan-gateway` + ต้องผ่านคุกกี้ `HttpOnly` (`hud_lan_session` จาก One-Time QR / รหัส 6 หลัก + Rate Limit 5 ครั้ง/10 นาที) และหน้า `/mobile` ต้องเป็น **Zero-3D** (ห้าม import `three`)
- **Phase B Browser Thai Voice TTS:** ใช้ `window.speechSynthesis` (ค่าเริ่มต้น `OFF`, `0 MB` Server RAM) และต้องบังคับ `Metadata-Only` ห้ามอ่านชื่อไฟล์หรือคำสั่งของโปรเจกต์ลับออกลำโพงเด็ดขาด
- **Phase C `Paused-by-Default` Routines Scheduler:** `agent_routines` ต้องเริ่มสถานะ `enabled = 0` (`Paused`) เสมอเมื่อสร้างใหม่, เพดาน `interval_minutes >= 5`, ใช้ Atomic `BEGIN IMMEDIATE` ป้องกันยิงซ้ำ, รันผ่าน UTF-8 `stdin`, และบล็อก `create`/`delete` จากฝั่ง LAN (`403 Desktop-only`)
- **Phase D 4-Pod Pastel Modern Office Campus, Chibi Bots & Cross-Team Handoff:** เวที 3D (`src/lib/workshop-scene.ts`) ใช้พื้นฐาน `24.0 × 12.2` แบ่ง 4 โซนหลักพาสเทล (`Command`, `Engineering`, `Office`, `Marketing`) รองรับสลับธีม `☀️ Pastel Office / 🌙 Dark HUD` (`setThemeMode`, zero runtime texture allocation), แถบซูมกล้อง `setTeamFocus(zone)` (ปลดล็อกทันทีเมื่อผู้ใช้หมุนกล้องเอง), ตัวละคร `~0.60×` Chibi Bots ตา LED แสดงบอทใน `06-Bots-Roster` (สูงสุด 24 ตัว) พร้อมคืนหน่วยความจำ `disposeObject3D` เมื่อบอทเปลี่ยน, และปุ่ม `↪ ส่งต่อ` (`buildCrossTeamHandoffBrief`) ต้องบล็อกข้อมูลจากโปรเจกต์ลับ (`isPrivate` / `[office-ops]`) เสมอ
- **Phase E Dynamic Custom Departments, Blueprints, Strategy Architect, Multi-Provider Model Guard & Injection Hardening:**
  - `normalizeTeamId` รองรับ `team` แผนกใหม่ไม่จำกัด (เช่น `accounting`, `sales`, `hr`, `procurement`, `legal`, `support` หรือชื่อแผนกใดก็ได้ ห้ามยุบรวมเข้า `office`/`engineering` เมื่อระบุ `team` ชัดเจน) โดย `rebuildDynamicLayout` ขยายพื้น South-Annex + พรม + โต๊ะประจำแผนก (ใช้วัสดุ `.clone()` แยกรายโซนเพื่อ `disposeObject3D` ปลอดภัย) เฉพาะเมื่อ `extraLayoutSignature` เปลี่ยน (ห้าม allocate ต่อเฟรม) พร้อมปุ่มซูมกล้องแผนกใหม่อัตโนมัติ
  - `DEPARTMENT ARCHITECT` แนะนำ 6 แผนกแม่แบบ (`src/lib/department-blueprints.ts`) + ชิป `bot.md`/`SKILL.md` + ปุ่มปรึกษา `Command & Strategy` (`Anti Chief / AIVA Chief / AIVA Critic` ผ่าน Human Gate)
  - `/api/models` (`src/lib/models-catalog.ts`) รองรับ `Qwen Local` (`aiva/*`, `vllm/*`) + `Google Gemini` (`google/*`) + `OpenRouter` (`openrouter/*`) โดยอ่านเฉพาะ `Object.keys` (ห้ามอ่านหรือส่งคืนค่า API Key เด็ดขาด) และบังคับ `[LOCAL-ONLY GUARD]` (`400 local_only_requires_local_model`) ห้ามบอท `local_only: true` ใช้โมเดล Cloud เด็ดขาด
  - `opencode_poller.py` ต้องเช็ก `[bot-<slug>]` ก่อน `session.agent` เพื่อไม่ให้ซ้ำกับ `aiva_chief` และ `scanForInjection()` ต้องตรวจเต็ม Markdown ทั้งใน `POST /api/bots` และ `POST /api/memory`
- **Phase F Streamlined Dual-Mode HUD, Active Workers Bar, Full Bot Edit Studio, Per-Bot Exclusive Skills, Universal Handoff & Cloud-Leak Airlock:**
  - `src/app/page.tsx` สลับ 2 โหมด: `📡 Monitor` (เวที 3D + Waterfall 2 แท็บ `📋 Work Orders` / `🔄 Changes & Undo` + SplitTerminal 2 แท็บ + `📁 Working Dir` persist ใน `agent_hud_dispatch_workdir`) และ `🏢 Team & Bots` (3D แบบ `compact` + `TeamBotsStudio` 4 แท็บ); GuardrailGate ต้องกิน `rawSnapshot.tasks` (unfiltered) เสมอ
  - `deriveActiveWorkers` / `humanizeWorkerActivity` (`src/lib/workshop-state.ts`): แสดงเฉพาะบอทที่ทำงานจริง (3-clause rule + dedup บอทกับ Core Role), ล้าง stdout noise, และบังคับ `🔒 Metadata-Only` สำหรับโปรเจกต์ลับ (`isPrivate === true` → `projectName = null`)
  - `POST /api/bots` รองรับ `✏️ Edit Bot` CRUD เต็มรูปแบบ (slug lock, `persona`, `description`, `team`, `hat`, `color`, `skills`, `memory_policy`) + sync `agent_role_configs` (`bot:<slug>`); `POST /api/models` เขียน `model:` กลับเข้า `<slug>/bot.md`; `POST /api/memory` ปฏิเสธการเขียนของบอท `memory_policy === "zero_memory"` (`400 Zero-memory bot has no memory files`)
  - Bot-exclusive skills ถูกค้นอัตโนมัติจาก `<botsRoot>/<slug>/skills/<skill>/SKILL.md` เฉพาะสลาคนั้น (`skills` + `exclusive_skills`) และสคริปต์ต้องอินเจ็กต์ `[Bot-Exclusive Skill Files: ...]` ใน `[BOT PROFILE]`
  - `buildCrossTeamHandoffBrief` ต้องมีข้อความส่งต่อทุกแผนก (Marketing byte-identical / Office Draft-Only อีเมล / Engineering โค้ด / QA Read-Only / Other) และ `crossTeamDelivery` ต้อง parse `fromTeam` จาก `\[ใบส่งมอบงานข้ามทีมจาก ...\]` ในชื่อหัวข้อ
  - `[CLOUD-LEAK AIRLOCK]` ใน `starter-vault/bin/invoke-aiva.ps1`: พารามิเตอร์ `-CallerSource` + `$isPrivateCtx` อ่านจาก `rules/privacy-config.json` (`private_projects` + `private_path_keywords`, fallback `office-ops`) + ไล่ Parent Process สูงสุด 6 hops ผ่าน `Get-CimInstance Win32_Process` — อนุญาตเมื่อมี OpenCode.exe/opencode-cli.exe หรือ `CallerSource = LocalHud` + Hop-1 เป็น node.exe (`next|start-server|run-hud`, ห้าม `-e/--eval`) และ `exit 5` เมื่อพบ Cloud AI host (`agy/antigravity*/claude/codex/cursor/language_server_windows`) — ไฟล์นี้ต้องเป็น **PURE ASCII** เสมอ
- **Phase G Orbit Studio Rebrand, Workspace Picker & Audit Hardening:**
  - UI rebrand เป็น **Orbit Studio** (`metadata.title = "Orbit Studio — Multi-team AI workspace"`; header `Orbit` bold slate-100 + `Studio` cyan-400) และ 3D stage declutter (ลบแถว counter pills — เหลือปุ่มซูม + BOT/PRIVATE/alert pills)
  - **Workspace Picker Dropdown** (`src/lib/workspaces.ts` + `GET /api/workspaces` + `SplitTerminal`): `isSafeWorkingDirectory` บล็อก drive root / `C:\Windows` / `Program Files` / `ProgramData` / `%TEMP%` / `/etc` ฯลฯ; `GET /api/workspaces` และ `working_dir` override ใน `POST /api/dispatch` เป็น **Desktop-only** (`403`_over_LAN); บอท Cloud (`local_only: false`) ห้าม Target private workspace (`400 cloud_bot_cannot_target_private_workspace`)
  - Provider connection badges (`🟢 / ⊞️`) อ่านจาก `connected_providers` ของ `GET /api/models` (เฉพาะ `Object.keys` — zero API keys); `POST /api/bots` รับ `create_only: true` → `409 bot_already_exists` เมื่อ slug มีอยู่แล้ว; `DELETE /api/bots` ล้าง `agent_role_configs['bot:<slug>']` เสมอ; frontmatter fields ถูก(strip `\r\n`)กัน key-injection
  - LAN security boundaries: `edit` ใน `POST /api/tasks/[id]/action` เป็น Desktop-only (`403 edit_action_desktop_only`); `test_url` ใน `POST /api/aiva/health` อนุญาตเฉพาะ VITEST/test environment (`403 test_url_forbidden_outside_test`); `[CLOUD-LEAK AIRLOCK]` (`exit 5`) และ `[LOCAL-ONLY GUARD]` (`exit 2`) ยังเป็น hard blocks เดิม
- **Zero Secrets:** Repo นี้เป็น Open-Source-Ready — ห้าม Commit โทเคน/IP/URL ภายในจริง (ใช้ Env Config เท่านั้น)

## 3. Verification Commands
- Python unit tests: `npm run test:py`
- TypeScript / Vitest unit tests: `npm test`
- Type check only: `npm run typecheck`
- Fast pre-build gate (typecheck + Python + Vitest): `npm run check` (full QA still runs `npm run build`)
- Production build: `npm run build`
- PowerShell AST check (if touching `invoke-aiva*.ps1`): parse via `[System.Management.Automation.Language.Parser]::ParseFile(...)`.

## 4. Zero-Overlap 3+1 Role Workflow & Skill Ownership (`PM/Chief Model-Agnostic` + `Builder` + `QA` + `Critic`)

กติกาเต็ม (บทบาท, Skill Ownership แบบ 1-ต่อ-1, Orchestrator Modes, Anti-Recursion Guard) รักษาไว้ที่เดียวใน skill `aiva-3role-zero-overlap` (single source of truth — PM/Chief เป็น Model-Agnostic: Antigravity | Claude Code | Codex | AIVA Chief) — เปิดอ่านก่อนสั่งงานข้ามบทบาททุกครั้ง และห้ามทำซ้ำตารางบทบาทที่นี่
1. **Domain Skills (คู่มือกลาง Read-Only):** `agent-hud-3d-workshop` (และ domain skill อื่นๆ) อ่านเมื่อตรงกับงานเท่านั้น ไม่รันขั้นตอนเดิมซ้ำข้ามบทบาท • UI Flow: PM/Chief กำหนด Design Spec (`frontend-design` / `Stitch`) -> Builder เขียนโค้ด -> QA ตรวจ test/build -> PM/Chief เปิด `Browser` ทำ Visual QA จริง
2. **Task Sizing (agent-hud):** งานเล็ก/เร่งด่วน (แก้ 1–2 ไฟล์) ให้ PM/Chief ตรวจเองตรงๆ ข้าม `-Role Critic`/`-Role QA` ได้ — งานกลาง–ใหญ่ / แก้หลายไฟล์ / เปลี่ยน schema หรือ 3D choreography ต้องใช้ครบ `Builder` -> `QA` -> `PM Visual QA & Sign-off` (เรียก `-Role Critic` เฉพาะงานออกแบบใหม่หรือบั๊กเชิงลึก)
