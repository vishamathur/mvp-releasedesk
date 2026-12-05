# Changelog

Notable changes to the Release Desk harness. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Entries name the pull request.

## [Unreleased]

### Added
- Hybrid skill loading for the Release Desk bots: a per-bot `skills.manifest.{json,md}` (name, one-line purpose, generous WHEN triggers, `inline|on-demand` tier, sha256 and path of the stored body), `grok-bots/shared/context-block.md` (handoff check, plus the gate core for Change Analyst, Security and Builder, loaded once per conversation and referenced from each definition), and `npm run skills:manifest` (regenerate; `-- --check` runs in CI and fails on a stale manifest, a hash that differs from its body, a skill without a manifest line, or a stale context-block pin; `-- --repin` after re-reading the block). Authored fields live in `grok-bots/skills.authoring.json`. FDE keeps its four customer skills inline; all other bodies load on demand. handoff.v1 gains an optional, backward-compatible `skillSha` (validate-handoff rule 17, `skillShaMismatch` in `@releasedesk/core`): a mismatch against the receiver's manifest is `skill_sha_mismatch`. Personas and onboarding messages point at the block and manifest. No live bot changed by this PR.
- Public Release Desk summary for intake.vishalmathur.org (`/desk`, `GET /api/desk-summary.json`): stages and counts only, opaque `Request N` labels, no names, prices, findings, links or paths. The box publishes it with `apps/intake-cloudflare/scripts/desk-summary-publish.mjs` (dry run by default) to the signed `POST /api/desk-update.php` (purpose key `desk-summary`, 300 s window, newer-only replay guard, 30/10 min rate limit, strict schema). New D1 migration `0002_desk_summary.sql`. Not deployed; see `apps/intake-cloudflare/DESK-SUMMARY.md`.
- `npm run merge:risk` classifies a PR or file list against `governance/merge-risk.json` (low / medium / high). A PR takes the highest file tier; unknown paths default to medium. High-risk gate, finance, auth, CI, and deploy changes wait for Vishal. After two failed remediation rounds, stop and ask a human. Advisory only — not a required CI check. `--pr` applies a `ci.yml` test-only carve-out (medium) and upgrades intake/FDE worker diffs to high when they touch webhook-key, auth, Bearer, or secret handling lines.
- `npm run customer:request` appends or updates a customer-store `requests[]` row via `upsertRequest` when Lead opens a request (`--customer`, `--request`, `--pid`, optional `--store`). Re-running the same request is idempotent. Lead's `public-intake-relay` and `open-request` skills run the CLI after opening. FDE counts these rows as `storeRequestCount`.

### Changed
- Bot skills synced to the live bots: the 16 repo skill copies now match the live skill bodies exactly (advance-stage, check-compliance, customer-requirements-doc, discovery-and-scope, draft-proposal, estimate-change, finance-estimate, gather-requirements, launch-cursor-build, open-request, public-intake-relay, public-status-update, read-code-scoped, request-requirements, scoped-remediation, security-review). Durable repo copies added for the live-only skills customer-conversation, customer-onboarding, customer-signup, verify-repo (FDE), resume-customer-repo-setup (Builder) and cloudflare-pages-deploy-via-connector (`grok-bots/shared/skills/`). Onboarding messages re-embed the synced skills.
- One shared `validate-handoff` (`grok-bots/shared/skills/validate-handoff.md`) replaces the six per-bot copies and `grok-bots/skills/validate-handoff.skill.md`. One shared `raise-human-gate` with per-gate sections (Security partner, Finance partner, Customer sponsor, Release manager) replaces the per-bot copies and the live `raise-human-gate-2` and `raise-human-gate-change-analyst` split. Definitions point at them with `source`; `catalog.json` lists `sharedSkills`.
- Lead and Builder text says 2 automatic fix rounds by default (hard ceiling 3 stays in the schema), matching the remediation controller and merge-risk.
- Intake bot retired from the repo pack: removed from `catalog.json` `appOnlyBots` and from FDE's persona and definition. The public site `apps/intake-cloudflare` and FDE's front door are unchanged.
- The remediation controller defaults to 2 autonomous rounds before escalation, matching the merge-risk failure threshold. The hard ceiling remains 3 if a trusted caller sets it.

### Fixed
- `npm run grok:estimate` and `grok:release-evidence` resolve the monorepo root and build `@releasedesk/core` when `dist/index.js` is missing, so Change Analyst can run them from any working directory. The wrapper is `.mts` so tsx loads it as ESM even when the launch cwd has no `"type": "module"` package.json.
- Usage writers default to `/workspace/releasedesk-log` when `RELEASEDESK_LOG_DIR` and `RELEASEDESK_REPORT_DATA_DIR` are unset, so bots record `usage.v1` without an environment change. A failed write is still skipped.
- Token-cost history ignores unsized rollups and drops predictions more than 3× the median, so a large run such as REQ-2026-0001 cannot dominate the estimate.

