import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildTrace, parseJsonl } from "./log.js";
import { loadProcessDefinitionsSync } from "./processes.js";
import { createLedger, recordObservation } from "../remediation/ledger.js";
import { remediationLogEntries } from "../remediation/log-entry-build.js";
import { attachDecision, decideRemediation } from "../remediation/policy.js";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const processes = loadProcessDefinitionsSync(workspaceRoot);

function ledgerEntries() {
  const high = { title: "A01", severity: "high" as const, ruleId: "A01", path: "x.ts", source: "security-bot" as const };
  let ledger = createLedger({ requestId: "REQ-9", batchId: "B1", tokenBudget: 1000 });
  ledger = recordObservation(ledger, { round: 0, commitSha: "a".repeat(40), findings: [high], coverageComplete: true, tokensUsed: 300 });
  ledger = attachDecision(ledger, decideRemediation({ ledger }));
  ledger = recordObservation(ledger, { round: 1, commitSha: "b".repeat(40), findings: [high], coverageComplete: true, tokensUsed: 300 });
  ledger = attachDecision(ledger, decideRemediation({ ledger }));
  return remediationLogEntries(ledger);
}

function line(seq: number, extra: Record<string, unknown>) {
  return JSON.stringify({
    requestId: "REQ-9",
    seq,
    at: `2026-11-29T10:00:0${seq}+05:30`,
    pid: "PID-ER",
    pidVersion: "1.1.0",
    from: "lead",
    to: "log",
    summary: "remediation round",
    ...extra,
  });
}

describe("Release Desk Log remediation lines", () => {
  it("keeps old lines valid and parses remediation rounds into the trace", () => {
    const [r0, r1] = ledgerEntries();
    const text = [
      line(1, { event: "transition", stage: "test-gate", from: "lead", to: "lead" }),
      line(2, { event: "remediation", remediation: r0 }),
      line(3, { event: "remediation", remediation: r1 }),
      line(4, { event: "remediation", remediation: r1 }), // duplicate copy, merged
    ].join("\n");
    const { lines, malformed } = parseJsonl(text);
    expect(malformed).toEqual([]);
    const trace = buildTrace(lines, processes);
    expect(trace.remediationRounds.map((r) => r.round)).toEqual([0, 1]);
    expect(trace.remediationRounds[1]!.trend).toBe("flat");
    expect(trace.remediationRounds[1]!.stopReasons).toContain("no_progress");
    expect(trace.currentStage).toBe("test-gate");
  });

  it("rejects a remediation event without its payload, and a payload on another event", () => {
    const [r0] = ledgerEntries();
    const { malformed } = parseJsonl([line(1, { event: "remediation" }), line(2, { event: "note", remediation: r0 })].join("\n"));
    expect(malformed).toHaveLength(2);
  });

  it("rejects malformed finding ids in a remediation payload", () => {
    const [r0] = ledgerEntries();
    const { malformed } = parseJsonl(line(1, { event: "remediation", remediation: { ...r0, opened: ["N41"] } }));
    expect(malformed).toHaveLength(1);
  });
});
