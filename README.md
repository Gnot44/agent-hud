# Orbit Studio (`agent-hud`)

A local, low-RAM **multi-team AI workspace, autonomous mission board & Obsidian Second Brain studio** (`📡 Monitor` + `🏢 Team & Bots`).
It passively watches AI agent activity (transcripts, task logs, OpenCode sessions),
coordinates multi-department **Lead-Consult missions** with `.md` report export,
recalls verified Thai/English domain facts from an **Obsidian Second Brain (`08-Knowledge-Wiki` + `FTS5 trigram`)** under a **4-Path Dynamic Privacy Taint Airlock**,
enforces a pre-execution **guardrail gate & confidential `[CLOUD-LEAK AIRLOCK]`**,
provides a built-in **`🔌 AI Models & API` Studio** (supporting both **Full-Agent OpenCode** and **zero-OpenCode `💬 Direct API` text/summary bots** with user-controlled **`🔒 Trusted LOCAL-ONLY`** gates),
and visualizes every department in a procedural 3D pastel office campus — zero external 3D assets, zero cloud lock-in.

Built with **Next.js 15 (App Router) + React 19 + vanilla Three.js + Node 24
built-in `node:sqlite` (WAL)**.

## Features

- **3D Pastel Modern Office Campus & Chibi Bots** — 4 core pastel team pods
  (`Command`, `Engineering`, `Office`, `Marketing`) + automatic **South-Annex 3D pod
  expansion** for unlimited custom departments (`accounting`, `sales`, `hr`,
  `procurement`, `legal`, `support`, etc.), `☀️ Pastel Office / 🌙 Dark HUD` theme
  toggle, `~0.60×` expressive LED Chibi avatars (up to 24 roster bots + 5 core
  roles), Dual-PM concurrency (`Antigravity` + `AIVA Chief`), and procedural
  `RoomEnvironment` lighting (`30 FPS`, auto-throttles to `15 FPS` on high RAM,
  pauses when hidden or in `Eco 3D`).
- **Streamlined Dual-Mode Workspace (`📡 Monitor` ⇄ `🏢 Team & Bots`)**:
  - **`📡 Monitor`:** Decluttered 3D stage + **Active Workers Bar** (shows only
    currently working bots with humanized activity descriptions, collapsing to
    `🟢 All Standby` when idle), auto-collapsing **Guardrail Gate**, independent
    dual-pane **Mission Board Workspace** (`รายการภารกิจ` with unread completion
    badges, 1-command **`ประสานงานอัตโนมัติ`** Lead-Consult loop `[CONSULT: @bot]`
    up to 3 rounds + `.md` report download + multi-target `[[NEXT_STEP]]`
    handoffs, **`คลังความรู้ & Note`**, **1-Click Undo**, and **`บันทึกเทคนิค`**),
    **`📎 แนบไฟล์` + `Ctrl+V` screenshot paste + Google Sheets `gsheets` CLI
    auto-hints**, and a safe 1-click **Workspace Picker Dropdown** (auto-switches
    to each bot's default `working_dir` and locks `🔒` private workspaces against
    cloud bots).
  - **`🏢 Team & Bots` (6-Tab Studio):** `🤖 จัดการบอท` (unified **Core System
    Roles `BUILDER / QA / CRITIC`** + custom roster bots in one place with
    per-worker `🔒 LOCAL-ONLY` locks, 3-state `[🔒 LOCAL]` / `[🔒 อนุญาต Local]` /
    `[☁️ CLOUD]` dropdown labels + status banner in `+ New Bot` / `✏️ Edit Bot`,
    non-local warnings, full CRUD, and per-bot exclusive skills
    `<bot>/skills/<skill>/SKILL.md`), `📁 จัดการโปรเจกต์` (3-tier per-project
    policy `☁️ Standard` / `📐 Hybrid: Cloud Direct-API Plan • Local Agent Run` /
    `🔒 Strict Local-Only 100%` + decoupled `🕵️ Metadata-Only` log redaction
    saved outside git in `~/.gemini/orbit-projects.json`), `🔌 AI Models & API`,
    `🏛️ ออกแบบแผนกใหม่` (6 enterprise blueprints + `Command & Strategy`
    consultation), `🧠 ความจำบอท` (`<= 2 KB` capped memory vs `🧼 Strict
    Zero-Memory`), and `⏰ ตั้งเวลาอัตโนมัติ` (`Paused-by-Default` routines).
