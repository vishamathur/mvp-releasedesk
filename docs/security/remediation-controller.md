# Remediation Controller (remediation-policy.v1)

Release Desk had an unbounded loop: an open Security blocker sent the request back to build, every fix changed the app, Security reviewed the changed app and found more, and nothing said when to stop. The Remediation Controller bounds that loop. It is deterministic code inside Lead's orchestration layer, not another model-driven bot.

It can stop or narrow remediation. It can never pass Security. Every decision has `autoPass: false`, `humanSecurityGateRequired: true` and `humanReleaseGateRequired: true`. A human still types `security-compliance-approval` and the release go/no-go, and still merges.

## Where it lives

| Piece | Path |
| --- | --- |
| Finding ledger schema and folding | `packages/releasedesk-core/src/remediation/ledger.ts` |
| Policy (`decideRemediation`) | `packages/releasedesk-core/src/remediation/policy.ts` |
| Lead wiring (ledger per run, audit, stop before another build) | `packages/releasedesk-lead/src/remediation-controller.ts`, `orchestrator.ts` |
| Handoff fields | `remediationRound`, `findingIds`, `commitSha`, `budget` in `grok-bots/protocols/handoff.v1.json` and `handoff/schema.ts` |
| Bot skills | Lead `remediation-controller`, Builder `scoped-remediation`, Security `security-review` (three modes) |

## Finding ledger (`remediation-ledger.v1`)

One ledger per request and batch (bots keep it at `pid.ledger.<requestId>`; the Lead package keeps it at `run.metadata.remediationLedger`).

