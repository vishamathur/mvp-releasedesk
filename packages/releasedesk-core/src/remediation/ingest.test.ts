import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createLedger, recordObservation } from "./ledger.js";
import { ingestPrReviews, parseReleaseIntelMachineBlock } from "./ingest.js";
import { RemediationLogEntrySchema, trendOf } from "./log-entry.js";
import { remediationLogEntries } from "./log-entry-build.js";
import { attachDecision, decideRemediation } from "./policy.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(path.join(here, "fixtures", name), "utf8");

// Real PR comments from vishamathur/mvp-releasedesk (28 Nov 2026).
const PR69_SHA = "8e69e406287f79d3f483c531fc0ab8871ab5bc78";
const PR69_FILES = ["grok-bots/bots/lead/skills/finance-estimate.md", "grok-bots/bots/lead/skills/public-status-update.md"];
const PR67_SHA = "54cb6fdecd49b41de5b3ad26adb7eeaf3b8aa1dc";
const PR67_FILES = Array.from({ length: 56 }, (_, i) => `file-${String(i).padStart(2, "0")}.ts`);

describe("ledger ingest from real review comments", () => {
  it("turns PR 69's release-intel blocker into one FND finding and keeps OWASP's narrow coverage", () => {
    const result = ingestPrReviews({
      round: 0,
      commitSha: PR69_SHA,
      prFiles: PR69_FILES,
      owaspCommentBody: fixture("pr69-owasp.md"),
      releaseIntelCommentBody: fixture("pr69-release-intel.md"),
    });
    expect(result.skipped).toEqual([]);
    expect(result.observation.findings).toHaveLength(1);
    const blocker = result.observation.findings[0]!;
    expect(blocker).toMatchObject({ source: "release-intel", severity: "high", path: "grok-bots/bots/lead/skills/finance-estimate.md" });
    const owasp = result.observation.reviewers!.find((r) => r.source === "owasp-review")!;
    expect(owasp.checkedRuleIds).toEqual(["X01"]);
    expect(owasp.ruleReadPaths).toEqual({ X01: PR69_FILES });
    expect(owasp.complete).toBe(false);
    expect(owasp.tokensUsed).toBeGreaterThan(0);
    const intel = result.observation.reviewers!.find((r) => r.source === "release-intel")!;
    expect(intel.complete).toBe(true);
    expect(intel.readPaths).toEqual([...PR69_FILES].sort());

    const ledger = recordObservation(createLedger({ requestId: "REQ-PR69", batchId: "B1" }), result.observation);
    expect(ledger.findings[0]!.id).toMatch(/^FND-[0-9a-f]{12}$/);
    expect(ledger.rounds[0]!.tokensUsed).toBe(owasp.tokensUsed! + intel.tokensUsed!);
  });

  it("shows PR 67's 19-of-56 release-intel gap and lets it close nothing", () => {
    const result = ingestPrReviews({
      round: 1,
      commitSha: PR67_SHA,
      prFiles: PR67_FILES,
      releaseIntelCommentBody: fixture("pr67-release-intel.md"),
      owaspCommentBody: fixture("pr67-owasp.md"),
    });
    const intel = result.observation.reviewers!.find((r) => r.source === "release-intel")!;
    expect(intel.filesSent).toBe(19);
    expect(intel.filesTotal).toBe(56);
    expect(intel.complete).toBe(false);
    expect(intel.readPaths).toEqual([]); // older report without filesRead: unknown, reads nothing
    expect(result.gaps.join(" ")).toMatch(/sent 19 of 56 files/);

    // A release-intel finding from an earlier round is not closed by this truncated review.
    let ledger = recordObservation(createLedger({ requestId: "REQ-PR67", batchId: "B1" }), {
      round: 0,
      commitSha: "a".repeat(40),
      findings: [{ title: "x", severity: "high", ruleId: "release-intel", path: "file-40.ts", rootCause: "file:file-40.ts", source: "release-intel" }],
      coverageComplete: true,
    });
    ledger = recordObservation(ledger, result.observation);
    expect(ledger.findings[0]!.status).toBe("open");
    expect(ledger.rounds[1]!.coverage?.map((c) => c.source).sort()).toEqual(["owasp-review", "release-intel"]);
  });

  it("skips a report for another SHA instead of using it", () => {
    const result = ingestPrReviews({
      round: 0,
      commitSha: "f".repeat(40),
      prFiles: PR69_FILES,
      owaspCommentBody: fixture("pr69-owasp.md"),
      releaseIntelCommentBody: null,
    });
    expect(result.observation.reviewers).toEqual([]);
    expect(result.skipped.map((s) => s.source).sort()).toEqual(["owasp-review", "release-intel"]);
    expect(result.skipped.find((s) => s.source === "owasp-review")!.reason).toMatch(/not f+/);
  });

  it("reads filesRead and filesPartial from a new release-intel report", () => {
    const body = [
      "## release-intel v1",
      "<!-- release-intel-json:v1",
      JSON.stringify({
        schema: "release-intel.v2",
        headSha: "b".repeat(40),
        filesTotal: 3,
        filesSent: 2,
        diffTruncated: true,
        filesRead: ["a.ts"],
        filesPartial: ["b.ts"],
        intel: { groundedBlockers: [], telemetry: { totalTokens: 10 } },
      }),
      "-->",
    ].join("\n");
    expect(parseReleaseIntelMachineBlock(body).ok).toBe(true);
    const result = ingestPrReviews({ round: 1, commitSha: "b".repeat(40), prFiles: ["a.ts", "b.ts", "c.ts"], releaseIntelCommentBody: body });
    const intel = result.observation.reviewers![0]!;
    expect(intel.readPaths).toEqual(["a.ts"]);
    expect(intel.partialPaths).toEqual(["b.ts"]);
    expect(result.gaps[0]).toMatch(/read 1 of 3 files whole/);
  });
});

