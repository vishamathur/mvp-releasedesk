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
- **Coverage**: a finding is closed only when a reviewer that read its file stops reporting it. A truncated review (release-intel's diff budget, e.g. 19 of 56 files on PR 67 @54cb6fd) closes nothing it did not read. An incremental review (`scope: "incremental"`, new commits since the last reviewed head plus files that still have a finding) closes nothing at all, including by absence and including on a file it re-read. A full review still closes under the coverage rule. Lead adds the `review-full` label once per remediation round so that round's review can close a finding that was actually fixed. See `docs/security/owasp-review.md`.

## Policy

Checked in this order; every reason that applies is recorded.

| Rule | Result |
| --- | --- |
| Reopened finding, or a regression at medium or above | **escalate** (`security_regression`): stop and reassess the design |
| Request tokens ≥ budget (default 1,000,000; an unreported baseline counts as `expectedRoundCost`, never 0) | **escalate** (`budget_exhausted`) |
| A remediation round (1+) did not report its review tokens | **escalate** (`tokens_unreported`): the budget can't be checked |
| Used + `expectedRoundCost` (default 250,000) would pass the budget while a blocker is open | **escalate** (`budget_reserve_insufficient`): reserve before dispatch |
| 2 autonomous rounds used (default 2; hard ceiling 3 if a trusted caller sets it) with a blocking finding open | **escalate** (`iteration_cap`). Never a pass |
| Weighted open critical/high score did not fall in the last round | **escalate** (`no_progress`) |
| Critical/high finding outside the batch | **escalate** (`out_of_scope_blocker`): new batch or accepted risk is the human's call |
| Reviewers pass and block on the same SHA | **adjudicate** (`reviewer_disagreement`): Lead gathers evidence, Security rules, the human decides. No Builder dispatch |
| Critical/high (or a must-fix rule such as `X01` hard-coded secrets) open in scope | **remediate**, one batch per root cause |
| Critical/high deferred by a recorded human decision | **await-human-gate** with `deferred_blocker_open`: still in `blockingFindingIds` and on the card; never `no_blocking_findings` |
| Otherwise | **await-human-gate**: medium → human risk decision, low/info → backlog. Not a pass |

Token use that was not reported is never guessed: an unreported baseline is counted at `expectedRoundCost` (`baseline_tokens_estimated`), an unreported remediation round stops the loop (`tokens_unreported`), and a round without Builder's `buildTokensUsed` is disclosed (`build_tokens_unreported`). A partial review is listed as `coverage_incomplete`.

The Lead orchestrator clamps `maxRemediationCycles` to 3, records the ledger before each build round and after the last one, and stops the loop on `escalate` or `adjudicate` (audit actions `remediation.escalated` / `remediation.adjudication_requested`). It records nothing without a real commit SHA (`remediation.ledger_skipped`). A corrupt ledger throws instead of starting over.

## Loop controls (29 Nov 2026)

- **Deferral hole closed.** `deferFinding` needs `decidedBy` (a human, never a bot slug), `at` (ISO with +05:30) and the human's `verbatim` reply, or it throws. The record is stored on the finding (`deferral`). A deferred in-scope critical/high/must-fix stays in `blockingFindingIds`, adds `deferred_blocker_open`, and can never produce `no_blocking_findings`. A deferred one with no human record (older ledgers) is treated as open. Out-of-scope criticals/highs still escalate. Builder is dispatched only when the decision is `remediate`. `autoPass` stays false.
- **Disclosure.** Every decision carries `humanGateDisclosure`: open, human-deferred and out-of-scope blockers, medium risk decisions and backlog, for Security's card.
- **Reserve before dispatch.** See the policy table. `expectedRoundCost`, `tokenBudget` and `maxAutonomousRounds` come only from `RemediationPolicyConfigSchema` defaults or trusted code callers, never from chat. We kept "stop after one round with no progress".
- **Build tokens.** Rounds and build-result carry optional `buildTokensUsed`; it is added to the total when reported. Missing it is disclosed, not a stop.
- **Monotonic rounds.** `recordObservation` accepts only round last+1 (0 on an empty ledger). Replaying an existing round throws (append-only). An incremental observation (`scope: "incremental"`) still closes nothing.
- **Lead uses the code.** `npx tsx scripts/remediation-decide.ts --ledger <file>` prints the decision; `--defer …` records a human deferral. The Lead skill says the printed decision wins over its prose.
- **Single source of truth.** The ledger file is authoritative. Lead's `pid.ledger.<id>` memory and the Lead package's `run.metadata.remediationLedger` must mirror it and never be edited separately.

## Pausing automatic remediation dispatch

Vishal can pause all automatic remediation in Lead's chat ("pause remediation dispatch"). Lead then sends no `remediate` handoff; a request that would go back to build is set blocked and Vishal gets the open findings. "resume remediation dispatch" turns it back on. Only Vishal's typed words in Lead's chat change it.

## Evidence that motivated this (checked 29 Nov 2026)

- PR 67's body grew from N11–N17 (07:39 UTC, 28 Nov) to N11–N19, then N11–N25, then N26, N32–N33, N35–N41 (18:15 UTC) across 13 commits (two of them merges of main) and 56 files.
- PR 69 @8e69e40: OWASP review `auto-proceed` with only control X01 selected (docs-only diff), release-intel `high` with one grounded advisory blocker at `grok-bots/bots/lead/skills/finance-estimate.md:11` (a secret file path, not a secret value).
- PR 67 @54cb6fd: OWASP 203,059 prompt tokens ($0.24 billed), release-intel 35,473 ($0.05 billed), release-intel sent 19 of 56 files (diff truncated at its 32,000-token budget).

## Not in this change (follow-ups)

- Release Desk Log fields for findings closed / introduced / reopened / deferred per round (the ledger already carries them; the Log persona and `LOG_EVENTS` need a `remediation` event).
- Desk UI: risk trend, rounds, cumulative tokens per request.
- Feeding OWASP and release-intel reports into the ledger automatically from the PR comments (today Lead's skill does it by hand; the core accepts `owasp-review` and `release-intel` sources). An incremental comment must not be hand-folded as a close: silence on that comment leaves the finding open.
