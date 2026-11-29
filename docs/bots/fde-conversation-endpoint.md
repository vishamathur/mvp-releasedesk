# FDE customer-conversation endpoint (step 1 only)

This stands up a **repo-local** FDE customer-conversation endpoint. It is step 1 of the V2 front-door cutover:

1. **This change:** the endpoint exists in the repo. It is not deployed.
2. **Later:** reroute the public site from Intake's webhook to this endpoint.
3. **Later:** remove Intake.

The live site at `intake.vishalmathur.org` (`apps/intake-cloudflare`) **still posts to Intake's webhook**. This change does not edit `apps/intake-cloudflare/src/worker.mjs`, Pages secrets, or `apps/intake/public`. It does not disable the Intake webhook, does not point the site at Lead, and does not create a public FDE channel.

## What it is

The revised V2 flow has a customer conversation go to the FDE bot, which produces an approved requirements baseline, with the Collections API beside it for customer knowledge. FDE's output is the existing hashed seven-area document (`fde-requirements.v1`), produced with `npm run fde:requirements -- validate` and identified by `requirementsSha256` and `scopeSha256`.

The V2 image labels that baseline "YAML". The live canonical format in this repo is **JSON** (`fde-requirements.v1`). The endpoint accepts a conversation JSON payload and, when FDE supplies a document, writes that existing canonical JSON baseline. It does not emit YAML.

Code:

- Library: `packages/releasedesk-core/src/requirements/conversation.ts`
- CLI and localhost server: `scripts/fde-conversation.ts` (`npm run fde:conversation`)
- Existing validate path: `packages/releasedesk-core/src/requirements/document.ts` and `npm run fde:requirements -- validate`

## How a site would post here later

After a future deploy of this endpoint (not this change), the site would stop posting cards to Intake's webhook and would instead POST with the same webhook auth the site already uses for Intake: `Authorization: Bearer <key>`, checked against `INTAKE_WEBHOOK_KEY` if that is set, otherwise `LEAD_WEBHOOK_KEY` (the bearer the live site already sends). `INTAKE_WEBHOOK_AUTH` defaults to `bearer`; `header:<Name>` is also allowed. `INTAKE_HMAC_SECRET` is not used as the bearer. This change does not invent a new secret name, does not print the key, and does not switch the live site.

```http
POST /v1/conversation
Authorization: Bearer <INTAKE_WEBHOOK_KEY or LEAD_WEBHOOK_KEY>
Content-Type: application/json

{
  "requestId": "REQ-20261130-035700",
  "messages": [
    { "role": "customer", "text": "I want a bakery site so customers can order online.", "at": "2026-11-30T03:57:00+05:30" }
  ]
}
```

The response is metadata only (hashes and file paths), never visitor text and never a secret. The body is untrusted data: it is hashed, bound to the request, redacted, and written as a fenced `.data.txt` for FDE to read. A `.query.txt` is also written so a later Collections search can use `--query-file` without putting visitor text on a shell command line. This endpoint does not run that search and does not turn Collections flags on.

FDE extracts the seven-area baseline from that conversation and posts the existing JSON document (not a handoff.v1 message, and not via Lead's webhook):

Unauthenticated or wrong-key POSTs to `/v1/conversation` and `/v1/requirements` return `401 unauthorized` and write nothing. `GET /health` does not require the key and is not a write path.

```http
POST /v1/requirements
Authorization: Bearer <INTAKE_WEBHOOK_KEY or LEAD_WEBHOOK_KEY>
Content-Type: application/json

{
  "requestId": "REQ-20261130-035700",
  "conversationSha256": "<64 lowercase hex of the exact conversation body>",
  "document": { "schema": "fde-requirements.v1", "...": "..." }
}
```

That commit runs the existing `validateRequirementsDocument` path, checks the document cites the ingested conversation, and writes `/requirements/<requestId>/r<n>.json` under the configured `--out` directory, with `requirementsSha256`, `scopeSha256`, and the four handoff fields.

Until that document is posted, ingesting a conversation does not invent a baseline.

Local use, not a public bind:

```bash
npm run fde:conversation -- listen --port 8788 --out /tmp/fde-conv
```

`listen` binds `127.0.0.1` only. `GET /health` returns `liveSiteRoutedHere: false`.

CLI equivalents: `ingest --file conversation.json --out DIR` and `commit --file r1.json --request REQ-... --conversation-sha <hex> --out DIR`.

## What this endpoint does not do

- It is not a `handoff.v1` message. The visitor is not a handoff sender. A handoff-shaped payload is refused.
- FDE still talks only to Lead in `handoff.v1` (`fde_only_with_lead`).
- It does not write `pid.state`, approve a gate, or run a shell for Collections search.
- HTTP POSTs require `INTAKE_WEBHOOK_KEY` if it is set, otherwise `LEAD_WEBHOOK_KEY`. `listen` refuses to start if neither is set. The default bind is still `127.0.0.1`. There is no unauthenticated public bind.
- It does not notify Lead and does not point anything at Lead's webhook.
- It does not include signed intake-request fields. Binding is `schema + requestId + sha256` of the exact conversation bytes.
- A conversation-sourced document may have an empty `sources.intakeRefs` when `sources.customerConversation` is present. Intake-sourced documents are unchanged; their hashes are unchanged because `customerConversation` is optional and omitted on those documents.
- Live F1, live Lead, live FDE, live Change Analyst, and V2 flags are unchanged.

## Cutover order (later; not this change)

1. Endpoint exists in the repo (this change). Live site stays on Intake's webhook.
2. Deploy an FDE conversation listener as a real public destination (still leaving the site on Intake until the new destination answers).
3. Reroute the site from Intake's webhook to `POST /v1/conversation`. If that switch would leave the site with nowhere to post, do not switch.
4. Only then remove Intake from the handoff schema, docs, and live webhook.

Never point the site at Lead as a substitute front door.

## Finance chain (reviewable text only)

Vishal asked that financial work be represented as: FDE sends to Lead, Lead sends to Change Analyst, Change Analyst responds to Lead, Lead responds to FDE. Change Analyst is invoked by Lead for finance (function calling for estimation, per the V2 image), and the result flows Lead to FDE.

That chain is **not implemented here as live bot behavior**. Live Lead and live Change Analyst are unchanged. It should be represented in reviewable handoff-rule changes, not in this endpoint.

This chain is an extra hop versus the V2 image. The image has Change Analyst do finance inside the harness; FDE does not need the estimate in order to hash the seven-area baseline. FDE still never estimates, quotes, or calls finance-estimate.
