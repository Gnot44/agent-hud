# Phase I — Unified Bot & Core Role Management + 3-Tier Project Policy Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or TDD task-by-task execution) to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unify Core System Roles (`Builder`, `QA`, `Critic`) and Custom Bots inside `🤖 จัดการบอท` with `🔒 LOCAL-ONLY` toggles and `☁️ NON-LOCAL` warnings, and add `📁 จัดการโปรเจกต์` (`~/.gemini/orbit-projects.json`) enforcing a 3-tier workspace model policy (`standard` / `hybrid_cloud_plan` / `strict_local`) decoupled from `🕵️ Metadata-Only` log redaction across Next.js, Python collectors, and `invoke-aiva.ps1`.

**Architecture:** User-scoped JSON registries (`~/.gemini/orbit-projects.json` and `~/.gemini/orbit-role-configs.json`, outside git) mirror SQLite `agent_role_configs` (`local_only` column) and merge with `rules/privacy-config.json` immutable seeds (`office-ops` floor + `private_path_keywords`). Next.js (`src/lib/projects-registry.ts`, `src/lib/privacy.ts`, `src/lib/dispatch-runner.ts`), Python (`collector/privacy.py` with mtime cache invalidation), and PowerShell (`starter-vault/bin/invoke-aiva.ps1` + Vault `bin/invoke-aiva.ps1`) evaluate the same orthogonal gates (`[LOCAL-ONLY GUARD]`, `[PROJECT-POLICY GUARD]`, `[CLOUD-LEAK AIRLOCK]`, and `Metadata-Only` redaction).

**Tech Stack:** Next.js 15 App Router, React 19, TypeScript 5.7, Node 24 `node:sqlite` (WAL), Python 3 (`unittest`), Windows PowerShell 5.1 (pure ASCII), Vitest 3.

**Spec:** `docs/superpowers/specs/2026-12-17-phase-i-unified-bots-and-project-policies-design.md`

## Global Constraints

- Zero external npm packages added.
- Zero user project names/paths persisted inside git-tracked `rules/privacy-config.json` (store in `~/.gemini/orbit-projects.json`, overrideable via `AGENT_HUD_PROJECTS_FILE`).
- Mirror Core Role `model` + `local_only` to `~/.gemini/orbit-role-configs.json` (overrideable via `AGENT_HUD_ROLE_CONFIGS_FILE`) so `invoke-aiva.ps1` enforces `$roleLocalOnly` offline.
- Seed confidential projects from `rules/privacy-config.json` (`office-ops`) enforce an immutable floor: `metadata_only` locked `true`, `policy` restricted to `"hybrid_cloud_plan"` or `"strict_local"` (`400 seed_project_floor_violation` on `"standard"` or `metadata_only: false`).
- PowerShell `.ps1` files (`starter-vault/bin/invoke-aiva.ps1` and Vault `bin/invoke-aiva.ps1`) MUST remain **100% pure ASCII** (`0` bytes `> 0x7F`) and pass `[System.Management.Automation.Language.Parser]::ParseFile(...)` with `0` errors.
- `GET/POST/DELETE /api/projects` MUST be Desktop-only (`403` over `--lan`).

## Review Focus

1. **Similar project folder names (`D:\Pro-manage\office-ops-archive` or `my-office-ops-2`):** Must NOT falsely match `office-ops` (`policy: "standard", metadataOnly: false`), while `D:\Pro-manage\office-ops\inbox\runs` MUST match `office-ops`.
2. **Stale/empty `project_dir` in `POST /api/snapshots`:** When `project_dir` is `""` and `is_private` is omitted/false, `project_name` (`"secret-app"` registered with `metadata_only: true`) MUST still trigger server-side `Metadata-Only` snapshot redaction.
3. **Core Role (`@builder`) switched to Cloud model targeting `office-ops` (`hybrid_cloud_plan`) or `strict_local` repo:** Must be blocked (`400 hybrid_project_blocks_cloud_full_agent` for `opencode` Cloud model; `400 strict_local_project_requires_local_model` for `strict_local`), closing the previous `if (botId && ...)` gap.
4. **Internal repo with `policy: "strict_local", metadata_only: false`:** Must block Cloud models (`400` / `exit 2`) AND redact `/mobile` LAN routine prompts, while **preserving** full localhost task titles, logs, and `1-Click Undo` file diffs in SQLite and Python collector.
5. **Offline `invoke-aiva.ps1` execution (HUD down):** Must still block `-Role Builder` when `orbit-role-configs.json` has `local_only: true` + Cloud `-Model`, or when `orbit-projects.json` marks the working directory `strict_local` / `hybrid_cloud_plan` with a Cloud model (`exit 2`).

