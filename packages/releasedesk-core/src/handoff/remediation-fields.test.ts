import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadProcessDefinitionsSync } from "./processes.js";
import { validateHandoffMessage } from "./schema.js";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const processes = loadProcessDefinitionsSync(workspaceRoot);

function remediate(extra: Record<string, unknown> = {}) {
  return {
    v: 1,
    kind: "stage-handoff",
    pid: "PID-ER",
    pidVersion: "1.1.0",
    requestId: "REQ-2026-0001",
    thread: { channel: "lead-chat", threadId: "thr_2026-0001" },
    from: "lead",
    to: "builder",
    stage: "build",
    action: "remediate",
    summary: "Fix root cause A01 only.",
    artifactRefs: ["memory:pid.ledger.REQ-2026-0001"],
    memoryKey: "pid.state.REQ-2026-0001",
    humanGate: null,
    ...extra,
  };
}

describe("handoff remediation fields (optional, backward compatible)", () => {
  it("still accepts a remediate handoff without the new fields", () => {
    expect(validateHandoffMessage(remediate(), processes).ok).toBe(true);
  });

  it("accepts remediationRound, findingIds, commitSha and budget", () => {
    const result = validateHandoffMessage(
      remediate({
        remediationRound: 2,
        findingIds: ["FND-0123456789ab"],
        commitSha: "8e69e40",
        budget: { tokenBudget: 1000000, tokensUsed: 238532, maxRounds: 3 },
      }),
      processes,
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a remediate handoff over the round cap", () => {
    const result = validateHandoffMessage(remediate({ remediationRound: 4 }), processes);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("remediation_cap_reached");
      expect(result.errors.join(" ")).toMatch(/never a security pass/);
    }
    const lowerCap = validateHandoffMessage(
      remediate({ remediationRound: 3, budget: { tokenBudget: 10, tokensUsed: 1, maxRounds: 2 } }),
      processes,
    );
    expect(lowerCap.ok).toBe(false);
  });

  it("rejects a cap above 3, malformed finding ids and SHAs", () => {
    expect(validateHandoffMessage(remediate({ budget: { tokenBudget: 10, tokensUsed: 0, maxRounds: 4 } }), processes).ok).toBe(false);
    expect(validateHandoffMessage(remediate({ findingIds: ["N41"] }), processes).ok).toBe(false);
    expect(validateHandoffMessage(remediate({ commitSha: "main" }), processes).ok).toBe(false);
    expect(validateHandoffMessage(remediate({ remediationRound: 0 }), processes).ok).toBe(false);
  });
});
