import { describe, expect, it } from "vitest";
import {
  FindingLedgerSchema,
  createLedger,
  deferFinding,
  findingIdFor,
  fingerprintFinding,
  recordObservation,
  type FindingLedger,
  type ObservedFinding,
} from "./ledger.js";
import { assertNotAutoPass, decideRemediation, DEFAULT_REMEDIATION_POLICY, RemediationPolicyConfigSchema } from "./policy.js";

const SHA0 = "a".repeat(40);
const HUMAN = { decidedBy: "Vishal Mathur (Security officer)", at: "2026-11-29T12:50:00+05:30", verbatim: "Defer FND for this release" };
const SHA1 = "b".repeat(40);
const SHA2 = "c".repeat(40);
const SHA3 = "d".repeat(40);

const csrf: ObservedFinding = {
  title: "Missing origin check on submit",
  severity: "high",
  ruleId: "A01",
  path: "apps/intake/submit.mjs:42",
  source: "owasp-review",
};
const secretPath: ObservedFinding = {
  title: "Secret file path in skill",
  severity: "low",
  ruleId: "X01",
  path: "grok-bots/bots/lead/skills/finance-estimate.md:11",
  source: "release-intel",
};
const mediumLog: ObservedFinding = {
  title: "Verbose error message",
  severity: "medium",
  ruleId: "A09",
  path: "apps/intake/errors.mjs",
  source: "security-bot",
};
const lowHeader: ObservedFinding = {
  title: "Missing referrer policy",
  severity: "low",
  ruleId: "A05",
  path: "apps/intake/headers.mjs",
  source: "security-bot",
};

function baseline(findings: ObservedFinding[], tokensUsed: number | null = 1000): FindingLedger {
  return recordObservation(createLedger({ requestId: "REQ-TEST-1", batchId: "B1" }), {
    round: 0,
    commitSha: SHA0,
    findings,
    coverageComplete: true,
    tokensUsed,
  });
}

describe("finding ledger", () => {
  it("gives persistent ids that ignore line numbers and reviewer", () => {
    const a = fingerprintFinding(csrf);
    const b = fingerprintFinding({ ...csrf, path: "apps/intake/submit.mjs:99", source: "security-bot" });
    expect(a).toBe(b);
    expect(findingIdFor(a)).toMatch(/^FND-[0-9a-f]{12}$/);
  });

  it("dedups the same finding reported by two reviewers into one entry", () => {
    const ledger = baseline([csrf, { ...csrf, source: "security-bot", severity: "critical" }]);
    expect(ledger.findings).toHaveLength(1);
    expect(ledger.findings[0]!.sources).toEqual(["owasp-review", "security-bot"]);
    expect(ledger.findings[0]!.severity).toBe("critical");
    expect(ledger.findings[0]!.classification).toBe("baseline");
    expect(ledger.scope.rootCauses).toContain("A01");
  });

  it("closes a finding at the SHA where a covering review stops reporting it", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      findings: [],
      changedPaths: ["apps/intake/submit.mjs"],
      coverageComplete: true,
    });
    const f = ledger.findings[0]!;
    expect(f.status).toBe("closed");
    expect(f.closedAtSha).toBe(SHA1);
    expect(f.introducedAtSha).toBe(SHA0);
    expect(ledger.rounds[1]!.closed).toEqual([f.id]);
  });

  it("never closes a finding on a path a truncated review did not read", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      findings: [],
      coveredPaths: ["apps/other.mjs"],
      coverageComplete: false,
    });
    expect(ledger.findings[0]!.status).toBe("open");
  });

  it("reopens a closed finding with the same id instead of creating a new one", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [], coverageComplete: true });
    ledger = recordObservation(ledger, { round: 2, commitSha: SHA2, findings: [csrf], coverageComplete: true });
    expect(ledger.findings).toHaveLength(1);
    expect(ledger.findings[0]!.status).toBe("reopened");
    expect(ledger.findings[0]!.reopenCount).toBe(1);
    expect(ledger.findings[0]!.closedAtSha).toBeNull();
    expect(ledger.rounds[2]!.reopened).toEqual([ledger.findings[0]!.id]);
  });

  it("classifies new findings as regression, pre-existing or out-of-scope", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      changedPaths: ["apps/intake/submit.mjs", "apps/intake/new.mjs"],
      coverageComplete: true,
      findings: [
        csrf,
        { title: "Open redirect", severity: "high", ruleId: "A10", path: "apps/intake/new.mjs", source: "owasp-review" },
        { title: "Same control elsewhere", severity: "medium", ruleId: "A01", path: "apps/intake/status.mjs", source: "security-bot" },
        { title: "Unrelated module", severity: "high", ruleId: "A06", path: "apps/kyc/pkg.json", source: "security-bot" },
      ],
    });
    const byTitle = Object.fromEntries(ledger.findings.map((f) => [f.title, f]));
    expect(byTitle["Open redirect"]!.classification).toBe("regression");
    expect(byTitle["Same control elsewhere"]!.classification).toBe("pre-existing");
    expect(byTitle["Unrelated module"]!.classification).toBe("out-of-scope");
    expect(byTitle["Unrelated module"]!.status).toBe("deferred");
  });

  it("is append-only by round and validates against its schema", () => {
    const ledger = baseline([csrf]);
    expect(() => recordObservation(ledger, { round: 0, commitSha: SHA1, findings: [] })).toThrow(/append-only/);
    expect(FindingLedgerSchema.safeParse(ledger).success).toBe(true);
    expect(() => deferFinding(ledger, ledger.findings[0]!.id, { round: 0, commitSha: SHA0, reason: " ", ...HUMAN })).toThrow();
    const deferred = deferFinding(ledger, ledger.findings[0]!.id, { round: 0, commitSha: SHA0, reason: "Vishal accepted risk", ...HUMAN });
    expect(deferred.findings[0]!.status).toBe("deferred");
  });
});