describe("per-reviewer closing", () => {
  const sha = (c: string) => c.repeat(40);
  const owaspFinding = { title: "A01 at x.ts", severity: "high" as const, ruleId: "A01", path: "x.ts", rootCause: "A01", source: "owasp-review" as const };

  it("closes an OWASP finding only when OWASP re-checked that control on that file", () => {
    const base = recordObservation(createLedger({ requestId: "REQ-1", batchId: "B1" }), {
      round: 0, commitSha: sha("a"), findings: [owaspFinding],
      reviewers: [{ source: "owasp-review", filesTotal: 1, filesSent: 1, readPaths: ["x.ts"], ruleReadPaths: { A01: ["x.ts"] }, checkedRuleIds: ["A01"], complete: false }],
    });
    // Next round OWASP selected only X01: A01 was not re-checked, so it stays open.
    const notChecked = recordObservation(base, {
      round: 1, commitSha: sha("b"), findings: [],
      reviewers: [{ source: "owasp-review", filesTotal: 1, filesSent: 1, readPaths: ["x.ts"], ruleReadPaths: { X01: ["x.ts"] }, checkedRuleIds: ["X01"], complete: false }],
    });
    expect(notChecked.findings[0]!.status).toBe("open");
    // Release-intel reading every file does not close an OWASP finding either.
    const otherReviewer = recordObservation(base, {
      round: 1, commitSha: sha("b"), findings: [],
      reviewers: [{ source: "release-intel", filesTotal: 1, filesSent: 1, readPaths: ["x.ts"], complete: true }],
    });
    expect(otherReviewer.findings[0]!.status).toBe("open");
    const checked = recordObservation(base, {
      round: 1, commitSha: sha("b"), findings: [],
      reviewers: [{ source: "owasp-review", filesTotal: 1, filesSent: 1, readPaths: ["x.ts"], ruleReadPaths: { A01: ["x.ts"] }, checkedRuleIds: ["A01"], complete: false }],
    });
    expect(checked.findings[0]!.status).toBe("closed");
    expect(checked.findings[0]!.closedAtSha).toBe(sha("b"));
  });

  it("treats a partially sent file as not read", () => {
    const f = { title: "t", severity: "high" as const, ruleId: "release-intel", path: "big.ts", rootCause: "file:big.ts", source: "release-intel" as const };
    const base = recordObservation(createLedger({ requestId: "REQ-1", batchId: "B1" }), { round: 0, commitSha: sha("a"), findings: [f], coverageComplete: true });
    const next = recordObservation(base, {
      round: 1, commitSha: sha("b"), findings: [],
      reviewers: [{ source: "release-intel", filesTotal: 2, filesSent: 2, readPaths: ["big.ts"], partialPaths: ["big.ts"], complete: false }],
    });
    expect(next.findings[0]!.status).toBe("open");
  });

  it("marks a round's tokens unreported when any reviewer did not report", () => {
    const l = recordObservation(createLedger({ requestId: "REQ-1", batchId: "B1" }), {
      round: 0, commitSha: sha("a"), findings: [],
      reviewers: [
        { source: "release-intel", filesTotal: 1, filesSent: 1, readPaths: ["a"], complete: true, tokensUsed: 5 },
        { source: "owasp-review", filesTotal: 1, filesSent: 1, readPaths: ["a"], complete: false, tokensUsed: null },
      ],
    });
    expect(l.rounds[0]!.tokensUsed).toBeNull();
  });
});

