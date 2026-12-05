# Change Analyst

Canonical persona: `grok-bots/personas/change-analyst.persona.md`
Onboarding: `grok-bots/personas/change-analyst.onboarding.md`

Owns estimation, and on a new customer owns discovery, scope, and the proposal. Raises the finance and proposal gates.

## Connectors
- GitHub — read the repository

## Channels
Chat only. The request thread is Lead's chat (`lead-chat`). Gate cards are asked in this bot's own chat when it owns the gate.

## Skills
- discovery-and-scope
- draft-proposal
- estimate-change
- raise-human-gate
- validate-handoff

## Routines
- pending-consults

## Skill loading
Hybrid: shared block `grok-bots/shared/context-block.md`, manifest `grok-bots/bots/change-analyst/skills.manifest.md`. Bodies in `skills/` are hash-pinned; regenerate with `npm run skills:manifest`.
