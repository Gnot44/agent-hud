---
name: AI Knowledge Dashboard
description: Home index for the AI knowledge vault — start here.
---

# AI Knowledge Dashboard

> Single source of truth for AI agent rules, skills, and bot rosters.

## Start here

| Area | Path | Purpose |
|------|------|---------|
| Global rules | `01-Global-Rules/GLOBAL-RULES.md` | Shared behavior + security rules for every agent |
| Custom skills | `02-Custom-Skills/` | Project-specific skills (create as needed) |
| Shared skills | `03-Shared-Skills/` | Skills synced into `~/.agents/skills` and client roots |
| Mobile inbox | `05-Mobile-Inbox/` | Inbox-triage / mobile workflow notes |
| Bot roster | `06-Bots-Roster/` | Bot definitions (`<slug>/bot.md`) |
| Saved notes | [[07-Saved-Notes/00-สารบัญ-Saved-Notes\|Saved Notes]] | Raw bookmarked replies for mobile reading (`Display-Only`) |
| Second brain | [[08-Knowledge-Wiki/00-สารบัญสมองที่สอง-AI\|Second Brain Wiki]] | Verified project facts recalled by bots (`local_only` / `cloud_safe`) |
| Helpers | `bin/` | `invoke-aiva.ps1`, `sync-agent-kit.ps1` |

## Conventions

- One topic per file; link with double-bracket WikiLinks.
- Rules are **global** (apply everywhere); skills are **task-scoped**.
- Never store secrets, tokens, or confidential payloads in this vault.
- Commit + push after every rule/skill change so all machines stay in sync.
