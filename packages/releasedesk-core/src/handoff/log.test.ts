import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildTrace, LOG_EVENTS, parseJsonl } from "./log.js";
import { readLogDir } from "./log-dir.js";
import { adaptLiveLogRecord, CANONICAL_LOG_EVENTS, LIVE_KIND_TO_EVENT } from "./live-log.js";
import { loadProcessDefinitionsSync } from "./processes.js";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const sample = [
  '{"requestId":"REQ-1","seq":1,"at":"2026-11-22T09:00:01.000Z","event":"transition","pid":"PID-NC","pidVersion":"1.1.0","from":"lead","to":"lead","stage":"proposal","summary":"discovery to proposal"}',
  '{"requestId":"REQ-1","seq":2,"at":"2026-11-22T09:00:02.000Z","event":"gate-decision","pid":"PID-NC","pidVersion":"1.1.0","from":"change-analyst","to":"lead","stage":"proposal","gate":"proposal","decidedBy":"Priya Shah","gateOwner":"change-analyst","verbatim":"2026-11-22T09:00:02.000Z | verbatim: approved","summary":"proposal approved"}',
  '{"requestId":"REQ-1","seq":3,"at":"2026-11-22T09:00:03.000Z","event":"reject","pid":"PID-NC","pidVersion":"1.1.0","from":"lead","to":"lead","stage":"proposal","rejectCode":"bot_cannot_approve","summary":"lead cannot approve","message":{"v":1,"kind":"stage-return","pid":"PID-NC","pidVersion":"1.1.0","requestId":"REQ-1","thread":{"channel":"lead-chat","threadId":"thr_1"},"from":"lead","to":"lead","stage":"proposal","action":"return","summary":"lead cannot approve","artifactRefs":[],"memoryKey":"pid.state.REQ-1","humanGate":{"gate":"proposal","decision":"approved","decidedBy":"lead","note":"2026-11-22T09:00:03.000Z | verbatim: no"}}}',
  "not json",
].join("\n");

