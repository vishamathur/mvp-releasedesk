import { describe, expect, it } from "vitest";
import { createInMemoryStore, type RunContextStore } from "@releasedesk/core";
import { applyRemediationRound, buildSecurityObservation } from "./remediation-controller.js";

const SHA0 = "1".repeat(40);
const SHA1 = "2".repeat(40);
const SHA2 = "3".repeat(40);
const SHA3 = "4".repeat(40);

const high = {
  id: "SEC-A01",
  severity: "high",
  title: "Missing origin check",
  summary: "submit accepts cross-site posts",
  component: "apps/intake/submit.mjs",
  releaseBlocking: true,
};

async function addCompleted(
  store: RunContextStore,
  runId: string,
  role: "security" | "builder",
  round: number,
  output: Record<string, unknown>,
) {
  const { task } = await store.addTask(runId, {
    name: `${role} r${round}`,
    agentRole: role,
    status: "ready",
    retry: { attempt: 0, maxAttempts: 2 },
    input: round > 0 ? { remediationCycle: round } : {},
  });
  await store.startTask(runId, task.id);
  await store.completeTask(runId, task.id, output);
}

async function newRun(headRef?: string) {
  const store = createInMemoryStore();
  const run = await store.create({
    goal: "remediation controller test",
    target: { repository: "vishamathur/mvp-releasedesk", ...(headRef ? { headRef } : {}) },
  });
  return { store, runId: run.runId };
}

describe("Lead Remediation Controller", () => {
  it("skips the ledger (and says why) when there is no real commit SHA", async () => {
    const { store, runId } = await newRun("feature/branch-name");
    await addCompleted(store, runId, "security", 0, { findings: [high] });
    const result = buildSecurityObservation((await store.get(runId))!, 0);
    expect("skipped" in result && result.skipped).toMatch(/real SHAs only/);
  });

  it("records the baseline and asks Builder to fix the high finding by root cause", async () => {
    const { store, runId } = await newRun(SHA0);
    await addCompleted(store, runId, "security", 0, { findings: [high], telemetry: { totalTokens: 1200 } });
    const result = applyRemediationRound({ run: (await store.get(runId))!, round: 0 });
    expect(result.status).toBe("decided");
    if (result.status !== "decided") return;
    expect(result.ledger.findings).toHaveLength(1);
    expect(result.ledger.rounds[0]!.tokensUsed).toBe(1200);
    expect(result.decision.action).toBe("remediate");
    expect(result.decision.remediationBatches[0]!.rootCause).toBe("SEC-A01");
    expect(result.decision.autoPass).toBe(false);
  });

  it("escalates to the human after three rounds with the blocker still open, never passing", async () => {
    const { store, runId } = await newRun(SHA0);
    await addCompleted(store, runId, "security", 0, { findings: [high] });
    let ledger: unknown = undefined;
    let r = applyRemediationRound({ run: (await store.get(runId))!, round: 0 });
    if (r.status === "decided") ledger = r.ledger;
    const shas = [SHA1, SHA2, SHA3];
    for (let round = 1; round <= 3; round += 1) {
      await addCompleted(store, runId, "builder", round, { headSha: shas[round - 1], changedPaths: ["apps/intake/other.mjs"] });
      await addCompleted(store, runId, "security", round, { findings: [high] });
      r = applyRemediationRound({ run: (await store.get(runId))!, round, ledger });
      if (r.status === "decided") ledger = r.ledger;
    }
    expect(r.status).toBe("decided");
    if (r.status !== "decided") return;
    expect(r.decision.roundsCompleted).toBe(3);
    expect(r.decision.action).toBe("escalate");
    expect(r.decision.reasons.map((x) => x.code)).toEqual(expect.arrayContaining(["iteration_cap", "no_progress"]));
    expect(r.decision.builderDispatchAllowed).toBe(false);
    expect(r.decision.autoPass).toBe(false);
    expect(r.decision.humanSecurityGateRequired).toBe(true);
  });

  it("does not close a finding when Security marks the round incremental, even if it claims the file was read", async () => {
    const { store, runId } = await newRun(SHA0);
    await addCompleted(store, runId, "security", 0, { findings: [high], headSha: SHA0 });
    const baseline = applyRemediationRound({ run: (await store.get(runId))!, round: 0 });
    expect(baseline.status).toBe("decided");
    if (baseline.status !== "decided") return;
    await addCompleted(store, runId, "security", 1, {
      headSha: SHA1,
      findings: [],
      coverageComplete: true,
      coveredPaths: ["apps/intake/submit.mjs"],
      scope: "incremental",
    });
    const next = applyRemediationRound({ run: (await store.get(runId))!, round: 1, ledger: baseline.ledger });
    expect(next.status).toBe("decided");
    if (next.status !== "decided") return;
    expect(next.ledger.findings[0]!.status).toBe("open");
    expect(next.ledger.rounds[1]!.closed).toEqual([]);
    expect(next.ledger.rounds[1]!.scope).toBe("incremental");
  });

  it("refuses to start over a corrupt ledger", async () => {
    const { store, runId } = await newRun(SHA0);
    await addCompleted(store, runId, "security", 0, { findings: [high] });
    const run = (await store.get(runId))!;
    expect(() => applyRemediationRound({ run, round: 0, ledger: { schema: "bad" } })).toThrow(/corrupt/);
  });
});
