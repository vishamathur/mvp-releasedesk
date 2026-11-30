# FDE hosted-webhook cutover (not deployed)

This is a written plan only. It does not change production Pages, DNS, `FDE_CONVERSATION_URL`, the live relay Worker's destination, or wrangler secrets.

## Current verified path (still true until someone cuts over)

1. The live site at `https://intake.vishalmathur.org` posts Talk to FDE to `/api/fde-conversation.php`.
2. The Pages worker relays to `FDE_CONVERSATION_URL` + `/v1/conversation`, which is currently `https://releasedesk-fde.vishalmathur.workers.dev/v1/conversation`.
3. That Worker + the named tunnel `releasedesk-fde` still delivers to the box listener on `127.0.0.1:8788`. That is not V2: the receiver is a process on this computer.
4. The hosted, always-up FDE receiver already exists: FDE's `on-customer-conversation` routine webhook at `https://api2.cursor.sh/automations/webhook/a840d092-13d8-5357-88a7-f24dc664ce90`. It is not the live site's target today.
5. `/api/intake.php` stays as the rollback path. The site must not be pointed at Lead.

## Why Pages should keep posting to the same relay URL

The Pages worker appends `/v1/conversation` to `FDE_CONVERSATION_URL` and sends `Authorization: Bearer` using `INTAKE_WEBHOOK_KEY` if set, else `LEAD_WEBHOOK_KEY`. It treats a 200 body with `ok: true` (this branch also accepts `success: true`) as delivered.

The hosted routine URL is the webhook itself, not a base that has `/v1/conversation`. Its bearer is a different secret than the Pages Intake/Lead webhook key. Putting that routine secret on the Pages project would be a new Pages secret — do not do that.

So the cutover target is the existing `releasedesk-fde` Worker: keep `FDE_CONVERSATION_URL` on Pages unchanged, and change only what that relay Worker forwards to.

## What Vishal would set, and where (no values here)

On the `releasedesk-fde` Worker (not on Pages, not in this repo):

- A wrangler secret whose value is the existing FDE `on-customer-conversation` routine webhook key (the same secret the box already refers to as `ROUTINE_WEBHOOK_SECRET_A840D09213D8`). Suggested secret name on that Worker only: `FDE_ROUTINE_WEBHOOK_SECRET`.
- The destination URL of that routine, as a non-secret var, e.g. `FDE_ROUTINE_WEBHOOK_URL=https://api2.cursor.sh/automations/webhook/a840d092-13d8-5357-88a7-f24dc664ce90`.

Do not put the key in chat, in the repo, in `wrangler.toml`, or in a new Pages secret. Do not print it. Do not copy it into `CUSTOMER_STORE_JSON`.

## Relay behaviour after cutover (see `apps/fde-relay-hosted/`, not deployed)

- `POST /v1/conversation` still requires the existing Pages bearer (`INTAKE_WEBHOOK_KEY` or `LEAD_WEBHOOK_KEY`).
- On success it forwards the conversation JSON as-is to `FDE_ROUTINE_WEBHOOK_URL` with `Authorization: Bearer <FDE_ROUTINE_WEBHOOK_SECRET>`.
- It translates a hosted 200 `{ success: true, runUuid }` into `{ ok: true, requestId }` so the Pages worker does not have to change `FDE_CONVERSATION_URL` or its response check.
- It must not log conversation text or secrets.
- `GET /health` stays unauthenticated and does not write.
- Leave the box listener and tunnel running until the hosted path is checked, so rollback is "point the relay back at the tunnel" rather than leaving the site with nowhere to post.

## Skin deploy is a separate decision

The current-customer dropdown and gate in this branch are ready but must not be deployed while the real FileCustomerStore is empty: that would blank Talk to FDE (empty dropdown, create disabled). Deploy the skin only after a real non-demo current-customer list exists, and only when providing the same document to the Pages worker as `CUSTOMER_STORE_JSON` (a non-secret JSON document, not a webhook key). Unset or invalid JSON is an empty list.

Rollback for the front door remains: set `FRONT_DOOR_MODE=intake-webhook` and keep `/api/intake.php`.