describe("Release Desk Log JSONL", () => {
  const processes = loadProcessDefinitionsSync(workspaceRoot);
  const dir = mkdtempSync(path.join(tmpdir(), "releasedesk-log-"));
  writeFileSync(path.join(dir, "REQ-1.jsonl"), `${sample}\n`);
  writeFileSync(path.join(dir, "other.jsonl"), '{"requestId":"REQ-2","seq":1,"at":"2026-11-22T09:00:01.000Z","event":"note","pid":"PID-ER","pidVersion":"1.1.0","from":"log","to":"log","summary":"note"}\n');

  it("reads a directory, skips a bad line, and groups by request", () => {
    const read = readLogDir(dir);
    expect(read.requests["REQ-1"]).toHaveLength(3);
    expect(read.requests["REQ-2"]).toHaveLength(1);
    expect(read.malformed.length).toBeGreaterThanOrEqual(1);
    const seqs = read.requests["REQ-1"]!.map((line) => line.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it("builds a trace with a gate decision and a bot_cannot_approve anomaly", () => {
    const read = readLogDir(dir);
    const trace = buildTrace(read.requests["REQ-1"]!, processes);
    expect(trace.pid).toBe("PID-NC");
    expect(trace.pidVersion).toBe("1.1.0");
    expect(trace.currentStage).toBe("proposal");
    expect(trace.gateDecisions.map((item) => `${item.gate}:${item.decidedBy}`)).toEqual([
      "proposal:Priya Shah",
    ]);
    expect(trace.timeline.some((line) => line.event === "reject" && line.rejectCode === "bot_cannot_approve")).toBe(true);
  });

  it("does not throw when the directory is missing", () => {
    expect(readLogDir(path.join(dir, "missing")).requests).toEqual({});
  });
});

describe("live log field adapter", () => {
  it("keeps the documented event list in sync with LOG_EVENTS", () => {
    expect([...CANONICAL_LOG_EVENTS]).toEqual([...LOG_EVENTS]);
    expect(new Set(Object.values(LIVE_KIND_TO_EVENT)).size).toBeGreaterThan(0);
  });

  it("accepts host timestampIST/kind/process/version without dropping extra fields as malformed", () => {
    const live = {
      requestId: "REQ-20261130-LOGADAPT",
      seq: 1,
      timestampIST: "2026-11-26T08:38:31+05:30",
      kind: "stage-transition",
      process: "pid-er",
      version: "1.1.0",
      from: "lead",
      to: "lead",
      stage: "intake",
      summary: "opened",
      copies: ["log"],
      thread: "lead-chat",
      anomalies: [],
    };
    const adapted = adaptLiveLogRecord(live) as Record<string, unknown>;
    expect(adapted).toMatchObject({
      at: "2026-11-26T08:38:31+05:30",
      event: "transition",
      pid: "PID-ER",
      pidVersion: "1.1.0",
      kind: "stage-transition",
    });
    expect(adapted).not.toHaveProperty("timestampIST");
    expect(adapted).not.toHaveProperty("process");
    expect(adapted).not.toHaveProperty("copies");
    const parsed = parseJsonl(`${JSON.stringify(live)}\n`);
    expect(parsed.malformed).toEqual([]);
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0]).toMatchObject({ event: "transition", pid: "PID-ER", at: "2026-11-26T08:38:31+05:30" });
  });

  it("leaves the canonical at/event/pid/pidVersion shape unchanged", () => {
    const canonical = {
      requestId: "REQ-20261130-LOGADAPT",
      seq: 2,
      at: "2026-11-22T09:00:01.000Z",
      event: "note",
      pid: "PID-NC",
      pidVersion: "1.1.0",
      from: "log",
      to: "log",
      summary: "note",
    };
    expect(adaptLiveLogRecord(canonical)).toEqual(canonical);
    const parsed = parseJsonl(`${JSON.stringify(canonical)}\n`);
    expect(parsed.malformed).toEqual([]);
    expect(parsed.lines[0]).toMatchObject(canonical);
  });

  it("prefers canonical fields when both shapes are present", () => {
    const both = {
      requestId: "REQ-20261130-LOGADAPT",
      seq: 3,
      at: "2026-11-22T09:00:01.000Z",
      timestampIST: "2026-11-26T08:38:31+05:30",
      event: "gate-decision",
      kind: "consult",
      pid: "PID-ER",
      process: "pid-nc",
      pidVersion: "2.0.0",
      version: "1.1.0",
      from: "lead",
      to: "log",
      summary: "both",
      gate: "finance-approval",
    };
    expect(adaptLiveLogRecord(both)).toMatchObject({
      at: "2026-11-22T09:00:01.000Z",
      event: "gate-decision",
      pid: "PID-ER",
      pidVersion: "2.0.0",
    });
  });

  it("lifts build-result host fields into message and maps kind to received", () => {
    const live = {
      requestId: "REQ-20261130-LOGADAPT",
      seq: 4,
      timestampIST: "2026-11-26T09:00:00+05:30",
      kind: "build-result",
      process: "pid-er",
      version: "1.1.0",
      from: "builder",
      to: "lead",
      summary: "build finished",
      prUrl: "https://github.com/acme/kyc-ER/pull/7",
      head: "abcdef1234567890abcdef1234567890abcdef12",
      testsPassed: true,
    };
    const adapted = adaptLiveLogRecord(live) as { event: string; message: Record<string, unknown> };
    expect(adapted.event).toBe("received");
    expect(adapted.message).toMatchObject({
      kind: "build-result",
      prUrl: "https://github.com/acme/kyc-ER/pull/7",
      commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      testsPassed: true,
    });
  });

  it("fills verbatim from verbatimReply, then decision, on a gate-decision", () => {
    const viaReply = adaptLiveLogRecord({
      requestId: "REQ-20261130-LOGADAPT",
      seq: 5,
      timestampIST: "2026-11-26T10:00:00+05:30",
      kind: "gate-decision",
      process: "pid-er",
      version: "1.1.0",
      from: "vishal",
      to: "lead",
      summary: "finance",
      gate: "finance-approval",
      verbatimReply: "APPROVE",
    }) as { verbatim: string; event: string };
    expect(viaReply).toMatchObject({ event: "gate-decision", verbatim: "APPROVE" });
    const viaDecision = adaptLiveLogRecord({
      requestId: "REQ-20261130-LOGADAPT",
      seq: 6,
      timestampIST: "2026-11-26T10:00:00+05:30",
      kind: "gate-decision",
      process: "pid-er",
      version: "1.1.0",
      from: "vishal",
      to: "lead",
      summary: "finance",
      gate: "finance-approval",
      decision: "approved",
    }) as { verbatim: string };
    expect(viaDecision.verbatim).toBe("approved");
  });

  it("reads a directory of live-format lines and still groups a canonical file", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "releasedesk-live-log-"));
    writeFileSync(
      path.join(dir, "REQ-20261130-LOGADAPT.jsonl"),
      `${JSON.stringify({
        requestId: "REQ-20261130-LOGADAPT",
        seq: 1,
        timestampIST: "2026-11-26T08:38:31+05:30",
        kind: "note",
        process: "pid-nc",
        version: "1.1.0",
        from: "lead",
        to: "log",
        summary: "live note",
        copies: [],
        anomalies: [],
      })}\n`,
    );
    writeFileSync(
      path.join(dir, "canonical.jsonl"),
      '{"requestId":"REQ-2","seq":1,"at":"2026-11-22T09:00:01.000Z","event":"note","pid":"PID-ER","pidVersion":"1.1.0","from":"log","to":"log","summary":"note"}\n',
    );
    const read = readLogDir(dir);
    expect(read.malformed).toEqual([]);
    expect(read.requests["REQ-20261130-LOGADAPT"]![0]).toMatchObject({
      event: "note",
      pid: "PID-NC",
      at: "2026-11-26T08:38:31+05:30",
    });
    expect(read.requests["REQ-2"]).toHaveLength(1);
  });
});
