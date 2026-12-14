# Self-learning plane (P0)

Read-only. It turns Release Desk Log lines, usage rows, and the finding ledger into an outcomes ledger, gate stats, rule **proposals**, and a blameless retro. It does not change a gate, a flow rule, or a workflow.

## Principles

1. **Propose only.** Writes stay under `RELEASEDESK_LEARNING_DIR`. No path to `flow-rules`, `governance/`, gates, or remediation policy.
2. **Protected rules tighten only.** `er-release-auto`, `finance-reask-10pct`, `combined-fin-sec-card`, and the parameters below. A loosen is refused and listed in `proposals/INDEX.md`.
3. **A human types APPROVE** on a normal reviewed change before any rule file changes.
4. **Thin evidence proposes nothing.** Default sample size is 20. Missing numbers stay unknown.
5. **Blameless retros.** Causes are the system. The template is `docs/learnings/TEMPLATE-post-release-retro.md`.
6. **Files first.** `OutcomeStore` is the seam for a later database. P0 is JSONL.

## Flag

`RELEASEDESK_LEARNING` is off unless it is exactly `1`. Otherwise the CLI prints `Learning skipped: RELEASEDESK_LEARNING is not 1.` and does not read or write.

```bash
RELEASEDESK_LEARNING=1 RELEASEDESK_LOG_DIR=/path/to/log npm run learning -- record --all
RELEASEDESK_LEARNING=1 npm run learning:stats -- --json
RELEASEDESK_LEARNING=1 npm run learning:propose
RELEASEDESK_LEARNING=1 npm run learning -- retro --request REQ-…
```

The learning dir is `RELEASEDESK_LEARNING_DIR`, then `RELEASEDESK_REPORT_DATA_DIR`, then `/workspace/releasedesk-learning`.

## Protected parameters

Stricter-lower: `FINANCE_REASK_TOLERANCE`, `FINANCE_REASK_MAX_PER_REQUEST`, `maxAutonomousRounds`, `tokenBudget`.

Path lists (adding blocks more): `AUTH_PATH_SEGMENTS`, `DATA_MODEL_PATH_SEGMENTS`.

Process list (adding auto-releases more): `AUTO_RELEASE_PROCESSES`.

Blocking inputs (turning one off is a loosen): `first-deploy`, `open-mediums`, `security-blocker`.

Merge-risk tiers (lowering is a loosen): gate-logic, finance, auth, CI, deploy.

Unknown parameters are treated as protected loosens.

## What P0 does not do

Post-release signals and new log events, any model call, D1 or Vectorize, regression evals, rollback and canary, trust tiers. `failed[]` is copied only when a gate-decision `message` already carries it. The log schema has no `failed` field, and nothing in the harness writes the flow-engine `rule-evaluated` action onto the log line. Those rows record `failedInputs: []` and stats say failed-input detail is unavailable.

`AGENTS.md` still says never auto-merge. Flow rules can auto-merge some release decisions. That wording is a separate human-reviewed doc change. This change does not edit `AGENTS.md`.

## Try the guard

Proposals are files. `applies` is `never-automatically`. A protected loosen never appears under `proposals/*.json`.