describe("remediation Log entries", () => {
  it("lists opened, closed, reopened ids, trend, tokens vs budget and the stop reason per round", () => {
    const high = { title: "A01", severity: "high" as const, ruleId: "A01", path: "x.ts", source: "security-bot" as const };
    // Budget large enough for one reserved round (remediation-hardening PR: expectedRoundCost 250,000).
    let ledger = createLedger({ requestId: "REQ-1", batchId: "B1", tokenBudget: 600_000 });
    ledger = recordObservation(ledger, { round: 0, commitSha: "a".repeat(40), findings: [high], coverageComplete: true, tokensUsed: 100 });
    ledger = attachDecision(ledger, decideRemediation({ ledger }));
    ledger = recordObservation(ledger, { round: 1, commitSha: "b".repeat(40), findings: [], coverageComplete: true, tokensUsed: 120 });
    ledger = attachDecision(ledger, decideRemediation({ ledger }));
    ledger = recordObservation(ledger, { round: 2, commitSha: "c".repeat(40), findings: [high], coverageComplete: true, tokensUsed: null });
    ledger = attachDecision(ledger, decideRemediation({ ledger }));
    const entries = remediationLogEntries(ledger);
    expect(entries.map((e) => e.trend)).toEqual(["baseline", "down", "up"]);
    expect(entries[0]!.opened).toHaveLength(1);
    expect(entries[1]!.closed).toEqual(entries[0]!.opened);
    expect(entries[2]!.reopened).toEqual(entries[0]!.opened);
    expect(entries[0]!.action).toBe("remediate");
    expect(entries[2]!.action).toBe("escalate");
    expect(entries[2]!.stopReasons).toContain("security_regression");
    expect(entries[2]!.tokensTotal).toBe(220);
    expect(entries[2]!.unreportedRounds).toEqual([2]);
    expect(entries[2]!.tokenBudget).toBe(600_000);
    expect(entries[2]!.tokenBudgetSource).toBe("ledger");
    for (const e of entries) expect(RemediationLogEntrySchema.safeParse(e).success).toBe(true);
    expect(remediationLogEntries(ledger, 1)).toHaveLength(1);
  });

  it("uses the policy default budget when the ledger has none, and says so", () => {
    const ledger = recordObservation(createLedger({ requestId: "REQ-1", batchId: "B1" }), { round: 0, commitSha: "a".repeat(40), findings: [], coverageComplete: true });
    const [entry] = remediationLogEntries(ledger);
    expect(entry!.tokenBudgetSource).toBe("policy-default");
    expect(entry!.tokenBudget).toBe(1_000_000);
    expect(entry!.action).toBeNull();
    expect(trendOf(null, 3)).toBe("baseline");
  });

  it("applies the ledger's own token budget in the policy", () => {
    const high = { title: "A01", severity: "high" as const, ruleId: "A01", path: "x.ts", source: "security-bot" as const };
    const ledger = recordObservation(createLedger({ requestId: "REQ-1", batchId: "B1", tokenBudget: 50 }), { round: 0, commitSha: "a".repeat(40), findings: [high], coverageComplete: true, tokensUsed: 60 });
    expect(decideRemediation({ ledger }).reasons.map((r) => r.code)).toContain("budget_exhausted");
  });
});