describe("remediation policy", () => {
  it("remediates critical/high findings, grouped by root cause", () => {
    const d = decideRemediation({ ledger: baseline([csrf, { ...csrf, path: "apps/intake/status.mjs", title: "Same on status" }]) });
    expect(d.action).toBe("remediate");
    expect(d.builderDispatchAllowed).toBe(true);
    expect(d.remediationBatches).toHaveLength(1);
    expect(d.remediationBatches[0]!.rootCause).toBe("A01");
    expect(d.remediationBatches[0]!.findingIds).toHaveLength(2);
    expect(d.nextRound).toBe(1);
  });

  it("routes medium to a human risk decision and low to the backlog, without a build", () => {
    const d = decideRemediation({ ledger: baseline([mediumLog, lowHeader]) });
    expect(d.action).toBe("await-human-gate");
    expect(d.builderDispatchAllowed).toBe(false);
    expect(d.riskDecisionFindingIds).toHaveLength(1);
    expect(d.backlogFindingIds).toHaveLength(1);
    expect(d.autoPass).toBe(false);
    expect(d.humanSecurityGateRequired).toBe(true);
  });

  it("treats a low hard-coded-secret finding (X01) as must-fix", () => {
    const d = decideRemediation({ ledger: baseline([secretPath]) });
    expect(d.action).toBe("remediate");
    expect(d.blockingFindingIds).toHaveLength(1);
  });

  it("stops at the iteration cap and never treats the cap as a pass", () => {
    let ledger = baseline([csrf, { ...csrf, ruleId: "A03", title: "Injection", path: "apps/intake/q.mjs" }]);
    // Each round fixes nothing new on the touched paths but makes some progress in score terms
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [csrf, { ...csrf, ruleId: "A03", title: "Injection", path: "apps/intake/q.mjs", severity: "medium" }], coverageComplete: true, tokensUsed: 10 });
    ledger = recordObservation(ledger, { round: 2, commitSha: SHA2, findings: [csrf], coverageComplete: true, tokensUsed: 10 });
    ledger = recordObservation(ledger, { round: 3, commitSha: SHA3, findings: [{ ...csrf, severity: "high" }], coverageComplete: true, tokensUsed: 10 });
    const d = decideRemediation({ ledger, config: { maxAutonomousRounds: 3 } });
    expect(d.roundsCompleted).toBe(3);
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("iteration_cap");
    expect(d.builderDispatchAllowed).toBe(false);
    expect(d.autoPass).toBe(false);
    expect(d.humanSecurityGateRequired).toBe(true);
    expect(d.humanReleaseGateRequired).toBe(true);
    expect(d.escalation?.message).toMatch(/NOT passed/);
    expect(() => assertNotAutoPass(d)).not.toThrow();
  });

  it("never auto-passes, whatever the inputs", () => {
    const cases = [
      baseline([]),
      baseline([csrf]),
      baseline([mediumLog]),
      recordObservation(baseline([csrf]), { round: 1, commitSha: SHA1, findings: [], coverageComplete: true }),
    ];
    for (const ledger of cases) {
      const d = decideRemediation({ ledger });
      expect(d.autoPass).toBe(false);
      expect(d.humanSecurityGateRequired).toBe(true);
      expect(d.humanReleaseGateRequired).toBe(true);
    }
    expect(() => assertNotAutoPass({ ...decideRemediation({ ledger: baseline([]) }), autoPass: true } as never)).toThrow();
  });

  it("refuses a cap above 3", () => {
    expect(RemediationPolicyConfigSchema.safeParse({ maxAutonomousRounds: 4 }).success).toBe(false);
    expect(DEFAULT_REMEDIATION_POLICY.maxAutonomousRounds).toBe(2);
  });

  it("escalates at the default cap of 2 autonomous rounds", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [csrf], coverageComplete: true, tokensUsed: 10 });
    ledger = recordObservation(ledger, { round: 2, commitSha: SHA2, findings: [csrf], coverageComplete: true, tokensUsed: 10 });
    const d = decideRemediation({ ledger });
    expect(d.roundsCompleted).toBe(2);
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("iteration_cap");
    expect(d.autoPass).toBe(false);
  });

  it("stops on a security regression and asks to reassess the design", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      changedPaths: ["apps/intake/new.mjs"],
      coverageComplete: true,
      findings: [{ title: "Open redirect", severity: "high", ruleId: "A10", path: "apps/intake/new.mjs", source: "owasp-review" }],
    });
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("escalate");
    expect(d.reasons.find((r) => r.code === "security_regression")?.findingIds).toHaveLength(1);
    expect(d.builderDispatchAllowed).toBe(false);
  });

  it("treats a reopened finding as a regression", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [], coverageComplete: true });
    ledger = recordObservation(ledger, { round: 2, commitSha: SHA2, findings: [csrf], coverageComplete: true });
    expect(decideRemediation({ ledger }).reasons.map((r) => r.code)).toContain("security_regression");
  });

  it("sends reviewer disagreement to adjudication, not to Builder", () => {
    const ledger = baseline([secretPath]);
    const id = ledger.findings[0]!.id;
    const d = decideRemediation({
      ledger,
      reviews: [
        { reviewer: "owasp-review", commitSha: SHA0.slice(0, 7), verdict: "pass", coverageComplete: true },
        { reviewer: "release-intel", commitSha: SHA0, verdict: "blocking", blockingFindingIds: [id], coverageComplete: true },
      ],
    });
    expect(d.action).toBe("adjudicate");
    expect(d.builderDispatchAllowed).toBe(false);
    expect(d.escalation?.gate).toBe("security-compliance-approval");
    expect(d.reasons.find((r) => r.code === "reviewer_disagreement")?.findingIds).toEqual([id]);
  });

  it("flags a truncated review as incomplete coverage", () => {
    const d = decideRemediation({
      ledger: baseline([]),
      reviews: [{ reviewer: "release-intel", commitSha: SHA0, verdict: "pass", coverageComplete: false }],
    });
    expect(d.reasons.map((r) => r.code)).toContain("coverage_incomplete");
    expect(d.autoPass).toBe(false);
  });

  it("stops when the request token budget is spent", () => {
    const d = decideRemediation({ ledger: baseline([csrf], 238_532), config: { tokenBudget: 200_000 } });
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("budget_exhausted");
    expect(d.tokens.remaining).toBe(0);
  });

  it("counts an unreported baseline at the reserve instead of as zero", () => {
    const d = decideRemediation({ ledger: baseline([csrf], null) });
    expect(d.tokens.unreportedRounds).toEqual([0]);
    expect(d.reasons.map((r) => r.code)).toContain("baseline_tokens_estimated");
    expect(d.tokens.conservativeUsed).toBe(DEFAULT_REMEDIATION_POLICY.expectedRoundCost);
    expect(d.action).toBe("remediate");
  });

  it("stops when a remediation round did not report its tokens (the budget can't be checked)", () => {
    const second = { ...csrf, ruleId: "A03", title: "Injection", path: "apps/intake/q.mjs" };
    let ledger = baseline([csrf, second]);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [second], coverageComplete: true });
    const d = decideRemediation({ ledger });
    expect(d.reasons.map((r) => r.code)).toContain("tokens_unreported");
    expect(d.action).toBe("escalate");
    expect(d.builderDispatchAllowed).toBe(false);
  });

  it("escalates when a round makes no measurable progress", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [csrf], coverageComplete: true });
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("no_progress");
    expect(d.previousBlockingScore).toBe(4);
    expect(d.blockingScore).toBe(4);
  });

  it("allows another round while progress is measurable and under the cap", () => {
    const second = { ...csrf, ruleId: "A03", title: "Injection", path: "apps/intake/q.mjs" };
    let ledger = baseline([csrf, second]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      findings: [second],
      changedPaths: ["apps/intake/submit.mjs"],
      coverageComplete: true,
      tokensUsed: 1000,
    });
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("remediate");
    expect(d.nextRound).toBe(2);
    expect(d.blockingScore).toBe(4);
    expect(d.previousBlockingScore).toBe(8);
  });

  it("escalates an out-of-scope blocker instead of widening Builder's scope", () => {
    let ledger = baseline([csrf]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      changedPaths: ["apps/intake/submit.mjs"],
      coverageComplete: true,
      findings: [{ title: "Unrelated module", severity: "critical", ruleId: "A06", path: "apps/kyc/pkg.json", source: "security-bot" }],
    });
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("out_of_scope_blocker");
    expect(d.remediationBatches).toEqual([]);
    expect(d.deferredFindingIds).toHaveLength(1);
  });

  it("is deterministic", () => {
    const ledger = baseline([csrf, mediumLog, lowHeader]);
    expect(decideRemediation({ ledger })).toEqual(decideRemediation({ ledger }));
  });
});