### Added
- Always-on per-request token costing (`usage.v1`) and `npm run usage:report -- --request <id>`. Measured Grok API `usage` fields are recorded beside the Release Desk Log; Grok Bot turns are a labelled message/turn proxy. The xAI Management API (`POST /v1/billing/teams/{team_id}/usage`, team id from `GET /auth/management-keys/validation`) is the authoritative actual cost, reconciled against per-call records. A token/cost estimate (`estimatedTokens`, `estimatedCostUsd`, `basis`) is computed at estimation from scope counts and, when present, past rollups; until then it is marked `heuristic v0`. This path does not turn on `RELEASEDESK_DELIVERY_REPORT` or `RELEASEDESK_XAI_USAGE_RECONCILE`. Pricing: https://docs.x.ai/developers/pricing (checked 2026-11-30).
- `npm run fde:frozen-sync` copies a relay-frozen conversation draft byte-for-byte to `/workspace/releasedesk-state/fde-conversations/<requestId>.json`, verifies sha256, and never prints the draft or the bearer key. `--watch` polls a local queue of request IDs; the relay has no list-frozen endpoint, so new IDs are not discovered automatically.

### Changed
- Responses API is the default for Change Analyst `npm run grok:estimate` and Lead `npm run grok:release-evidence`. Set `RELEASEDESK_RESPONSES_API=0` to opt out. A Responses error falls back once to chat-completions. `usage.v1` still records Responses `input_tokens` / `output_tokens` (and chat-completions `prompt_tokens` / `completion_tokens` on fallback). `GROK_MODEL` and `RELEASEDESK_RESPONSES_MODEL` are unchanged. Release Intelligence, OWASP review, Intake, and specialist `grokComplete` stay on chat-completions. Delivery-report and usage-reconcile flags stay off.
- Release Intelligence, OWASP review, specialist `grokComplete` (Change Analyst enrichment, Standards, Security, Builder), red-team probes, the Intake worker and the FDE relay clarifier are Responses-first with one chat-completions fallback; `RELEASEDESK_RESPONSES_API=0` opts out. Token telemetry reads Responses `input_tokens` / `output_tokens`; `usageContext` records `usage.v1`. These callers stay on `GROK_MODEL` for Responses too unless `RELEASEDESK_RESPONSES_MODEL` is set explicitly. The Intake worker and FDE clarifier keep their configured model on Responses. Needs a deploy of those two workers to take effect.
- Retired the Intake bot as a runtime dependency. FDE is the public front door. `/api/intake.php` stays a 410 stub. Handoff no longer accepts `intake` as an actor or the `intake-request` / `public-status` kinds. The Lead-owned process stage is still named intake.

### Added
- Quotes show two parts: unchanged catalogue human effort (INR) and Grok API token cost (USD). Billed cost is used when reported; otherwise a labelled estimate from the public price table at https://docs.x.ai/developers/pricing (checked 2026-11-30). A step with no recorded tokens is shown as not run. Existing posted quotes are not re-priced.
- Collections search accepts `--query-file` so visitor or FDE text is never placed on a Shell command line. The live form path still must not `knowledge:search` the card's ask (F1).

### Changed
- Lead's `npm run grok:release-evidence` sets `RELEASEDESK_RESPONSES_API=1` only in that child process, so the Responses path can run without putting the flag in `box-secrets.json` or the box environment. Deterministic release conditions stay authoritative. The flag is not set in the host store, and `GROK_MODEL` / `RELEASEDESK_RESPONSES_MODEL` are unchanged.
- `npm run knowledge:search` sets `RELEASEDESK_COLLECTIONS_ENABLED=1` (and the collections map file when present) only in that child process, not in the host secrets store or the parent environment.

### Fixed
- KYC and Release Desk dev servers render with Tailwind 4's PostCSS plugin, and the dev server accepts a browser on 127.0.0.1.

### Security
- Public intake: purpose-separated HMAC keys, failed-auth-only envelope throttling, 24 h retention with a scheduled purge, contact email kept out of the Lead envelope, fixed public 503s, status token only in a POST body, and a typed extract that leaves free text quarantined (SEC-INTAKE-20261128 F1, F3–F12).
- Site assistant: IPv6 /64 and daily cap, a separate chat key with no fallback, draft validation, injection logging, client assistant turns dropped, a server-derived abuse id, wider redaction, and an in-widget AI disclosure (G1–G7).
- Follow-ups: salted contactRef, markdown and bare-domain filtering, a shared signing vector, a strict repo verifier, and Python intake tests in CI. Pages does not use Cron Triggers; the 24 h purge runs on API traffic.
- Merged `INTAKE_SUBMISSIONS_PAUSED` from main. A pause refuses new cards and visitor messages, and still leaves chat limits, markup filtering, status reads, and the retention purge in place.
- Validate-handoff again rejects a message from Intake that is not addressed to Lead (`intake_only_to_lead`). A missing or short `CONTACT_REF_SALT` refuses the card before any submission or outbox row is written.

### Added
- Intake: enhancement requests need a verified repository. The form asks first, the server checks GitHub (or HTTPS reachability for other hosts) and returns 422 without one; access steps and an "I've granted access" re-check for private repos.
- Agile process files: PR and issue templates (user story, bug, ER with Given/When/Then), CODEOWNERS, Definition of Ready and Done, working agreement, CONTRIBUTING (trunk-based, conventional commits), SECURITY, labels, dependabot.
- OWASP review on every pull request to main: 26 controls, rule-based selection, exception-only human review (#46).
- release-intel v2: grounded blockers, injection fencing, billed cost, fault-injection tests (#44).
