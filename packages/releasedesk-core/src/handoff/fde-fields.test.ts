import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadProcessDefinitionsSync } from "./processes.js";
import { validateHandoffMessage } from "./schema.js";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const processes = loadProcessDefinitionsSync(workspaceRoot);

const SHA = "a".repeat(64);
const SCOPE = "b".repeat(64);
const REQ = {
  requirementsRef: "memory:pid.requirements.REQ-2026-0001.r2",
  requirementsSha256: SHA,
  requirementsRevision: 2,
  scopeSha256: SCOPE,
};

function msg(extra: Record<string, unknown> = {}) {
  return {
    v: 1,
    kind: "consult",
    pid: "PID-ER",
    pidVersion: "1.1.0",
    requestId: "REQ-2026-0001",
    thread: { channel: "lead-chat", threadId: "thr_2026-0001" },
    from: "lead",
    to: "fde",
    stage: "intake",
    action: "consult",
    summary: "Requirements baseline for the verified repo acme/portal at 8e69e40.",
    artifactRefs: ["intake:REQ-2026-0001@2026-11-29T06:30:00Z"],
    memoryKey: "pid.state.REQ-2026-0001",
    humanGate: null,
    ...extra,
  };
}

describe("FDE handoff rules", () => {
  it("accepts Lead's consult to the FDE and the FDE's return to Lead with requirements fields", () => {
    expect(validateHandoffMessage(msg(), processes).ok).toBe(true);
    const back = validateHandoffMessage(msg({ from: "fde", to: "lead", action: "return", ...REQ }), processes);
    expect(back.ok).toBe(true);
  });

  it("keeps the FDE talking to Lead only, and only by consult", () => {
    for (const bad of [
      msg({ from: "fde", to: "builder", action: "consult" }),
      msg({ from: "fde", to: "security", action: "consult" }),
      msg({ from: "change-analyst", to: "fde" }),
      msg({ kind: "stage-handoff", action: "start", to: "fde" }),
      msg({ from: "fde", to: "lead", kind: "stage-return", action: "return" }),
      msg({ from: "fde", to: "lead", action: "consult" }),
    ]) {
      const result = validateHandoffMessage(bad, processes);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("fde_only_with_lead");
    }
  });

  it("never lets the FDE decide a gate", () => {
    const result = validateHandoffMessage(
      msg({
        from: "fde",
        to: "lead",
        action: "return",
        stage: "finance-approval",
        humanGate: { gate: "finance-approval", status: "approved", decidedBy: "Vishal Mathur", note: "2026-11-29T12:00:00+05:30 | verbatim: APPROVE" },
      }),
      processes,
    );
    expect(result.ok).toBe(false);
  });

  it("carries the requirements fields on stage-handoff to the next owner and on build-result", () => {
    expect(
      validateHandoffMessage(
        msg({ kind: "stage-handoff", action: "start", to: "change-analyst", stage: "estimation", ...REQ }),
        processes,
      ).ok,
    ).toBe(true);
    expect(
      validateHandoffMessage(
        msg({
          kind: "build-result",
          from: "builder",
          to: "lead",
          stage: "build",
          action: "return",
          proposedBranch: "cursor/csv-export",
          prUrl: "https://github.com/acme/portal/pull/7",
          testsPassed: true,
          testsSummary: "green",
          ...REQ,
        }),
        processes,
      ).ok,
    ).toBe(true);
  });

  it("requires the four fields together and consistent with the request", () => {
    const partial = validateHandoffMessage(msg({ requirementsSha256: SHA }), processes);
    expect(partial.ok).toBe(false);
    if (!partial.ok) expect(partial.errors.join(" ")).toMatch(/travel together/);
    const otherRequest = validateHandoffMessage(
      msg({ ...REQ, requirementsRef: "memory:pid.requirements.REQ-2026-0002.r2" }),
      processes,
    );
    expect(otherRequest.ok).toBe(false);
    const wrongRev = validateHandoffMessage(msg({ ...REQ, requirementsRevision: 3 }), processes);
    expect(wrongRev.ok).toBe(false);
    expect(validateHandoffMessage(msg({ ...REQ, requirementsSha256: "XYZ" }), processes).ok).toBe(false);
    expect(validateHandoffMessage(msg({ ...REQ, requirementsRevision: 0 }), processes).ok).toBe(false);
  });

  it("makes the FDE the only intake consult and stops stacking discovery consults", () => {
    for (const p of processes) {
      expect(p.version).toBe("1.1.0");
      expect(p.stages.find((s) => s.id === "intake")!.owner).toBe("lead");
      expect(p.stages.find((s) => s.id === "intake")!.consulting).toEqual(["fde"]);
      expect(p.stages.some((s) => s.owner === "fde")).toBe(false);
    }
    const nc = processes.find((p) => p.id === "PID-NC")!;
    expect(nc.stages.map((s) => s.id)).toEqual([
      "intake",
      "customer-onboarding",
      "discovery",
      "scope",
      "proposal",
      "estimation",
      "finance-approval",
      "security-compliance-approval",
      "build",
      "test-gate",
      "release-gate",
    ]);
    expect(nc.stages.find((s) => s.id === "discovery")!.consulting).toEqual([]);
    expect(nc.stages.find((s) => s.id === "scope")!.consulting).toEqual([]);
  });

  it("routes financial work FDE to Lead to Change Analyst to Lead to FDE, and rejects a direct FDE-CA message", () => {
    const fdeToLead = validateHandoffMessage(msg({ from: "fde", to: "lead", action: "return", ...REQ }), processes);
    expect(fdeToLead.ok).toBe(true);
    const leadToCa = validateHandoffMessage(
      msg({
        kind: "stage-handoff",
        action: "start",
        to: "change-analyst",
        stage: "estimation",
        ...REQ,
      }),
      processes,
    );
    expect(leadToCa.ok).toBe(true);
    const caToLead = validateHandoffMessage(
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        action: "return",
        stage: "estimation",
        summary: "Estimate: 3 engineer-days. Next gate is finance-approval.",
        artifactRefs: ["memory:pid.artifacts.REQ-2026-0001"],
        ...REQ,
      }),
      processes,
    );
    expect(caToLead.ok).toBe(true);
    const leadToFde = validateHandoffMessage(
      msg({
        summary: "Change Analyst's estimate is 3 engineer-days. Carrying it back to FDE.",
        artifactRefs: ["memory:pid.artifacts.REQ-2026-0001"],
        ...REQ,
      }),
      processes,
    );
    expect(leadToFde.ok).toBe(true);
    const fdeToCa = validateHandoffMessage(msg({ from: "fde", to: "change-analyst", action: "consult" }), processes);
    expect(fdeToCa.ok).toBe(false);
    if (!fdeToCa.ok) expect(fdeToCa.code).toBe("fde_only_with_lead");
    const caToFde = validateHandoffMessage(msg({ from: "change-analyst", to: "fde" }), processes);
    expect(caToFde.ok).toBe(false);
    if (!caToFde.ok) expect(caToFde.code).toBe("fde_only_with_lead");
  });
});
