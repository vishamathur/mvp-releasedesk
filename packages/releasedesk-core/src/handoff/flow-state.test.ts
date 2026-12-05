import { describe, expect, it } from "vitest";
import { assertNoProse, flowStateFromRequestRecord, missingBuildReleaseFields, writeBuildReleaseInputs } from "./flow-state.js";

const REQ = "aa".repeat(32);
const SCOPE = "bb".repeat(32);

const base = {
  requestId: "REQ-2026-0102",
  pid: "PID-ER",
  processVersion: "1.1.0",
  threadId: "thr_2026-0102",
  stage: "build",
  status: "open",
  owner: "builder",
  pendingGate: null,
  requirements: {
    revision: 2,
    requirementsRef: "memory:pid.requirements.REQ-2026-0102.r2",
    requirementsSha256: REQ,
    scopeSha256: SCOPE,
  },
  build: {
    headSha: "cccccccccccccccccccccccccccccccccccccccc",
    prUrl: "https://github.com/example/repo/pull/3",
    testsPassed: true,
    leadVerified: "5/5 checks SUCCESS",
    securityBlockers: 0,
    standardsReport: "standards.md",
    securityReport: "security.md",
  },
  evidence: [
    {
      requestId: "REQ-2026-0102",
      artifactType: "security-diff",
      sha256: REQ,
      producingActor: "security",
      commitSha: "cccccccccccccccccccccccccccccccccccccccc",
      at: "2026-12-01T20:00:00+05:30",
    },
    { artifactType: "security-baseline", sha256: "243acc9e…7f7b (as reported)", producingActor: "security", at: "x" },
  ],
  decisions: [{ gate: "security-compliance-approval", status: "approved" }],
  // Prose that must never be copied.
  customer: { legalName: "should-not-copy" },
  conversation: [{ text: "should-not-copy" }],
  ask: "should-not-copy",
};

describe("flowStateFromRequestRecord", () => {
  it("maps structured fields and drops prose and invalid evidence", () => {
    const loaded = flowStateFromRequestRecord(base);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.errors.join("; "));
    expect(loaded.state.requestId).toBe("REQ-2026-0102");
    expect(loaded.state.pid).toBe("PID-ER");
    expect(loaded.state.stage).toBe("build");
    expect(loaded.state.status).toBe("waiting-build");
    expect(loaded.state.requirementsSha256).toBe(REQ);
    expect(loaded.state.scopeSha256).toBe(SCOPE);
    expect(loaded.state.scopeFrozen).toBe(true);
    expect(loaded.state.headSha).toBe("cccccccccccccccccccccccccccccccccccccccc");
    expect(loaded.state.evidence).toHaveLength(1);
    expect(loaded.state.reviews.map((r) => r.actor).sort()).toEqual(["security", "standards"]);
    expect(loaded.state.checks).toEqual({ ciGreen: true, qaGreen: null, blockers: 0 });
    expect(assertNoProse(loaded.state)).toEqual([]);
    expect(JSON.stringify(loaded.state)).not.toMatch(/should-not-copy|legalName|conversation/);
  });

  it("maps a done request to merged at release-gate", () => {
    const loaded = flowStateFromRequestRecord({
      ...base,
      stage: "done",
      status: "done",
      owner: "lead",
      build: { ...base.build, merged: { mergeCommit: "d".repeat(40) } },
    });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.errors.join("; "));
    expect(loaded.state.status).toBe("merged");
    expect(loaded.state.stage).toBe("release-gate");
  });

  it("sets customerActive from a structured flag only", () => {
    const loaded = flowStateFromRequestRecord({ ...base, customerActive: true });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.errors.join("; "));
    expect(loaded.state.customerActive).toBe(true);
  });

  it("rejects a record without requestId or pid", () => {
    expect(flowStateFromRequestRecord({}).ok).toBe(false);
    expect(flowStateFromRequestRecord({ requestId: "REQ-1", threadId: "t" }).ok).toBe(false);
  });
});

