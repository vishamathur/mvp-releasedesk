# Public Release Desk summary (`/desk`)

**Status: code only. Not deployed.** Nothing in this change touches Cloudflare, D1, DNS, secrets or the live site.

A public, stages-and-counts-only view of the Release Desk at `https://intake.vishalmathur.org/desk` (also `/desk.html`).
It replaces nothing: the private "Release Desk status" Page stays the internal dashboard.

## What is public (allowlist)

`GET /api/desk-summary.json` returns `desk-summary.v1`:

| Field | Values |
|---|---|
| `generatedAt` | ISO UTC time the box built the summary |
| `requests[].label` | `Request 1` … `Request N`, ordinal by `openedAt`. Never the request id. |
| `requests[].type` | `ER` or `NC` |
| `requests[].stage` | one of `intake, discovery, scope, estimation, proposal, finance-approval, repo-setup, security-compliance-approval, build, test-gate, release-gate, done, rejected, other` |
| `requests[].status` | one of `in-progress, waiting-on-gate, waiting-on-requester, blocked, done, rejected` |
| `requests[].daysInStage` | integer 0–3650 or `null` |
| `requests[].customer` | OPTIONAL customer legal or display name, only if it matches the strict name rule (letters, spaces and `' & ( ) . , -`; 3 to 60 chars; no digits, `@`, `:`, `/` or domain-like text). Taken from the state file's `customer.name` or `customer.legalName`, else the public customer directory by `customerId`. Used by `/dashboard` only; `/desk` does not show it. |
| `requests[].timeline` | OPTIONAL, derived by the publisher from `/workspace/releasedesk-log/REQ-*.jsonl` (probe, usage and no-request files are never read): `handoverCount`, `handovers` (up to 14 distinct hops `[atUTCminute\|null, from, to, kind, stage\|null, times]`, enums only), `gates` (up to 8 `[at, gate, decision, "Vishal"\|"rule:<id>"\|"Other"]`), `events` (up to 6 merges or deploys), `anomalies` (count of log entries with a non-empty anomalies list, after corrections). No summary, verbatim reply, thread id, hash, URL or cost. Kept under the 16 KB publish cap by trimming the oldest hops. |
| `requests[].openBlockers` | counted open release blockers, integer 0–999 or `null` (unknown) |
| `totals` | computed by the site from the rows (the publisher cannot set totals) |

There is no free-text field anywhere, so customer names and ids, repo names, quotes and prices, findings, gate notes,
verbatim replies, people's names, URLs and file paths cannot be published. Request ids are replaced with ordinal labels
so a visitor cannot list other customers' references (each visitor already knows their own id; the list must not reveal others).
Labels can shift if a state file is removed; that is accepted for a public counts view.

## How it works

```
box: /workspace/releasedesk-state/REQ-*.json
  -> scripts/desk-summary-publish.mjs   sanitize (allowlist) -> validate (same function as the site) -> sign -> POST
  -> POST /api/desk-update.php          rate limit 30/10 min/IP -> 16 KB cap -> HMAC (purpose "desk-summary", ±300 s)
                                        -> strict schema (exact keys, enums, bounded ints) -> store if generatedAt is newer
  -> D1 table desk_summary (one row)
  -> GET /api/desk-summary.json         re-validated on the way out, Cache-Control: public, max-age=30, no CORS headers
  -> /desk.html + desk.js               same-origin fetch, textContent only, refresh every 60 s while visible
```

Signing reuses the site's existing master secret (`LEAD_HMAC_SECRET` Pages secret; on the box the same value as Lead's
signing key file). The worker derives a separate purpose key `k = HMAC(master, "releasedesk-intake/desk-summary/v1")` and
checks `X-Intake-Signature = hex HMAC(k, "desk-summary.v1." + ts + "." + rawBody)`. A Lead `lead-to-site` signature does
not verify here and vice versa. Replay: the timestamp window is 300 s and `generatedAt` must be strictly newer than the
stored one (an identical re-send is a no-op `duplicate`), so an old summary cannot be replayed over a newer one.

