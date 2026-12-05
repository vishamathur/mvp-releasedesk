import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { nextActions, initialFlowState, type FlowState } from "./flow-engine.js";
import { FLOW_PROCESS_VERSION, FLOW_RULES_VERSION, SCOPE_FREEZE_GATE } from "./flow-rules.js";
import { HUMAN_GATE_IDS, SHARED_STAGE_IDS, loadProcessDefinitionsSync } from "./processes.js";
import type { HandoffMessage } from "./schema.js";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const processes = loadProcessDefinitionsSync(workspaceRoot);
const NOW = "2026-12-01T20:15:00+05:30";
const REQ_SHA = "11".repeat(32);
const SCOPE_SHA = "22".repeat(32);
const OTHER_SCOPE = "33".repeat(32);
const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HEAD2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const HASHES = {
  requirementsRef: "memory:pid.requirements.REQ-2026-0101.r1",
  requirementsSha256: REQ_SHA,
  requirementsRevision: 1,
  scopeSha256: SCOPE_SHA,
};

function stateOf(pid: "PID-ER" | "PID-NC" = "PID-ER", waves?: { total: number; current: number }): FlowState {
  return initialFlowState({
    requestId: "REQ-2026-0101",
    pid,
    threadId: "thr_2026-0101",
    waves,
  });
}

function msg(
  partial: Partial<HandoffMessage> &
    Pick<HandoffMessage, "kind" | "from" | "to" | "stage" | "action" | "summary">,
): HandoffMessage {
  return {
    v: 1,
    pid: "PID-ER",
    pidVersion: FLOW_PROCESS_VERSION,
    requestId: "REQ-2026-0101",
    thread: { channel: "lead-chat", threadId: "thr_2026-0101" },
    artifactRefs: ["pid.state.REQ-2026-0101"],
    memoryKey: "pid.state.REQ-2026-0101",
    humanGate: null,
    ...HASHES,
    ...partial,
  };
}

function gateNote(decision: "APPROVE" | "REJECT", gate: string): string {
  return `${NOW} | verbatim: ${decision} ${gate} REQ-2026-0101`;
}

function step(current: FlowState, message: HandoffMessage | null) {
  const result = nextActions(current, message, { processes, now: NOW });
  expect(result.ok, result.ok ? "ok" : result.errors.join("; ")).toBe(true);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result;
}

function types(actions: { type: string }[]): string[] {
  return actions.map((action) => action.type);
}

describe("flow rules and process spine", () => {
  it("keeps PID-ER and PID-NC spines and human gates on process 1.1.0", () => {
    expect(FLOW_RULES_VERSION).toBe("1.1.0");
    expect(FLOW_PROCESS_VERSION).toBe("1.1.0");
    const er = processes.find((p) => p.id === "PID-ER")!;
    const nc = processes.find((p) => p.id === "PID-NC")!;
    expect(er.version).toBe("1.1.0");
    expect(er.stages.map((s) => s.id)).toEqual([...SHARED_STAGE_IDS]);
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
    expect(er.humanGates).toEqual([
      "finance-approval",
      "security-compliance-approval",
      "release-gate",
    ]);
    expect(nc.humanGates).toEqual(["proposal", ...er.humanGates]);
    expect([...HUMAN_GATE_IDS]).toContain(SCOPE_FREEZE_GATE);
    expect(er.botsMayAutoApprove).toBe(false);
  });
});