- **Hybrid `🔌 AI Models & API` Studio (With or Without OpenCode)**:
  - **Write-Only Secrets Outside Git & SQLite:** API keys live only in
    `~/.gemini/orbit-secrets/` (`GET` returns `has_api_key: boolean` only; blocked
    `403` over LAN).
  - **`🛠️ Full Agent (OpenCode)` Mode:** Non-destructively syncs providers &
    models into `~/.config/opencode/opencode.json` using `{file:...}` secret
    references (supports V1 `provider` + V2 `providers` and honors
    `disabled_providers`) so bots can edit files, run tests, and drive MCP tools.
  - **`💬 Direct API (Built-in — Zero OpenCode Required)` Mode:** Teammates who
    clone `agent-hud` without installing OpenCode can paste an OpenRouter,
    Google Gemini (`x-goog-api-key` header), OpenAI, Ollama, or company gateway
    key and dispatch `@bot` immediately. Explicitly badged everywhere as
    **`💬 ตอบข้อความ/สรุปงานเท่านั้น (Direct API — ไม่แก้ไฟล์/ไม่รันคำสั่ง)`**, with
    `AbortController` Force-Kill and RAM-only ephemeral viewing for confidential
    bots.
  - **Per-Model & Provider-Level `🔒 อนุญาตทำงาน Local ได้` (With Confirmation Pop-up):**
    Click any individual model chip (across both OpenCode Desktop and Orbit
    Studio providers) or use the provider-level shortcut to grant/revoke Local
    permission (`Model Override > Provider Default`, stored in
    `~/.gemini/orbit-providers.json` and enforced identically across all 5 TS +
    PowerShell layers). Approving any external/cloud model or provider requires
    acknowledging a generic risk confirmation Pop-up first.
- **Local-First Obsidian Second Brain (`08-Knowledge-Wiki`), Skills Studio (`/api/skills`), Saved Notes (`07-Saved-Notes`) & 4-Path Dynamic Taint Airlock**:
  - **4-Tab Knowledge & Skills Control Room (`คลังความรู้ & Note`):** Separates
    `ความรู้บอท (Wiki)` (`08-Knowledge-Wiki/<project>/` + `Knowledge-Base.base`
    Obsidian Bases view), **`Skills`** (`02-Custom-Skills/`, `03-Shared-Skills/`,
    and `Bot-Exclusive` `<bot>/skills/` with Desktop-only CRUD, `00-Home`
    WikiLink auto-maintenance, 4-client mirroring + `.sync-manifest.json`
    SHA-256 sync, and `409 skill_in_use_by_bots` deletion safety), `บันทึก Note`
    (`07-Saved-Notes/`, **Display-Only forever** + idempotent `ยกระดับเป็น Wiki`
    via `promoted_wiki_id`), and `งานจากมือถือ` (`05-Mobile-Inbox/`), paired with
    proactive 1-click **`[[SAVE_ADVICE: wiki | skill | note]]`** capture cards on
    completed deliverables.
  - **Zero-RAM Thai + English Recall (`node:sqlite` `FTS5 trigram`):** Incremental
    `(mtime_ms, size_bytes)` index in `data/wiki_index.db` with overlapping
    4-char Thai windows, 2-char `LIKE` fallback, 1-hop `[[WikiLinks]]` expansion,
    inline `[[local_only]]` link scrubbing before Cloud calls, and a line-safe
    `<= 2,500 B` prompt budget.
  - **Persist-First / Recall-Last & 4-Path Taint Promotion:** Recalled Wiki text
    is never persisted into SQLite task prompts; whenever a local bot recalls a
    `local_only` Wiki note (`hasLocalOnlyRecall`), the mission/turn is marked
    `local_tainted: true`, sealing all 4 downstream Cloud egress paths
    (autonomous Cloud `[CONSULT]`, Cloud `[[NEXT_STEP]]` chips, manual
    `↪ ส่งต่อ` brief generation, and UI Cloud handoff controls).
