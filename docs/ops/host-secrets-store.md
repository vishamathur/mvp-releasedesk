# Host secrets store

This document names the host secrets store that injects environment variables on the Release Desk computer. It does not include secret values.

## Location and access

The store is the file `/home/box/agent-data/box-secrets.json`. That path is outside this repository.

`/home/box/agent-data` is a symlink to `/home/box/sand-data`, so the file is the same as `/home/box/sand-data/box-secrets.json`. The file itself is a regular file.

- Mode `600`, owner and group `sand-host`.
- Only the `sand-host` user can read or write it. The `box` user cannot.
- Do not change ownership or mode: the host refuses the file if it is not owned by `sand-host` or if anyone else can write it.

The store is not in this repository, so it is neither committed nor listed by name in `.gitignore`. A path outside the repo cannot be gitignored usefully. Root `.gitignore` already ignores `.env`, `.env.local`, and `.secrets/*` except `*.example` templates. Those patterns are for local files inside a checkout, not this host store.

## How injection works

The `sand-host` process loads the store at host startup into memory and injects those names into the environment of commands on this computer. The injected names are listed in `CLOUD_AGENT_INJECTED_SECRET_NAMES`.

The host does not watch the file. Editing the file does not change the running environment until the host reloads from the file at startup. A restart of only the exec daemon reapplies the in-memory copy and can write that copy back over the file.

## Names currently injected

These are the names currently injected from the store. Do not treat other names as injected from this file.

- `GROK_API_KEY`
- `INTAKE_HMAC_SECRET`
- `LEAD_WEBHOOK_KEY`
- `RELEASEDESK_GROK_API_KEY_LEAD`
- `RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST`
- `RELEASEDESK_GROK_API_KEY_COLLECTIONS`
- `RELEASEDESK_GROK_API_KEY_NORTHWIND`
- `RELEASEDESK_XAI_MANAGEMENT_API_KEY_COLLECTIONS`
- `RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE`
- Routine webhook secret names: `ROUTINE_WEBHOOK_SECRET_07DBD7150639` and `ROUTINE_WEBHOOK_SECRET_C7685F85B442`

Per `AGENTS.md`, shared `GROK_API_KEY` / `XAI_API_KEY` are never fallbacks for exclusive application keys. `GROK_API_KEY` is present in the store as its own injected name; it is not a fallback for the exclusive `RELEASEDESK_GROK_API_KEY_*` keys.

The following exclusive specialist keys and Cursor API keys are **not** in this store today:

- `RELEASEDESK_GROK_API_KEY_SECURITY`
- `RELEASEDESK_GROK_API_KEY_STANDARDS`
- `RELEASEDESK_GROK_API_KEY_BUILDER`
- Cursor API keys

`AGENTS.md` documents those exclusive keys as being set in `apps/releasedesk/.env.local` or as Cursor Cloud Agent secrets. That is separate from this host store.

## Feature flags are not injected

Names such as `RELEASEDESK_RESPONSES_API`, `RELEASEDESK_RESPONSES_MODEL`, `GROK_MODEL`, `RELEASEDESK_DELIVERY_REPORT`, and `RELEASEDESK_XAI_USAGE_RECONCILE` are not in this store and must not be added to it. The host injects only the secret names listed above. Putting a feature flag in `box-secrets.json` would not make Lead see it, and would mix a non-secret with secrets.

Responses is on by default in library code. Set `RELEASEDESK_RESPONSES_API=0` to opt out. Do not add this flag to the host secrets store or `box-secrets.json`.

## How the Collections management key is read

Code only reads the Collections management key by the environment variable name `RELEASEDESK_XAI_MANAGEMENT_API_KEY_COLLECTIONS`. That name is documented in `docs/knowledge/collections.md` and read in `packages/releasedesk-core/src/knowledge/collections.ts`. Nothing in the repository writes secret values.

## Rotating or updating the Collections management key

1. Replace only that one entry in the host store. Preserve mode `600`, `sand-host` ownership, and every other entry.
2. The host must reload from the file (a full host start). Editing the file alone, or restarting only the exec daemon, is not enough and can write the old in-memory copy back over the file.
3. Verify with the management API validation endpoint and a collections list. Confirm a successful validation and that the expected collections are listed. Do not print or log the key.

Do not put the new value in the repository, in `.env.local`, or in `/workspace/releasedesk-secrets/`. Do not use shared `XAI_API_KEY` / `GROK_API_KEY`. The login vault cannot feed scripts. Leave `XAI_TEAM_ID` unset unless an operator sets it.

Do not dump the store file to a terminal, log, or commit.

## Intake desk signing does not use this store

`INTAKE_HMAC_SECRET` is injected from this store but is not the live intake master key (it did not match the Pages secret when a desk publish was tried on 6 Dec 2026), and no desk or Lead publish reads it. Inbound calls to the intake site (`desk-update`, `lead-update`, `finance-estimate`) are authenticated by GitHub OIDC from the `desk-sign-publish` workflow; see `docs/ops/desk-signing.md`. Do not add a signing key for that path to this store.
