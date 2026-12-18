# Per-Model `🔒 อนุญาตทำงาน Local ได้` Implementation Plan

> **For agentic workers:** Execute task-by-task with TDD (RED → GREEN), zero breaking changes, and pure-ASCII PowerShell parity.

**Goal:** Enable per-model Local-Trust approval/revocation (with confirmation Pop-up and provider-level shortcut), remove hardcoded `office-ops` text from provider trust UI, and surface explicit 3-state `[🔒 LOCAL]` / `[🔒 อนุญาต Local]` / `[☁️ CLOUD]` labels + status hint in `+ NEW BOT` / `✏️ EDIT BOT`.

**Architecture:** Extend `orbit-providers.json` with additive `model_trust_overrides?: Record<string, boolean>`, evaluate exact `modelLower` ahead of `provider` in `isLocalModelId()` and `invoke-aiva.ps1`, expose `action: "set_model_trust"` on `POST /api/providers`, and upgrade `ProvidersStudioPanel` + `BotsStudioCore`.

**Spec:** `docs/superpowers/specs/2026-12-18-per-model-local-trust-design.md`

## Review Focus
1. **Single-model allow under Cloud provider:** Approving `google/gemini-2.5-flash-lite` MUST allow ONLY that model in `strict_local` / `local_only` bots while keeping `google/gemini-3.8-flash` blocked (`400` / `exit 2`).
2. **Single-model deny under Trusted provider:** Disabling `opencode/carbon` after trusting `opencode` MUST block `opencode/carbon` while keeping `opencode/deepseek-v4.1-flash-free` allowed.
3. **Whole-provider shortcut clears stale model overrides:** Clicking `ปิดสิทธิ์ Local ทั้งค่าย` after approving 1 model must revoke that model too (no leftover ghost allow).
4. **Confirmation gate on `set_model_trust`:** `POST /api/providers` `{ action: "set_model_trust", model: "google/gemini-2.5-flash-lite", trusted_local: true }` without `confirm_external_local: true` MUST return `400 confirm_external_local_required`.
5. **Offline PowerShell CLI parity:** `invoke-aiva.ps1` `Test-IsTrustedLocalModel` MUST honor `model_trust_overrides` (both allow and deny) offline with `0` non-ASCII bytes and `0` AST parse errors.

---

### Task 1: Model-Level Precedence in `models-catalog.ts`, `providers-registry.ts`, `/api/providers`, `/api/models` & `invoke-aiva.ps1`

**Files:**
- Modify: `src/lib/models-catalog.ts`
- Modify: `src/lib/providers-registry.ts`
- Modify: `src/app/api/providers/route.ts`
- Modify: `src/app/api/models/route.ts`
- Modify: `starter-vault/bin/invoke-aiva.ps1` (sync to Vault + `$HOME\.gemini\bin\invoke-aiva.ps1`)
- Test: `tests/phase-i-unified-bots-project-policies.test.ts`

- [ ] **Step 1:** Add failing TDD tests covering Review Focus #1–#5 to `tests/phase-i-unified-bots-project-policies.test.ts` and watch RED fail.
- [ ] **Step 2:** Implement model-first precedence in `isLocalModelId`, `readModelTrustOverrides` / `setModelTrustOverride` / `getProviderTrustSummary`, `POST /api/providers` (`action: "set_model_trust"`), `GET /api/models` (`model_trust_overrides`), and pure-ASCII `invoke-aiva.ps1`.
- [ ] **Step 3:** Run `npx vitest run tests/phase-i-unified-bots-project-policies.test.ts` and verify GREEN.

### Task 2: Generic UI Wording, Clickable Per-Model Chips + Pop-up Modal & `+ NEW BOT` 3-State Labels

**Files:**
- Modify: `src/components/providers-studio-panel.tsx`
- Modify: `src/components/phase-a-panels.tsx`

- [ ] **Step 1:** Update `providers-studio-panel.tsx` to make every model chip clickable (both OpenCode Desktop and Orbit Studio providers), remove `office-ops` hardcoding in favor of generic `อนุญาตทำงาน Local ได้`, and reuse the confirmation Pop-up Modal for both single-model and whole-provider approvals.
- [ ] **Step 2:** Update `phase-a-panels.tsx` `formatModelOptionLabel` (`[🔒 LOCAL]` vs `[🔒 อนุญาต Local]` vs `[☁️ CLOUD]`) and add the 1-line Local-capability status banner under the `+ NEW BOT` / `✏️ EDIT BOT` model selector.

### Task 3: Full Verification Gate & Live Chrome E2E (`T1 === T0`)

- [ ] **Step 1:** Run `npm run typecheck`, `npm run test:py`, `npm test`, and `npm run build`.
- [ ] **Step 2:** Start `npm run hud`, test per-model chip click + Pop-up + `+ NEW BOT` dropdown badge + clean rollback (`T1 === T0`) in live Chrome via `browser` subagent.
