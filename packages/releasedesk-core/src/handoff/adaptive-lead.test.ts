import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dispatchKey, shouldDispatch } from "./dispatch-key.js";
import { HUMAN_GATE_IDS, SHARED_STAGE_IDS, loadProcessDefinitionsSync } from "./processes.js";
import { validateHandoffMessage, type HandoffMessage } from "./schema.js";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const REQ = {
  requirementsRef: "memory:pid.requirements.REQ-2026-0094.r2",
  requirementsSha256: "11".repeat(32),
  requirementsRevision: 2,
  scopeSha256: "22".repeat(32),
};

function msg(
  partial: Partial<HandoffMessage> &
    Pick<HandoffMessage, "kind" | "from" | "to" | "stage" | "action" | "summary">,
): HandoffMessage {
  return {
    v: 1,
    pid: "PID-ER",
    pidVersion: "1.1.0",
    requestId: "REQ-2026-0094",
    thread: { channel: "lead-chat", threadId: "thr_2026-0094" },
    artifactRefs: ["/workspace/releasedesk-state/REQ-2026-0094.json"],
    memoryKey: "pid.state.REQ-2026-0094",
    humanGate: null,
    ...REQ,
    ...partial,
  };
}

describe("dispatchKey", () => {
  it("is unique per specialist send and treats a retry with the same key as a no-op", () => {
    const recorded = new Set<string>();
    const standards = dispatchKey({
      requestId: "REQ-2026-0094",
      to: "standards",
      kind: "consult",
      stage: "estimation",
      action: "consult",
      scopeSha256: REQ.scopeSha256,
    });
    const security = dispatchKey({
      requestId: "REQ-2026-0094",
      to: "security",
      kind: "consult",
      stage: "estimation",
      action: "consult",
      scopeSha256: REQ.scopeSha256,
    });
    expect(standards).not.toBe(security);
    expect(shouldDispatch(recorded, standards)).toBe(true);
    recorded.add(standards);
    expect(shouldDispatch(recorded, standards)).toBe(false);
    expect(shouldDispatch(recorded, security)).toBe(true);
    const changedScope = dispatchKey({
      requestId: "REQ-2026-0094",
      to: "standards",
      kind: "consult",
      stage: "estimation",
      action: "consult",
      scopeSha256: "33".repeat(32),
    });
    expect(shouldDispatch(recorded, changedScope)).toBe(true);
  });
});

