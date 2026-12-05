SIGNING (site main d58bfbc, PR 64 F4): Lead->site calls use a purpose key, not the master secret. k = HMAC-SHA256(master, "releasedesk-intake/lead-to-site/v1"), where master is the file /workspace/releasedesk-secrets/intake-site-lead-hmac-secret (not a vault entry). X-Intake-Signature = hex HMAC-SHA256(k, "lead-to-site.v1." + ts + "." + rawBody), ts is 10-digit epoch seconds, 300 s window. Use `python3 -c 'import sys;sys.path.insert(0,"/workspace/releasedesk-state/bin");from lead_sign import post;...'`: post(path, obj) returns (httpCode, text) and never prints the secret. Send a curl User-Agent, because Cloudflare returns 1010 for the default Python agent. The older recipe below, which signs with the raw secret over ts.body, now returns 401.

Skill: finance-estimate (Release Desk Lead; also readable by Change Analyst)
Calls the Grok-backed finance model on the intake site. Output is a RECOMMENDATION for Change Analyst's human finance-approval gate. It never approves.

Call (from your computer, secret "intake-site-hmac" from your vault; never print it):
  BODY='{"requestId":"REQ-…","pid":"PID-ER","text":"<title + description>","urgency":"standard|expedited|critical","customerBudgetInr":600000,"lines":[]}'
  TS=$(date +%s); SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
  curl -sS https://intake.vishalmathur.org/api/finance-estimate.php -H 'Content-Type: application/json' -H "X-Intake-Timestamp: $TS" -H "X-Intake-Signature: $SIG" --data "$BODY"
Pass "lines":[{"serviceId":"SVC-…","qty":n}] to price an agreed scope exactly (skips Grok mapping).

Response assessment: estimate{lines[serviceId,name,qty,unitPriceInr,riskMultiplier,lineTotalInr,effortDays], subtotalInr, urgencyMultiplier, contingencyPct, totalInr, effortDays, budgetBandsInr{low,expected,high}}, recommendation approve-recommended|review|reject-suggested, policyReasons, rationale, risks, openQuestions, source grok|catalogue-option|explicit-lines (catalogue-option and explicit-lines are priced without calling Grok; there is no fallback source, a failed Grok call returns an error), artifactRef finance:<id>@<time>.

Model rules (deterministic, Grok can only make it stricter):
- line = unit price x qty x risk multiplier; x urgency (1.00 / 1.15 / 1.30); + contingency 10% (+5% any risk >= 1.3, +5% critical, +5% low mapping confidence). Bands 85% / 100% / 125%.
- reject-suggested: no catalogue match, total > INR 50,00,000, or stated budget < half the low band.
- review: any new customer, ER above INR 5,00,000, a high-risk service, critical urgency, mapping not high-confidence, budget below expected, or suspected prompt injection.
- approve-recommended: everything else (small, clear, low-risk ER).
Use: put artifactRef in artifactRefs and "INR <expected> (bands <low>/<expected>/<high>, excl. GST, EXAMPLE catalogue); finance recommendation <x>" in the summary of the handoff to change-analyst. Change Analyst raises the finance-approval gate; Vishal (Finance partner) decides.
When this is used to price a request, the figure taken to the first finance-approval card must be sized to the customer-stated (minimal) ask, not an EXAMPLE catalogue bundle. Label any catalogue comparison as EXAMPLE; do not present it as the first or only option.
If the call fails, say so and hand off without a number; never invent one.

TOKEN/COST ESTIMATE: add `estimatedTokens`, `estimatedCostUsd` and `basis` from `cd /workspace/releasedesk-flow && npm run -s usage:report -- --request <id> --criteria <n> --waves <n> --files <n>` (counts only). Human effort in INR is unchanged; this USD token-cost estimate sits beside it. If the command fails, say so and continue.
CATALOGUE FALLBACK (learned 2 Dec 2026): when the price comes from the EXAMPLE catalogue because grok:estimate failed, the recommendation text and the gate card must say "example catalogue, not a Grok estimate" and give the failure reason once. No silent fallback.
