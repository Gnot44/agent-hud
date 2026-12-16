# Orbit Studio (`agent-hud`)

A local, low-RAM **multi-team AI workspace & live operations studio** (`📡 Monitor` + `🏢 Team & Bots`).
It passively watches AI agent activity (transcripts, task logs, process state),
enforces a pre-execution **guardrail gate & confidential `[CLOUD-LEAK AIRLOCK]`**,
offers a safe 1-click **Workspace Picker Dropdown** and provider connection status (`🟢 / ⚠️`),
and visualizes every department in a procedural 3D pastel office campus — no external 3D assets, no cloud dependency.

Built with **Next.js 15 (App Router) + React 19 + vanilla Three.js + Node
built-in `node:sqlite` (WAL)**.

## Features

- **3D isometric workshop** — 5 permanent agent avatars + status cards,
  walk choreography, procedural `RoomEnvironment` lighting (30 FPS, auto
  throttles to 15 FPS on low-RAM hosts, pauses when hidden or in Eco mode).
- **Passive collectors** — a Python transcript watcher and a read-only
  OpenCode Desktop poller feed a local SQLite database (zero intrusive hooks).
- **Guardrail gate** — commands are scanned against `rules/global-rules.json`
  before execution; IDE-allow prompts surface as banners, chimes, and desktop
  notifications.
- **Privacy engine** — whitelist-only metadata capture for private projects
  (no prompts, titles, or raw payloads persisted).
- **1-click AI knowledge vault** — `npm run vault:init` scaffolds a portable
  rules/skills/bots vault and wires it into your AI clients.
- **Custom bots, capped memory & atomic 1-click undo** — 2-way `bot.md` sync,
  `<= 2 KB` per-bot/project memory (strict Zero-Memory for QA/Critic), SHA-256
  conflict-checked undo (`<= 512 KB`), and `@bot` Team Feed quick dispatch.
- **Opt-in Mobile QR Companion (`/mobile`) & Voice TTS** — `npm run hud:lan`
  starts an allowlisted LAN gateway (keeping Next.js pinned to `127.0.0.1`) with
  pure-TS ISO 18004 QR pairing (`HttpOnly` session + IP rate limit), a Zero-3D
  iPhone companion page, and Zero-RAM Thai `Web Speech API` status announcements.
- **Paused-by-Default Routines Scheduler (`agent_routines`)** — schedule daily,
  weekday, weekly, or `>= 5m` interval bot runs (always starting `Paused` until
  explicitly enabled), with atomic single-fire locking and Desktop + `/mobile`
  pause/resume & `Run Now` controls.
- **Multi-Team Pastel Modern Office Campus, Chibi Bots & Dynamic Custom Departments** —
  4 core pastel pods (`Command`, `Engineering`, `Office`, `Marketing`) + `☀️ Pastel Office / 🌙 Dark HUD`
  theme toggle, `~0.60×` expressive LED Chibi bots, structured 5-point cross-team
  handoff (`↪ ส่งต่อ` + 3D parcel arc), **automatic South-Annex 3D pod expansion**
  for unlimited user-created departments (e.g. `accounting`, `sales`, `hr`,
  `procurement`, `legal`, `support`), and a **Department Architect** panel with 6
  enterprise role/skill blueprints & 1-click `Command & Strategy` consultation.
- **Multi-Provider Per-Bot Model Switcher & `[LOCAL-ONLY GUARD]`** — switch roles
  and individual bots between local on-prem models (`aiva/*`, `vllm/*`) and cloud
  providers (`Google Gemini`, `OpenRouter`), while strictly locking confidential
  `local_only: true` bots to on-prem models only.
- **Streamlined Dual-Mode HUD (Phase F)** — `📡 Monitor` (3D stage + work-order
  timeline + dispatch terminal) and `🏢 Team & Bots` (compact 3D + 4-tab Bot Studio:
  Roster / Department Architect / Memory & Core Models / Routines), with a
  human-readable **Active Workers Bar** (idle bots hidden, raw stdout never
  surfaced, `🔒 Metadata-Only` redaction on private projects), full `✏️ Edit Bot`
  CRUD (persona, skills, team, hat, color, memory policy), per-bot **exclusive
  skills** auto-discovered from `<bot>/skills/<skill>/SKILL.md`, and **universal
  multi-department handoff** clauses (Marketing / Office / Engineering / QA /
  Other — always Draft-Only).