describe("mocked PID-ER adaptive Lead walkthrough", () => {
  const processes = loadProcessDefinitionsSync(workspaceRoot);

  it("keeps the PID-ER stage spine and human gates unchanged", () => {
    expect([...SHARED_STAGE_IDS]).toEqual([
      "intake",
      "estimation",
      "finance-approval",
      "security-compliance-approval",
      "build",
      "test-gate",
      "release-gate",
    ]);
    expect([...HUMAN_GATE_IDS]).toEqual([
      "proposal",
      "finance-approval",
      "security-compliance-approval",
      "release-gate",
    ]);
    const er = processes.find((p) => p.id === "PID-ER")!;
    expect(er.humanGates).toEqual([
      "finance-approval",
      "security-compliance-approval",
      "release-gate",
    ]);
    expect(er.botsMayAutoApprove).toBe(false);
    expect(er.securityMandatory).toBe(true);
    expect(er.stages.map((s) => s.id)).toEqual([...SHARED_STAGE_IDS]);
  });

  it("records one FDE consult, concurrent specialist sends, and required finance + security gates", () => {
    // Mocked timestamps (Asia/Calcutta). Not a live bot run.
    const trace: { at: string; from: string; to: string; kind: string; stage: string; action: string }[] = [];
    const recorded = new Set<string>();

    function send(at: string, m: HandoffMessage) {
      const result = validateHandoffMessage(m, processes);
      expect(result.ok, `${m.from}->${m.to} ${m.kind}/${m.action} @${m.stage}`).toBe(true);
      const key = dispatchKey({
        requestId: m.requestId,
        to: m.to,
        kind: m.kind,
        stage: m.stage,
        action: m.action,
        scopeSha256: m.scopeSha256,
        commitSha: m.commitSha,
      });
      if (m.from === "lead" && m.action !== "return") {
        expect(shouldDispatch(recorded, key), `duplicate ${key}`).toBe(true);
        recorded.add(key);
      }
      trace.push({ at, from: m.from, to: m.to, kind: m.kind, stage: m.stage, action: m.action });
    }

    send(
      "2026-12-01T12:00:00+05:30",
      msg({
        kind: "consult",
        from: "lead",
        to: "fde",
        stage: "intake",
        action: "consult",
        summary: "PID-ER baseline. Conversation fde-conversation:frozen.json@deadbeef.",
      }),
    );
    send(
      "2026-12-01T12:04:00+05:30",
      msg({
        kind: "consult",
        from: "fde",
        to: "lead",
        stage: "intake",
        action: "return",
        summary: "r2 buildable; hashes match.",
      }),
    );

    const concurrentAt = "2026-12-01T12:05:00+05:30";
    send(
      concurrentAt,
      msg({
        kind: "stage-handoff",
        from: "lead",
        to: "change-analyst",
        stage: "estimation",
        action: "start",
        summary: "Estimation start on frozen r2.",
      }),
    );
    send(
      concurrentAt,
      msg({
        kind: "consult",
        from: "lead",
        to: "standards",
        stage: "estimation",
        action: "consult",
        summary: "Map frozen r2 to policy.",
      }),
    );
    send(
      concurrentAt,
      msg({
        kind: "consult",
        from: "lead",
        to: "security",
        stage: "estimation",
        action: "consult",
        summary: "Baseline assessment of frozen r2; not the security-compliance-approval gate.",
      }),
    );

    const fdeSends = trace.filter((e) => e.from === "lead" && e.to === "fde");
    expect(fdeSends).toHaveLength(1);
    const wave = trace.filter((e) => e.at === concurrentAt);
    expect(wave.map((e) => `${e.kind}:${e.to}`).sort()).toEqual([
      "consult:security",
      "consult:standards",
      "stage-handoff:change-analyst",
    ]);

    send(
      "2026-12-01T12:15:00+05:30",
      msg({
        kind: "stage-handoff",
        from: "lead",
        to: "change-analyst",
        stage: "finance-approval",
        action: "start",
        summary: "Finance-approval ready for human.",
      }),
    );
    send(
      "2026-12-01T12:20:00+05:30",
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "Finance partner approved the sprint envelope.",
        humanGate: {
          gate: "finance-approval",
          status: "approved",
          decidedBy: "Vishal Mathur (Finance partner)",
          note: "2026-12-01T12:19:00+05:30 | verbatim: APPROVE finance-approval REQ-2026-0094 as Finance partner - ok",
        },
      }),
    );
    send(
      "2026-12-01T12:21:00+05:30",
      msg({
        kind: "stage-handoff",
        from: "lead",
        to: "security",
        stage: "security-compliance-approval",
        action: "start",
        summary: "Security-compliance-approval ready for human.",
      }),
    );
    send(
      "2026-12-01T12:30:00+05:30",
      msg({
        kind: "stage-return",
        from: "security",
        to: "lead",
        stage: "security-compliance-approval",
        action: "return",
        summary: "Officer approved; 0 release blockers.",
        humanGate: {
          gate: "security-compliance-approval",
          status: "approved",
          decidedBy: "Vishal Mathur (Security officer)",
          note: "2026-12-01T12:29:00+05:30 | verbatim: APPROVE security-compliance-approval REQ-2026-0094 as Security officer - ok",
        },
      }),
    );

    const autoFinance = validateHandoffMessage(
      msg({
        kind: "stage-return",
        from: "change-analyst",
        to: "lead",
        stage: "finance-approval",
        action: "return",
        summary: "Bot cannot approve finance.",
        humanGate: {
          gate: "finance-approval",
          status: "approved",
          decidedBy: "change-analyst",
          note: "2026-12-01T12:19:00+05:30 | verbatim: APPROVE",
        },
      }),
      processes,
    );
    expect(autoFinance.ok).toBe(false);
    if (!autoFinance.ok) expect(autoFinance.code).toBe("bot_cannot_approve");

    const skipSecurityGate = validateHandoffMessage(
      msg({
        kind: "stage-handoff",
        from: "lead",
        to: "builder",
        stage: "build",
        action: "start",
        // still a valid message shape — the walkthrough asserts process order separately
        summary: "Must not skip the security-compliance-approval gate.",
      }),
      processes,
    );
    expect(skipSecurityGate.ok).toBe(true);
    const er = processes.find((p) => p.id === "PID-ER")!;
    const ids = er.stages.map((s) => s.id);
    expect(ids.indexOf("finance-approval")).toBeLessThan(ids.indexOf("security-compliance-approval"));
    expect(ids.indexOf("security-compliance-approval")).toBeLessThan(ids.indexOf("build"));
    expect(trace.some((e) => e.stage === "finance-approval" && e.kind === "stage-return")).toBe(true);
    expect(trace.some((e) => e.stage === "security-compliance-approval" && e.kind === "stage-return")).toBe(
      true,
    );

    // Baseline comparison (REQ-2026-0005, measured 2026-11-30, Asia/Calcutta): 8 Lead→FDE consults, serial specialists, 2h28m.
    expect(fdeSends).toHaveLength(1);
    expect(wave).toHaveLength(3);
  });
});
