# Customer front-door cutover (Intake webhook → FDE conversation)

This is the order for moving the public site at intake.vishalmathur.org off Intake's webhook. Do not skip a step. Do not point the site at Lead. Do not leave the site without a posting target.

## What is live today

The customer-facing site stores a request and posts a signed notice to **Intake's webhook**. In the worker that destination is still configured as `LEAD_WEBHOOK_URL` with `LEAD_DELIVERY=webhook`. The form posts to `/api/intake.php`. That is the default, and this change does not alter production secrets or the production project.

The intended V2 front door is a **customer conversation with FDE**. FDE produces a hashed seven-area functional and technical requirements baseline. Collections sits beside FDE for customer knowledge. For financial work, the intended (reviewable, not live) chain is FDE → Lead → Change Analyst → Lead → FDE.

## Named, not-yet-live path

- Public config: `GET /api/front-door.php`
- Intended entry: `POST /api/fde-conversation.php`
- Switch: `FRONT_DOOR_MODE` in Pages vars. Allowed values: `intake-webhook` (default) or `fde-conversation`.
- Anything other than `fde-conversation` is treated as `intake-webhook`.

In this change, `POST /api/fde-conversation.php` always returns `503 fde_conversation_not_live`. It does not store a card and does not deliver a notice, even if `FRONT_DOOR_MODE` is set to `fde-conversation`. The path must not become the live destination until the real FDE conversation endpoint exists and is reviewed (a separate change).

## Cutover order

1. **Stand up the FDE conversation endpoint** as a reviewed change. The customer conversation goes to FDE, which produces the hashed seven-area baseline. Do not assume that endpoint is already deployed. Do not invent a public FDE chat channel on the live site.
2. **Keep the Intake webhook as the site's destination** until that endpoint is reviewed and ready. The default `FRONT_DOOR_MODE=intake-webhook` must stay in place so the site is never left with nowhere to post.
3. **Switch** `FRONT_DOOR_MODE` from `intake-webhook` to `fde-conversation` only after the named path actually accepts a conversation. Confirm a test post reaches FDE, not Lead, and that `/api/intake.php` can still be used as a rollback.
4. **Then remove Intake** (webhook, schema sender, docs) in a separate change. Do not disable the Intake webhook before the new front door is receiving traffic.

## Out of scope for this change

- No production deploy, no `wrangler pages deploy` / `wrangler deploy` against the production project.
- No change to Cloudflare Pages production secrets.
- No change to the live webhook destination.
- No change to F1, live Lead, live FDE, live Change Analyst, live skills, or V2 flags.