---

### Task 1: Project Policy Registry, Privacy Decoupling & SQLite Core-Role `local_only` Migration

**Files:**
- Create: `src/lib/projects-registry.ts`
- Modify: `src/lib/privacy.ts`
- Modify: `db/schema.sql`
- Modify: `src/lib/db.ts`
- Modify: `src/lib/providers-registry.ts`
- Test: `tests/phase-i-unified-bots-project-policies.test.ts`

**Interfaces:**
- Produces in `src/lib/projects-registry.ts`:
  - `export type ProjectModelPolicy = "standard" | "hybrid_cloud_plan" | "strict_local";`
  - `export interface ProjectPolicyEntry { name: string; path: string; policy: ProjectModelPolicy; metadata_only: boolean; updated_at: string; }`
  - `export interface ResolvedProjectPolicy { policy: ProjectModelPolicy; metadataOnly: boolean; projectName: string | null; matchedKeyword: boolean; seedProtected: boolean; }`
  - `export function resolveProjectsFilePath(): string`
  - `export function resolveRoleConfigsFilePath(): string`
  - `export function readProjectsRegistry(): { version: number; projects: ProjectPolicyEntry[] }`
  - `export function upsertProjectPolicy(input: { path: string; policy: ProjectModelPolicy; metadata_only?: boolean }): ProjectPolicyEntry`
  - `export function deleteProjectPolicy(projectPath: string): boolean`
  - `export function listManagedProjects(): Array<{ name: string; path: string; source: "current" | "sibling" | "bot" | "custom"; policy: ProjectModelPolicy; metadata_only: boolean; seed_protected: boolean }>`
  - `export function resolveProjectPolicy(directory?: string | null, text?: string | null): ResolvedProjectPolicy`
  - `export function writeRoleConfigsMirror(roles: Record<string, { model: string; local_only: boolean }>): void`
- Produces in `src/lib/db.ts`:
  - `export function getRoleConfigsMap(dbPath?: string): Record<string, { model: string; localOnly: boolean }>`
  - `export function upsertRoleConfig(roleKey: string, model: string, dbPathOrOpts?: string | { dbPath?: string; localOnly?: boolean }): void`

- [ ] **Step 1: Write failing unit tests in `tests/phase-i-unified-bots-project-policies.test.ts` for registry matching, seed floor, `isPrivateTarget` decoupling, and `agent_role_configs.local_only` + JSON mirror**
- [ ] **Step 2: Run `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` and verify RED failure**
- [ ] **Step 3: Implement `src/lib/projects-registry.ts`, update `src/lib/privacy.ts`, `db/schema.sql`, `src/lib/db.ts`, and `src/lib/providers-registry.ts` (`reset_targets` on provider delete)**
- [ ] **Step 4: Run `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` and verify GREEN**

---

### Task 2: API Endpoints (`/api/projects`, `/api/models`, `/api/snapshots`, `/api/routines`) & 3-Tier `executeDispatch` Enforcement

**Files:**
- Create: `src/app/api/projects/route.ts`
- Modify: `src/app/api/models/route.ts`
- Modify: `src/app/api/providers/route.ts`
- Modify: `src/app/api/snapshots/route.ts`
- Modify: `src/lib/routines.ts`
- Modify: `src/lib/dispatch-runner.ts`
- Test: `tests/phase-i-unified-bots-project-policies.test.ts`

