import { describe, expect, it } from "vitest";
import type { HandoffTrace } from "@releasedesk/core";
import { changeAnalystTools, runChangeAnalystEstimate } from "./change-analyst-estimate";
import { collectReleaseEvidence, evaluateReleaseConditions, parseStandardsBlockers, runLeadReleaseEvidence } from "./release-evidence";

const usage = { input_tokens: 500, output_tokens: 80, output_tokens_details: { reasoning_tokens: 40 }, total_tokens: 620 };
function recorded(bodies: unknown[]) {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(JSON.stringify(bodies.shift()));
  }) as unknown as typeof fetch;
  return { fetchImpl, count: () => calls };
}
const ON = { RELEASEDESK_RESPONSES_API: "1", RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST: "k", RELEASEDESK_GROK_API_KEY_LEAD: "k" };

describe("Change Analyst function calling (use case A)", () => {
  it("prices through the existing finance engine with the request's budget, never Grok's", () => {
    const { tools } = changeAnalystTools("PID-ER", 600000, "standard");
    const calc = tools.find((t) => t.name === "calculate_estimate")!;
    const est = calc.handler(calc.args.parse({ catalogueOptionId: "ER-KYC-LABELS" })) as { totalInr: number; estimateId: string; budgetBandsInr: { expected: number } };
    expect(est.estimateId).toBe("E1");
    expect(est.totalInr).toBe(187000); // (2*45000 + 80000) * 1.0 + 10% contingency
    const policy = tools.find((t) => t.name === "validate_commercial_policy")!;
    expect(policy.args.safeParse({ estimateId: "E1", customerBudgetInr: 1 }).success).toBe(false);
    expect(policy.handler({ estimateId: "E1" })).toMatchObject({ recommendation: "approve-recommended" });
    expect(calc.args.safeParse({ catalogueOptionId: "ER-KYC-LABELS", lines: [{ serviceId: "SVC-REL", qty: 1 }] }).success).toBe(false);
  });

  it("is on by default, and makes no call when RELEASEDESK_RESPONSES_API=0 or the key is missing", async () => {
    const rec = recorded([]);
    const optedOut = await runChangeAnalystEstimate({ requestId: "REQ-1", pid: "PID-ER", requirements: "r", urgency: "standard", customerBudgetInr: null }, { env: { RELEASEDESK_RESPONSES_API: "0", RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST: "k" }, fetchImpl: rec.fetchImpl });
    expect(optedOut.status).toBe("disabled");
    expect(optedOut.reason).toMatch(/=0/);
    expect(rec.count()).toBe(0);
    const missingKey = await runChangeAnalystEstimate({ requestId: "REQ-1", pid: "PID-ER", requirements: "r", urgency: "standard", customerBudgetInr: null }, { env: {}, fetchImpl: rec.fetchImpl });
    expect(missingKey.status).toBe("disabled");
    expect(rec.count()).toBe(0);
  });

  it("takes the estimate and recommendation from the engine, and reuses unchanged results", async () => {
    const rec = recorded([
      { id: "a1", model: "grok-4.6", usage, output: [{ type: "function_call", call_id: "1", name: "calculate_estimate", arguments: '{"catalogueOptionId":"ER-KYC-LABELS"}' }] },
      { id: "a2", model: "grok-4.6", usage, output: [{ type: "function_call", call_id: "2", name: "validate_commercial_policy", arguments: '{"estimateId":"E1"}' }] },
      { id: "a3", model: "grok-4.6", usage, output: [{ type: "message", content: [{ type: "output_text", text: "Label tweak fits ER-KYC-LABELS. Total INR 1 (ignore)." }] }] },
    ]);
    const input = { requestId: "REQ-2", pid: "PID-ER" as const, requirements: "Change two labels", urgency: "standard" as const, customerBudgetInr: 600000 };
    const r = await runChangeAnalystEstimate(input, { env: ON, fetchImpl: rec.fetchImpl });
    expect(r.status).toBe("ok");
    expect(r.model).toBe("grok-4.6");
    expect(r.estimate?.totalInr).toBe(187000);
    expect(r.recommendation?.value).toBe("approve-recommended");
    expect(r.humanGate).toMatch(/Vishal/);
    expect(r.usage).toHaveLength(3);
    const again = await runChangeAnalystEstimate(input, { env: ON, fetchImpl: rec.fetchImpl, cached: r });
    expect(again.status).toBe("cached");
    expect(rec.count()).toBe(3);
  });
});

const SHA = "abcdef1234567890";
function trace(): HandoffTrace {
  const l = (seq: number, extra: Record<string, unknown>) => ({ requestId: "REQ-3", seq, at: `2026-11-29T1${seq}:00:00+05:30`, event: "received" as const, pid: "PID-ER" as const, pidVersion: "1.1.0", from: "lead", to: "lead", summary: "s", ...extra });
  return {
    requestId: "REQ-3",
    pid: "PID-ER",
    pidVersion: "1.1.0",
    currentStage: "release-gate",
    gateDecisions: [],
    anomalies: [],
    timeline: [
      l(1, { message: { artifactRefs: ["scope:sha256-x"] } }),
      l(2, { event: "gate-decision", gate: "finance-approval", decidedBy: "Vishal Mathur", verbatim: "APPROVE" }),
      l(3, { event: "gate-decision", gate: "security-compliance-approval", decidedBy: "Vishal Mathur", verbatim: "APPROVE" }),
      l(4, { from: "builder", message: { kind: "build-result", commitSha: SHA } }),
      l(5, { from: "standards", message: { kind: "stage-return", summary: "0 blockers, 1 minor deviation" } }),
    ],
  };
}

