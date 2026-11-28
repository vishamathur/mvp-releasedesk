# Lead cutover to direct Intake (apply LAST, never in the same step as the merge)

N24 is resolved. Lead is triggered directly by `intake-request` from Intake (`ce1f6670-8b51-4478-8f61-42911ea3be41`). Intake may send no other handoff.v1 kind. A message from Intake to anyone but Lead is `intake_only_to_lead`. The message carries no visitor text.

The public site stays paused until a PROBE passes. The host or routine pre-verify step must exist and be tested before cutover, because an intake-request message wakes Lead directly and the model does not run the verifier. This file is the box procedure. Do not edit box files, profiles, or routines from the repository change that added it. Apply the steps below only after all of these are true: Intake's webhook routine is live; the secure store has Intake's RELEASEDESK_INTAKE_NOTICE_KEY, RELEASEDESK_INTAKE_ENVELOPE_KEY, RELEASEDESK_INTAKE_REQUEST_KEY and RELEASEDESK_INTAKE_FETCH_KEY, and Lead's RELEASEDESK_INTAKE_REQUEST_KEY; this change is merged and the new verifier is installed on the box; `scripts/intake-inline-e2e.py` returned PASS and Release Desk Log shows the PROBE line; the Pages secrets LEAD_WEBHOOK_URL and LEAD_WEBHOOK_KEY now point at Intake's webhook (the values of INTAKE_WEBHOOK_URL and INTAKE_WEBHOOK_KEY) and the site is redeployed; and one real card submitted through the site reached Intake. Any failure: leave the site on Lead's webhook and do not apply.

1. Vishal types "cutover done" in Lead's chat.
2. In Lead's chat, replace skill public-intake-relay with `skills/public-intake-relay.cutover.md` from this folder. Lead accepts intake-request only from Intake `ce1f6670-8b51-4478-8f61-42911ea3be41`, verified with `verify_intake.py --intake-request`.
3. Replace the sentence in Lead's persona that begins "PUBLIC REQUESTS (MODE transition" (it ends "public-status-update.") with:
   `Accept a public request only as intake-request from Intake ce1f6670-8b51-4478-8f61-42911ea3be41. That message triggers you. It carries no visitor text. The routine or host runs verify_intake.py --intake-request before your LLM turn. Your LLM turn receives only that verified text-free result and never reads the envelope body. If a step must run in an LLM turn, that turn holds only the signed text-free intake-request. Any LLM turn that can see visitor text has no Shell. Post visitor-facing status on the site with skill public-status-update.`
   and the PUBLIC INTERFACE paragraph's first sentence with:
   `PUBLIC INTERFACE (skill public-intake-relay): the public webhook is Intake's, not yours. Intake sends intake-request and that message triggers you. A message from Intake that is not addressed to Lead is intake_only_to_lead. Any other kind from Intake is invalid_schema.`
4. Vishal removes Lead's own "public-intake" webhook routine. Lead is woken by the intake-request, not by that webhook.
5. Repo: `grok-bots/bots/lead/PERSONA.md` and `skills/public-intake-relay.md` already match this. The box copies are updated in the same sitting as the skills and the verifier, not before.

Rollback: restore the previous Lead skill and persona, recreate Lead's webhook routine, and set the Pages secrets LEAD_WEBHOOK_URL and LEAD_WEBHOOK_KEY back to Lead's webhook (the values of LEAD_WEBHOOK_URL_BOX and LEAD_WEBHOOK_KEY_BOX in the secure secrets store), then redeploy.

## N24 — resolved: intake-request triggers Lead

Vishal chose the direct Intake-to-Lead path. Lead is triggered by kind `intake-request`. There is no separate poller and no unsigned channel. The signature label is `intake-request.v1` over the canonical body, the nonce and the timestamp. Lead rejects a bad signature, a timestamp more than 5 minutes off, and a reused nonce. The message has no visitor text. `envelopePath` names the inbox file.

## F1 — box steps the owners must do

Docs only. This repository change does not edit box files, profiles, or routines. When the owners apply F1 on the box, do these together:

1. Any LLM turn that can see visitor text has no Shell. Lead's public-intake routine runs `verify_intake.py --intake-request` as a deterministic non-LLM step before the LLM turn. The Lead LLM turn gets only the verified text-free result and never reads the envelope body. If a step must run in a Lead LLM turn, that turn holds only the signed text-free intake-request, with no envelope contents. Those turns also have no merge, no deploy, and no Cloudflare connector.
2. Install the Intake v2 profile from this repo (persona and public-intake-relay). `build_intake_request.py` runs as a non-LLM step outside the turn that saw the card. Intake sends only that message and does not put visitor text in it.
3. Remove connectors from the Intake and Lead turns that handle public intake.
4. Rotate the site master (`LEAD_HMAC_SECRET`), redeploy the site, derive the purpose keys from that new master, install them, then run the PROBE. Do not rotate after the derived keys are installed. The master is not given to Intake or to Lead's verifier.
   - Intake: `RELEASEDESK_INTAKE_NOTICE_KEY`, `RELEASEDESK_INTAKE_ENVELOPE_KEY`, `RELEASEDESK_INTAKE_REQUEST_KEY`, and `RELEASEDESK_INTAKE_FETCH_KEY`. `verify_intake.py` and `build_intake_request.py` read those. They never take a key from argv or from a file.
   - Lead's verifier: `RELEASEDESK_INTAKE_REQUEST_KEY` for `verify_intake.py --intake-request`. The lead-to-site key is a pending follow-up. Until Vishal approves that move, `finance-estimate` and `public-status-update` still read `RELEASEDESK_INTAKE_HMAC_SECRET`.
   - The master stays on the site. The owner's one-off derivation uses the new master only to produce these purpose keys.

## N25 — switch the box onto this path in one step

Docs only. Do not edit files on the box from this repository change. When Vishal applies the cutover, switch the box skills, profiles and verifier together, in the same sitting:

1. Replace the box copy of validate-handoff so rule 13 accepts kind intake-request only from Intake to Lead, from sender id ce1f6670-8b51-4478-8f61-42911ea3be41, and rule 3 still rejects any from=intake message that is not addressed to Lead as intake_only_to_lead. Any other kind from Intake is invalid_schema. The message has no visitor text.
2. Intake's profile sends only intake-request to Lead, after the site notice verifies, and cc's Release Desk Log on that message and on every REJECT.
3. Lead's profile and public-intake-relay accept intake-request as the trigger. The host or routine pre-verify step runs `verify_intake.py --intake-request` before the LLM turn, and that step must exist and be tested before cutover, because an agent message wakes Lead directly. The Lead LLM turn gets only the verified text-free result and never reads the envelope body. Any LLM turn that can see visitor text has no Shell, and no merge, deploy, or Cloudflare connector. The public site stays paused until a PROBE passes.
4. Replace `/workspace/releasedesk-state/bin/verify_intake.py` with the copy from a full checkout of this repo (`grok-bots/tools/verify_intake.py` together with `apps/intake-cloudflare/scripts/verify_intake_ref.py`), and install `grok-bots/tools/build_intake_request.py` beside it. The installed verifier must require kind, refuse redirects, fail closed on a corrupt or unreadable seen-set, and reject a bad intake-request.v1 signature, a timestamp more than 5 minutes off, a reused nonce, `untrusted`, and a free-text summary.
5. Confirm the three box surfaces (skills, profiles, verifier) match this repo before the next public card. A profile that still refuses every intake-request, or the old verifier left in place, means the cutover is not done.