describe("nextActions invariants", () => {
  it("opens with an FDE consult and does not invent customer text", () => {
    const opened = step(stateOf(), null);
    expect(opened.state.status).toBe("waiting-consult");
    expect(opened.state.waitingOn).toEqual(["fde"]);
    expect(opened.actions).toEqual([
      { type: "handoff", to: "fde", stage: "intake", kind: "consult", action: "consult", sameTurnAsHandoff: undefined },
    ]);
    expect(JSON.stringify(opened.state)).not.toMatch(/customerText|conversation|ask\b/);
  });

  it("rejects an invalid stage-return and leaves state unchanged", () => {
    const start = stateOf();
    const result = nextActions(start, { not: "a handoff" }, { processes, now: NOW });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("invalid_schema");
    expect(result.state).toEqual(start);
  });

  it("rejects a bot-approved human gate", () => {
    const mid: FlowState = {
      ...stateOf(),
      stage: "finance-approval",
      status: "waiting-human",
      owner: "change-analyst",
      pendingGate: "finance-approval",
      ...HASHES,
    };
    const result = nextActions(
      mid,
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "bot tried to approve",
        humanGate: {
          gate: "finance-approval",
          status: "approved",
          decidedBy: "change-analyst",
          note: gateNote("APPROVE", "finance-approval"),
        },
      }),
      { processes, now: NOW },
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("bot_cannot_approve");
    expect(result.state.stage).toBe("finance-approval");
    expect(result.state.scopeFrozen).toBe(false);
  });

  it("rejects a Lead-sent gate decision", () => {
    const result = nextActions(
      { ...stateOf(), stage: "finance-approval", status: "waiting-human", pendingGate: "finance-approval", ...HASHES },
      msg({
        kind: "stage-return",
        from: "lead",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "lead cannot approve",
        humanGate: {
          gate: "finance-approval",
          status: "approved",
          decidedBy: "Vishal Mathur",
          note: gateNote("APPROVE", "finance-approval"),
        },
      }),
      { processes, now: NOW },
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("bot_cannot_approve");
  });
});

describe("PID-ER happy path", () => {
  it("walks intake to merge, with scope freeze, review reuse, and merge only after GO", () => {
    let current = stateOf();
    current = step(current, null).state;

    current = step(
      current,
      msg({
        kind: "consult",
        from: "fde",
        to: "lead",
        stage: "intake",
        action: "return",
        summary: "baseline ready",
      }),
    ).state;
    expect(current.stage).toBe("estimation");
    expect(current.owner).toBe("change-analyst");

    // Estimation: owner return after standards consult still outstanding keeps us waiting.
    let result = step(
      current,
      msg({
        kind: "consult",
        from: "standards",
        to: "lead",
        stage: "estimation",
        action: "return",
        summary: "standards note",
      }),
    );
    current = result.state;
    // flow-rules 1.1.0: Security is in the same-turn estimation wave too.
    expect(current.waitingOn).toContain("security");
    result = step(
      current,
      msg({
        kind: "consult",
        from: "security",
        to: "lead",
        stage: "estimation",
        action: "return",
        summary: "security note",
      }),
    );
    current = result.state;
    result = step(
      current,
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "estimation",
        action: "return",
        summary: "estimate ready",
      }),
    );
    current = result.state;
    expect(current.stage).toBe("finance-approval");
    expect(current.status).toBe("waiting-human");
    expect(types(result.actions)).toContain("raise-human-gate");

    result = step(
      current,
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "finance approved",
        humanGate: {
          gate: "finance-approval",
          status: "approved",
          decidedBy: "Vishal Mathur (Finance partner)",
          note: gateNote("APPROVE", "finance-approval"),
        },
      }),
    );
    current = result.state;
    expect(current.stage).toBe("security-compliance-approval");
    expect(current.status).toBe("waiting-human");
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "security" && a.kind === "stage-handoff")).toBe(
      true,
    );
    // flow-rules 1.1.0: Standards and Change Analyst already answered at estimation on the same
    // requirements hash, so the security gate reuses that evidence instead of re-consulting.
    expect(
      result.actions.some((a) => a.type === "reuse-evidence" && a.actor === "standards" && a.reason === "prior-stage"),
    ).toBe(true);
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "standards")).toBe(false);

    result = step(
      current,
      msg({
        kind: "stage-return",
        from: "security",
        to: "lead",
        stage: "security-compliance-approval",
        action: "return",
        summary: "security approved",
        humanGate: {
          gate: "security-compliance-approval",
          status: "approved",
          decidedBy: "Vishal Mathur (Security officer)",
          note: gateNote("APPROVE", "security-compliance-approval"),
        },
      }),
    );
    current = result.state;
    expect(current.scopeFrozen).toBe(true);
    expect(current.stage).toBe("build");
    expect(current.status).toBe("waiting-build");

    const frozen = nextActions(
      current,
      msg({
        kind: "build-result",
        from: "builder",
        to: "lead",
        stage: "build",
        action: "return",
        summary: "changed scope",
        proposedBranch: "feat/x",
        prUrl: "https://github.com/example/repo/pull/1",
        testsPassed: true,
        testsSummary: "ok",
        commitSha: HEAD,
        scopeSha256: OTHER_SCOPE,
      }),
      { processes, now: NOW },
    );
    expect(frozen.ok).toBe(false);
    if (frozen.ok) throw new Error("expected scope freeze");
    expect(frozen.code).toBe("scope_frozen");
    expect(frozen.state.stage).toBe("build");

    result = step(
      current,
      msg({
        kind: "build-result",
        from: "builder",
        to: "lead",
        stage: "build",
        action: "return",
        summary: "pr ready",
        proposedBranch: "feat/x",
        prUrl: "https://github.com/example/repo/pull/1",
        testsPassed: true,
        testsSummary: "ok",
        commitSha: HEAD,
      }),
    );
    current = result.state;
    expect(current.stage).toBe("test-gate");
    expect(current.status).toBe("waiting-consult");
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "security" && a.kind === "consult")).toBe(true);
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "standards" && a.kind === "consult")).toBe(true);

    current = step(
      current,
      msg({
        kind: "consult",
        from: "security",
        to: "lead",
        stage: "build",
        action: "return",
        summary: "security review",
        commitSha: HEAD,
      }),
    ).state;
    current = {
      ...current,
      checks: { ciGreen: true, qaGreen: true, blockers: 0 },
    };
    result = step(
      current,
      msg({
        kind: "consult",
        from: "standards",
        to: "lead",
        stage: "build",
        action: "return",
        summary: "standards review",
        commitSha: HEAD,
      }),
    );
    current = result.state;
    expect(current.stage).toBe("release-gate");
    expect(current.status).toBe("waiting-human");
    expect(types(result.actions)).toContain("raise-human-gate");
    expect(result.actions.some((a) => a.type === "merge")).toBe(false);

    // Same head SHA: a checks tick reuses reviews and does not dispatch again.
    const reuseTick = step({ ...current, stage: "test-gate", status: "waiting-checks", pendingGate: null }, null);
    expect(reuseTick.actions.some((a) => a.type === "reuse-evidence" && a.reason === "head-sha")).toBe(true);
    expect(reuseTick.actions.some((a) => a.type === "handoff" && a.kind === "consult")).toBe(false);

    const noGoMerge = nextActions(
      { ...current, checks: { ciGreen: false, qaGreen: true, blockers: 0 } },
      msg({
        kind: "stage-return",
        from: "builder",
        to: "lead",
        stage: "release-gate",
        action: "return",
        summary: "GO with red checks",
        humanGate: {
          gate: "release-gate",
          status: "approved",
          decidedBy: "Vishal Mathur (Release manager)",
          note: `${NOW} | verbatim: GO release-gate REQ-2026-0101`,
        },
      }),
      { processes, now: NOW },
    );
    expect(noGoMerge.ok).toBe(false);
    if (noGoMerge.ok) throw new Error("expected checks_not_green");
    expect(noGoMerge.code).toBe("checks_not_green");
    expect(noGoMerge.state.status).not.toBe("merged");

    result = step(
      current,
      msg({
        kind: "stage-return",
        from: "builder",
        to: "lead",
        stage: "release-gate",
        action: "return",
        summary: "typed GO",
        humanGate: {
          gate: "release-gate",
          status: "approved",
          decidedBy: "Vishal Mathur (Release manager)",
          note: `${NOW} | verbatim: GO release-gate REQ-2026-0101`,
        },
      }),
    );
    expect(result.state.status).toBe("merged");
    expect(result.actions).toEqual(
      expect.arrayContaining([
        { type: "merge", method: "merge-commit" },
        { type: "report-live" },
      ]),
    );
  });
});

