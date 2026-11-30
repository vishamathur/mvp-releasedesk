# FDE chat and catalogue proposals

Linear path (each hop once):

1. Vishal types `APPROVE cust_…` in FDE's chat.
2. FDE runs `npm run customers:activate -- --id <customerId>` once (store active, publish dropdown). Then FDE PUTs a short welcome to `PUT /v1/customer-advisory` over HTTPS (existing relay bearer). This APPROVE turn is not a customer-text turn.
3. The customer opens https://intake.vishalmathur.org, picks themselves in the dropdown, and sees that advisory as FDE's first turn.
4. The customer chats in the same thread. `POST /api/fde-conversation.php` issues an unguessable token on the first message and waits up to 8 seconds for FDE's reply, then the page polls `GET /api/fde-conversation.php?requestId=&token=&since=` (every 2s). Expected latency: 3–8s when the reply lands in the wait window; otherwise the typing indicator stays until the next poll (typically 10–20s, bounded by FDE's run).
5. FDE gathers requirements in as few turns as possible, at most three clarifying turns, then freezes once and does a single pass-through to Lead. Lead auto-opens the request. No retries, no re-validation rounds, no duplicate consults.

## How FDE posts a reply under F1

A turn that reads customer text has no Shell, deploy, wrangler, or a KV binding. The hosted webhook returns `{success, runUuid}` before the turn finishes, so the reply cannot ride on that response. FDE sends `PUT https://releasedesk-fde.vishalmathur.workers.dev/v1/conversation-reply` with `Authorization: Bearer` (the existing relay key, never printed) using the bot's HTTP/fetch tool. Same pattern for `POST /v1/catalogue-proposals`. The browser never sees that bearer; the page talks only to `/api/fde-conversation.php` and `/api/fde-customers.php`.

## Catalogue

When match confidence is below 0.75, FDE drafts a proposed entry (anonymized signature, workflow, scope, risks, and a rough figure from the existing finance-estimate model — an estimate, never an approval). Only `approved` entries are used for matching. Vishal types `APPROVE catalog:<id>` or `REJECT catalog:<id>` in FDE's chat (typed gate). FDE then runs `npm run catalog:decide -- --id <id> --action approve|reject` once. Matching uses Workers AI `@cf/baai/bge-small-en-v1.5` and cosine over the existing `CUSTOMERS_KV`. There is no Vectorize index on the account; this PR does not create one.

Conversation KV entries expire after 7 days. Logs record ids and counts only, never message text or tokens.