- **Persistent id** `FND-<12 hex>`: SHA-256 of root cause, rule id and path, without line numbers or the reviewer. Lines move between commits, and two reviewers reporting the same issue are one finding.
- **Status** `open`, `closed`, `reopened`, `deferred`. A closed finding seen again is reopened with the same id.
- **SHAs**: `introducedAtSha`, `closedAtSha`. Each round records its commit SHA, changed paths, tokens (or `null` when not reported), blocking score, and the ids closed, introduced, reopened and deferred in that round. Rounds are append-only.
- **Root-cause group** `rootCause`: Builder fixes a group once instead of one finding at a time.
- **Classification**: `baseline` (round 0, defines the batch scope), `regression` (first seen after a round, on a path that round changed), `pre-existing` (later, same root cause or paths as the batch), `out-of-scope` (later, outside the batch; deferred and never added to Builder's work).
- **Coverage**: a finding is closed only when a reviewer that read its file stops reporting it. A truncated review (release-intel's diff budget, e.g. 19 of 56 files on PR 67 @54cb6fd) closes nothing it did not read.

## Policy

Checked in this order; every reason that applies is recorded.

| Rule | Result |
| --- | --- |
| Reopened finding, or a regression at medium or above | **escalate** (`security_regression`): stop and reassess the design |
| Request tokens ≥ budget (default 1,000,000) | **escalate** (`budget_exhausted`) |
| 3 autonomous rounds used (hard ceiling 3) with a blocking finding open | **escalate** (`iteration_cap`). Never a pass |
| Weighted open critical/high score did not fall in the last round | **escalate** (`no_progress`) |
| Critical/high finding outside the batch | **escalate** (`out_of_scope_blocker`): new batch or accepted risk is the human's call |
| Reviewers pass and block on the same SHA | **adjudicate** (`reviewer_disagreement`): Lead gathers evidence, Security rules, the human decides. No Builder dispatch |
| Critical/high (or a must-fix rule such as `X01` hard-coded secrets) open in scope | **remediate**, one batch per root cause |
| Otherwise | **await-human-gate**: medium → human risk decision, low/info → backlog. Not a pass |

Token use that was not reported is listed as `tokens_unreported`, never guessed. A partial review is listed as `coverage_incomplete`.

The Lead orchestrator clamps `maxRemediationCycles` to 3, records the ledger before each build round and after the last one, and stops the loop on `escalate` or `adjudicate` (audit actions `remediation.escalated` / `remediation.adjudication_requested`). It records nothing without a real commit SHA (`remediation.ledger_skipped`). A corrupt ledger throws instead of starting over.

## Pausing automatic remediation dispatch

Vishal can pause all automatic remediation in Lead's chat ("pause remediation dispatch"). Lead then sends no `remediate` handoff; a request that would go back to build is set blocked and Vishal gets the open findings. "resume remediation dispatch" turns it back on. Only Vishal's typed words in Lead's chat change it.

## Evidence that motivated this (checked 29 Nov 2026)

- PR 67's body grew from N11–N17 (07:39 UTC, 28 Nov) to N11–N19, then N11–N25, then N26, N32–N33, N35–N41 (18:15 UTC) across 13 commits (two of them merges of main) and 56 files.
- PR 69 @8e69e40: OWASP review `auto-proceed` with only control X01 selected (docs-only diff), release-intel `high` with one grounded advisory blocker at `grok-bots/bots/lead/skills/finance-estimate.md:11` (a secret file path, not a secret value).
- PR 67 @54cb6fd: OWASP 203,059 prompt tokens ($0.24 billed), release-intel 35,473 ($0.05 billed), release-intel sent 19 of 56 files (diff truncated at its 32,000-token budget).

## Ledger ingest from the PR reviews

`npm run ledger:ingest -- --request <REQ> --pr <n> --round <r>` (`scripts/ledger-ingest.ts`, `apps/releasedesk/src/lib/ledger-ingest.ts`, core `remediation/ingest.ts`) folds the two automated PR reviews into the ledger:

- It reads the PR head, its file list, and the latest `## owasp-review v1` and `## release-intel v1` comments **written by `github-actions[bot]`** (anything else is ignored). A report for another SHA is skipped and named, never used.
- OWASP `failures[]` become findings with `ruleId` = control id and root cause = control. Release-intel grounded blockers become findings with root cause = the file. Fingerprints dedup them across rounds into the same `FND-<12 hex>` id.
- **Per-reviewer coverage** is recorded on the round (`coverage[]`): files sent, files read whole, files cut by the budget, and the rules checked. OWASP covers only its selected controls on each control's paths (`ruleReadPaths`). Release-intel now lists `filesRead` and `filesPartial` in its machine block; an older truncated report (PR 67: 19 of 56 files) has unknown coverage and reads nothing.
- A finding closes only when **every reviewer that reported it** took part in the round, read its file whole, checked its rule, and no longer reports it. Another reviewer's silence never closes it, and a partially sent file is not read.
- Round tokens are the sum of the reviewers' reported tokens; one unreported reviewer makes the round "not reported".
- It needs `GH_TOKEN` or `GITHUB_TOKEN` and `RELEASEDESK_LEDGER_DIR`, writes `<REQ>.ledger.json` (mode 600, atomic rename), applies the policy, stores the decision on the round, and prints `{ decision, logEntry, gaps, skipped, ledgerPath }`. It refuses a round that already exists, a head that equals the last round's, a corrupt ledger, and a round with no usable review.

## Release Desk Log: `remediation` entries

`LOG_EVENTS` has a new `remediation` event. Its line carries a `remediation` object (`RemediationLogEntrySchema`, built by `remediationLogEntries(ledger)`): `batchId`, `round`, `commitSha`, `opened`, `closed`, `reopened`, `deferred` (FND ids), `blockingScore`, `previousBlockingScore`, `trend` (baseline, down, flat, up), `tokensUsed` (null = not reported), `tokensTotal`, `tokenBudget`, `tokenBudgetSource` (ledger or policy-default), `unreportedRounds`, `action`, `stopReasons`, and per-reviewer `coverage`. The field is optional and only allowed on that event, so every older line still parses. `buildTrace` returns `remediationRounds` (one per batch and round, duplicates merged).

## Desk view

`/remediation` (and `GET /api/remediation`) reads every `*.ledger.json` in `RELEASEDESK_LEDGER_DIR` and shows, per request, the blocking-risk line across rounds, a token bar against the budget (and which rounds did not report tokens), and a round table with opened, closed and reopened ids, the decision, stop reasons and reviewer coverage. A corrupt ledger is listed as an error, not hidden. Unset folder = a message naming the variable, no stand-in data.

## Handoff fields in the intake worker

`apps/intake-cloudflare/src/worker.mjs` `handoffV1Validate` accepts and checks the optional `remediationRound`, `findingIds`, `commitSha` and `budget` exactly like the core schema (including `remediation_cap_reached`) and leaves them unchanged on a valid message.

## Incremental PR reviews

On a push, the OWASP review and release-intel read only the new commits since the last reviewed head plus files with open findings (`packages/releasedesk-core/src/review-scope.ts`, details in `docs/security/owasp-review.md`). Such a round is ingested with `scope: "incremental"` per reviewer and closes nothing. Before ingesting a remediation round, Lead adds the `review-full` label to the PR and waits for both comments on that head to say "Scope full", so a real fix can close its finding. Budget evidence: PR 67 @54cb6fd sent 56 files and 203,059 OWASP prompt tokens on each of 13 pushes; an incremental run sends only what the push changed.

## Still open

- `apps/intake/private/lib/intake.php` (the older PHP intake) has its own handoff check and does not know the remediation fields. It only builds intake handoffs.
- Ingest runs when Lead runs it (skill `remediation-controller` step 1b); there is no GitHub Action that writes the ledger, because the ledger lives on the shared computer, not in CI.
