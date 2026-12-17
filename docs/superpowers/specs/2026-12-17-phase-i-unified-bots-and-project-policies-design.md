# Phase I Design Spec — Unified Bot & Core Role Management + 3-Tier Project Policy Studio

- **Date:** 2026-12-17
- **Status:** Ready for User Approval (Approach A — Critic-Reviewed & Merged)
- **Scope:** `Orbit Studio (agent-hud)` — Unified `🤖 จัดการบอท` (Core Roles + Custom Bots), new `📁 จัดการโปรเจกต์` (`~/.gemini/orbit-projects.json`), offline-safe Core Role config mirror (`~/.gemini/orbit-role-configs.json`), and cross-runtime policy enforcement across Next.js, Python collectors, and `invoke-aiva.ps1`.

---

## 1. Intent & Why

Previously, model assignment and `🔒 LOCAL-ONLY` controls were split across three disconnected places:
1. **`🤖 จัดการบอท`** managed custom roster bots (`bot.md`) with per-bot `local_only` checkboxes, but omitted the 3 executable Core System Roles (`Builder`, `QA`, `Critic`).
2. **`🧠 ความจำ & โมเดลหลัก`** housed a separate `CORE ROLE MODEL SWITCHER` with **no** `🔒 LOCAL-ONLY` checkboxes and **no** `🔒 LOCAL` vs `☁️ NON-LOCAL (Cloud)` badges or warnings — allowing `Builder` to be switched to a Cloud model without any visual warning and leaving a gap when `@builder` / `@qa` / `@critic` targeted confidential workspaces.
3. **`rules/privacy-config.json`** hardcoded `private_projects` inside the git repo with no UI to view workspaces or toggle project-level `Local-Only` enforcement, while conflating **Local Model Enforcement** with **Metadata-Only Log Redaction**.

**Goal:** Unify all executable workers (3 Core System Roles + all Custom Bots) inside **`🤖 จัดการบอท`** with consistent `🔒 LOCAL-ONLY` toggles and `☁️ NON-LOCAL` warnings, and add **`📁 จัดการโปรเจกต์`** backed by `~/.gemini/orbit-projects.json` (outside public git) with a 3-tier model policy (`☁️ Standard` / `📐 Hybrid` / `🔒 Strict Local-Only`) decoupled from `🕵️ Metadata-Only` log redaction.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Unify Core Roles into `🤖 จัดการบอท`:** Render `Builder` (`aiva`), `QA` (`aiva_qa`), and `Critic` (`aiva_critic`) at the top of `🤖 จัดการบอท` as non-deletable **Core System Role cards** with model dropdowns, `🔒 LOCAL-ONLY` checkboxes, locked memory-policy badges (`Builder`: `<= 2 KB`; `QA` & `Critic`: locked `🧼 STRICT ZERO-MEMORY`), and latest scores. Remove `CORE ROLE MODEL SWITCHER` from `🧠 ความจำ & โมเดลหลัก` (renamed to `🧠 ความจำบอท`).
2. **Unmistakable `🔒 LOCAL` vs `☁️ NON-LOCAL (Cloud)` Indicators:** Prefix every model option in dropdowns with `🔒 LOCAL` or `☁️ CLOUD` and display an amber warning banner whenever any Core Role or Custom Bot is set to a non-local model.
3. **Add `📁 จัดการโปรเจกต์` (`ProjectsStudioPanel`) + `~/.gemini/orbit-projects.json`:** Manage discovered workspaces + custom safe project directories outside git, with per-project **Model Policy** (`standard` | `hybrid_cloud_plan` | `strict_local`) and an independent **`🕵️ ซ่อนเนื้อหา Log (Metadata-Only)`** toggle (with an immutable `metadata_only: true` + non-`standard` floor for seed confidential projects in `rules/privacy-config.json` such as `office-ops`).
4. **Offline-Safe Cross-Runtime Parity:** Mirror Core Role configs to `~/.gemini/orbit-role-configs.json` and read `~/.gemini/orbit-projects.json` with mtime-based cache invalidation across Next.js (`src/lib/projects-registry.ts`, `src/lib/privacy.ts`), Python collectors (`collector/privacy.py`), and PowerShell (`invoke-aiva.ps1`), failing closed to `rules/privacy-config.json` defaults whenever HUD is offline or files are missing.