- **[CLOUD-LEAK AIRLOCK]** — `invoke-aiva.ps1` refuses to run `local_only` bots or
  `private_projects` contexts when a Cloud AI IDE (Antigravity / Claude / Codex /
  Cursor / language servers) is an ancestor process: up to 6 `Win32_Process` hops
  are inspected and the script `exit 5`s before `opencode-cli.exe` ever spawns,
  while local OpenCode Desktop (AIVA Chief) and HUD `LocalHud` dispatches remain
  fully air-gapped.

## Architecture

```mermaid
flowchart LR
    subgraph Collectors["Passive Collectors (read-only)"]
        PY["collector/aiva_monitor.py\ntranscript + task-log watcher"]
        POLL["collector/opencode_poller.py\nOpenCode Desktop poller (?mode=ro)"]
    end

    subgraph Storage["Local Storage"]
        DB[("SQLite WAL\ndata/agent_hud.db")]
    end

    subgraph Next["Next.js 15 App (localhost)"]
        API["API routes\n/tasks /guardrail /aiva/health /vault /stream"]
        GUARD["Guardrail gate\nrules/global-rules.json"]
        HUD["3D Workshop HUD\nReact 19 + Three.js + Web Audio"]
    end

    subgraph Vault["AI Knowledge Vault (optional)"]
        STARTER["starter-vault/ template"]
        VPATH["~/.gemini/bin/.vault-path"]
    end

    PY --> DB
    POLL --> DB
    DB --> API
    GUARD --> PY
    API --> HUD
    STARTER -->|"npm run vault:init"| VPATH
    VPATH --> API
```

## Quickstart

```bash
# 1. Install dependencies
npm install

# 2. (Optional) initialize the AI knowledge vault
npm run vault:init            # or: node scripts/init-vault.mjs --target <path>

# 3. Launch the HUD
npm run hud                   # localhost-only launch (127.0.0.1)
npm run hud:lan               # opt-in Wi-Fi/LAN mobile companion (/mobile + QR pairing)
# or for development:
npm run dev                   # next dev -p 3000
```

Then open `http://localhost:3000`.

### Environment

Copy `.env.example` to `.env` and adjust:

| Variable | Default | Purpose |
|---|---|---|
| `AIVA_BASE_URL` | `http://127.0.0.1:8000/v1` | AIVA LLM endpoint (env var → `~/.config/opencode/opencode.json` → fallback) |
| `AGENT_HUD_DB` | `data/agent_hud.db` | SQLite database path |
| `AI_KNOWLEDGE_VAULT` | — | Vault location for `vault:init` / `/api/vault/init` |
| `PORT` | `3000` | Web app port |

## API

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/vault/status` | `{ configured, vaultPath, exists }` |
| `POST` | `/api/vault/init` | Initialize vault (local-only, CSRF-guarded; supports `dry` / `pointerPath` overrides) |
| `POST` | `/api/aiva/health` | `check` / `fallback_antigravity` / `reset_fallback` |
| `POST` | `/api/guardrail/check` | Pre-execution command scan |
| `GET` | `/api/stream` | SSE event stream for the HUD |

## Project layout

```
├── collector/            # Python passive collectors + privacy/guardrail libs
├── db/schema.sql         # SQLite schema (WAL)
├── rules/                # global-rules.json + privacy-config.json
├── scripts/              # run-hud.mjs, init-vault.mjs
├── src/app/api/           # Next.js API routes
├── src/components/        # HUD panels, banners, terminal
├── src/lib/               # db, privacy, request-guard, workshop scene helpers
└── starter-vault/         # portable AI knowledge vault template
```

## Development

```bash
npm run check      # typecheck + Python unit tests + Vitest (fast pre-build gate)
npm run build      # production build
npm run test:py    # Python collector tests only
npm test           # Vitest only
```

## Security notes

- All state-mutating POST routes are local-only and CSRF-guarded
  (`verifyLocalMutationRequest`).
- The **Cloud-Leak Airlock** in `starter-vault/bin/invoke-aiva.ps1` blocks private
  contexts (`local_only` bots + `rules/privacy-config.json` project/keyword
  matches) when invoked under a Cloud AI IDE ancestor process, so confidential
  stdout can never flow into a cloud model context.
- The OpenCode Desktop poller opens its database strictly read-only and never
  terminates Desktop daemons.
- The vault template ships a pre-commit secret scanner (`.githooks/`); enable
  it with `git config core.hooksPath .githooks`.

## License

MIT (see repository license file if present).
