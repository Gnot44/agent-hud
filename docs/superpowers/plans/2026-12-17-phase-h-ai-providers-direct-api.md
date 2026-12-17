# Phase H: Hybrid AI Providers, Built-in Direct API Runner & User-Controlled Trusted LOCAL-ONLY Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use test-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Keep all `.ps1` files 100% pure ASCII and introduce ZERO secrets, personal usernames, corporate names, internal LAN IPs, or hardcoded `<workspace-root>` paths.

**Goal:** Build the `🔌 AI Models & API` management studio, Write-Only secrets store, dual-mode execution (`🛠️ Full Agent via OpenCode` + `💬 Built-in Direct API — Text / Summary Only`), and 5-point user-controlled `🔒 Trusted LOCAL-ONLY` enforcement with external-URL warning banners.

**Architecture:** Non-secret provider metadata lives in `~/.gemini/orbit-providers.json` (shared between Next.js and `invoke-aiva.ps1`), Write-Only API keys live in `~/.gemini/orbit-secrets/` (never in Git or SQLite), `opencode`-mode providers merge non-destructively into `~/.config/opencode/opencode.json` via `{file:...}` key references, and `direct_api`-mode providers execute single-turn HTTPS completions via `src/lib/direct-api-runner.ts` with `AbortController` Force-Kill, SSRF/redirect guards, and ephemeral in-memory Desktop-Only output for confidential `isPrivate` tasks.

**Tech Stack:** Next.js 15 App Router, React 19, TypeScript, Node 24 (`fetch`, `node:sqlite`, `node:fs`), PowerShell 5.1 (pure ASCII), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-phase-h-ai-providers-direct-api-design.md`

## Global Constraints

1. **Zero Secrets & Public Repo Hygiene:** Never store secrets in repo files or `data/agent_hud.db`, never echo secrets on `GET` (`has_api_key: boolean` only), and block all `/api/providers` and `/api/dispatch/ephemeral` calls over `--lan` (`403`).
2. **User-Controlled `🔒 Trusted LOCAL-ONLY`:** Never hard-block external/internet Base URLs from `trusted_local: true`; emit `is_external_url: true` + amber warning UI + explicit confirmation flag `confirm_external_local: true` when saving an external URL as `trusted_local: true`.
3. **Explicit `💬 Direct API` Capability Boundary:** Never add an Agent Tool-Loop to `direct_api`; label all `direct_api` models, assigned bot cards, and the `@bot Quick Dispatch` bar with `💬 ตอบข้อความ/สรุปงานเท่านั้น (Direct API — ไม่แก้ไฟล์/ไม่รันคำสั่ง)`.
4. **Pure ASCII PowerShell:** `starter-vault/bin/invoke-aiva.ps1` must pass AST parse with `0` errors and `0` non-ASCII bytes.

## Review Focus

1. **`disabled_providers` & V1/V2 OpenCode Config:** `GET /api/models` must read both `provider` (V1) and `providers` (V2) while excluding `disabled_providers`, so disabled entries like `vllm` do not falsely show `🟢` connected.
2. **External URL + `trusted_local: true` Guard:** Saving `trusted_local: true` on `https://ai-gw.example.com/v1` without `confirm_external_local: true` returns `400 confirm_external_local_required`; with `confirm_external_local: true` it succeeds and unlocks `local_only` bots across all 5 layers.
3. **Provider Delete & Untick Cascade:** Deleting a custom provider resets any bot assigned to `<provider>/*` in both `agent_role_configs` and `<slug>/bot.md` back to `aiva/qwen3.8-flash-next`; unticking `trusted_local` causes subsequent dispatches of `local_only` bots on `<provider>/*` to fail closed (`400 local_only_requires_local_model`).
4. **Confidential `direct_api` Zero-SQLite Persistence:** When a `local_only: true` bot runs via `direct_api`, `agent_tasks` and `agent_telemetry` store zero prompt/reply text; the reply is retrievable only on Desktop via `GET /api/dispatch/ephemeral?task_id=<id>` (`403` on LAN).
5. **SSRF, Gemini Header & Force-Kill:** `validateProviderBaseUrl` rejects `file://`, `169.254.169.254`, `fe80::`, and credentials-in-URL; Gemini requests send `x-goog-api-key` header (never `?key=`); `POST /api/tasks/[id]/action` `kill` aborts in-flight `direct_api` fetches without being overwritten on close.

---

### Task 1: Provider Registry, Write-Only Secret Store, OpenCode Sync & Catalog Helpers

**Files:**
- Modify: `src/lib/models-catalog.ts`
- Create: `src/lib/providers-registry.ts`
- Modify: `src/app/api/models/route.ts`
- Test: `tests/phase-h-providers-direct-api.test.ts`

