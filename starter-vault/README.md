# AI Knowledge Vault (Starter Template)

A portable, version-controlled home for your AI assistant rules, skills, and bot
rosters. Point any AI client (OpenCode, Claude Code, Codex, Gemini CLI,
Antigravity) at this vault so they all share **one source of truth**.

## Structure

```
ai-knowledge-vault/
├── 00-Home/            # Dashboard / index pages (start here)
├── 01-Global-Rules/    # GLOBAL-RULES.md — shared behavior rules for all agents
├── 02-Custom-Skills/  # Your own project-specific skills (create as needed)
├── 03-Shared-Skills/   # Skills synced to ~/.agents/skills + client skill roots
├── 05-Mobile-Inbox/    # Notes for mobile / inbox-triage workflows
├── 06-Bots-Roster/     # Bot definitions: <bot-slug>/bot.md
└── bin/                # invoke-aiva.ps1 + sync-agent-kit.ps1 helpers
```

## Quick start

1. Copy (or clone) this vault to any location, e.g. `~/.gemini/ai-knowledge-vault`
   or any drive/folder you like.
2. From the `bin/` folder, run the sync helper to wire the vault into your AI
   clients:
   `pwsh -File bin\sync-agent-kit.ps1 -Push "<your commit message>"`
   (or `.\bin\sync-agent-kit.ps1` with no arguments for a local-only sync).
3. Edit `01-Global-Rules/GLOBAL-RULES.md` to define your own global rules.
4. Add bots under `06-Bots-Roster/<slug>/bot.md` and invoke them with
   `bin\invoke-aiva.ps1 -Bot <slug> -TaskPrompt "..."`.

## Git hooks

This vault ships a pre-commit secret scanner in `.githooks/`. Enable it once:

```
git config core.hooksPath .githooks
```

## Hygiene rules

- Never commit secrets, tokens, private keys, or confidential payloads.
- Keep rules generic and portable — no company-internal hostnames or IPs.
- The `bin/.vault-path` pointer file is machine-local; it is git-ignored.
