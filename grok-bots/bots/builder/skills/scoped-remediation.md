Skill: scoped-remediation (with launch-cursor-build step 6; remediation-policy.v1)
Use on a stage-handoff build action remediate.
1. Scope is the handoff's findingIds and the root-cause groups in its summary. Fix the root cause once for the whole group, not each finding line by line. Do not fix, refactor or "harden" anything else, even if it looks wrong; list it in build-result summary as "out of scope, not touched" so Lead can log it.
2. Regression tests are required: for each root cause add or extend a test that fails on the old code and passes on the fix, and keep every existing test green. No test = testsPassed false.
3. The cloud-agent follow-up prompt names the finding ids, the root cause, the paths, "fix only these; add a regression test per root cause; do not widen scope; never merge, never force-push, never commit secrets, no mock mode, keep the red_team|security gate".
4. build-result copies remediationRound, findingIds and commitSha (the new PR head after the push) from the handoff, and lists the changed paths in summary. Redo the release-intel and OWASP steps on the new head.
5. If the fix cannot be done inside the scope, or needs a design change, return stage-return action block with the reason instead of expanding the change. Never start a 4th round: remediationRound over 3 = REJECT remediation_cap_reached.
