# FDE

Canonical persona: `grok-bots/personas/fde.persona.md`
Onboarding: `grok-bots/personas/fde.onboarding.md`
Docs: `docs/bots/fde.md`

Forward-deployed engineer at the intake stage. Lead consults it once per request; it returns a versioned, hashed requirements baseline (functional + technical, acceptance criteria, proposed architecture for PID-NC or proposed change with code citations for PID-ER). Owns no stage and no gate. Talks to Lead only.

## Connectors
- GitHub — read the verified customer repository (PID-ER), at one pinned commit

## Channels
Chat only. Teammate messages from and to Lead (`lead-chat` thread). Never the public.

## Skills
- customer-requirements-doc
- gather-requirements
- read-code-scoped
- validate-handoff

## Routines
None. The FDE only answers Lead's consults.

## Skill loading
Hybrid: shared block `grok-bots/shared/context-block.md`, manifest `grok-bots/bots/fde/skills.manifest.md`, inline `customer-conversation, customer-signup, customer-onboarding, verify-repo`. Bodies in `skills/` are hash-pinned; regenerate with `npm run skills:manifest`.