- **Universal Bidirectional Cross-Team Handoff (`↪ ส่งต่อ`)** — 1-click structured
  handoff brief from **both** `Work Orders` and `Live Console` across any
  department in either direction (including reverse fact-checking loops like
  `@marketing-strategist ↪ @qa (Read-Only) ↪ @content-copywriter`), extracting the
  previous bot's cleaned answer (`<= 520` chars), auto-rewriting Clause-4
  instructions when clicking a different `@bot` chip, auto-selecting the target
  project in the `📁` Workspace Picker, animating 3D parcel flight across pods,
  and strictly blocking confidential `office-ops` / `metadata_only` content.
- **Passive Collectors, Guardrail Gate & `[CLOUD-LEAK AIRLOCK]`** — Python
  transcript watcher + read-only OpenCode Desktop poller (`?mode=ro`), Base64
  command guardrail (`rules/global-rules.json`), SHA-256 conflict-checked
  **1-Click Undo** (`<= 512 KB`), and **`[CLOUD-LEAK AIRLOCK]` (`exit 5`)** in
  `invoke-aiva.ps1` preventing Cloud AI IDEs from reading confidential
  `local_only` / `private_projects` stdout.
- **Opt-in Mobile QR Companion (`/mobile`) & Voice TTS** — `npm run hud:lan`
  starts an allowlisted LAN gateway (keeping Next.js pinned to `127.0.0.1`) with
  pure-TS ISO 18004 QR pairing (`HttpOnly` session + IP rate limit), a Zero-3D
  iPhone companion page (`5.88 kB`), and Zero-RAM Thai `Web Speech API` TTS.

## Architecture

```mermaid
flowchart LR
    subgraph Collectors["Passive Collectors (read-only)"]
        PY["collector/aiva_monitor.py\ntranscript + task-log watcher"]
        POLL["collector/opencode_poller.py\nOpenCode Desktop poller (?mode=ro)"]
    end

    subgraph Storage["Local Storage (Outside Git)"]
        DB[("SQLite WAL\ndata/agent_hud.db + wiki_index.db")]
        PROV["~/.gemini/orbit-providers.json\n+ orbit-projects.json + orbit-role-configs.json\n+ orbit-secrets/ (Write-Only)"]
    end

    subgraph Engines["Execution Engines (@bot Dispatch & Autonomous Missions)"]
        OC["🛠️ OpenCode CLI\n(Full Agent: files / shell / MCP)"]
        DIRECT["💬 Built-in Direct API Runner\n(Text / Summary Only • Zero OpenCode)"]
    end

    subgraph Next["Orbit Studio — Next.js 15 (127.0.0.1)"]
        API["23 API routes\n/wiki /notes /attachments /providers /projects /bots /models /dispatch /workspaces /snapshots /routines"]
        HUD["📡 Monitor (Mission Board + Wiki) + 🏢 6-Tab Team & Bots Studio\nReact 19 + Three.js + /mobile Zero-3D"]
    end

    subgraph Vault["AI Knowledge Vault (optional)"]
        STARTER["starter-vault/ template\n(06-Bots + 07-Notes + 08-Wiki + .base)"]
        VPATH["~/.gemini/bin/.vault-path\n(fallback ~/.gemini/bots/)"]
    end

    PY --> DB
    POLL --> DB
    DB <--> API
    PROV <--> API
    API --> DIRECT
    API -->|"invoke-aiva.ps1 -TaskPromptStdin"| OC
    API --> HUD
    STARTER -->|"npm run vault:init"| VPATH
    VPATH <--> API
```

## Quickstart

```bash
# 1. Install dependencies
npm install

# 2. (Optional) initialize the portable AI knowledge vault
npm run vault:init            # or: node scripts/init-vault.mjs --target <path>

# 3. Launch Orbit Studio
npm run hud                   # localhost-only production launch (127.0.0.1)
npm run hud:lan               # opt-in Wi-Fi/LAN mobile companion (/mobile + QR pairing)
# or for development:
npm run dev                   # next dev -p 3000
```

