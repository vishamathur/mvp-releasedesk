import { describe, expect, it } from "vitest";
import { createLedger, deferFinding, recordObservation, type FindingLedger, type ObservedFinding } from "./ledger.js";
import { decideRemediation, DEFAULT_REMEDIATION_POLICY } from "./policy.js";

/**
 * Loop-control hardening: deferral hole, reserve-before-dispatch, build tokens,
 * monotonic rounds, and Phase 3 acceptance tests 5 and 6 at the policy level.
 */
const SHA0 = "a".repeat(40);
const SHA1 = "b".repeat(40);
const SHA2 = "c".repeat(40);
const HUMAN = { decidedBy: "Vishal Mathur (Security officer)", at: "2026-11-29T12:50:00+05:30", verbatim: "DEFER FND for this release - fix next sprint" };

const critical: ObservedFinding = { title: "Hard-coded key", severity: "critical", ruleId: "A02", path: "apps/intake/keys.mjs", source: "security-bot" };
const medium: ObservedFinding = { title: "Verbose error", severity: "medium", ruleId: "A09", path: "apps/intake/errors.mjs", source: "security-bot" };

function baseline(findings: ObservedFinding[], tokensUsed: number | null = 1000): FindingLedger {
  return recordObservation(createLedger({ requestId: "REQ-HARD-1", batchId: "B1" }), {
    round: 0,
    commitSha: SHA0,
    findings,
    coverageComplete: true,
    tokensUsed,
  });
}

/** Re-creates the pre-fix ledger state: status deferred, no human record (how deferFinding wrote it before). */
function legacyDeferred(ledger: FindingLedger, id: string): FindingLedger {
  return {
    ...ledger,
    findings: ledger.findings.map((f) =>
      f.id === id
        ? { ...f, status: "deferred" as const, deferredReason: "Lead deferred it", history: [...f.history, { round: 0, commitSha: SHA0, event: "deferred" as const }] }
        : f,
    ),
  };
}

describe("deferral hole (a confirmed security blocker cannot be silently deferred or passed)", () => {
  it("BEFORE: a deferral with no recorded human made an in-scope critical vanish (no_blocking_findings). AFTER: it is still open and blocking", () => {
    const ledger = baseline([critical]);
    const id = ledger.findings[0]!.id;
    const d = decideRemediation({ ledger: legacyDeferred(ledger, id) });
    expect(d.reasons.map((r) => r.code)).not.toContain("no_blocking_findings");
    expect(d.blockingFindingIds).toEqual([id]);
    expect(d.action).toBe("remediate");
  });

  it("refuses a deferral without a human name, an IST ISO time, or the verbatim reply", () => {
    const ledger = baseline([critical]);
    const id = ledger.findings[0]!.id;
    const base = { round: 0, commitSha: SHA0, reason: "accepted risk" };
    expect(() => deferFinding(ledger, id, { ...base, ...HUMAN, decidedBy: "lead" })).toThrow(/human/);
    expect(() => deferFinding(ledger, id, { ...base, ...HUMAN, decidedBy: "security" })).toThrow(/human/);
    expect(() => deferFinding(ledger, id, { ...base, ...HUMAN, decidedBy: " " })).toThrow(/human/);
    expect(() => deferFinding(ledger, id, { ...base, ...HUMAN, at: "2026-11-29T07:20:00Z" })).toThrow(/\+05:30/);
    expect(() => deferFinding(ledger, id, { ...base, ...HUMAN, verbatim: "" })).toThrow(/verbatim/);
  });

  it("a human-deferred in-scope critical stays on the card as a blocker and never yields no_blocking_findings", () => {
    let ledger = baseline([critical, medium]);
    const id = ledger.findings.find((f) => f.severity === "critical")!.id;
    ledger = deferFinding(ledger, id, { round: 0, commitSha: SHA0, reason: "accepted for this release", ...HUMAN });
    expect(ledger.findings.find((f) => f.id === id)!.deferral).toEqual(HUMAN);
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("await-human-gate");
    expect(d.builderDispatchAllowed).toBe(false);
    expect(d.autoPass).toBe(false);
    expect(d.blockingFindingIds).toEqual([id]);
    expect(d.reasons.map((r) => r.code)).toContain("deferred_blocker_open");
    expect(d.reasons.map((r) => r.code)).not.toContain("no_blocking_findings");
    expect(d.humanGateDisclosure).toContain(`deferred blockers (human-deferred, unfixed): ${id} by Vishal Mathur`);
    expect(d.humanGateDisclosure).toMatch(/medium \(risk decision\): FND-/);
  });

  it("an out-of-scope critical keeps escalating even when deferred", () => {
    let ledger = baseline([critical]);
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: SHA1,
      findings: [critical, { title: "Unrelated", severity: "critical", ruleId: "A06", path: "apps/kyc/x.json", source: "security-bot" }],
      coverageComplete: true,
      tokensUsed: 1000,
    });
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("out_of_scope_blocker");
  });
});

