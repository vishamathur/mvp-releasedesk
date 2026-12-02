# Per-request usage and cost (usage.v1)

Always-on token costing for every Release Desk request. Independent of `RELEASEDESK_DELIVERY_REPORT` and `RELEASEDESK_XAI_USAGE_RECONCILE` (those flags stay off). Records are numbers and IDs only: no customer or spec prose (F1).

```
npm run usage:report -- --request REQ-2026-0005
npm run usage:report -- --request REQ-2026-0005 --criteria 8 --waves 2 --files 12
npm run usage:report -- --criteria 8 --waves 2 --files 12
```

## What is real versus a proxy

| Source | What is recorded | Status |
|---|---|---|
| xAI Management API `POST /v1/billing/teams/{team_id}/usage` | Authoritative actual tokens (`units`) and USD, grouped by `unit_type`, model (`description`), and `api_key_id` (LEAD, CHANGE_ANALYST, COLLECTIONS, NORTHWIND, …) | Real. Team id comes from `GET /auth/management-keys/validation` (`scopeId` when `SCOPE_TEAM`). The usage key needs `team-token:endpoint:BillingRead`. `XAI_TEAM_ID` is not set or invented. |
| xAI inference `usage` on each Grok API response (`prompt_tokens`, `completion_tokens`, `cached_tokens`, `reasoning_tokens`, `cost_in_usd_ticks`) | Per-call `usage.v1` lines (FDE Collections search, Change Analyst Responses loop when that path runs, and any caller that passes `usageContext`) | Real, when the API returns the fields. Missing fields stay null, never 0. `costUsd` is a price-table estimate; `billedUsd` is only from `cost_in_usd_ticks`. |
| Price table | `https://docs.x.ai/developers/pricing` (checked 2026-11-30), in `GROK_PRICE_TABLE` | Estimate, never a bill. |
| Grok Bot app turns (Lead, Change Analyst, FDE, Standards, Security, Builder) | Message and turn counts from the request log | Proxy, labelled `measurement: "proxy"`. The app does not expose per-request token usage. |
| Cursor cloud agents | Not metered here unless a future measured `usage.v1` line is appended | Unreported until recorded. |
| Delivery-report `delivery-usage.v1` and `RELEASEDESK_XAI_USAGE_RECONCILE` | Already defined; still flag-gated and unused by this rollup | Left off, as requested. |

## Storage

`${RELEASEDESK_LOG_DIR}/usage-<requestId>.jsonl` (falls back to `RELEASEDESK_REPORT_DATA_DIR`, then to `/workspace/releasedesk-log` when both are unset). Closed reports also write `usage-rollup-<requestId>.json` (counts and actuals only) so later estimates can use history.

## Estimate (heuristic v0)

Until at least three closed rollups exist, the estimate is:

`tokens = 40000 + 20000*criteria + 60000*waves + 6000*files`

priced as grok-4.3 with a 70% input / 30% output mix (20% of input cached). The `basis` field always says `heuristic v0` until usable history exists, then `history n=N` (blended 50/50 with the heuristic while n < 3). Rollups with no recorded scope (criteria, waves and files all 0) are ignored, and scaled predictions more than 3× the median (or less than one third) are dropped so a single huge run cannot dominate. Pass counts only; this path never reads requirements text.

## Reconcile

Management API actuals for the request's time window (hourly IST buckets) are the authority. Per-call `usage.v1` lines attribute spend to the request. Usage by other requests in the same hour remains in the unattributed remainder. Bot-turn proxies are not included in token totals.

## Skill additions

Do not edit skills in this PR. Proposed text is in the pull request body and in the "Skill additions" section of the implementing notes for Lead / Change Analyst.

## Recording usage from any adapter caller

Set `RELEASEDESK_REQUEST_ID=<REQ-...>` and `RELEASEDESK_USAGE_ACTOR=<actor>` (optional `RELEASEDESK_USAGE_STAGE`) in the environment of a harness run, and every Responses call made through `responsesFirstFetch` appends a `usage.v1` line. Unset, nothing is written (customer repo CI). The saved per-request rollup pairs measured tokens with measured billed cost, not with the team-wide Management API total.