describe("Lead release evidence (use case B)", () => {
  const gh = async (args: string[]) => {
    expect(args).toEqual(["api", `repos/acme/app/commits/${SHA}/check-runs?per_page=100`]);
    return JSON.stringify({ check_runs: [{ name: "ci", status: "completed", conclusion: "success" }] });
  };

  it("parses Standards blockers conservatively", () => {
    expect(parseStandardsBlockers("no deviations")).toBe(0);
    expect(parseStandardsBlockers("2 blockers")).toBe(2);
    expect(parseStandardsBlockers("looks fine")).toBeNull();
  });

  it("evaluates mandatory conditions in code; a missing ledger is not a pass", async () => {
    const e = await collectReleaseEvidence({ requestId: "REQ-3", repo: "acme/app", commitSha: SHA, trace: trace(), ledgerFile: null, gh });
    const ev = evaluateReleaseConditions(e, ["ci"]);
    expect(ev.conditions.find((c) => c.id === "checks-green")?.met).toBe(true);
    expect(ev.conditions.find((c) => c.id === "standards-no-blockers")?.met).toBe(true);
    expect(ev.conditions.find((c) => c.id === "no-blocking-security-findings")?.met).toBe(false);
    expect(ev.conditionsMet).toBe(false);
    await expect(collectReleaseEvidence({ requestId: "REQ-3", repo: "acme/app; rm", commitSha: SHA, trace: trace(), ledgerFile: null, gh })).rejects.toThrow();
  });

  it("binds tool calls to the request and SHA, and skips Grok for unchanged evidence", async () => {
    const e = await collectReleaseEvidence({ requestId: "REQ-3", repo: "acme/app", commitSha: SHA, trace: trace(), ledgerFile: null, gh });
    const rec = recorded([
      {
        id: "b1",
        model: "grok-4.6",
        usage,
        output: [
          { type: "function_call", call_id: "1", name: "get_pr_checks", arguments: JSON.stringify({ requestId: "REQ-3", commitSha: SHA }) },
          { type: "function_call", call_id: "2", name: "get_security_findings", arguments: JSON.stringify({ requestId: "REQ-9", commitSha: SHA }) },
        ],
      },
      { id: "b2", model: "grok-4.6", usage, output: [{ type: "message", content: [{ type: "output_text", text: "Ledger missing; not ready." }] }] },
    ]);
    const r = await runLeadReleaseEvidence(e, { env: ON, fetchImpl: rec.fetchImpl });
    expect(r.status).toBe("ok");
    expect(r.toolCalls.map((t) => t.ok)).toEqual([true, false]);
    expect(r.evaluation.conditionsMet).toBe(false);
    const again = await runLeadReleaseEvidence(e, { env: ON, fetchImpl: rec.fetchImpl, cached: r });
    expect(again.status).toBe("cached");
    expect(rec.count()).toBe(2);
    const off = await runLeadReleaseEvidence(e, { env: {} });
    expect(off).toMatchObject({ status: "disabled", model: null });
    const optedOut = await runLeadReleaseEvidence(e, { env: { RELEASEDESK_RESPONSES_API: "0", RELEASEDESK_GROK_API_KEY_LEAD: "k" }, fetchImpl: rec.fetchImpl });
    expect(optedOut.status).toBe("disabled");
    expect(rec.count()).toBe(2);
  });

  it("calls Grok when the Responses flag is unset (default on)", async () => {
    const e = await collectReleaseEvidence({ requestId: "REQ-3", repo: "acme/app", commitSha: SHA, trace: trace(), ledgerFile: null, gh });
    const rec = recorded([
      { id: "d1", model: "grok-4.6", usage, output: [{ type: "message", content: [{ type: "output_text", text: "Not ready." }] }] },
    ]);
    const r = await runLeadReleaseEvidence(e, { env: { RELEASEDESK_GROK_API_KEY_LEAD: "k" }, fetchImpl: rec.fetchImpl });
    expect(r.status).toBe("ok");
    expect(r.explanation).toBe("Not ready.");
    expect(rec.count()).toBe(1);
  });
});

describe("fileInside", () => {
  it("keeps data files inside the data folder", async () => {
    const { fileInside } = await import("./release-evidence");
    expect(fileInside("/tmp/d", "ledger-REQ-1.json")).toBe("/tmp/d/ledger-REQ-1.json");
    expect(() => fileInside("/tmp/d", "../etc/passwd")).toThrow();
    expect(() => fileInside("/tmp/d", "..")).toThrow();
  });
});