**Interfaces:**
- Consumes: `listManagedProjects`, `upsertProjectPolicy`, `deleteProjectPolicy`, `resolveProjectPolicy`, `getRoleConfigsMap`, `upsertRoleConfig` from Task 1.
- Produces:
  - `GET/POST/DELETE /api/projects` (Desktop-only `403` on LAN; `400 seed_project_floor_violation`; `400 invalid_project_path`).
  - `GET /api/models` returning `role_local_only: Record<string, boolean>`; `POST /api/models` accepting `{ role_key, model?, local_only? }` and enforcing `400 local_only_requires_local_model` on Core Roles (`aiva`, `aiva_qa`, `aiva_critic`) as well as `bot:*`.
  - `executeDispatch()` enforcing Gate 1 (`local_only_requires_local_model` for Core Roles & Bots) and Gate 2 (`hybrid_project_blocks_cloud_full_agent` vs `direct_api` Cloud consultation allowed, and `strict_local_project_requires_local_model`), plus `classifyDispatchFailure()` `[PROJECT-POLICY GUARD]` Thai diagnostic.
  - `POST /api/snapshots` passing `projectDir || projectName` into `isPrivateTarget`.
  - `listRoutines(..., { redactPrivateForLan: true })` redacting LAN routine prompts/paths when `metadataOnly === true` OR `policy === "strict_local"`.