describe("budget: reserve before dispatch, build tokens counted", () => {
  it("refuses a remediate when used + the reserved round cost would pass the budget", () => {
    const ledger = baseline([critical], 800_000);
    const d = decideRemediation({ ledger });
    expect(d.reasons.map((r) => r.code)).toContain("budget_reserve_insufficient");
    expect(d.action).toBe("escalate");
    expect(d.builderDispatchAllowed).toBe(false);
    expect(d.tokens.reserve).toBe(DEFAULT_REMEDIATION_POLICY.expectedRoundCost);
    expect(DEFAULT_REMEDIATION_POLICY.tokenBudget).toBe(1_000_000);
    expect(DEFAULT_REMEDIATION_POLICY.expectedRoundCost).toBe(250_000);
  });

  it("dispatches while the reserve still fits", () => {
    expect(decideRemediation({ ledger: baseline([critical], 700_000) }).action).toBe("remediate");
  });

  it("counts Builder's Cursor build tokens and discloses rounds that did not report them", () => {
    const second = { ...critical, ruleId: "A03", title: "Injection", path: "apps/intake/q.mjs" };
    let ledger = baseline([critical, second], 1000);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [second], coverageComplete: true, tokensUsed: 2000, buildTokensUsed: 50_000 });
    let d = decideRemediation({ ledger });
    expect(d.tokens.used).toBe(53_000);
    expect(d.tokens.buildUnreportedRounds).toEqual([]);
    expect(d.action).toBe("remediate");
    const ledger2 = recordObservation(baseline([critical, second], 1000), { round: 1, commitSha: SHA1, findings: [second], coverageComplete: true, tokensUsed: 2000 });
    d = decideRemediation({ ledger: ledger2 });
    expect(d.tokens.buildUnreportedRounds).toEqual([1]);
    expect(d.reasons.map((r) => r.code)).toContain("build_tokens_unreported");
    expect(d.action).toBe("remediate");
  });
});

describe("ledger durability", () => {
  it("rejects a round that skips ahead (0 then 5) and a replay of an existing round", () => {
    const ledger = baseline([critical]);
    expect(() => recordObservation(ledger, { round: 5, commitSha: SHA1, findings: [], coverageComplete: true })).toThrow(/monotonic/);
    expect(() => recordObservation(ledger, { round: 0, commitSha: SHA0, findings: [], coverageComplete: true })).toThrow(/append-only/);
    expect(recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [critical], coverageComplete: true, tokensUsed: 1 }).rounds).toHaveLength(2);
  });
});

describe("spec Phase 3 acceptance (policy level)", () => {
  it("5: a missing finding stays open when nobody read its file; a reintroduced issue escalates", () => {
    let ledger = baseline([critical]);
    ledger = recordObservation(ledger, { round: 1, commitSha: SHA1, findings: [], coverageComplete: false, coveredPaths: ["apps/other.ts"], tokensUsed: 1 });
    expect(ledger.findings[0]!.status).toBe("open");
    ledger = recordObservation(ledger, { round: 2, commitSha: SHA2, findings: [], coverageComplete: true, tokensUsed: 1 });
    expect(ledger.findings[0]!.status).toBe("closed");
    ledger = recordObservation(ledger, { round: 3, commitSha: "d".repeat(40), findings: [critical], coverageComplete: true, tokensUsed: 1 });
    expect(ledger.findings[0]!.status).toBe("reopened");
    const d = decideRemediation({ ledger });
    expect(d.action).toBe("escalate");
    expect(d.reasons.map((r) => r.code)).toContain("security_regression");
    expect(d.autoPass).toBe(false);
  });

  it("6: disagreement, partial coverage, exhausted budget, iteration cap, deferral and unreported tokens never auto-approve", () => {
    const second = { ...critical, ruleId: "A03", title: "Injection", path: "apps/intake/q.mjs" };
    const cases: FindingLedger[] = [];
    cases.push(baseline([critical], 2_000_000));
    let capped = baseline([critical, second, { ...critical, ruleId: "A04", path: "apps/intake/r.mjs", title: "r" }, { ...critical, ruleId: "A05", path: "apps/intake/s.mjs", title: "s" }]);
    capped = recordObservation(capped, { round: 1, commitSha: SHA1, findings: [second, { ...critical, ruleId: "A04", path: "apps/intake/r.mjs", title: "r" }, { ...critical, ruleId: "A05", path: "apps/intake/s.mjs", title: "s" }], coverageComplete: true, tokensUsed: 1 });
    capped = recordObservation(capped, { round: 2, commitSha: SHA2, findings: [{ ...critical, ruleId: "A04", path: "apps/intake/r.mjs", title: "r" }, { ...critical, ruleId: "A05", path: "apps/intake/s.mjs", title: "s" }], coverageComplete: true, tokensUsed: 1 });
    capped = recordObservation(capped, { round: 3, commitSha: "d".repeat(40), findings: [{ ...critical, ruleId: "A05", path: "apps/intake/s.mjs", title: "s" }], coverageComplete: true, tokensUsed: 1 });
    cases.push(capped);
    cases.push(recordObservation(baseline([critical, second]), { round: 1, commitSha: SHA1, findings: [second], coverageComplete: true }));
    for (const ledger of cases) {
      const d = decideRemediation({ ledger });
      expect(d.autoPass).toBe(false);
      expect(d.humanSecurityGateRequired).toBe(true);
      expect(d.humanReleaseGateRequired).toBe(true);
      expect(d.action).toBe("escalate");
    }
    const disagree = decideRemediation({
      ledger: baseline([critical]),
      reviews: [
        { reviewer: "owasp-review", commitSha: SHA0, verdict: "pass", coverageComplete: true },
        { reviewer: "release-intel", commitSha: SHA0, verdict: "blocking", coverageComplete: false, blockingFindingIds: [] },
      ],
    });
    expect(disagree.action).toBe("adjudicate");
    expect(disagree.builderDispatchAllowed).toBe(false);
    expect(disagree.reasons.map((r) => r.code)).toContain("coverage_incomplete");
    expect(disagree.autoPass).toBe(false);
  });
});