describe("waves, QA failure, reject, and new head SHA", () => {
  it("keeps intermediate waves out of the test and release gates", () => {
    const built: FlowState = {
      ...stateOf("PID-ER", { total: 2, current: 1 }),
      stage: "build",
      status: "waiting-build",
      owner: "builder",
      waitingOn: ["builder"],
      scopeFrozen: true,
      ...HASHES,
    };
    const result = step(
      built,
      msg({
        kind: "build-result",
        from: "builder",
        to: "lead",
        stage: "build",
        action: "return",
        summary: "wave 1",
        proposedBranch: "staging/wave-1",
        prUrl: "https://github.com/example/repo/pull/2",
        testsPassed: true,
        testsSummary: "ok",
        commitSha: HEAD,
      }),
    );
    expect(result.state.stage).toBe("build");
    expect(result.state.waves.current).toBe(2);
    expect(result.state.status).toBe("waiting-build");
    expect(result.actions).toEqual([
      { type: "handoff", to: "builder", stage: "build", kind: "stage-handoff", action: "start" },
    ]);
    expect(types(result.actions)).not.toContain("raise-human-gate");
  });

  it("returns a failed QA run to build for one remediate", () => {
    const waiting: FlowState = {
      ...stateOf(),
      stage: "test-gate",
      status: "waiting-checks",
      owner: "lead",
      scopeFrozen: true,
      headSha: HEAD,
      reviews: [
        { commitSha: HEAD, actor: "security" },
        { commitSha: HEAD, actor: "standards" },
      ],
      checks: { ciGreen: true, qaGreen: false, blockers: 0 },
      ...HASHES,
    };
    const result = step(waiting, null);
    expect(result.state.stage).toBe("build");
    expect(result.state.status).toBe("waiting-build");
    expect(result.actions.filter((a) => a.type === "reuse-evidence").map((a) => a.type === "reuse-evidence" ? a.actor : "")).toEqual(
      ["security", "standards"],
    );
    expect(result.actions.filter((a) => a.type === "handoff")).toEqual([
      { type: "handoff", to: "builder", stage: "build", kind: "stage-handoff", action: "remediate" },
    ]);
  });

  it("sends a finance REJECT back to estimation, without advancing", () => {
    const waiting: FlowState = {
      ...stateOf(),
      stage: "finance-approval",
      status: "waiting-human",
      owner: "change-analyst",
      pendingGate: "finance-approval",
      ...HASHES,
    };
    const result = step(
      waiting,
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "finance rejected",
        humanGate: {
          gate: "finance-approval",
          status: "rejected",
          decidedBy: "Vishal Mathur (Finance partner)",
          note: gateNote("REJECT", "finance-approval"),
        },
      }),
    );
    expect(result.state.stage).toBe("estimation");
    expect(result.state.status).toBe("rejected");
    expect(result.state.scopeFrozen).toBe(false);
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "change-analyst" && a.stage === "estimation")).toBe(
      true,
    );
  });

  describe("combined estimation + finance-approval return", () => {
    const atEstimation = (): FlowState => ({
      ...stateOf(),
      stage: "estimation",
      status: "waiting-consult",
      owner: "change-analyst",
      waitingOn: ["change-analyst"],
      ...HASHES,
    });
    const approved = {
      gate: "finance-approval" as const,
      status: "approved" as const,
      decidedBy: "Vishal Mathur (Finance partner)",
      note: gateNote("APPROVE", "finance-approval"),
    };

    for (const stage of ["estimation", "finance-approval"]) {
      it(`applies one return (stage ${stage}) carrying the estimate and the approved gate, without raising the gate again`, () => {
        const result = step(
          atEstimation(),
          msg({
            kind: "stage-return",
            from: "change-analyst",
            to: "lead",
            stage,
            action: "return",
            summary: "estimate ready and finance approved",
            humanGate: approved,
          }),
        );
        expect(result.state.stage).toBe("security-compliance-approval");
        expect(result.state.status).toBe("waiting-human");
        expect(result.actions[0]).toMatchObject({ type: "record-transition", from: "estimation", to: "finance-approval" });
        expect(result.actions.filter((a) => a.type === "raise-human-gate")).toEqual([
          { type: "raise-human-gate", gate: "security-compliance-approval", owner: "security" },
        ]);
      });
    }

    it("sends a combined REJECT back to estimation", () => {
      const result = step(
        atEstimation(),
        msg({
          kind: "stage-return",
          from: "change-analyst",
          to: "lead",
          stage: "estimation",
          action: "return",
          summary: "estimate ready; finance rejected",
          humanGate: { ...approved, status: "rejected", note: gateNote("REJECT", "finance-approval") },
        }),
      );
      expect(result.state.stage).toBe("estimation");
      expect(result.state.status).toBe("rejected");
    });

    it("does not let a later gate skip a pending human gate", () => {
      const pending: FlowState = { ...atEstimation(), stage: "finance-approval", status: "waiting-human", waitingOn: [], pendingGate: "finance-approval" };
      const result = nextActions(
        pending,
        msg({
          kind: "stage-return",
          from: "security",
          to: "lead",
          stage: "security-compliance-approval",
          action: "return",
          summary: "security decided",
          humanGate: {
            gate: "security-compliance-approval",
            status: "approved",
            decidedBy: "Vishal Mathur",
            note: gateNote("APPROVE", "security-compliance-approval"),
          },
        }),
        { processes, now: NOW },
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.state.stage).not.toBe("build");
    });
  });

  it("auto-advances the test gate when QA is not configured", () => {
    const waiting: FlowState = {
      ...stateOf(),
      stage: "test-gate",
      status: "waiting-checks",
      owner: "lead",
      scopeFrozen: true,
      headSha: HEAD,
      reviews: [
        { commitSha: HEAD, actor: "security" },
        { commitSha: HEAD, actor: "standards" },
      ],
      checks: { ciGreen: true, qaGreen: null, blockers: 0 },
      ...HASHES,
    };
    const result = step(waiting, null);
    expect(result.state.stage).toBe("release-gate");
    expect(types(result.actions)).toContain("raise-human-gate");
  });

  it("does not reuse Security's review of a new head SHA", () => {
    const waiting: FlowState = {
      ...stateOf(),
      stage: "test-gate",
      status: "waiting-checks",
      owner: "lead",
      scopeFrozen: true,
      headSha: HEAD2,
      reviews: [
        { commitSha: HEAD, actor: "security" },
        { commitSha: HEAD, actor: "standards" },
      ],
      evidence: [
        {
          requestId: "REQ-2026-0101",
          artifactType: "review",
          sha256: REQ_SHA,
          producingActor: "security",
          policyVersion: null,
          commitSha: HEAD,
          at: NOW,
        },
      ],
      checks: { ciGreen: true, qaGreen: true, blockers: 0 },
      ...HASHES,
    };
    const result = step(waiting, null);
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "security" && a.kind === "consult")).toBe(true);
    expect(result.actions.some((a) => a.type === "reuse-evidence" && a.actor === "security")).toBe(false);
    expect(result.state.stage).toBe("test-gate");
    expect(result.state.status).toBe("waiting-consult");
  });
});

