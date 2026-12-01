# Release Desk SDLC

Northwind Bank runs two processes, PID-ER and PID-NC, both at version 1.1.0. Teammates: Release Desk Lead, Change Analyst, Standards, Security, Builder, Release Desk Log, and FDE. The Intake bot is retired. The public site posts to FDE (customer conversation and signup). Lead takes FDE's pass-through, not a site webhook and not an `intake-request`. `intake-request` and `public-status` are not `handoff.v1` kinds. The Lead-owned process stage is still named intake. Lead is the only writer of `pid.state` and posts visitor-facing status to the public site (skill public-status-update). Desk does not move the work. Desk reads the Log.

Visitors start at `intake.vishalmathur.org` (`apps/intake-cloudflare`). The site stores the card and notifies Lead. It does not approve a gate. The request thread is Lead's chat.

Process change SEC-INTAKE-20261128 is recorded here. `pidVersion` stays `1.1.0` until Vishal approves a bump: the public-intake routine is notice plus fetch-back, verified by Lead, with free text quarantined. Bumping the constant would reject in-flight 1.1.0 handoffs, and that bump is a Lead action.

Canonical specs:

- [PID-ER v1.1.0](./PID-ER.v1.md) — `grok-bots/processes/pid-er.v1.json`
- [PID-NC v1.1.0](./PID-NC.v1.md) — `grok-bots/processes/pid-nc.v1.json`
- [Handover diagram](./release-desk-handover-diagram.png) — rendered by `scripts/render_handover_diagram.py`

Security runs on every change. The iteration gate is still `red_team|security`: one human signature of either kind, raised by Security.

## PID-ER

Enhancement for a customer and product the bank already runs. Fixed two-week sprint. No onboarding, discovery, scope workshop, or customer proposal.

```mermaid
flowchart TD
  visitor["Visitor"] --> fdeFront["FDE front door"]
  fdeFront["FDE front door"] -->|"pass-through"| intake["Intake stage · Lead"]
  intake --> estimate["Estimation · Change Analyst"]
  estimate --> finance["Finance approval · Change Analyst asks Finance partner"]
  finance --> security["Security and compliance · Security asks the officer or red-team lead"]
  security --> build["Build · Builder launches Cursor"]
  build --> testGate["Test gate · Lead"]
  testGate --> release["Release go/no-go · Builder asks Release manager"]
  testGate -->|tests failed or open blocker| build
```

## PID-NC

New customer, or a product the bank does not yet run for them. Kickoff first. Extra stages happen before the shared finance stage, and the estimate is a phased cost range.

```mermaid
flowchart TD
  visitor["Visitor"] --> fdeFront["FDE front door"]
  fdeFront["FDE front door"] -->|"pass-through"| intake["Intake stage · Lead"]
  intake --> onboard["Customer onboarding · Lead"]
  onboard --> discovery["Discovery · Change Analyst"]
  discovery --> scope["Scope · Change Analyst"]
  scope --> proposal["Proposal · Change Analyst asks Customer sponsor"]
  proposal --> estimate["Heavy estimate · Change Analyst"]
  estimate --> finance["Finance approval · Change Analyst asks Finance partner"]
  finance --> security["Security and compliance · Security asks the officer or red-team lead"]
  security --> kickoff["Kickoff names a future sprint · Lead"]
  kickoff --> build["Build · Builder launches Cursor"]
  build --> testGate["Test gate · Lead"]
  testGate --> release["Release go/no-go · Builder asks Release manager"]
  testGate -->|tests failed or open blocker| build
```

## Stage owners

The owner bot drives the stage and, on a human gate, asks Vishal in its own chat. Consulting bots are asked with a `consult` message. Consulting work may run concurrently when it does not depend on a later artifact: after a frozen FDE baseline, Lead may consult Standards and Security in the same turn as the estimation stage-handoff. Stage order and human gates are unchanged. Finance-approval still follows a usable estimate; security-compliance-approval remains its own stage with a typed human decision. A Lead baseline consult is not that gate. Lead is the only writer of `pid.state`. Empty human-approver cells have no human gate.

| Stage | PID | Owner bot | Consulting bots | Human approver |
| --- | --- | --- | --- | --- |
| Intake | both | Lead | FDE (once; requirements baseline, see `docs/bots/fde.md`) | |
| Customer onboarding | NC | Lead | Change Analyst | |
| Discovery | NC | Change Analyst | none by default (refines the FDE baseline; Standards or Security only for a named gap) | |
| Scope | NC | Change Analyst | none by default (named gap only) | |
| Proposal | NC | Change Analyst | Standards | Customer sponsor |
| Estimation | ER | Change Analyst | Standards | |
| Estimation | NC | Change Analyst | Builder, Security, Standards | |
| Finance approval | both | Change Analyst | | Finance partner |
| Security and compliance approval | both | Security | Standards, Change Analyst | Security officer or AI red-team lead |
| Build | both | Builder | Security, Standards | |
| Test gate | both | Lead | Builder, Security | |
| Release gate | both | Builder | Security, Standards | Release manager |

## Human gates

`gateRaisedBy` is `stage-owner`. Lead never asks Vishal for these decisions. The owner records the reply verbatim, with an ISO-8601 time, and returns it to Lead. Lead rejects any approval that does not come from that owner with a human `decidedBy`.

| Gate | Approver role | Raising bot |
| --- | --- | --- |
| proposal | Customer sponsor | Change Analyst |
| finance-approval | Finance partner | Change Analyst |
| security-compliance-approval | Security officer or AI red-team lead | Security |
| release-gate | Release manager | Builder |
| test-gate | none | Lead decides from the build result and Security's blockers. There is no human card. |

Vishal merges in GitHub himself after the release GO. No bot merges.

## Channels: chat only

The request thread is Lead's chat. `thread.channel` is `lead-chat` for both PIDs. Gate cards are asked in the owning bot's chat. Teammate messages are the bot-to-bot channel. There is no other channel.

## Audit log

Release Desk Log (`3824a7e2-512f-4a5b-a0bd-5202fd8dffbd`) is the append-only audit bot. Every teammate copies it, priority false, on each handoff.v1 message sent or received, each REJECT, and each gate ask or decision. Lead also copies each stage transition. The Log never routes and never approves.

It writes `{requestId}.jsonl` under the directory named by `RELEASEDESK_LOG_DIR` (on the shared box, `/workspace/releasedesk-log`). Desk `/handoff` reads that directory, or a `.jsonl` file chosen in the browser, and shows the trace. Real logs are not committed.

## How a request moves

1. Lead opens one thread in Lead's chat and writes `pid.state.{requestId}`.
2. Lead sends a teammate message in the shape of `grok-bots/protocols/handoff.v1.json`.
3. The owner bot stores its slice and sends `stage-return`. Builder sends `build-result` with the pull request and the test result.
4. On a human gate, Lead sets `ready-for-human` and hands the stage to the owner. The owner asks Vishal and returns the decision.
5. Lead appends a stage-transition record, copies the decision into `pid.decisions`, and messages the next owner.
