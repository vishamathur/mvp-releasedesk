# Changelog

Notable changes to the Release Desk harness. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Entries name the pull request.

## [Unreleased]

### Added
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
- FDE customer-conversation endpoint in the repo only (`npm run fde:conversation`): ingest an untrusted conversation and commit a hashed `fde-requirements.v1` JSON revision. HTTP POSTs require `INTAKE_WEBHOOK_KEY` if set, otherwise `LEAD_WEBHOOK_KEY` (bearer by default). `listen` still binds 127.0.0.1 only. The live site still posts to Intake's webhook; this does not reroute or remove Intake.
- Intake: enhancement requests need a verified repository. The form asks first, the server checks GitHub (or HTTPS reachability for other hosts) and returns 422 without one; access steps and an "I've granted access" re-check for private repos.
- Agile process files: PR and issue templates (user story, bug, ER with Given/When/Then), CODEOWNERS, Definition of Ready and Done, working agreement, CONTRIBUTING (trunk-based, conventional commits), SECURITY, labels, dependabot.
- OWASP review on every pull request to main: 26 controls, rule-based selection, exception-only human review (#46).
- release-intel v2: grounded blockers, injection fencing, billed cost, fault-injection tests (#44).