describe("PID-NC prefix and parallel estimation", () => {
  it("skips customer-onboarding for an already-active customer and goes intake to discovery", () => {
    const current = { ...stateOf("PID-NC"), customerActive: true };
    const opened = step(current, null).state;
    const after = step(
      opened,
      msg({
        pid: "PID-NC",
        kind: "consult",
        from: "fde",
        to: "lead",
        stage: "intake",
        action: "return",
        summary: "baseline ready",
      }),
    );
    expect(after.state.stage).toBe("discovery");
    expect(after.state.owner).toBe("change-analyst");
    expect(after.actions.some((a) => a.type === "record-transition" && a.to === "discovery")).toBe(true);
    expect(after.actions.some((a) => a.type === "record-transition" && a.to === "customer-onboarding")).toBe(false);
    expect(after.actions.some((a) => a.type === "handoff" && a.to === "change-analyst" && a.stage === "discovery")).toBe(
      true,
    );
  });

  it("goes intake → onboarding consult → discovery, and fans out estimation consults", () => {
    let current = stateOf("PID-NC");
    current = step(current, null).state;
    const afterFde = step(
      current,
      msg({
        pid: "PID-NC",
        kind: "consult",
        from: "fde",
        to: "lead",
        stage: "intake",
        action: "return",
        summary: "baseline ready",
      }),
    );
    current = afterFde.state;
    expect(current.stage).toBe("customer-onboarding");
    expect(afterFde.actions.some((a) => a.type === "handoff" && a.to === "change-analyst" && a.kind === "consult")).toBe(
      true,
    );

    const afterOnboarding = step(
      current,
      msg({
        pid: "PID-NC",
        kind: "consult",
        from: "change-analyst",
        to: "lead",
        stage: "customer-onboarding",
        action: "return",
        summary: "dossier ready",
      }),
    );
    current = afterOnboarding.state;
    expect(current.stage).toBe("discovery");
    expect(current.owner).toBe("change-analyst");

    const estimation: FlowState = {
      ...current,
      stage: "estimation",
      status: "open",
      owner: "change-analyst",
      pendingGate: null,
      waitingOn: [],
    };
    const entered = nextActions(
      { ...estimation, status: "waiting-human", stage: "proposal", owner: "change-analyst", pendingGate: "proposal" },
      msg({
        pid: "PID-NC",
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "proposal",
        action: "return",
        summary: "proposal approved",
        humanGate: {
          gate: "proposal",
          status: "approved",
          decidedBy: "Vishal Mathur (Customer sponsor)",
          note: gateNote("APPROVE", "proposal"),
        },
      }),
      { processes, now: NOW },
    );
    expect(entered.ok).toBe(true);
    if (!entered.ok) throw new Error(entered.errors.join("; "));
    expect(entered.state.stage).toBe("estimation");
    const consults = entered.actions.filter((a) => a.type === "handoff" && a.kind === "consult").map((a) => a.type === "handoff" ? a.to : "");
    expect(consults.sort()).toEqual(["builder", "security", "standards"]);
    expect(entered.actions.some((a) => a.type === "handoff" && a.to === "change-analyst" && a.kind === "stage-handoff")).toBe(
      true,
    );
  });
});

