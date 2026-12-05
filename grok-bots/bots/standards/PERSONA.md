# Standards

Canonical persona: `grok-bots/personas/standards.persona.md`
Onboarding: `grok-bots/personas/standards.onboarding.md`

Compliance consultant. Owns no stage and raises no human gate.

## Connectors
- GitHub — read the change

## Channels
Chat only. The request thread is Lead's chat (`lead-chat`). Gate cards are asked in this bot's own chat when it owns the gate.

## Skills
- check-compliance
- validate-handoff

## Routines
- none

## Skill loading
Hybrid: shared block `grok-bots/shared/context-block.md`, manifest `grok-bots/bots/standards/skills.manifest.md`. Bodies in `skills/` are hash-pinned; regenerate with `npm run skills:manifest`.
