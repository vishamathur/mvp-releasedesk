import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runFlowNext } from "./flow-next.ts";

const REQ = "aa".repeat(32);
const SCOPE = "bb".repeat(32);

function writeState(dir: string, extra: Record<string, unknown> = {}) {
  const requestId = "REQ-2026-0102";
  writeFileSync(
    path.join(dir, `${requestId}.json`),
    JSON.stringify({
      requestId,
      pid: "PID-ER",
      processVersion: "1.1.0",
      threadId: "thr_2026-0102",
      thread: { channel: "lead-chat", threadId: "thr_2026-0102" },
      stage: "done",
      status: "done",
      owner: "lead",
      pendingGate: null,
      requirements: {
        revision: 1,
        requirementsRef: "memory:pid.requirements.REQ-2026-0102.r1",
        requirementsSha256: REQ,
        scopeSha256: SCOPE,
      },
      build: { testsPassed: true, leadVerified: "SUCCESS", securityBlockers: 0, merged: { mergeCommit: "d".repeat(40) } },
      customer: { legalName: "should-not-copy" },
      conversation: ["should-not-copy"],
      ask: "should-not-copy",
      ...extra,
    }),
  );
  return requestId;
}

test("prints no-op actions for a merged request and drops prose", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-next-"));
  const requestId = writeState(dir);
  const { code, output } = runFlowNext(["--request", requestId, "--state-dir", dir]);
  assert.equal(code, 0);
  assert.equal(output.ok, true);
  assert.equal(output.status, "merged");
  assert.ok(output.actions?.some((a) => a.type === "none"));
  const dump = JSON.stringify(output);
  assert.equal(dump.includes("should-not-copy"), false);
  assert.equal(dump.includes("legalName"), false);
  assert.equal(dump.includes("conversation"), false);
});

test("applies a valid stage-return from --return without writing", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-next-"));
  const requestId = writeState(dir, { stage: "intake", status: "open", build: undefined });
  const ret = path.join(dir, "return.json");
  writeFileSync(
    ret,
    JSON.stringify({
      v: 1,
      kind: "consult",
      pid: "PID-ER",
      pidVersion: "1.1.0",
      requestId,
      thread: { channel: "lead-chat", threadId: "thr_2026-0102" },
      from: "fde",
      to: "lead",
      stage: "intake",
      action: "return",
      summary: "baseline ready",
      artifactRefs: [`${dir}/${requestId}.json`],
      memoryKey: `pid.state.${requestId}`,
      humanGate: null,
      requirementsRef: "memory:pid.requirements.REQ-2026-0102.r1",
      requirementsSha256: REQ,
      requirementsRevision: 1,
      scopeSha256: SCOPE,
    }),
  );
  const { code, output } = runFlowNext(["--request", requestId, "--return", ret, "--state-dir", dir]);
  assert.equal(code, 0, output.errors?.join("; "));
  assert.equal(output.ok, true);
  assert.equal(output.stage, "estimation");
  assert.ok(output.actions?.some((a) => a.type === "handoff" && a.to === "change-analyst"));
});

test("prints an error action when the request file is missing and there is no --return", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-next-"));
  const { code, output } = runFlowNext(["--request", "REQ-MISSING", "--state-dir", dir]);
  assert.equal(code, 2);
  assert.equal(output.ok, false);
  assert.equal(output.code, "missing_state");
  assert.equal(output.actions?.[0]?.type, "error");
  assert.match(String(output.actions?.[0] && output.actions[0].type === "error" ? output.actions[0].reason : ""), /State file not found/);
});

test("derives structured state from --return when the state file is missing", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "flow-next-"));
  const requestId = "REQ-2026-0102";
  const ret = path.join(dir, "return.json");
  writeFileSync(
    ret,
    JSON.stringify({
      v: 1,
      kind: "consult",
      pid: "PID-NC",
      pidVersion: "1.1.0",
      requestId,
      thread: { channel: "lead-chat", threadId: "thr_2026-0102" },
      from: "fde",
      to: "lead",
      stage: "intake",
      action: "return",
      summary: "baseline ready",
      artifactRefs: ["memory:skip"],
      memoryKey: `pid.state.${requestId}`,
      humanGate: null,
      requirementsRef: "memory:pid.requirements.REQ-2026-0102.r1",
      requirementsSha256: REQ,
      requirementsRevision: 1,
      scopeSha256: SCOPE,
    }),
  );
  const { code, output } = runFlowNext([
    "--request",
    requestId,
    "--return",
    ret,
    "--state-dir",
    dir,
    "--customer-active",
  ]);
  assert.equal(code, 0, output.errors?.join("; "));
  assert.equal(output.ok, true);
  assert.equal(output.stage, "discovery");
  assert.equal(output.state?.customerActive, true);
});
