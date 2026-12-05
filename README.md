# mvp-releasedesk

**Release Desk** is a chat-run SDLC harness. Grok Bot teammates (Intake, Lead, Change Analyst, Standards, Security, Builder, plus Release Desk Log) move each request through human gates. Builder's Cursor cloud agent writes the code. Grok reviews every pull request.

**North Star:** Any customer, any project which is required should be able to run through this SDLC lifecycle.

## SDLC flow

1. **Intake.** Lead opens the request (PID-ER enhancement or PID-NC new product).
2. **Finance approval.** Change Analyst estimates, then Vishal types the decision.
3. **Repo from template.** A private customer repo is created from [releasedesk-customer-template](https://github.com/vishamathur/releasedesk-customer-template), with its own Grok key.
4. **Security gate.** Security reviews the scope, then Vishal types the decision.
5. **Build.** Builder's cloud agent opens a PR in the customer repo. CI, Grok release-intel and the OWASP review run on it.
6. **Release gate.** Vishal types the decision and merges by hand. Nothing auto-merges.
7. **Rejected requests.** The repo is archived and its Grok key revoked.

## Rules

- **Repo names:** `<customer>-ER` or `<customer>-<request>`, for example `acme-ER` or `acme-kyc-occupation`.
- **One Grok key per customer repo**, stored as the `RELEASEDESK_GROK_API_KEY_LEAD` secret.
- **Reviews are Grok only.** The required checks are Grok release-intel and the OWASP review. GitHub needs no human approvals, and Grok never approves a merge or a release.
- **No extra cost.** Private repos on GitHub Free get no branch protection, so the Release Desk gates (security-compliance and release) enforce the rules there.
- **No mocks, no fallbacks.** A missing key fails the check. Demo integrations keep their labels (below).

## Quick start

Requires Node.js 20+.

```bash
npm install
npm test                 # all workspaces
npm run dev              # KYC demo on :3000
npm run build:core && npm run build:lead && npm run desk   # Desk on :3002 (/handoff)
```

## Layout

| Path | What |
| --- | --- |
| `grok-bots/` | Bot personas and skills |
| `packages/releasedesk-core` | Run context, contracts, OWASP review, customer-repo setup |
| `packages/releasedesk-lead` | Lead orchestrator, verification, PR workflow |
| `packages/releasedesk-specialists` | Specialists and Builder's cloud-agent dispatch |
| `apps/releasedesk` | Desk UI (read-only Log trace) and Grok release-intel |
| `apps/kyc` | Northwind Bank KYC demo app (moving to its customer repo) |


## Merge risk

Harness PRs are rated **low**, **medium**, or **high** from [`governance/merge-risk.json`](./governance/merge-risk.json), following OpenAI's public *Practical guide to building agents*: rate an action by reversibility, permissions, and financial impact; high-risk work, and a repeated failure, go to a human. A PR takes the highest tier of any changed file. Unknown paths default to medium. Tests stay low even when they sit next to gate code.

| Tier | What | Merge |
| --- | --- | --- |
| Low | Docs, dashboards and status pages, tests | Auto-merge on green checks |
| Medium | Flow and skill wording, build/scripts, other core code | Auto-merge on green checks plus Security review |
| High | Gate logic, finance, auth, secrets, webhook keys, CI (`.github/`), deploy configs (wrangler, Pages), spend | Waits for Vishal |
| Failure | Two failed remediation rounds | Stop and ask a human |

```bash
npm run merge:risk -- --pr 132
npm run merge:risk -- --files packages/releasedesk-core/src/handoff/flow-rules.ts
```

`--pr` also applies two diff-content checks, which `--files` (path-only) does not:

- A change to `.github/workflows/ci.yml` that only adds a test step or script to the existing `test` job is medium. Any other workflow change stays high.
- Edits to `apps/intake-cloudflare/src/worker.mjs` and `apps/fde-relay-hosted/worker.mjs` stay medium unless the diff touches webhook-key, auth, Bearer, or secret handling lines (patterns and limits are in `scripts/merge-risk.ts`). A missing worker patch is treated as high.

The checker is advisory. It is not a required CI check and is not wired into branch protection.

## Demo labels

- **KYC (`apps/kyc`)** labels these integrations **MOCK** in the UI and API: document storage and OCR (metadata and a fabricated summary), identity and liveness (placeholder), and sanctions/PEP screening (local rules, `MOCK:` notes).
- **Intake site (`apps/intake`)** labels its catalogue **EXAMPLE DATA**.

## Docs

- [SDLC overview](./docs/sdlc/overview.md) · [PID-ER](./docs/sdlc/PID-ER.v1.md) · [PID-NC](./docs/sdlc/PID-NC.v1.md) · [Demo script](./docs/sdlc/demo-script.md)
- [Customer intake](./docs/customer-intake.md) · Customer repos: `docs/customer-repos.md` (PR #50)
- [Release-intel report](./docs/grok-release-intel-report.md) · [OWASP review](./docs/security/owasp-review.md) · [Grok guardrails](./docs/security/grok-guardrails.md)
- [Contributing](./CONTRIBUTING.md) · [Definition of Ready](./docs/DEFINITION_OF_READY.md) · [Definition of Done](./docs/DEFINITION_OF_DONE.md) · [Working agreement](./docs/WORKING_AGREEMENT.md) · [Security](./SECURITY.md)
- [Host secrets store](./docs/ops/host-secrets-store.md) — runtime secrets live in `/home/box/agent-data/box-secrets.json` (outside the repo; `sand-host` only). This repository does not contain secret values.
- [Agent rules](./AGENTS.md) · [Bot pack](./grok-bots/README.md)

License: [GPL-3.0](./LICENSE).