Open `http://localhost:3000` (if port `3000` is reserved by Windows WinNAT/Hyper-V, `scripts/run-hud.mjs` automatically binds `3200` or `19300` and prints the active URL).

### Using `@bot` With or Without OpenCode

1. **Without OpenCode (`💬 Direct API` — fastest for teammates):**
   Open **`🏢 Team & Bots → 🔌 AI Models & API`**, pick a preset (`OpenRouter`, `Google Gemini`, `OpenAI`, `Ollama`, or `Company Gateway`), paste your API key, choose **`💬 Direct API`**, and assign the model to any bot. Bots in this mode are explicitly badged as *Text / Summary Only* (no file edits or terminal execution).
2. **With OpenCode (`🛠️ Full Agent` — coding, CLI & MCP tools):**
   Install OpenCode Desktop/CLI and save your provider in **`🛠️ Full Agent (OpenCode)`** mode inside **`🔌 AI Models & API`** — Orbit Studio updates `~/.config/opencode/opencode.json` non-destructively via `{file:...}` secret references.

### Environment

Copy `.env.example` to `.env` and adjust as needed (all variables are optional):

| Variable | Default | Purpose |
|---|---|---|
| `AIVA_BASE_URL` | `http://127.0.0.1:8000/v1` | Default local LLM endpoint (`env` → `~/.config/opencode/opencode.json` → fallback) |
| `AGENT_HUD_DB` | `data/agent_hud.db` | SQLite WAL database path |
| `AI_KNOWLEDGE_VAULT` | — | Vault root override (otherwise reads `~/.gemini/bin/.vault-path`, falling back to `~/.gemini/bots/`) |
| `PORT` / `HUD_PORT` | `3000` | Web server port (`run-hud.mjs` auto-falls back to `3200` / `19300` if busy) |

## API Reference

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/stream` | Live SSE snapshot stream (`tasks`, `telemetry`, `heartbeats`, `ram`) |
| `GET` / `POST` / `DELETE` | `/api/providers` | Desktop-only AI Providers & Write-Only API Key Studio (`opencode` + `direct_api` + `trusted_local` + connection test) |
| `GET` / `POST` / `DELETE` | `/api/projects` | Desktop-only 3-tier Project Policy Studio (`standard` / `hybrid_cloud_plan` / `strict_local` + decoupled `metadata_only` in `~/.gemini/orbit-projects.json`; `403` on LAN) |
| `GET` / `POST` / `DELETE` | `/api/wiki` | Desktop-only Obsidian Second Brain (`08-Knowledge-Wiki` CRUD, `FTS5 trigram` search, idempotent Saved-Note promotion & `05-Mobile-Inbox` queue; `403` on LAN) |
| `GET` / `POST` / `DELETE` | `/api/notes` | Display-only `07-Saved-Notes` bookmark CRUD & scoped pathspec Vault Git sync |
| `POST` | `/api/attachments` | Desktop-only file & `Ctrl+V` clipboard screenshot upload to git-ignored `data/attachments/` (`403` on LAN) |
| `GET` / `POST` / `DELETE` | `/api/bots` | 2-way `bot.md` roster CRUD, presets, department blueprints & safe markdown importer |
| `GET` / `POST` | `/api/models` | Non-blocking SWR multi-provider model catalog (`V1`+`V2` OpenCode + Orbit providers) & 2-way per-bot/role model switcher |
| `GET` / `POST` / `DELETE` | `/api/memory` | `<= 2 KB` capped bot/project memory CRUD with empty-directory cleanup (enforces `400` on `zero_memory` auditor bots) |
| `POST` | `/api/dispatch` | Human-gated `@bot` dispatch (routes to `invoke-aiva.ps1` or built-in `direct-api-runner.ts`) |
| `GET` | `/api/dispatch/ephemeral` | Desktop-only RAM-ephemeral viewer for confidential `direct_api` replies (`403` on LAN; zero SQLite persistence) |
| `GET` | `/api/workspaces` | Desktop-only safe Workspace Picker discovery (`isSafeWorkingDirectory` containment; `403` on LAN) |
| `GET` / `POST` | `/api/snapshots` | Turn file-diff snapshots (`<= 512 KB` backup cap; `Metadata-Only` redaction on private projects) |
| `POST` | `/api/snapshots/[id]/undo` | Atomic SHA-256 conflict-checked 1-Click Undo with in-memory partial-failure rollback |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/routines` | `Paused-by-Default` scheduled bot routines (`>= 5m` floor, atomic single-fire) |
| `POST` | `/api/guardrail/check` | Pre-execution command risk scan & interactive approval gate |
| `POST` | `/api/tasks/[id]/action` | `approve`, `edit` (Desktop-only + re-scanned), `reject`, or `kill` (process tree + Direct API `AbortController`) |
| `GET` / `POST` | `/api/pair` & `/api/pair/claim` | Opt-in `--lan` one-time QR / 6-digit pairing & `HttpOnly` mobile session management |
| `GET` / `POST` | `/api/scores` | Orchestrator `0–100` role/bot quality score ledger |
| `POST` | `/api/aiva/health` | Local LLM server reachability check & Solo fallback toggle |
| `GET` / `POST` | `/api/vault/status` & `/api/vault/init` | Non-destructive 1-click starter vault initialization |

