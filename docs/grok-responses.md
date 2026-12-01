# Responses API and function calling (Release Desk V2)

Two use cases: Change Analyst commercial estimation and Lead release readiness. The Responses path is on by default. Set `RELEASEDESK_RESPONSES_API=0` to opt out. A Responses error (HTTP, timeout, or network) falls back once to chat-completions with the same allowlisted tools; `GROK_MODEL` (default grok-4.3) is used only for that fallback. Do not put the flag in `/home/box/agent-data/box-secrets.json`. The host injects secret names only, not feature flags. `GROK_MODEL` and `RELEASEDESK_RESPONSES_MODEL` are unchanged. Existing Chat Completions callers (Release Intelligence, OWASP review, Intake, specialist `grokComplete`) are not migrated.

| Flag / env (names only) | Default | Effect |
|---|---|---|
| `RELEASEDESK_RESPONSES_API` | on (`1` when unset) | `0` opts out of the two use cases. Any other value, including unset, calls `POST https://api.x.ai/v1/responses`, with chat-completions as a fallback on error. |
| `RELEASEDESK_RESPONSES_MODEL` | `grok-4.6` | Must be grok-4.6 or later (enforced). Repo default `GROK_MODEL` stays grok-4.3 |
| `RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST` | unset | Use case A key. Shared `XAI_API_KEY` / `GROK_API_KEY` are never read |
| `RELEASEDESK_GROK_API_KEY_LEAD` | unset | Use case B key |
| `RELEASEDESK_REQUIRED_CHECKS` | unset | Optional comma list of check names that must be present and green |
| `RELEASEDESK_REPORT_DATA_DIR`, `RELEASEDESK_LOG_DIR` | unset | Ledger, cache and `usage-<id>.jsonl` (delivery-usage.v1) folder; Release Desk Log |

API shapes confirmed against https://docs.x.ai/developers/rest-api-reference/inference/responses and https://docs.x.ai/developers/tools/function-calling (`tools[{type:"function",name,description,parameters}]`, `function_call` output items, `function_call_output` + `previous_response_id`).

## A. Change Analyst: commercial estimation (`npm run grok:estimate`)
grok-4.6 reads the approved FDE requirements and calls `get_service_catalogue`, `calculate_estimate`, `validate_commercial_policy`. They call the existing deterministic engine in `apps/intake-cloudflare/src/worker.mjs` (`cataloguePublic`, `financePriceOption`, `financeEstimate`, `financePolicy`), the same code as `/api/finance-estimate`. Nothing is duplicated. Pid, urgency and stated budget are bound by code, not Grok. The output estimate and recommendation come from the engine; Grok's text is interpretation only. finance-approval stays with Vishal.

## B. Lead: release readiness (`npm run grok:release-evidence`)
The script is on by default (the wrapper still sets `RELEASEDESK_RESPONSES_API=1` in the child unless the environment already has `=0`). Direct `tsx scripts/grok-function-calling.ts release-evidence` is also on unless the flag is `0`. Leave `box-secrets.json` alone.

Code collects one snapshot for the request, approved scope and commit SHA: GitHub check runs (`gh api repos/<repo>/commits/<sha>/check-runs`, read-only, no shell), the finding ledger, Standards' latest return and the human gate decisions. Code evaluates the mandatory conditions (scope recorded, SHA is the latest build, checks green, no critical/high finding left open, Standards 0 blockers, finance and security-compliance approved). Those deterministic conditions stay authoritative. grok-4.6 reads the snapshot through `get_pr_checks`, `get_security_findings`, `get_standards_result`, `get_approval_status` (arguments must match the bound request and SHA) and explains it. If the API fails, keep the printed `evaluation.conditions` and invent no findings, checks, or approvals. Builder keeps release-gate; Vishal merges.

## Controls
Allowlisted tools, zod-validated arguments, read-only handlers, at most 6 tool calls (4 for B), 4 model turns (3 for B), `max_output_tokens` 1500 and a 40k-token stop per run. Every request carries `guidelines` and a hashed `safety_identifier`; 400/422 stops without an answer. Inputs are treated as untrusted data. Unchanged input/evidence (same hash) reuses the cached result with no new call. Every Responses or fallback chat-completions call is recorded as a measured `delivery-usage.v1` line (tokens, response id, tool names) and as `usage.v1` (from `usage.input_tokens` / `usage.output_tokens` on Responses, or `prompt_tokens` / `completion_tokens` on chat-completions).
