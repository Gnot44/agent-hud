# AI Knowledge Vault (Orbit Studio Starter Template)

A portable, version-controlled home for your AI assistant rules, skills, and bot
rosters. Point any AI client (Antigravity, OpenCode, Claude Code, Codex) and
**Orbit Studio (`agent-hud`)** at this vault so they all share **one source of truth**.

## Structure

```
ai-knowledge-vault/
├── 00-Home/            # Dashboard / mobile-friendly index pages (start here)
├── 01-Global-Rules/    # GLOBAL-RULES.md — shared behavior & security rules (< 24 KB)
├── 02-Custom-Skills/   # Your own domain/project-specific skills (create as needed)
├── 03-Shared-Skills/   # Reusable engineering skills synced across client roots
├── 05-Mobile-Inbox/    # Quick mobile / inbox notes (human-only, 0 AI context tokens)
├── 06-Bots-Roster/     # On-demand bot definitions: <bot-slug>/bot.md (+ optional skills/)
└── bin/                # Pure-ASCII invoke-aiva.ps1 + sync-agent-kit.ps1 helpers
```

## Quick start

1. Initialize automatically from **Orbit Studio** (`npm run vault:init`), or copy/clone
   this vault to any folder (e.g. `~/.gemini/ai-knowledge-vault`).
2. Run the sync helper to register `.vault-path`, install `.githooks`, and mirror
   rules/skills into your AI clients:
   `powershell -NoProfile -ExecutionPolicy Bypass -File .\bin\sync-agent-kit.ps1 -ForceVault`
3. Manage bots visually in **Orbit Studio (`🏢 Team & Bots`)** — 2-way synced with
   `06-Bots-Roster/<slug>/bot.md` — and connect OpenCode or Direct API models in
   **`🔌 AI Models & API`**.
4. To delegate from scripts/CLI using file-based AMSI-safe prompts:
   `& "$HOME\.gemini\bin\invoke-aiva.ps1" -Bot <slug> -TaskPromptFile "<workspace>\.aiva-prompt.md" -DeletePromptFile`

## Git hooks

This vault ships a pre-commit secret & validation gate in `.githooks/`. Enable it once:

```bash
git config core.hooksPath .githooks
```

## Hygiene rules

- Never commit secrets, API keys, tokens, private keys, or confidential payloads
  (Orbit Studio stores API keys separately in `~/.gemini/orbit-secrets/`).
- Keep rules generic and portable — no company-internal hostnames or raw IPs.
- The `bin/.vault-path` pointer file is machine-local and git-ignored.