- [ ] **Step 1: Add failing API & dispatch matrix tests to `tests/phase-i-unified-bots-project-policies.test.ts` (including Review Focus #1–#4)**
- [ ] **Step 2: Run `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` and verify RED failure**
- [ ] **Step 3: Implement `/api/projects/route.ts` and update `/api/models/route.ts`, `/api/providers/route.ts`, `/api/snapshots/route.ts`, `src/lib/routines.ts`, and `src/lib/dispatch-runner.ts`**
- [ ] **Step 4: Run `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` and verify GREEN**

---

### Task 3: Cross-Runtime Python Collector (`collector/privacy.py`) & PowerShell Wrapper (`invoke-aiva.ps1`) Parity

**Files:**
- Modify: `collector/privacy.py`
- Modify: `collector/tests/test_privacy.py`
- Modify: `starter-vault/bin/invoke-aiva.ps1`
- Modify: `D:\Pro-manage\ai-knowledge-vault\bin\invoke-aiva.ps1`
- Test: `tests/phase-i-unified-bots-project-policies.test.ts`

**Interfaces:**
- Python `collector/privacy.py`: reads `AGENT_HUD_PROJECTS_FILE` (default `~/.gemini/orbit-projects.json`) with `(path, mtime_ns)` cache invalidation, keeping `office-ops` seed floor `metadata_only = True`, treating custom projects with `metadata_only: true` as private, and leaving `strict_local` projects with `metadata_only: false` unredacted on localhost.
- PowerShell `invoke-aiva.ps1` (pure ASCII): reads `AGENT_HUD_ROLE_CONFIGS_FILE` (`~/.gemini/orbit-role-configs.json`) for `$roleLocalOnly` / offline preferred role model and `AGENT_HUD_PROJECTS_FILE` (`~/.gemini/orbit-projects.json`) for `$projPolicy` / `$projMetadataOnly`, enforcing:
  - `[CLOUD-LEAK AIRLOCK]` (`exit 5`) when `$botLocalOnly -or $roleLocalOnly -or $projMetadataOnly -or ($projPolicy -eq 'strict_local')`.
  - `[LOCAL-ONLY GUARD]` (`exit 2`) when `($botLocalOnly -or $roleLocalOnly)` and model is not Trusted Local (checked both before AND after `$gate.preferred_model`!).
  - `[PROJECT-POLICY GUARD]` (`exit 2`) when `$projPolicy -in @('hybrid_cloud_plan', 'strict_local')` and effective model is not Trusted Local.

- [ ] **Step 1: Add failing Python tests in `collector/tests/test_privacy.py` and offline PowerShell CLI + AST/ASCII tests in `tests/phase-i-unified-bots-project-policies.test.ts` (Review Focus #5)**
- [ ] **Step 2: Run `npm run test:py` and `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` to verify RED failure**
- [ ] **Step 3: Implement `collector/privacy.py` and pure-ASCII updates in `starter-vault/bin/invoke-aiva.ps1` (and sync to Vault + `$HOME\.gemini\bin\invoke-aiva.ps1`)**
- [ ] **Step 4: Run `npm run test:py` and `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` to verify GREEN**

---

### Task 4: Unified `🤖 จัดการบอท` UI + `📁 จัดการโปรเจกต์` Studio Panel + Workspace Picker Policy Badges

**Files:**
- Create: `src/components/projects-studio-panel.tsx`
- Modify: `src/components/phase-a-panels.tsx`
- Modify: `src/components/providers-studio-panel.tsx`
- Modify: `src/components/split-terminal.tsx`

**Interfaces:**
- `STUDIO_TABS` in `src/components/phase-a-panels.tsx`:
  1. `bots` (`🤖 จัดการบอท` — Top: 3 Core System Role cards `BUILDER`, `QA`, `CRITIC` with `[🔒 LOCAL]`/`[☁️ CLOUD]` option prefixes, `🔒 LOCAL-ONLY` checkbox, `🧠 CAPPED <= 2KB` / `🧼 STRICT ZERO-MEMORY` badges, scores, and amber `☁️ NON-LOCAL` warning banner; Bottom: Custom Department Bots with identical `[🔒 LOCAL]`/`[☁️ CLOUD]` option labels and amber `☁️ NON-LOCAL` warning banner)
  2. `projects` (`📁 จัดการโปรเจกต์` — `ProjectsStudioPanel` with 3-tier segmented policy selector `☁️ ทั่วไป` / `📐 Hybrid` / `🔒 Local 100%`, independent `🕵️ ซ่อนเนื้อหา Log & ปิด Undo` checkbox with `🔒 Seed Protected` lock on `office-ops`, and `+ เพิ่มโฟลเดอร์โปรเจกต์`)
  3. `providers` (`🔌 AI Models & API` — shows explicit reset toast if `reset_targets` returned on delete)
  4. `architect` (`🏛️ ออกแบบแผนกใหม่`)
  5. `memory` (`🧠 ความจำบอท` — `CORE ROLE MODEL SWITCHER` removed!)
  6. `routines` (`⏰ ตั้งเวลาอัตโนมัติ`)
- `SplitTerminal` (`@bot Quick Dispatch` & `Workspace Picker`): resolves active model, `localOnly`, and `isDirectApi` for both `@<bot>` and `@builder`/`@qa`/`@critic`; disables incompatible workspaces per 3-tier policy; displays amber `📐 Hybrid Cloud Direct API` prompt warning when consulting Cloud on a hybrid workspace; resets `BUILDER` back to `aiva/qwen3.8-flash-next` safely during live QA verification.

- [ ] **Step 1: Create `src/components/projects-studio-panel.tsx` and update `src/components/phase-a-panels.tsx`, `src/components/providers-studio-panel.tsx`, and `src/components/split-terminal.tsx`**
- [ ] **Step 2: Run `npm run typecheck` and `npm test` to verify zero TypeScript or test regressions**

---

### Task 5: Full Verification Gate, Live Chrome E2E (`T1 === T0`) & Documentation Sync

**Files:**
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `D:\Pro-manage\ai-knowledge-vault\02-Custom-Skills\4-Agent-HUD\agent-hud-3d-workshop\SKILL.md`
- Modify: `D:\Pro-manage\ai-knowledge-vault\00-Home\00-สารบัญคลังความรู้-AI.md`
- Modify: `D:\Pro-manage\ai-knowledge-vault\04-Projects-Registry\agent-hud.md`

- [ ] **Step 1: Run `npm run check` (`tsc --noEmit` + `npm run test:py` + `vitest run`) and `npm run build`**
- [ ] **Step 2: Restart production server (`npm run hud`), capture `T0` state (and reset user's earlier test `BUILDER -> opencode/deepseek-v4.1-flash-free` back to `aiva/qwen3.8-flash-next`), verify Unified `🤖 จัดการบอท` + `📁 จัดการโปรเจกต์` + `Workspace Picker` in live Chrome via `browser` subagent, and assert `T1 === T0` clean rollback**
- [ ] **Step 3: Update `AGENTS.md`, `README.md`, and Vault skill/index docs (without `git push` unless user confirms)**
