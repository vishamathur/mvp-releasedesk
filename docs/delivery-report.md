# Delivery completion report (delivery-report.v1)

Lead's report at the end of every PID-ER or PID-NC request. Code builds it from records Release Desk already keeps. It makes **no LLM call**.

| Flag / env (names only) | Default | Effect |
|---|---|---|
| `RELEASEDESK_DELIVERY_REPORT` | off | `1` turns on the Desk page `/delivery/<requestId>`, `GET /api/delivery/<requestId>` and `npm run report:delivery -- <requestId>` |
| `RELEASEDESK_LOG_DIR` | unset | Release Desk Log JSONL folder (already used by `/handoff`) |
| `RELEASEDESK_REPORT_DATA_DIR` | unset | `ledger-<id>.json` (remediation-ledger.v1), `acceptance-<id>.json` (acceptance v1 report), `usage-<id>.jsonl` (delivery-usage.v1), optional `meta-<id>.json` `{customer, application}`. Reports are written here |
| `RELEASEDESK_XAI_USAGE_RECONCILE` | off | `1` queries the xAI Management API usage endpoint for the request window |
| `RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE`, `XAI_TEAM_ID` | unset | Dedicated server-side management key for usage reads (never the shared `XAI_MANAGEMENT_API_KEY` used to mint keys). Needed only for reconciliation |
| `RELEASEDESK_XAI_KEY_ROLES` | unset | Optional `<apiKeyId>=<role>,…` map so team usage can be split by role key (key ids, never keys) |

## Fields

Customer and application, request ID and type, approved scope refs (`scope:` / `fde:` / `catalogue:` / `finance:` artifactRefs) and the finance-approval decision, acceptance criteria, start (first log line) and completion (release-gate approved) timestamps and duration, requirements verified, tests (build-result `testsPassed` / `testsSummary`, acceptance totals and coverage), security findings and remediation rounds (finding ledger), outstanding risks and exceptions (open or deferred findings, log anomalies), human approvals, final PR and commit SHA.

## Consumption

One line per source: FDE, Intake, Lead, Change Analyst, Standards, Security, Builder, Cursor cloud agents, Release Intelligence, OWASP reviews, Collections retrieval, Responses API. Each line shows input, output, cached, reasoning and total tokens, model, API calls, billed cost (only `usage.cost_in_usd_ticks`), price-table estimate (never a bill), remediation tokens, and a basis:

- **measured**: from API `usage` on the response (`delivery-usage.v1` lines with `measurement: "measured"`, e.g. from `usageRecordFromTelemetry`).
- **estimated**: counts a bot or Cursor reported (Builder `buildTokensUsed`, ledger round totals) or a heuristic.
- **unreported**: nothing recorded. Shown as "unreported", never 0.

Totals are kept apart for the Grok API, the Grok Bot app and Cursor.

No double counting: total = reported `total_tokens` (else input + output); cached and reasoning are never added on top; repeated lines for one response id are dropped; a retry counts as its own call and is flagged; ledger review totals are used only when no per-call review records exist; Builder tokens are one value per round.

Budget compares recorded remediation tokens with the handoff `budget.tokenBudget`.

## xAI Management API

`POST https://management-api.x.ai/v1/billing/teams/{team_id}/usage` (units and usd, grouped by `unit_type`, `description`, `api_key_id`, IST day buckets). Team usage cannot be tied to one request, so it is shown as a team-wide window figure beside the request's own telemetry and never added into it. Give the management key the least access xAI allows for billing reads. A missing key, an error or a timeout (8 s) shows "unavailable" and never blocks the report.

## Live log field adapter

The host Release Desk Log writes `timestampIST`, `kind`, `process`, and `version`. The canonical `LogLine` schema uses `at`, `event`, `pid`, and `pidVersion`. `parseJsonl` (used by `loadDeliveryReport` and `readLogDir`) runs a documented adapter in `packages/releasedesk-core/src/handoff/live-log.ts` so both shapes are accepted. Canonical fields win when both are present. `process` values `pid-er` / `pid-nc` are normalized to `PID-ER` / `PID-NC`. Live `kind` values are mapped to `event` (for example `stage-transition` → `transition`, `build-result` → `received`); the original `kind` is kept and, when `message` is absent, copied into `message` along with delivery fields such as `prUrl`, `testsPassed`, and `head` (as `commitSha` when `commitSha` is missing). Extra host fields are not stored on the canonical line. This adapter does not turn on `RELEASEDESK_DELIVERY_REPORT`.

Lead runs `npm run report:delivery -- <requestId>` after status is already done. If the report cannot be produced, the command prints `Delivery report not produced: …` and exits 0 so delivery is not blocked.