describe("gate rule inputs from a request record", () => {
  const base = { requestId: "REQ-2026-0200", pid: "PID-ER", threadId: "thr_2026-0200" };

  it("reads numbers and booleans only; absent inputs stay undefined (human card)", () => {
    const loaded = flowStateFromRequestRecord({
      ...base,
      finance: { totalInr: 90000, approvedInr: [80000, "x", -1], approvedScopeSha256: "ab".repeat(32) },
      build: { openMediums: 0, waivers: [], changedFiles: ["README.md"] },
      release: { priorDeploys: 1 },
    });
    if (!loaded.ok) throw new Error(loaded.errors.join(";"));
    expect(loaded.state.finance).toEqual({ askedInr: 90000, approvedInr: [80000], approvedScopeSha256: "ab".repeat(32), autoReapprovals: 0 });
    expect(loaded.state.release).toEqual({ openMediums: 0, waiver: false, changedFiles: ["README.md"], priorDeploys: 1 });
    const bare = flowStateFromRequestRecord(base);
    if (!bare.ok) throw new Error("bad");
    expect(bare.state.release).toEqual({ openMediums: undefined, waiver: undefined, changedFiles: undefined, priorDeploys: undefined });
    expect(bare.state.finance?.approvedInr).toEqual([]);
  });
});

describe("waitingOn hydration (flow-rules 1.2.1)", () => {
  it("rebuilds the estimation wave from dispatch when waitingOn is absent", () => {
    const req = "REQ-2026-0201";
    const scope = "ab".repeat(32);
    const loaded = flowStateFromRequestRecord({
      requestId: req,
      pid: "PID-ER",
      threadId: "thr_2026-0201",
      stage: "estimation",
      status: "waiting-consult",
      owner: "change-analyst",
      dispatch: {
        [`${req}|change-analyst|stage-handoff|estimation|start|${scope}|`]: "2026-12-05T14:15:00+05:30",
        [`${req}|security|consult|estimation|consult|${scope}|`]: "2026-12-05T14:15:00+05:30",
        [`${req}|standards|consult|estimation|consult|${scope}|`]: "2026-12-05T14:15:00+05:30",
      },
    });
    if (!loaded.ok) throw new Error(loaded.errors.join(";"));
    expect(loaded.state.waitingOn.sort()).toEqual(["change-analyst", "security", "standards"]);
    expect(loaded.state.status).toBe("waiting-consult");
  });
});

describe("Lead records build release inputs for er-release-auto", () => {
  const base = { requestId: "REQ-2026-0200", pid: "PID-ER", threadId: "thr_2026-0200" };

  it("writes openMediums, waivers and changedFiles onto build, which the loader reads", () => {
    const record: Record<string, unknown> = { ...base, release: { priorDeploys: 2 } };
    expect(missingBuildReleaseFields(record)).toEqual(["openMediums", "waivers", "changedFiles"]);
    writeBuildReleaseInputs(record, { openMediums: 0, waivers: [], changedFiles: ["src/footer.ts"] });
    expect(missingBuildReleaseFields(record)).toEqual([]);
    const loaded = flowStateFromRequestRecord(record);
    if (!loaded.ok) throw new Error(loaded.errors.join(";"));
    expect(loaded.state.release).toEqual({
      openMediums: 0,
      waiver: false,
      changedFiles: ["src/footer.ts"],
      priorDeploys: 2,
    });
  });

  it("keeps missing fields undefined so the release rule falls back to a human card", () => {
    const loaded = flowStateFromRequestRecord({ ...base, release: { priorDeploys: 2 } });
    if (!loaded.ok) throw new Error(loaded.errors.join(";"));
    expect(loaded.state.release).toEqual({
      openMediums: undefined,
      waiver: undefined,
      changedFiles: undefined,
      priorDeploys: 2,
    });
  });

  it("does not invent values: invalid inputs throw", () => {
    const record: Record<string, unknown> = { ...base };
    expect(() => writeBuildReleaseInputs(record, { openMediums: -1, waivers: [], changedFiles: ["a"] })).toThrow(/openMediums/);
    expect(() => writeBuildReleaseInputs(record, { openMediums: 0, waivers: [], changedFiles: [] })).toThrow(/changedFiles/);
    expect(record.build).toBeUndefined();
  });
});