### Non-Goals
- Turning `Antigravity` or `AIVA Chief` (the 2 Monitor-Only PM orchestrators) into dispatched bots.
- Allowing Cloud `Full Agent` (`opencode-cli.exe` with filesystem `read`/`grep`/`bash` tools) to execute inside `hybrid_cloud_plan` or `strict_local` workspaces.

### Anti-Goals
- Writing user project names/paths into git-tracked `rules/privacy-config.json`.
- Allowing a single UI click to disable `Metadata-Only` redaction on seed confidential projects (`office-ops`).
- Silently swapping an active worker's model at dispatch time without blocking and informing the operator (cascade reset on explicit provider deletion surfaces a clear UI toast).

---

## 3. Zero-Overlap Audit Against Existing Rules & Skills

| Existing Rule / Skill | Owner & Scope | Phase I Alignment (Zero Overlap / Zero Conflict) |
| :--- | :--- | :--- |
| **`GLOBAL-RULES.md` §6 (`office-ops` Boundary & `[CLOUD-LEAK AIRLOCK]`)** | Cloud AI = Architect & Planner on sanitized specs/templates only; Local AI = live mail/intranet execution; `[CLOUD-LEAK AIRLOCK]` (`exit 5`) blocks Cloud AI IDE processes from reading confidential stdout. | **`📐 hybrid_cloud_plan`** mirrors §6 directly: `🛠️ Full Agent` runs (with file/bash tools) require `🔒 Trusted Local` models, while tool-less `💬 Direct API` allows Cloud Architecture text consultations (with an explicit warning never to paste raw emails). `[CLOUD-LEAK AIRLOCK]` (`exit 5`, caller-identity gate) and `[LOCAL-ONLY GUARD]` (`exit 2`, model gate) remain orthogonal with distinct exit codes and classifier markers. |
| **`aiva-3role-zero-overlap`** | `PM/Chief` + `Builder` + `QA` (Read-Only, Zero-Memory) + `Critic` (Read-Only, Zero-Memory) are Model-Agnostic with 1-to-1 workflow skill ownership and Anti-Recursion (`exit 4`). | Unifying `Builder`, `QA`, `Critic` cards into `🤖 จัดการบอท` keeps `agent_role_configs` keys (`aiva`, `aiva_qa`, `aiva_critic`), `--archived` isolated sessions, and locked `🧼 STRICT ZERO-MEMORY` on `QA`/`Critic` intact while deleting the duplicate `โมเดลหลัก` section. |
| **5 Office Skills (`outlook-*`, `aits-weekly-*`, `canva-presentation-builder`)** | Owned by Local `AIVA Chief` / `@executive-secretary` (`local_only: true`), strictly `Draft-Only` on `AIVA Edge 127.0.0.1:19333`. | `@executive-secretary` retains `local_only: true` at the Bot level (`Stricter(Bot, Project)`), so it can never use Cloud models even in `hybrid_cloud_plan`, and `private_path_keywords` (`outlook-inbox.mjs`, `run-weekly-draft.mjs`, `aiva-edge-profile`) enforce an immutable `strict_local` + `metadata_only: true` floor. |
| **Phase H `🔌 AI Models & API` (`orbit-providers.json`)** | Defines provider connections, `execution_mode` (`opencode` vs `direct_api`), and `trusted_local` provider trust. | Clean 3-layer separation of concerns: `🔌 AI Models & API` = *Provider capabilities & trust*; `🤖 จัดการบอท` = *Worker model & worker `local_only` lock*; `📁 จัดการโปรเจกต์` = *Workspace model policy & `metadata_only` redaction*. |

---

## 4. Approaches Considered

1. **Approach A (Selected):** Unified `🤖 จัดการบอท` + 3-Tier `📁 จัดการโปรเจกต์` (`standard` / `hybrid_cloud_plan` / `strict_local`) + decoupled `🕵️ Metadata-Only` toggle (with immutable seed floor for `office-ops`).
2. **Approach B (Rejected):** Binary `Local-Only` toggle + 30-minute temporary Cloud `Full Agent` unlock — rejected because `opencode-cli` running a Cloud model has disk `read`/`grep` tools that could ingest cached attachments in `inbox/runs/` during the unlock window.
3. **Approach C (Rejected):** Binary `Local-Only` with conflated `Metadata-Only` — rejected because internal coding projects using Local models would lose terminal logs and `1-Click Undo` diffs on localhost, and `office-ops` could not receive tool-less Cloud Architecture consultations.

