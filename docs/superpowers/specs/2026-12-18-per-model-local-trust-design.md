# Per-Model `🔒 อนุญาตทำงาน Local ได้` (Model-Level Trust Override) — Short Design Spec

- **Date:** 2026-12-18
- **Status:** Approved
- **Scope:** Additive, zero-breaking-change extension to `Orbit Studio (agent-hud)` enabling per-model Local-Only trust approval/revocation alongside the existing provider-level shortcut, with generic project-agnostic UI wording (`อนุญาตทำงาน Local ได้`, zero `office-ops` hardcoding) and clear 3-state badges in the `+ NEW BOT` / `✏️ EDIT BOT` model dropdown.

## 1. Intent & Why
Multi-model providers (`google` with 18 models, `opencode` with 11 mixed free/paid models, `openrouter`, or `Company Gateway`) mix approved/low-risk models with experimental or paid models. Allowing operators to toggle Local trust **per individual model** (while keeping the whole-provider button as a shortcut) enforces least-privilege access without modifying existing SQLite tables or function signatures.

## 2. Approaches Considered
1. **Option 1 (Selected) — Per-Model Clickable Chips + Provider-Level Shortcut (`Model Override > Provider Default`):**
   - Stores `model_trust_overrides?: Record<string, boolean>` in `~/.gemini/orbit-providers.json` alongside `trust_overrides`.
   - `isLocalModelId(model, trustedLocalEntries, untrustedEntries)` checks exact `modelLower` (`provider/model`) **before** `provider` — zero signature break across all 7 callers.
   - Provider-level button clears stale per-model overrides under that provider so the shortcut is unambiguous.
2. **Option 2 (Rejected) — Per-Model Only (remove provider-level shortcut):**
   - Slower for single-model private company gateways or local Ollama/vLLM servers.

## 3. Precedence & Cross-Runtime Parity
1. Exact model in `untrustedOverrides` (`model_trust_overrides[model] === false`) → **`false`** (Cloud-only).
2. Exact model in `trustedLocalProviders` (`model_trust_overrides[model] === true`) → **`true`** (Approved Local).
3. Provider in `untrustedOverrides` (`trust_overrides[provider] === false` or `provider.trusted_local === false`) → **`false`**.
4. Provider in `BUILTIN_LOCAL_PROVIDERS` (`aiva`, `local`, `vllm`, `ollama`) or `trustedLocalProviders` → **`true`**.
5. Default → **`false`**.

Identical 5-step precedence is enforced in `src/lib/models-catalog.ts`, `src/lib/providers-registry.ts`, `/api/providers`, `/api/models`, `/api/bots`, `dispatch-runner.ts`, `direct-api-runner.ts`, `split-terminal.tsx`, `phase-a-panels.tsx`, and pure-ASCII `starter-vault/bin/invoke-aiva.ps1`.

## 4. UI Copy & Visual States (Generic — No Hardcoded Project Names)
- **`🔌 AI Models & API` (`providers-studio-panel.tsx`):**
  - Generic labels: `🔒 อนุญาตทำงาน Local ได้` (badge), `อนุญาตทั้งค่ายทำงาน Local` / `ปิดสิทธิ์ Local ทั้งค่าย` (provider shortcut).
  - Every model chip (on both OpenCode Desktop and Orbit Studio custom providers) is clickable: `🔒 provider/model` (allowed) vs `☁️ provider/model` (Cloud-only). Enabling any non-builtin model or provider opens a confirmation Pop-up Modal with a required risk-acknowledgement checkbox.
- **`🤖 จัดการบอท` (`+ NEW BOT` / `✏️ EDIT BOT` / cards in `phase-a-panels.tsx`):**
  - 3 distinct dropdown labels (local-capable sorted first):
    - Built-in local (`aiva/*`, `vllm/*`, `ollama/*`, `local/*`): `🟢 [🔒 LOCAL] <id>`
    - Approved external/cloud model: `🟢 [🔒 อนุญาต Local] <id>`
    - Standard Cloud model: `🟢 [☁️ CLOUD] <id>`
  - 1-line helper banner directly under the `+ NEW BOT` / `✏️ EDIT BOT` model `<select>` indicating whether the currently selected model is allowed for Local-Only bots/projects.
