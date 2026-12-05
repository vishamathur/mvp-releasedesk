# SpaceXAI Grok Bots — Lead + specialists

Roster (≥3 specialists): **Lead**, **Change Analyst**, **Standards**, **Security**, **Builder**.

**FDE** (forward-deployed engineer) is an app-only teammate like the Log: Lead consults it once per request at intake for the requirements baseline (`fde-requirements.v1`, seven areas, hashed revisions). It owns no stage or gate, talks to Lead only and takes no API key. Change Analyst keeps estimation, finance-approval and the proposal. See `docs/bots/fde.md`. It exists in the Grok Bot app as `6aadebc2-e5fa-4a9d-a36b-b4292129921e` (registry status `created_in_grok_bot_app`).

Each bot definition aligns to Grok Bot fields: **persona · skills · routines · connectors** (plus teammates/channels).

## Where the bots live

The five bots were created in the **Grok Bot app** on 2026-11-18 as teammates. They are **not** xAI Agents API resources. `POST /v1/bots` is not a public route (404), and `POST /v1/agents` is a different API that this team could not use to create them.

`grok-bots/registry.json` records each teammate:

| Field | Meaning |
| --- | --- |
| `host` | `"grok-bot-app"` |
| `grokBotAppAgentId` | Grok Bot app agent id |
| `grokBotAppName` | Name shown in the Grok Bot app |
| `status` | `"created_in_grok_bot_app"` |
| `liveBotId` | Always `null` here. Reserved for an id returned by the xAI Agents API. Never copy an app agent id into this field. |
| `lastError` | `null`. Earlier xAI 403/401/fetch failures are not the current provision state. |

| Bot | App name | Grok Bot app agent id |
| --- | --- | --- |
| Lead | Release Desk Lead | `46e50097-0409-4972-9be0-6ade37563135` |
| Change Analyst | Change Analyst | `d68fd46b-cffd-4f58-883e-1a75657ccb99` |
| Standards | Standards | `a82edff2-7d5d-47f2-b8bf-fb4f503177f1` |
| Security | Security | `c325bdd3-28df-419e-9824-4ede1338afc9` |
| Builder | Builder | `c932bf04-d05e-4809-a5cc-64afa9fb0894` |
| FDE | FDE | `6aadebc2-e5fa-4a9d-a36b-b4292129921e` |

Desk (`/agents`, the Grok Bots panel, and `GET /api/bots`) reads this registry and shows the bots as **created**. Nothing in Desk calls `api.x.ai` with these ids. App bots do not take API keys.

## API keys (application code, not the Grok Bot app)

Each bot's application calls use **only** that bot's exclusive env var. Shared `XAI_API_KEY` / `GROK_API_KEY` are never fallbacks. There is no mock mode. A missing key is a configuration error for that bot.

| Bot | Definition | Exclusive key | Reads it from |
| --- | --- | --- | --- |
| Lead | `definitions/lead.json` | `RELEASEDESK_GROK_API_KEY_LEAD` | Desk `grok-release-intel.ts` (`resolveAgentGrokApiKey("lead")`) |
| Change Analyst | `definitions/change-analyst.json` | `RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST` | `packages/releasedesk-specialists` change-analyst runner |
| Standards | `definitions/standards.json` | `RELEASEDESK_GROK_API_KEY_STANDARDS` | standards runner |
| Security | `definitions/security.json` | `RELEASEDESK_GROK_API_KEY_SECURITY` | security runner |
| Builder | `definitions/builder.json` | `RELEASEDESK_GROK_API_KEY_BUILDER` | builder runner and specialist `grok-api-intel.ts` |

Cursor Cloud Agents under Builder use their own keys (no shared `CURSOR_API_KEY`):

| Agent | Env |
| --- | --- |
| Coding | `RELEASEDESK_CURSOR_API_KEY_CODING` |
| Testing | `RELEASEDESK_CURSOR_API_KEY_TESTING` |
| Review | `RELEASEDESK_CURSOR_API_KEY_REVIEW` |

A live Cursor dispatch uses the exclusive key for Coding, Testing, or Review. There is no mock client.

### Where to set the keys

Never commit real secrets.

- **Local Desk** (`npm run desk`, Next.js on `:3002`): `apps/releasedesk/.env.local`. Next does not load a repo-root `.env`. Start from the repo-root template: `cp .env.example apps/releasedesk/.env.local`, or run `bash apps/releasedesk/scripts/setup-nhi-keys.sh`.
- **Cursor Cloud Agent secrets**: set the same `RELEASEDESK_*` names on the cloud agent environment.

Names and empty values are listed in `.env.example`.

## Definitions (source of truth for persona / skills / routines)

Local JSON definitions in `grok-bots/definitions/` and markdown packs in `grok-bots/bots/` describe how Desk opens each bot. The Grok Bot app ids above are the live teammates; the JSON files are not a second set of API agents.

## Hybrid skill loading

Every bot keeps a small manifest in context and loads full skill bodies only when a trigger matches.

- `grok-bots/bots/<bot>/skills.manifest.{json,md}`: per skill, a one-line purpose, generous WHEN triggers, `tier` (`inline` or `on-demand`), `sha256` and `path` of the stored body. `grok-bots/shared/skills.manifest.*` covers the shared skills.
- Bodies stay in `grok-bots/bots/<bot>/skills/*.md` and `grok-bots/shared/skills/*.md`; they are the hash-pinned stored definitions.
- `grok-bots/shared/context-block.md`: one block (handoff check, and the gate core for the gate-owning bots) loaded once per conversation. Definitions reference it with `contextBlock` and `contextSections`; it is never copied. Its pins record the body hashes it was condensed from.
- Authored fields (purpose, triggers, tier, stage mapping) live in `grok-bots/skills.authoring.json`. `npm run skills:manifest` regenerates hashes, paths and the rendered files; `npm run skills:manifest -- --check` is the CI check (stale manifest, hash mismatch, a skill without a manifest line, a stale context-block pin). After re-reading the block against a changed body, run `npm run skills:manifest -- --repin`.
- A handoff may carry optional `skillSha` (sha256 of the stage skill the sender expects). The receiver compares it with its manifest (`skillShaMismatch`); a mismatch is `skill_sha_mismatch`. Absent means accepted.
- Inline tier: FDE keeps customer-conversation, customer-signup, customer-onboarding and verify-repo inline; the shared handoff check (and gate core for Change Analyst, Security and Builder) is inline through the context block. `cloudflare-pages-deploy-via-connector` is an operator skill: no Release Desk bot owns deploy, so it is inline only on the operator bot.

## Desk

`npm run desk` → Grok Bots panel opens persona / skills / routines / connectors from these definitions and shows each bot as created in the Grok Bot app. Iteration gate (`red_team` \| `security`) from PR #14 is preserved.
