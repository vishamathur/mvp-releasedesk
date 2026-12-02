# Learnings: first full PID-ER run (REQ-FDE-20261201-fa02caacf4b0)

The run finished (done at 10:54 IST on 2 Dec 2026), but nine gaps needed a human or a manual fix. Each is now a durable change so the next run does not stall. Apply the checklist when you create a customer repo or change a skill.

| # | Gap | Durable fix | Where |
| --- | --- | --- | --- |
| 1 | `pages-deploy` deployed on every push to `main` with no CI check | Production deploy runs from `workflow_run` of `ci` (success on `main` only). PRs still get previews | customer template `pages-deploy.yml` |
| 2 | Review workflows referenced `@main` and take `RELEASEDESK_GROK_API_KEY_LEAD` | Template pins reusable workflows to a commit SHA (comment `# main`). Recommendation: give Security its own key (`RELEASEDESK_GROK_API_KEY_SECURITY`), which `owasp-review` already prefers. Secrets were not changed | customer template `grok-review.yml`, `owasp-review.yml`, `acceptance.yml` |
| 3 | Node 20 pinned, vitest needs 21+ | All harness workflows and the template use Node 22 | `.github/workflows/*.yml`, template |
| 4 | `main` not protected on the customer repo | `npm run customer-repo` already applies protection (PR required, required checks, no force-push). On a private repo on GitHub Free GitHub answers 403 and it is recorded as `unavailable-free-plan`. That is the case for this repo. Compensating controls: deploy only after `ci` (item 1), Lead merges with `--match-head-commit`, typed release gate. Real enforcement needs GitHub Pro or a public repo | `scripts/create-customer-repo.ts` |
| 5 | `flow:next` could not apply one return that carried estimation and the finance-approval decision | A decision for the gate that directly follows the owner's stage (same owner) is accepted on a return for either stage. The engine completes the earlier stage, records one transition, applies the gate once | `handoff/schema.ts`, `handoff/flow-engine.ts` |
| 6 | Builder said a merge would not deploy | The build prompt and release card say: merging to `main` deploys, after `ci` succeeds | Builder skills (see below) |
| 7 | First deploy went to the repo-name Pages project because `RD_PAGES_PROJECT` was empty | Repo setup sets `RD_PAGES_PROJECT` at creation (`--pages-project <name>`, default the repo name) and records it in `target.pagesProject` | `scripts/create-customer-repo.ts`, `customer-repo/index.ts` |
| 8 | Builder recorded the reply template as the verbatim answer | The gate note must be the exact answer text (for a card button, the option text such as `Approve`). A note containing the template placeholders (`<note>`, `<reason>`, `<role>`, `<gate>`, `<requestId>`) is rejected | `handoff/schema.ts`, `raise-human-gate` skills |
| 9 | Acceptance parser accepted only uppercase `REG-` ids | `REG-` ids match case-insensitively (finding ids like `REG-FND-9c1fdd9e5c6a`), `AC-` stays strict | `acceptance/index.ts` |

| 10 | `grok:estimate` failed on a missing `@releasedesk/core` build and the estimate silently fell back to the example catalogue | The grok CLI wrapper builds core; when the build is unavailable it maps `@releasedesk/core` to the TypeScript source and warns on stderr, so the estimate path no longer fails on a missing `dist`. Skills: a fallback to the example catalogue must be said on the finance card, never silent | `scripts/ensure-repo-root.ts` (+ test that loads the estimate module through the source alias) |
| 11 | Only Change Analyst wrote `usage.v1`; the rollup showed $0.0998 against $0.0706 billed for the same 61,030 tokens | Any caller on the shared Responses adapter records `usage.v1` when the run sets `RELEASEDESK_REQUEST_ID` and `RELEASEDESK_USAGE_ACTOR` (optional `RELEASEDESK_USAGE_STAGE`). Grok Bot app agents (FDE, Lead, Standards, Security, Builder) and Cursor cloud agents do not call the xAI API through this adapter, so they stay a message/turn proxy. The price table was correct (it reproduces the billed 0.070584 exactly). The rollup paired measured tokens with the team-wide Management API dollars; it now pairs measured tokens with measured billed cost | `grok-responses/first.ts`, `usage/report.ts` |

## Rules to carry forward

- Create customer repos only through `npm run customer-repo`. Pass `--pages-project` when the customer wants a specific Pages project.
- Customer repos pin reusable workflows to a SHA. After a harness workflow change, bump the SHA in the template and in existing repos in a reviewed PR.
- Say "merge to `main` deploys after `ci`" in every release card. Never say a merge will not deploy.
- Record gate answers character for character. Check the note once before sending.
- Existing customer repos need the template changes by hand (listed in the PR that introduced this note).