## Publisher

```
node apps/intake-cloudflare/scripts/desk-summary-publish.mjs --dry-run            # prints payload + public view; no key, no network
DESK_HMAC_MASTER_FILE=<path to master secret file> \
  node apps/intake-cloudflare/scripts/desk-summary-publish.mjs --publish          # prints only {published, httpStatus, error, requests, generatedAt}
```
Options: `--state-dir DIR` (default `/workspace/releasedesk-state`, or `RELEASEDESK_STATE_DIR`), `--url` (default
`https://intake.vishalmathur.org`, must be https). The key is read from `DESK_HMAC_MASTER_FILE` or
`RELEASEDESK_INTAKE_HMAC_SECRET` and is never printed.

**Preferred (no key on the box):** `npm run desk:publish` commits the payload to branch `desk-publish`; the `desk-sign-publish`
workflow publishes it with GitHub OIDC. `--publish` above remains the HMAC fallback and works only while the site's
`HMAC_FALLBACK` is on. See `docs/ops/desk-signing.md`.

## Deploy runbook (each step needs Vishal's go; none is done by this change)

1. **Review and merge** this PR after the required checks (`test`, `intel`, `review`).
2. **Create the table** in the live D1 database (one new table; no existing table is touched):
   `npx wrangler d1 execute vishalmathur-intake --remote --file apps/intake-cloudflare/migrations/0002_desk_summary.sql`
   (The live database has no `d1_migrations` tracking table, so prefer `execute --file` over `migrations apply`.
   0001 is all `IF NOT EXISTS`, so `migrations apply` would also be safe.)
   Until this runs, `GET /api/desk-summary.json` answers 503 and the page says the summary is unavailable.
3. **Deploy** from a tagged `main` commit: `node apps/intake-cloudflare/scripts/build.mjs` then
   `npx wrangler pages deploy apps/intake-cloudflare/dist --project-name vishalmathur-intake --branch main`
   (or the `--inline-static` Direct Upload used before). Note: production currently runs an older `main`; deploying ships
   every change merged since then, not just this one.
4. **No new secret or variable.** `LEAD_HMAC_SECRET` already exists on the Pages project.
5. **First publish from the box:** run `--dry-run`, check the payload, then `--publish` once. Verify
   `curl -s https://intake.vishalmathur.org/api/desk-summary.json` and open `https://intake.vishalmathur.org/desk`.
6. **Routine:** a box routine every 15 minutes that runs `--publish` from an up-to-date `main` checkout. 15 minutes is
   well under the 30-per-10-minutes limit; the page flags data older than 30 minutes as possibly out of date.
7. Optional, separate change: link `/desk` from the home page.

**Rollback:** redeploy the previous Pages deployment (the table is inert without the routes). To unpublish data only:
`DELETE FROM desk_summary;` on the D1 database, and stop the routine.


## Live dashboard (`/dashboard`)

Static `dashboard.html`, `dashboard.js`, `dashboard.css`: reads the same feed on load and every 60 s, groups requests by customer name into stage columns, shows `Live · updated <generatedAt in IST>`, and links to public GitHub files and PRs. No new secret or binding. `/desk` stays anonymous.

## Dashboard v2 optional fields

- Row `usage`: `[tokens, microUSD]`, two bounded integers read from the box's `usage-rollup-<id>.json` (actual tokens and billed cost). Omitted when no rollup exists.
- Timeline `consults`: up to 8 `[specialist, startAt, endAt|null]` spans (`change-analyst`, `standards`, `security`; UTC-minute times) pairing Lead's consult with the specialist's return.
- Timeline `remediationRounds`: highest logged repair round (0 to 9).

All three are optional, strictly validated, and fit inside the existing 16 KB body cap (the live payload is about 13 KB).