describe("flow-rules 1.1.0 parallel estimation wave", () => {
  function atEstimation(): ReturnType<typeof step> {
    let current = stateOf();
    current = step(current, null).state;
    return step(
      current,
      msg({ kind: "consult", from: "fde", to: "lead", stage: "intake", action: "return", summary: "baseline ready" }),
    );
  }

  it("PID-ER: dispatches Change Analyst, Security and Standards in the same turn", () => {
    const result = atEstimation();
    expect(result.state.stage).toBe("estimation");
    const sends = result.actions.filter((a) => a.type === "handoff");
    expect(sends.some((a) => a.type === "handoff" && a.to === "change-analyst" && a.kind === "stage-handoff")).toBe(true);
    const consults = sends.filter((a) => a.type === "handoff" && a.kind === "consult");
    expect(consults.map((a) => (a.type === "handoff" ? a.to : "")).sort()).toEqual(["security", "standards"]);
    expect(consults.every((a) => a.type === "handoff" && a.sameTurnAsHandoff === true)).toBe(true);
    expect([...result.state.waitingOn].sort()).toEqual(["change-analyst", "security", "standards"]);
  });

  it("does not advance to the finance gate until every wave member has returned", () => {
    let current = atEstimation().state;
    current = step(
      current,
      msg({ kind: "stage-return", from: "change-analyst", to: "lead", stage: "estimation", action: "return", summary: "estimate" }),
    ).state;
    expect(current.stage).toBe("estimation");
    current = step(
      current,
      msg({ kind: "consult", from: "standards", to: "lead", stage: "estimation", action: "return", summary: "std" }),
    ).state;
    expect(current.stage).toBe("estimation");
    const last = step(
      current,
      msg({ kind: "consult", from: "security", to: "lead", stage: "estimation", action: "return", summary: "sec" }),
    );
    expect(last.state.stage).toBe("finance-approval");
    expect(last.state.status).toBe("waiting-human");
  });

  function financeApproved(requirementsSha256: string) {
    let current = atEstimation().state;
    for (const from of ["standards", "security"] as const) {
      current = step(current, msg({ kind: "consult", from, to: "lead", stage: "estimation", action: "return", summary: "ok" })).state;
    }
    current = step(
      current,
      msg({ kind: "stage-return", from: "change-analyst", to: "lead", stage: "estimation", action: "return", summary: "estimate" }),
    ).state;
    return step(
      current,
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "finance approved",
        requirementsSha256,
        humanGate: {
          gate: "finance-approval",
          status: "approved",
          decidedBy: "Vishal Mathur (Finance partner)",
          note: gateNote("APPROVE", "finance-approval"),
        },
      }),
    );
  }

  it("security gate reuses estimation evidence on the same requirements hash, but still raises the human gate", () => {
    const result = financeApproved(REQ_SHA);
    expect(result.state.stage).toBe("security-compliance-approval");
    const reused = result.actions.filter((a) => a.type === "reuse-evidence").map((a) => (a.type === "reuse-evidence" ? a.actor : ""));
    expect(reused.sort()).toEqual(["change-analyst", "standards"]);
    expect(result.actions.some((a) => a.type === "handoff" && a.to === "security" && a.kind === "stage-handoff")).toBe(true);
    expect(result.actions.some((a) => a.type === "raise-human-gate" && a.gate === "security-compliance-approval")).toBe(true);
    expect(result.state.pendingGate).toBe("security-compliance-approval");
  });

  it("security gate re-consults when the requirements hash changed after estimation", () => {
    const result = financeApproved("44".repeat(32));
    const consults = result.actions
      .filter((a) => a.type === "handoff" && a.kind === "consult")
      .map((a) => (a.type === "handoff" ? a.to : ""));
    expect(consults.sort()).toEqual(["change-analyst", "standards"]);
    expect(result.actions.some((a) => a.type === "reuse-evidence")).toBe(false);
  });
});
