import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadProcessDefinitionsSync } from "./processes.js";
import { scopeRef, validateHandoffMessage } from "./schema.js";
import { scopeSha256Of } from "../scope-hash.js";

const PROCESS_DEFINITIONS = loadProcessDefinitionsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.."));
const SCOPE = scopeSha256Of("# REQ-1 scope\n- add risk tier\n");
const OTHER = scopeSha256Of("# REQ-1 scope\n- add risk tier\n- and a new page\n");

function buildStart(over: Record<string, unknown> = {}) {
  return {
    v: 1,
    kind: "stage-handoff",
    pid: "PID-ER",
    pidVersion: "1.1.0",
    requestId: "REQ-0001",
    thread: { channel: "lead-chat", threadId: "thr_0001" },
    from: "lead",
    to: "builder",
    stage: "build",
    action: "start",
    summary: "Build the approved scope",
    artifactRefs: [] as string[],
    memoryKey: "pid.state.REQ-0001",
    humanGate: null,
    ...over,
  };
}

describe("scope hash binding (spec: no Cursor dispatch without the approved current contract)", () => {
  it("hashes the same scope the same way across line endings and trailing spaces, and a changed scope differently", () => {
    expect(scopeSha256Of("# REQ-1 scope  \r\n- add risk tier\r\n\r\n")).toBe(SCOPE);
    expect(OTHER).not.toBe(SCOPE);
    expect(() => scopeSha256Of("  ")).toThrow();
  });

  it("lets a build start that carries the hash both approvals recorded", () => {
    const r = validateHandoffMessage(
      buildStart({ scopeSha256: SCOPE, scopeRevision: 1, artifactRefs: [scopeRef("finance-approval", SCOPE), scopeRef("security-compliance-approval", SCOPE)] }),
      PROCESS_DEFINITIONS,
    );
    expect(r.ok).toBe(true);
  });

  it("blocks a build whose scope was not approved at both gates, or was superseded", () => {
    const missingSecurity = validateHandoffMessage(buildStart({ scopeSha256: SCOPE, artifactRefs: [scopeRef("finance-approval", SCOPE)] }), PROCESS_DEFINITIONS);
    expect(missingSecurity).toMatchObject({ ok: false, code: "scope_not_approved" });
    const superseded = validateHandoffMessage(
      buildStart({ scopeSha256: OTHER, artifactRefs: [scopeRef("finance-approval", SCOPE), scopeRef("security-compliance-approval", SCOPE)] }),
      PROCESS_DEFINITIONS,
    );
    expect(superseded).toMatchObject({ ok: false, code: "scope_not_approved" });
    const hashDropped = validateHandoffMessage(
      buildStart({ artifactRefs: [scopeRef("finance-approval", SCOPE), scopeRef("security-compliance-approval", SCOPE)] }),
      PROCESS_DEFINITIONS,
    );
    expect(hashDropped).toMatchObject({ ok: false, code: "scope_not_approved" });
  });

  it("keeps requests that predate scope binding working (no hash, no scope refs)", () => {
    expect(validateHandoffMessage(buildStart(), PROCESS_DEFINITIONS).ok).toBe(true);
  });

  it("requires the human's approval note to quote the hash it approves", () => {
    const ret = (note: string) => ({
      ...buildStart(),
      kind: "stage-return",
      from: "change-analyst",
      to: "lead",
      stage: "finance-approval",
      action: "return",
      scopeSha256: SCOPE,
      humanGate: { gate: "finance-approval", status: "approved", decidedBy: "Vishal Mathur (Finance partner)", note },
    });
    expect(validateHandoffMessage(ret(`2026-11-29T12:55:00+05:30 | verbatim: APPROVE finance-approval REQ-0001 scope ${SCOPE.slice(0, 12)} as Finance partner - ok`), PROCESS_DEFINITIONS).ok).toBe(true);
    expect(validateHandoffMessage(ret("2026-11-29T12:55:00+05:30 | verbatim: APPROVE finance-approval REQ-0001 as Finance partner - ok"), PROCESS_DEFINITIONS)).toMatchObject({
      ok: false,
      code: "scope_not_approved",
    });
  });

  it("puts buildTokensUsed on build-result only", () => {
    expect(validateHandoffMessage(buildStart({ buildTokensUsed: 10 }), PROCESS_DEFINITIONS).ok).toBe(false);
  });
});
