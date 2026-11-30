# Intake removal sequence

Status: the live site no longer posts to the Intake bot. `/api/intake.php` returns 410. FDE is the public front door. The sequence below is the historical plan.

Revised V2 has no Intake. The live site still posts to Intake's webhook. The customer-conversation-with-FDE front door is not built yet. This note is the sequence only. It does not stand up that front door, does not reroute the site, does not edit the Intake worker or the public site, does not change F1, live Lead, live skills, or V2 flags, and does not delete any of the paths listed below.

## Sequence

1. **Stand up the FDE conversation endpoint.** A separate change does this. Do not treat this document as permission to build or open that endpoint.
2. **Only then reroute the site** from Intake's webhook to that FDE conversation endpoint. Do this so the site is never left without a posting target: the new front door must already exist and accept posts before, or in the same change as, Intake's webhook is disabled. Never point the site at Lead's webhook. Never point the site at Lead.
3. **Then remove Intake** from the handoff protocol and schema, `validate-handoff`, the SDLC overview, the usage report, and skills, along with Intake as a handoff sender. The process stage named `intake` is Lead's stage, not the Intake bot; renaming or dropping that stage is a later process-model change and is not implied by disabling the webhook.

Do not start step 2 until step 1 is done. Do not start step 3 until the site posts to the FDE front door and Intake's webhook is no longer the live destination.

## Files on `origin/main` that still name Intake as a sender or stage

Grep of `origin/main` at `d785c4b` (merge of PR 82). These paths are listed for the later removal change. They are not deleted in this note.

### Protocol `from` enum (Intake as a sender)

- `grok-bots/protocols/handoff.v1.json` — `message.from` is `lead | change-analyst | standards | security | builder | intake | fde`. The `kind` enum on this file is `stage-handoff | consult | stage-return | build-result` only.
- `grok-bots/protocols/handoff.v1.md` — same `from` set in prose. It already says `intake-request` is not a kind, and that public intake reaches Lead as a signed notice and fetch-back envelope, not as a handoff.

### Schema `intake-request` (still a kind in code)

- `packages/releasedesk-core/src/handoff/schema.ts` — `from` / `to` are `z.enum(HANDOFF_ACTOR_IDS)`; `kind` still includes `intake-request`; rules include `intake_only_to_lead`, "Intake sends intake-request only," and `catalogueOptionId` / `referenceId` on `intake-request`. This is ahead of, and inconsistent with, the protocol text above.

### `HANDOFF_ACTOR_IDS`

- `packages/releasedesk-core/src/handoff/process-defs.ts` — `HANDOFF_ACTOR_IDS = [...TEAMMATE_IDS, "intake"]`. Comment: Intake owns no stage and talks only to Lead.
- Re-exported from `packages/releasedesk-core/src/handoff/processes.ts` and `packages/releasedesk-core/src/handoff/index.ts`.

### Process stage named `intake` (Lead's stage, not the Intake bot)

- `packages/releasedesk-core/src/handoff/process-defs.ts` — `SHARED_STAGE_IDS` starts with `"intake"`.
- `grok-bots/processes/pid-er.v1.json` and `grok-bots/processes/pid-nc.v1.json` — first stage `id` `intake`, `name` `Intake`, `owner` `lead`, consulting `fde`.
- `docs/sdlc/PID-ER.v1.md`, `docs/sdlc/PID-NC.v1.md` — Intake stage owned by Lead.
- `docs/sdlc/overview.md` — mermaid node `Intake stage · Lead`, and a teammate table row for Intake.

### Overview

- `docs/sdlc/overview.md` — lists Intake as a teammate; diagrams still show Visitor → Intake → `intake-request` → Intake stage (Lead). The prose on this commit also says the public site posts a signed notice to Lead's `public-intake` routine. Live behavior is that the site still posts to Intake's webhook. Do not "fix" that by pointing the site at Lead.

### Usage report

- `packages/releasedesk-core/src/delivery/usage.ts` — `CONSUMPTION_SOURCES` includes `"intake"` (default surface `grok-api`).
- `docs/delivery-report.md` — consumption line for Intake among the report sources.

### Skills (`validate-handoff`: Intake is a valid `from` / `to`)

All seven of these files are identical:

- `grok-bots/skills/validate-handoff.skill.md`
- `grok-bots/bots/lead/skills/validate-handoff.md`
- `grok-bots/bots/change-analyst/skills/validate-handoff.md`
- `grok-bots/bots/standards/skills/validate-handoff.md`
- `grok-bots/bots/security/skills/validate-handoff.md`
- `grok-bots/bots/builder/skills/validate-handoff.md`
- `grok-bots/bots/fde/skills/validate-handoff.md`

They allow `from` and `to` to be `intake`, give Intake's sender id, reject `from=intake` unless `to=lead` (`intake_only_to_lead`), and (aligned with the protocol markdown, not with `schema.ts`) reject `kind: intake-request` as `invalid_schema`.

## Out of scope here

Do not apply this note to live bots. Do not disable the live Intake webhook in this change. Do not invent a visitor-FDE chat or open a public FDE channel in this change. After step 1 exists, a later change performs step 2 and then step 3, including other Intake bot pack, registry, persona, site, and diagram paths that are not listed above.
