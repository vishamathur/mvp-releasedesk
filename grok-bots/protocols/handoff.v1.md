# Handoff protocol v1.1.0

Bots talk to each other with teammate messages. The request thread is Lead's chat with Vishal. Machine shapes live in `handoff.v1.json` and `stage-transition.v1.json`. The message field `v` stays 1.

## Message

```json
{
  "v": 1,
  "kind": "stage-handoff",
  "pid": "PID-ER",
  "pidVersion": "1.1.0",
  "requestId": "REQ-2026-0142",
  "thread": { "channel": "lead-chat", "threadId": "thr_0142" },
  "from": "lead",
  "to": "change-analyst",
  "stage": "estimation",
  "action": "start",
  "summary": "Existing customer NORTHWIND-014, KYC address refresh. Need engineer-days and sprint fit.",
  "artifactRefs": ["memory:pid.customer.REQ-2026-0142"],
  "memoryKey": "pid.state.REQ-2026-0142",
  "humanGate": null
}
```

`kind` is `stage-handoff`, `consult`, `stage-return`, or `build-result`. `intake-request` and `public-status` are not kinds. Intake is not a handoff sender or recipient; a message with `from` or `to` `intake` is `unknown_sender` / `unknown_recipient`. The Lead-owned process stage is still named `intake` — that stage is Lead's, not an Intake bot. The public front door is FDE (customer conversation and signup). Lead takes FDE's pass-through, not an Intake bot message and not a site webhook notice.

`build-result` adds `proposedBranch`, `prUrl`, `testsPassed`, and `testsSummary`. Lead uses that message for the test gate. Builder copies the release-intel result into `testsSummary`.

### Optional remediation fields (additive)

Lead's Remediation Controller (`docs/security/remediation-controller.md`) adds four optional fields. A message without them is still valid, so older bots keep working.

```json
{
  "remediationRound": 2,
  "findingIds": ["FND-0123456789ab"],
  "commitSha": "8e69e40",
  "budget": { "tokenBudget": 1000000, "tokensUsed": 238532, "maxRounds": 3 }
}
```

They may appear on `stage-handoff`, `stage-return`, `build-result` and `consult`. `remediationRound` 0 is the baseline assessment; a `stage-handoff` with `action` `remediate` runs rounds 1 to 2 by default (hard ceiling 3). A remediate handoff over `budget.maxRounds` (Lead sends 2 by default; 3 is the ceiling and the fallback with no budget) is rejected with `remediation_cap_reached`: Lead stops and escalates to Vishal. The cap is never a security pass.

### FDE and the optional requirements fields (additive)

FDE (`fde`) owns no stage. Lead consults it at intake for the requirements baseline (`kind` `consult`, `action` `consult`) and it answers Lead only (`kind` `consult`, `action` `return`). Any other message to or from `fde` is rejected with `fde_only_with_lead`. It never decides a gate.

For any financial work, FDE sends to Lead (`kind` `consult`, `action` `return`), Lead sends to Change Analyst, Change Analyst responds back to Lead, and Lead carries the result back to FDE (`kind` `consult`, `action` `consult`). Change Analyst is invoked by Lead for finance (estimation). The existing consult and stage-handoff / stage-return shapes express this chain; there is no new handoff kind. FDE must not message Change Analyst directly; a message between `fde` and `change-analyst` is rejected (`fde_only_with_lead`).

The FDE's return, and every later stage-handoff, stage-return, build-result or consult about that request, may carry four fields. They travel together (all four or none) and are references and hashes, never the requirements text:

```json
{
  "requirementsRef": "memory:pid.requirements.REQ-2026-0142.r2",
  "requirementsSha256": "<64 hex>",
  "requirementsRevision": 2,
  "scopeSha256": "<64 hex>"
}
```

`requirementsRef` must name the same `requestId` and revision. The canonical bytes are `/workspace/releasedesk-state/requirements/<requestId>/r<revision>.json`; any bot re-checks them with `npm run fde:requirements -- validate`. `scopeSha256` covers only the buildable scope, so Builder is bound to it. See `docs/bots/fde.md`.

When the stage owner returns a human decision, `humanGate` is:

```json
{
  "gate": "finance-approval",
  "status": "approved",
  "decidedBy": "Vishal Mathur (Finance partner)",
  "note": "2026-11-22T15:40:00+05:30 | verbatim: APPROVE finance-approval REQ-2026-0142 as Finance partner - ok"
}
```

A bot never decides a gate. The stage owner of a gate stage may send `stage-return` with `humanGate.status` `approved` or `rejected` only when copying a human reply: `decidedBy` is a human name plus the role for that gate in parentheses (finance-approval: Finance partner; security-compliance-approval: Security partner; release-gate: Release manager; proposal: Customer sponsor), and `note` is `<ISO-8601 time> | verbatim: <exact card reply>`. The verbatim text is only the human's reply; a bot must never write APPROVE/REJECT text itself or add commentary. A combined finance+security card is one security-compliance-approval return; Lead records both gates, each with its own role. Automatic decisions are logged as `rule:<id>`, never on `humanGate`. Lead rejects anything else.

## Stage transition

Lead appends this to `pid.transitions.{requestId}` and posts it on the thread. Lead also copies it to Release Desk Log.

```json
{
  "requestId": "REQ-2026-0142",
  "pid": "PID-ER",
  "pidVersion": "1.1.0",
  "fromStage": "estimation",
  "toStage": "finance-approval",
  "at": "2026-11-21T15:00:00Z",
  "actor": "lead",
  "reason": "Change Analyst returned a 3 engineer-day estimate",
  "humanDecision": null
}
```

## State

- Lead memory `pid.state.{requestId}` is the only stage pointer.
- One thread per request, opened in Lead's chat (`thread.channel` = `lead-chat`).
- Every bot copies Release Desk Log (priority false) on each message sent or received, each REJECT, and each gate ask or decision. Lead also copies each stage transition. The Log never routes or approves.
- Other bots store their own slice and send it back. They do not advance the stage.

## Optional skillSha (hybrid skill loading)

`skillSha` (64 hex) is the sha256 of the stage skill body the sender expects the receiver to run. The receiver compares it with the hash pinned in its own `grok-bots/bots/<bot>/skills.manifest.json` for the skill whose `stages` pattern matches the message's `stage:action`. A different value is `skill_sha_mismatch`: REJECT and reload the body. A message without `skillSha`, or a stage with no manifest skill, is still valid. Check in code with `skillShaMismatch` (`packages/releasedesk-core/src/handoff/skill-sha.ts`).
