# Resume a partial customer repo setup

Use this when `npm run customer-repo` created the repo, then stopped. The usual cause is that `XAI_MANAGEMENT_API_KEY` or `XAI_TEAM_ID` wasn't loaded. A plain rerun refuses once the repo exists, and you must never delete, rename or recreate the repo to get around that.

The owner said on 5 Dec 2026: "Get it on your own". So don't ask the owner for the key. Use the saved files.

1. **Confirm what landed.** Run `gh repo view <repo> --json visibility,url,defaultBranchRef`, `gh variable get RD_PAGES_PROJECT -R <repo>`, `gh secret list -R <repo>`, and the branch protection check on main. A 403 there is recorded as `unavailable-free-plan`. Also check that the request state file has `target` and that the audit log has a line for this request.
2. **Load the key without showing it.** The saved files are `/workspace/releasedesk-secrets/xai-management-api-key` and `/workspace/releasedesk-secrets/xai-team-id`. Pass them inline for this one run only, for example `XAI_MANAGEMENT_API_KEY="$(cat <file>)" XAI_TEAM_ID="$(cat <file>)" node ...`. Never echo, cat to the terminal, log or paste the values. If either file is missing, stop and tell the owner.
3. **Run only the missing steps.** These are some of: mint-key, set the repo secret `RELEASEDESK_GROK_API_KEY_LEAD`, customer-record, request-target, and the audit line. Use the script's own exported functions, or a temporary copy of the script with the steps that already ran (create, protect, labels, RD_PAGES_PROJECT) skipped. Delete the temporary copy afterwards and leave the harness tree clean (`git status` clean).
4. **Customer record.** If the record holds a single repository and another open request still builds in the old repo, don't overwrite it. Skip that step and report it as skipped, because the request's own `target` in the state file carries the build target.
5. **Verify.** `gh secret list` shows `RELEASEDESK_GROK_API_KEY_LEAD` (name only), the state file has `target {repository, baseRef, source}`, and the audit line is appended.
6. **Report to Lead** with a consult return (priority true) and cc Release Desk Log (priority true). Include the repo URL, the protection value, the `RD_PAGES_PROJECT` value, the key id (never the key), the secret name, the target, the customer-record outcome and the audit line. If any step failed, give the verbatim error.

Never:
- print a secret;
- create, rename, reassign or delete a repo;
- start a build or cloud agent;
- touch Cloudflare;
- edit pid.state approvals to make the script pass.