## Project layout

```
├── collector/            # Python passive transcript collector + OpenCode read-only poller + privacy/guardrail
├── db/schema.sql         # SQLite WAL schema
├── rules/                # global-rules.json (Base64 patterns) + privacy-config.json
├── scripts/              # run-hud.mjs (loopback + opt-in --lan gateway), init-vault.mjs
├── src/app/              # Next.js 15 App Router (Desktop /, Mobile /mobile, 23 /api/* routes)
├── src/components/       # 3D stage, Mission Board, Second Brain & Notes panel, 6-tab Team & Bots studio, projects/providers/memory studios
├── src/lib/              # db, mission-runner, wiki-parser/index/recall, notes-vault, attachments, projects/providers registries, direct-api/dispatch runners, handoff-brief, 3D scene
└── starter-vault/        # Portable AI knowledge vault template (rules, bots, 07-Saved-Notes, 08-Knowledge-Wiki + Knowledge-Base.base, pure-ASCII invoke/sync + EDR guard plugin)
```

## Development

```bash
npm run check      # typecheck + Python unit tests (98) + Vitest (228 across 24 suites)
npm run build      # production Next.js build
npm run test:py    # Python collector & privacy unit tests
npm test           # Vitest integration & security tests
```

## Security notes

- All state-mutating routes enforce loopback/Origin CSRF checks (`verifyLocalMutationRequest`), and sensitive configuration routes (`/api/wiki`, `/api/attachments`, `/api/projects`, `/api/providers`, `/api/models`, `/api/workspaces`, `/api/dispatch/ephemeral`, `edit` task action) are strictly **Desktop-only (`403` over `--lan`)**.
- **4-Path Dynamic Taint Airlock (`08-Knowledge-Wiki`):** Folder path overrides YAML frontmatter (`office-ops` / `strict_local` forces `privacy_tier: local_only`), recalled Wiki content uses Persist-First / Recall-Last (never written to SQLite prompt columns), inline `[[local_only]]` WikiLinks are scrubbed before Cloud calls, and recalling any `local_only` Wiki note marks the turn/mission `local_tainted: true` to block Cloud consultants and Cloud cross-team handoffs.
- **Write-Only API Keys:** Provider secrets are stored outside the repository and outside SQLite (`~/.gemini/orbit-secrets/`), never echoed by any `GET` endpoint, and never written in plaintext into `opencode.json`.
- **`[CLOUD-LEAK AIRLOCK]` (`exit 5`) & `[LOCAL-ONLY GUARD]` (`exit 2`):** Confidential `local_only` bots and `private_projects` are blocked from Cloud AI IDE ancestor processes and restricted to built-in local prefixes or providers explicitly marked `🔒 Trusted LOCAL-ONLY` by the operator.
- The OpenCode Desktop poller opens `opencode.db` strictly read-only (`?mode=ro`) and never terminates Desktop daemons.
- `starter-vault/` ships a pre-commit secret scanner (`.githooks/`); enable it with `git config core.hooksPath .githooks`.

## License

MIT (see repository license file if present).