**Deliverables:**
- [ ] Extend client-safe `src/lib/models-catalog.ts` with `isLocalModelId(model, trustedLocalProviders?)`, `PROVIDER_TEMPLATES` (`openrouter`, `google`, `ollama`, `vllm`, `openai`, `custom`), `isExternalBaseUrl(url)`, and `ModelExecutionMode` (`"opencode" | "direct_api"`).
- [ ] Build `src/lib/providers-registry.ts` handling `~/.gemini/orbit-providers.json` (`AGENT_HUD_PROVIDERS_FILE`), atomic Write-Only `~/.gemini/orbit-secrets/` (`AGENT_HUD_SECRETS_DIR`), `validateProviderBaseUrl()` (SSRF + scheme check), `syncProviderToOpenCode()` / `removeProviderFromOpenCode()` (`AGENT_HUD_OPENCODE_CONFIG`), `detectOpenCodeCliInstalled()` (`AGENT_HUD_OPENCODE_CLI`), and cascade bot model reset on provider delete.
- [ ] Update `src/app/api/models/route.ts` to read V1 `provider` + V2 `providers`, filter `disabled_providers`, merge `orbit-providers.json` models (`execution_mode`, `trusted_local`, `is_external_url`), enforce dynamic `trusted_local` in `POST /api/models`, and expose `trusted_local_providers`, `direct_api_providers`, and `opencode_installed`.

### Task 2: Built-in Direct API Runner (`Text / Summary Only`), Ephemeral Privacy Buffer & Force-Kill Wiring

**Files:**
- Create: `src/lib/direct-api-runner.ts`
- Create: `src/app/api/dispatch/ephemeral/route.ts`
- Modify: `src/lib/dispatch-runner.ts`
- Modify: `src/app/api/tasks/[id]/action/route.ts`
- Modify: `starter-vault/bin/invoke-aiva.ps1`
- Test: `tests/phase-h-providers-direct-api.test.ts`

**Deliverables:**
- [ ] Implement `src/lib/direct-api-runner.ts` (`runDirectApiTurn`, `abortDirectApiTask`, `getEphemeralDirectReply`, max 4 concurrent requests, `90s` timeout, `redirect: "error"`, `openai_compatible` + `google_gemini` via `x-goog-api-key` header, independent `[LOCAL-ONLY GUARD]`, `zero_memory` + `2 KB` memory cap, metadata-only SQLite rows + 10-min/20-item RAM-only buffer for `isPrivate`, and full `agent_telemetry` summary for non-private tasks).
- [ ] Wire `executeDispatch` in `src/lib/dispatch-runner.ts` to route `direct_api` models (or automatic fallback when `opencode-cli.exe` is missing and a provider key is configured) to `direct-api-runner.ts`, returning `execution_mode: "direct_api"` and capability notice in the `202` payload.
- [ ] Wire `abortDirectApiTask(id)` into `POST /api/tasks/[id]/action` (`kill` / `reject`) and create Desktop-only `GET /api/dispatch/ephemeral`.
- [ ] Update `starter-vault/bin/invoke-aiva.ps1` (pure ASCII) to read `trusted_local` providers from `~/.gemini/orbit-providers.json` (or `$env:AGENT_HUD_PROVIDERS_FILE`) before `[LOCAL-ONLY GUARD]`.

### Task 3: `/api/providers` Endpoint & `🔌 AI Models & API` UI Studio + Capability Badges

**Files:**
- Create: `src/app/api/providers/route.ts`
- Create: `src/components/providers-studio-panel.tsx`
- Modify: `src/components/phase-a-panels.tsx`
- Modify: `src/components/split-terminal.tsx`
- Test: `tests/phase-h-providers-direct-api.test.ts`

**Deliverables:**
- [ ] Create Desktop-only `GET / POST / DELETE /api/providers` supporting provider CRUD, `confirm_external_local` validation, and `action: "test"` connection probe (`redirect: "error"`, status + latency only, zero body echo).
- [ ] Build `src/components/providers-studio-panel.tsx` (`🔌 AI Models & API` 5th tab in `🏢 Team & Bots`) with preset templates, Base URL, Write-Only API Key input, dynamic Model IDs list, `🛠️ Full Agent (OpenCode)` vs `💬 Direct API (ตอบข้อความ/สรุปงานเท่านั้น)` radio selector, `🔒 Trusted LOCAL-ONLY` checkbox + amber `⚠️ External/Internet URL` confirmation banner, and `🔌 Test Connection` button.
- [ ] Update `src/components/phase-a-panels.tsx` and `src/components/split-terminal.tsx` to honor dynamic `trusted_local_providers`, show `💬 Direct API (ตอบข้อความ/สรุปงาน — ไม่แก้ไฟล์)` badges on models/bots/Quick Dispatch, show red `⚠️ โมเดลไม่อยู่ในกลุ่ม LOCAL-ONLY` if unticked, and render Desktop-only ephemeral private Direct API replies cleanly in `💬 สรุปงาน & ส่งต่อ`.

### Task 4: Full Verification, Live Chrome E2E (`T1 === T0`) & Documentation Sync

**Files:**
- Modify: `README.md`
- Modify: `AGENTS.md`
- Modify (Vault): `bin/invoke-aiva.ps1`, `02-Custom-Skills/4-Agent-HUD/agent-hud-3d-workshop/SKILL.md`, `04-Projects-Registry/agent-hud.md`

**Deliverables:**
- [ ] Run `npm run check` (`tsc --noEmit` + Python tests + Vitest), PowerShell AST + pure-ASCII check, Public Repo zero-leak scan, and `npm run build`.
- [ ] Run Live Chrome E2E across `🔌 AI Models & API`, `🔒 Trusted LOCAL-ONLY` external URL warning, `💬 Direct API` badge & dispatch flow, security probes, and `T1 === T0` SHA-256 verification.
- [ ] Update `README.md`, `AGENTS.md`, and Master Vault docs (`sync-agent-kit.ps1 -ForceVault`).