---

## 5. Architecture & Enforcement Rules

### 5.1 Registry Files Outside Git (`~/.gemini/orbit-projects.json` & `~/.gemini/orbit-role-configs.json`)
1. **`~/.gemini/orbit-projects.json`** (env override: `AGENT_HUD_PROJECTS_FILE`):
   ```json
   {
     "version": 1,
     "projects": [
       {
         "name": "office-ops",
         "path": "D:\\Pro-manage\\office-ops",
         "policy": "hybrid_cloud_plan",
         "metadata_only": true,
         "updated_at": "2026-12-17T05:00:00.000Z"
       }
     ]
   }
   ```
   - **Path & Segment Matching (`resolveProjectPolicy(directory, text)`):**
     1. **Immutable Keyword Floor:** If `directory` or `text` contains any `private_path_keywords` from `rules/privacy-config.json` (`outlook-inbox.mjs`, `run-weekly-draft.mjs`, `aiva-edge-profile`), immediately return `{ policy: "strict_local", metadataOnly: true, matchedKeyword: true, seedProtected: true }`. (Intentional tightening: prompts explicitly referencing live mail runner scripts never leave the machine.)
     2. **Longest-Path Exact Prefix Match:** Normalize paths (`/` -> `\`, lowercase, strip trailing `\`). Match registered entries whose `path` equals `directory` or is a parent directory segment of `directory` (`longest path.length` wins tie-breaks so nested projects work deterministically).
     3. **Segment-Boundary Basename Fallback:** When `directory` is a bare project name (e.g. `POST /api/snapshots` fallback when `project_dir` is empty) or `text` mentions a confidential project token, match on **exact path/word token boundaries** (never substring — `office-ops-archive` never matches `office-ops`). If multiple entries share a basename without full path match, the **strictest** policy (`strict_local > hybrid_cloud_plan > standard`, `metadata_only: true > false`) wins.
     4. **Seed Confidential Floor (`rules/privacy-config.json` `private_projects`, default `["office-ops"]`):** Any project matching a seed name in `rules/privacy-config.json` has `seedProtected: true`: its `metadata_only` is **permanently `true`** (cannot be unchecked in UI or API) and its `policy` can only be `"hybrid_cloud_plan"` (default) or `"strict_local"` (`POST /api/projects` rejects `"standard"` or `metadata_only: false` on seed-protected projects with `400 seed_project_floor_violation`).
     5. **Fail-Closed Default:** If `orbit-projects.json` is missing or unreadable, fall back to `rules/privacy-config.json` (`private_projects` -> `hybrid_cloud_plan` + `metadata_only: true`; other workspaces -> `standard` + `metadata_only: false`).
   - **Mtime Cache Invalidation:** Both TypeScript (`src/lib/projects-registry.ts`) and Python (`collector/privacy.py`) cache parsed `orbit-projects.json` keyed by `(resolvedPath, mtimeMs/mtime_ns)` so UI toggles apply within `<= 1s` with zero collector restart.

2. **`~/.gemini/orbit-role-configs.json`** (env override: `AGENT_HUD_ROLE_CONFIGS_FILE`):
   ```json
   {
     "version": 1,
     "roles": {
       "aiva": { "model": "aiva/qwen3.8-flash-next", "local_only": false },
       "aiva_qa": { "model": "aiva/qwen3.8-flash-next", "local_only": false },
       "aiva_critic": { "model": "aiva/qwen3.8-flash-next", "local_only": false }
     }
   }
   ```
   - Written atomically every time `upsertRoleConfig()` or `deleteProvider()` updates `agent_role_configs` in SQLite.
   - Read directly from disk by `invoke-aiva.ps1` so Core Role `model` and `$roleLocalOnly` are enforced **even when the HUD web server is offline**!

### 5.2 Orthogonal Security Gates (Zero Conflation)
1. **Gate 1 — Worker `[LOCAL-ONLY GUARD]` (Model Gate, `exit 2` / HTTP `400 local_only_requires_local_model`):**
   - Applies when Custom Bot `local_only === true` OR Core Role (`aiva`, `aiva_qa`, `aiva_critic`) `local_only === true`.
   - Rejects saving (`/api/models`, `/api/bots`) or executing (`executeDispatch`, `invoke-aiva.ps1`) any model where `isLocalModelId(...) === false`.
2. **Gate 2 — Project `[PROJECT-POLICY GUARD]` (Workspace × Model × Mode Gate, `exit 2` / HTTP `400`):**
   - Evaluated inside `executeDispatch()` (covering `@bot Quick Dispatch`, Core Roles `@builder/@qa/@critic`, AND scheduled/manual `Routines` automatically) and inside `invoke-aiva.ps1` (both before AND after `$gate.preferred_model` resolution!):
     - `standard`: Local & Cloud models allowed.
     - `hybrid_cloud_plan`:
       - `isLocalModelId === true`: ✅ Allowed (`opencode` & `direct_api`).
       - `isLocalModelId === false` + `executionMode === "direct_api"` + `!matchedKeyword`: ✅ Allowed (text-only consultation; zero disk/shell tools).
       - `isLocalModelId === false` + `executionMode === "opencode"` (or `invoke-aiva.ps1` CLI Full-Agent): 🚫 Blocked (`400 hybrid_project_blocks_cloud_full_agent` / `invoke-aiva.ps1` prints `[PROJECT-POLICY GUARD] Blocked: hybrid project requires a Trusted Local model for Full-Agent execution` and `exit 2`, classified cleanly in `classifyDispatchFailure`).
     - `strict_local`:
       - `isLocalModelId === false`: 🚫 Blocked in **all** modes (`400 strict_local_project_requires_local_model` / `[PROJECT-POLICY GUARD]` `exit 2`).
3. **Gate 3 — `[CLOUD-LEAK AIRLOCK]` (Caller-Identity Gate in `invoke-aiva.ps1`, `exit 5`):**
   - Triggers when `$botLocalOnly -or $roleLocalOnly -or $projMetadataOnly -or ($projPolicy -eq 'strict_local')`.
   - Blocks direct `invoke-aiva.ps1` calls from Cloud AI IDE parent processes (`agy`, `antigravity*`, `claude`, `codex`, `cursor`) so confidential or strict-local `stdout` never streams into a Cloud IDE's context (while allowing `OpenCode Desktop` / `AIVA Chief` and Orbit Studio `-CallerSource LocalHud`).
   - Note: For a `hybrid_cloud_plan` dev project with `metadata_only: false`, a Cloud IDE PM (`Antigravity`) *may* orchestrate Local AIVA `Builder`/`QA` via `invoke-aiva.ps1` (Gate 2 still enforces that the worker model itself is `🔒 Trusted Local`), whereas `office-ops` (`metadata_only: true`) remains 100% airlocked (`exit 5`) against Cloud IDE execution.
4. **Gate 4 — `Metadata-Only` Privacy & LAN Redaction (`isPrivateTarget`):**
   - `isPrivateTarget(directory, text)` returns `isPrivate = true` iff `resolveProjectPolicy(directory, text).metadataOnly === true`.
   - `POST /api/snapshots` passes `projectDir || projectName` into `isPrivateTarget` so server-side redaction never relies solely on the client `is_private` flag.
   - Over `--lan` (`/mobile`), `GET /api/routines` redacts prompts/paths whenever `metadataOnly === true` OR `policy === "strict_local"` so strict-local internal project prompts are not exposed on mobile LAN views either.

---

## 6. API Contracts (Desktop-Only Loopback, `403` on `--lan`)

### 6.1 `GET /api/models` & `POST /api/models`
- **`GET /api/models`** adds `role_local_only: Record<string, boolean>` (e.g. `{ aiva: false, aiva_qa: false, aiva_critic: false }`) alongside `saved`.
- **`POST /api/models`** accepts `{ role_key: string, model?: string, local_only?: boolean }`:
  - For Core Roles (`aiva`, `aiva_qa`, `aiva_critic`): validates `local_only` + `model` together; if `effectiveLocalOnly === true` and `!isLocalModelId(effectiveModel, ...)`, returns `400 { error: "local_only_requires_local_model" }`. Persists to `agent_role_configs` AND mirrors `~/.gemini/orbit-role-configs.json`.
  - When `DELETE /api/providers` cascade-resets affected bots/roles to `DEFAULT_LOCAL_MODEL`, returns `reset_targets: string[]` so `ProvidersStudioPanel` displays an explicit Thai notice listing any roles/bots reset to `aiva/qwen3.8-flash-next`.

### 6.2 `GET / POST / DELETE /api/projects`
- Guarded by `rejectIfLanRequest(req)` on `GET` and `verifyLocalMutationRequest(req)` (`allowLanSession = false`) on `POST`/`DELETE` (`403` on LAN, and excluded from `isLanAllowedPath` in `scripts/run-hud.mjs`).
- **`GET /api/projects`:** Merges `discoverAllowedWorkspaces()` with `~/.gemini/orbit-projects.json` and `rules/privacy-config.json` seeds, returning:
  ```json
  {
    "projects": [
      {
        "name": "agent-hud",
        "path": "D:\\Pro-manage\\agent-hud",
        "source": "current",
        "policy": "standard",
        "metadata_only": false,
        "seed_protected": false
      },
      {
        "name": "office-ops",
        "path": "D:\\Pro-manage\\office-ops",
        "source": "sibling",
        "policy": "hybrid_cloud_plan",
        "metadata_only": true,
        "seed_protected": true
      }
    ]
  }
  ```
- **`POST /api/projects`:** Accepts `{ path: string, policy: "standard" | "hybrid_cloud_plan" | "strict_local", metadata_only?: boolean }`.
  - Validates `path` with `isSafeWorkingDirectory(path)` (`400 invalid_project_path` on dangerous/relative/drive-root paths) and `scanForInjection(path)`.
  - Enforces `seed_protected` floor (`400 seed_project_floor_violation` if attempting `policy: "standard"` or `metadata_only: false` on a `rules/privacy-config.json` seed project).
  - Writes `~/.gemini/orbit-projects.json` atomically.
- **`DELETE /api/projects?path=<encoded>`:** Removes a custom project override from `~/.gemini/orbit-projects.json` (discovered workspaces revert to their default/seed policy; `seed_protected` projects revert to `hybrid_cloud_plan` + `metadata_only: true`).

---

## 7. Database Migration & UI Specification

1. **SQLite Migration (`db/schema.sql` & `src/lib/db.ts`):**
   - Add `local_only INTEGER NOT NULL DEFAULT 0` to `agent_role_configs` in `db/schema.sql` and add idempotent `migrateAddRoleLocalOnlyColumn(db)` (`PRAGMA table_info(agent_role_configs)`) in `getDb()`.
   - Update `upsertRoleConfig(roleKey, model, options?: { localOnly?: boolean; dbPath?: string })` to preserve existing `local_only` when omitted, update it when provided, and atomically sync `~/.gemini/orbit-role-configs.json` (when not `:memory:`).
   - Also reset `agent_role_configs['aiva']` to `DEFAULT_LOCAL_MODEL` if an operator ticks `🔒 LOCAL-ONLY` on `BUILDER` while a Cloud model is selected.
2. **6 Studio Sub-Tabs (`src/components/phase-a-panels.tsx` & `src/components/projects-studio-panel.tsx`):**
   - `🤖 จัดการบอท` (`bots`):
     - **Section 1 — `🛠️ หุ่นหลักประจำระบบ (Core System Roles — 3 ตัว)`:** Cards for `BUILDER` (`aiva`), `QA` (`aiva_qa`), `CRITIC` (`aiva_critic`) with `[🔒 LOCAL]` / `[☁️ CLOUD]` tagged model options, `🔒 LOCAL-ONLY` checkbox, memory badge (`Builder`: `🧠 CAPPED <= 2KB`; `QA`/`Critic`: `🧼 STRICT ZERO-MEMORY`), score chips, and amber `☁️ NON-LOCAL` warning banner when using a Cloud model.
     - **Section 2 — `🤖 บอทประจำแผนก (Custom Department Bots)`:** Roster cards + create/edit forms with identical `[🔒 LOCAL]` / `[☁️ CLOUD]` option labels and amber `☁️ NON-LOCAL` warning banner.
   - `📁 จัดการโปรเจกต์` (`projects`): 3-tier policy pills (`☁️ ทั่วไป` / `📐 Hybrid` / `🔒 Local 100%`), `🕵️ ซ่อนเนื้อหา Log (Metadata-Only)` checkbox (locked `ON` with `🔒 Seed Protected` badge for `office-ops`), `+ เพิ่มโฟลเดอร์โปรเจกต์` safe path input, and yellow guidance note on `📐 Hybrid` explaining that typed Direct API prompts go to Cloud while local files remain untouched.
   - `🔌 AI Models & API` (`providers`), `🏛️ ออกแบบแผนกใหม่` (`architect`), `🧠 ความจำบอท` (`memory` — `CORE ROLE MODEL SWITCHER` removed), `⏰ ตั้งเวลาอัตโนมัติ` (`routines`).
3. **`@bot Quick Dispatch` & `Workspace Picker` (`src/components/split-terminal.tsx`):**
   - Computes target worker's active model, `localOnly`, and `isDirectApi` for **both** Custom Bots AND Core Roles (`builder` -> `aiva`, `qa` -> `aiva_qa`, `critic` -> `aiva_critic`).
   - Disables incompatible workspaces in the picker (`strict_local` disabled for any Cloud model; `hybrid_cloud_plan` disabled for Cloud `opencode` Full-Agent models, enabled with amber `📐 ปรึกษาข้อความ Direct API — ห้ามวางข้อมูลลับจริง` banner for Cloud `direct_api` models) and translates `400` policy errors into clear Thai messages.

---

## 8. Verification & Test Plan

1. **Vitest Integration & Security Suite (`tests/phase-i-unified-bots-project-policies.test.ts`):**
   - Core Role `local_only` persistence in SQLite + `~/.gemini/orbit-role-configs.json` mirror + `400 local_only_requires_local_model` on `POST /api/models` for `aiva`/`aiva_qa`/`aiva_critic`.
   - `GET/POST/DELETE /api/projects` Desktop-only `403` on LAN, `isSafeWorkingDirectory` containment, `seed_protected` immutable floor on `office-ops`, and longest-path / segment-boundary matching (`office-ops-archive` does not match `office-ops`).
   - 3-Tier `executeDispatch()` matrix across both `@builder` (Core Role) and `@marketing-strategist` (Custom Bot):
     - `standard` allows Cloud `opencode` & `direct_api`.
     - `hybrid_cloud_plan` blocks Cloud `opencode` (`400 hybrid_project_blocks_cloud_full_agent`), allows Cloud `direct_api` (using RAM-only ephemeral buffer when `metadata_only: true`), and blocks if `private_path_keywords` appear in prompt.
     - `strict_local` blocks both Cloud `opencode` and Cloud `direct_api` (`400 strict_local_project_requires_local_model`), while keeping snapshots/logs readable when `metadata_only: false`.
   - `POST /api/snapshots` server-side `project_name` fallback redaction when `project_dir` is empty.
2. **Python Collector Tests (`npm run test:py`):**
   - `collector/privacy.py` reads `AGENT_HUD_PROJECTS_FILE` with mtime cache invalidation: `strict_local` with `metadata_only: false` preserves task/telemetry text, while `metadata_only: true` enforces whitelist-only redaction.
3. **PowerShell AST & Offline CLI Tests (`invoke-aiva.ps1`):**
   - Pure-ASCII check + PowerShell `Parser::ParseFile` (`0` parse errors) + offline enforcement of `orbit-role-configs.json` (`$roleLocalOnly`) and `orbit-projects.json` (`strict_local` / `hybrid_cloud_plan` -> `[PROJECT-POLICY GUARD] exit 2` and `[CLOUD-LEAK AIRLOCK] exit 5`).
4. **Full Gate & Live Visual QA:** `npm run check`, `npm run build`, and live Chrome E2E verification (`T1 === T0` clean rollback).
