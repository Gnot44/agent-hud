# Phase H Design Spec — Hybrid AI Providers, Built-in Direct API Runner & User-Controlled Trusted LOCAL-ONLY

## 1. Intent & Why

Teammates and open-source users pulling **Orbit Studio (`agent-hud`)** need a frictionless, zero-JSON-editing way to connect AI models — whether they run the full **OpenCode** coding/MCP engine or want a lightweight **zero-OpenCode** setup for chat, research, summarization, and marketing/office copy bots — while giving enterprise operators explicit control over which custom or internet-gateway providers are trusted for **`🔒 LOCAL-ONLY`** confidential bots.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **`🔌 AI Models & API` Tab (`🏢 Team & Bots` Tab #5):** Add, edit, test, and delete AI providers (OpenRouter, Google Gemini, Ollama, vLLM, OpenAI, or any custom OpenAI-compatible corporate gateway URL), manage model IDs, and save Write-Only API keys directly in Orbit Studio.
2. **Dual Execution Modes per Provider:**
   - **`🛠️ Full Agent (OpenCode)` (`execution_mode: "opencode"`):** Non-destructively merges provider & model definitions into `~/.config/opencode/opencode.json` (referencing Write-Only key files via `{file:...}` so no raw keys sit inside `opencode.json`, and removing the provider from `disabled_providers` when enabled). Bots get full file-editing, shell, and MCP capabilities via `opencode-cli.exe`.
   - **`💬 Direct API — Text / Summary Only` (`execution_mode: "direct_api"`):** Executes single-turn HTTPS completions directly inside Orbit Studio's Node 24 server (`OpenAI-compatible /chat/completions` + `Google Gemini Native generateContent` with `x-goog-api-key` header), injecting the bot's Persona, assigned skill summary, and `<= 2 KB` capped memory (honoring `zero_memory`). Requires **zero OpenCode installation**.
3. **Explicit Capability Labeling (No Hidden Surprise):** Every `direct_api` model option, every Bot Card assigned to a `direct_api` model (or running on a host without `opencode-cli.exe`), and the `@bot Quick Dispatch` bar when targeting such a bot MUST display:  
   **`💬 ตอบข้อความ/สรุปงานเท่านั้น (Direct API — ไม่แก้ไฟล์/ไม่รันคำสั่ง)`**.
4. **User-Controlled `🔒 Trusted LOCAL-ONLY` with Non-Blocking External URL Warning:**
   - Operators freely toggle `trusted_local: true | false` on any provider.
   - Per explicit user decision, external/internet Base URLs are **NOT** blocked from `trusted_local: true` (corporate private models may sit behind an internet HTTPS gateway). Instead:
     - When `trusted_local === true` and `isExternalBaseUrl(base_url)` is true (outside `localhost`, `127.0.0.1`, `::1`, RFC1918 `10.*` / `192.168.*` / `172.16-31.*`, `.local`, `.internal`, `.lan`), display an explicit amber warning banner (`⚠️ URL นี้อยู่นอกเครือข่าย Localhost/LAN (ส่งผ่าน Internet) — กรุณาติ๊กเฉพาะกรณีเป็นเกตเวย์หรือเซิร์ฟเวอร์ที่บริษัทอนุญาตเท่านั้น`) + require explicit confirmation checkbox/confirm before saving, and emit a metadata-only telemetry audit note (`private task -> external trusted provider <id>`) on confidential dispatches.

### Non-Goals & Anti-Goals
- **NO custom Agent Tool-Loop** inside `direct_api` (never read/write repo files, spawn shell tools, or call MCP from `direct_api`).
- **NO secrets in Git, workspace files, or SQLite (`data/agent_hud.db`)**, and **NO secret echo** on any `GET` endpoint (`has_api_key: boolean` only).
- **NO LAN exposure** of provider management, API-key writes, connection tests, or private ephemeral responses (`403` Desktop-Only).

## 3. Approaches Considered

1. **Approach 1 (Selected — Unified Provider Registry `~/.gemini/orbit-providers.json` + Write-Only Secrets Store `~/.gemini/orbit-secrets/` + Dual OpenCode Sync / Node 24 Direct Runner):**
   - *Pros:* Single source of truth readable by both Next.js (`src/lib/providers-registry.ts`) and PowerShell (`invoke-aiva.ps1` pure ASCII); cleanly separates non-secret metadata from Write-Only key files; supports both OpenCode V1/V2 users and zero-OpenCode friends out of the box.
   - *Trade-offs:* Requires cascade cleanup when a provider is deleted so `bot.md` and `agent_role_configs` never keep dead provider IDs.
2. **Approach 2 (Store provider metadata & encrypted keys inside SQLite `agent_hud.db`):**
   - *Rejected:* Violates Zero-Secret-in-SQLite boundary and forces `invoke-aiva.ps1` (PowerShell 5.1) to query SQLite binaries directly.
3. **Approach 3 (Auto-fallback only, single implicit mode):**
   - *Rejected:* Prevents operators who *do* have OpenCode installed from intentionally pinning lightweight chat/copywriting bots to fast, zero-file-mutation `💬 Direct API` mode.

## 4. Technical Architecture & Security Invariants

### 4.1 Storage Layout (Outside Repo, Env-Overrideable for Isolated Vitest)
- `~/.gemini/orbit-providers.json` (`AGENT_HUD_PROVIDERS_FILE`): JSON `{ version: 1, providers: OrbitProviderEntry[] }` (zero secrets).
- `~/.gemini/orbit-secrets.json` (`AGENT_HUD_SECRETS_FILE`) + `~/.gemini/orbit-secrets/<id>.key` (`AGENT_HUD_SECRETS_DIR`): Write-Only API keys written via atomic temp-file + rename under an in-process mutex.
- `~/.config/opencode/opencode.json` (`AGENT_HUD_OPENCODE_CONFIG`): Non-destructive merge for `execution_mode === "opencode"` providers (`provider.<id>` with `npm: "@ai-sdk/openai-compatible"`, `options: { baseURL, ...(hasKey ? { apiKey: "{file:...}" } : {}) }`, `models`), preserving all existing user entries (`aiva`, `vllm`, `mcp`, V2 `providers`) verbatim and filtering `disabled_providers` accurately in `GET /api/models`.

### 4.2 5-Point `[LOCAL-ONLY GUARD]` Consistency
`isTrustedLocalModel(modelId, trustedProviderIds)` accepts built-in `aiva/*`, `local/*`, `vllm/*`, `ollama/*` (unless explicitly untrusted) plus `<id>/*` for enabled providers with `trusted_local: true`, enforced across:
1. `src/lib/models-catalog.ts` (client & server helper)
2. `src/app/api/models/route.ts` (`GET` catalog metadata + `POST` validation)
3. `src/lib/dispatch-runner.ts` (`executeDispatch` routing + X-2 private-workspace check)
4. `src/lib/direct-api-runner.ts` (independent fail-closed runner check + `zero_memory` + `2 KB` memory cap)
5. `starter-vault/bin/invoke-aiva.ps1` & Vault `bin/invoke-aiva.ps1` (pure-ASCII JSON reader of `orbit-providers.json` before `[LOCAL-ONLY GUARD]`)

### 4.3 Direct API Runner, Privacy, SSRF & Force-Kill
- **Protocols:**
  - `openai_compatible`: `POST <base_url>/chat/completions` with `Authorization: Bearer <key>` (optional key for local Ollama/vLLM).
  - `google_gemini`: `POST <base_url>/models/<model>:generateContent` with `x-goog-api-key: <key>` header (**never** `?key=` URL query param).
- **SSRF & Redirect Hardening (`validateProviderBaseUrl` + `Test Connection`):**
  - Permits `http:` and `https:` only; blocks credentials in URL (`user:pass@`), cloud metadata / link-local ranges (`169.254.0.0/16`, `fe80::/10`, `0.0.0.0`, `metadata.google.internal`), uses `redirect: "error"`, `15s` timeout on connection test (`90s` on completion), and returns `{ ok, status, latency_ms }` only on connection test (never echoing raw body).
- **Confidential (`isPrivate`) Zero-SQLite Persistence:**
  - Non-private `direct_api` tasks write the summary reply to `agent_telemetry` so `💬 สรุปงาน & ส่งต่อ` and `↪ ส่งต่อ` work seamlessly.
  - Private (`isPrivate === true` / `local_only === true`) `direct_api` tasks persist **metadata-only** to SQLite (zero prompt/reply bytes on disk) and place the reply in a bounded in-memory Desktop-Only TTL map (`max 20 entries`, `10 min TTL`), readable only via `GET /api/dispatch/ephemeral?task_id=<id>` (`403` over `--lan`).
- **Force Kill & Concurrency:**
  - Server-side `Map<taskId, AbortController>` (`max 4` concurrent `direct_api` runs). `POST /api/tasks/[id]/action` (`kill` / `reject`) calls `abortDirectApiTask(taskId)`, and the runner's `finalize` respects `killed`/`rejected` terminal status without overwriting it.
- **Cascade Reset on Provider Delete:**
  - `DELETE /api/providers?id=<id>` resets any bot using `<id>/*` in both `agent_role_configs` and `<slug>/bot.md` back to `DEFAULT_LOCAL_MODEL` (`aiva/qwen3.8-flash-next`).
