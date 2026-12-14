import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildTrace, parseJsonl } from "../handoff/log.js";
import { learningEnabled } from "./flag.js";
import { assertProposalAllowed, classifyChange } from "./guard.js";
import {
  BLAME_DENY,
  buildOutcomes,
  computeStats,
  generateProposals,
  readOutcomes,
  renderRetro,
  writeProposals,
  type GateOutcomeV1,
  type LearningStats,
  type OutcomeV1,
  type RequestOutcomeV1,
  appendOutcomes,
  assertInside,
  GateOutcomeSchema,
  RequestOutcomeSchema,
} from "./index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const fixtureDir = path.join(here, "__fixtures__");
const fixtureName = "req-learn.jsonl";
const fixture = readFileSync(assertInside(fixtureDir, path.join(fixtureDir, fixtureName)), "utf8");

function traceOf(text: string) {
  const parsed = parseJsonl(text, "req-learn.jsonl");
  expect(parsed.malformed).toEqual([]);
  return buildTrace(parsed.lines, []);
}

function outcomes(): OutcomeV1[] {
  return buildOutcomes(traceOf(fixture));
}

describe("learning flag", () => {
  it("is on only for 1", () => {
    for (const value of [undefined, "0", "true", "yes", ""]) {
      expect(learningEnabled({ RELEASEDESK_LEARNING: value })).toBe(false);
    }
    expect(learningEnabled({})).toBe(false);
    expect(learningEnabled({ RELEASEDESK_LEARNING: "1" })).toBe(true);
  });
});

describe("recorder", () => {
  it("maps a rule decision and a human decision without inventing cost or deploy", () => {
    const rows = outcomes();
    const rule = rows.find((row) => row.kind === "gate" && row.decisionKind === "rule");
    const human = rows.find((row) => row.kind === "gate" && row.decisionKind === "human");
    const request = rows.find((row) => row.kind === "request");
    expect(rule).toMatchObject({
      decisionKind: "rule",
      ruleId: "er-release-auto",
      result: "human-required",
      failedInputs: ["first-deploy"],
      evidence: { priorDeploys: 0, openMediums: 0 },
    });
    expect(human).toMatchObject({
      decisionKind: "human",
      decidedBy: "Vishal Mathur (Finance partner)",
      result: "approved",
      latencyMs: 55 * 60 * 1000,
    });
    expect(human && "ruleId" in human).toBe(false);
    expect(request).toMatchObject({
      tokens: { total: null, measurement: "unreported" },
      costUsd: null,
      post: { deployResult: "unknown", reverted: null, incident: null },
    });
  });

  it("records the same ids on a second pass", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "learn-idem-"));
    const rows = outcomes();
    appendOutcomes(rows, dir);
    const before = readFileSync(path.join(dir, "outcomes.jsonl"));
    const again = appendOutcomes(rows, dir);
    expect(again).toEqual({ written: 0, skipped: rows.length });
    expect(readFileSync(path.join(dir, "outcomes.jsonl"))).toEqual(before);
  });

  it("skips a bad ledger line and keeps the valid row", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "learn-bad-"));
    const [row] = outcomes();
    writeFileSync(path.join(dir, "outcomes.jsonl"), `${JSON.stringify(row)}\n{not json}\n{"schema":"no"}\n`, "utf8");
    const read = readOutcomes(dir);
    expect(read.rows).toHaveLength(1);
    expect(read.malformed).toHaveLength(2);
  });

  it("keeps unreported cost out of the average", () => {
    const measured = RequestOutcomeSchema.parse({
      ...(outcomes().find((row) => row.kind === "request") as RequestOutcomeV1),
      id: "measured",
      requestId: "REQ-COST",
      costUsd: 10,
      tokens: { total: 4, measurement: "measured" },
    });
    const missing = outcomes().find((row) => row.kind === "request") as RequestOutcomeV1;
    const stats = computeStats([measured, missing]);
    const process = stats.processes[0];
    expect(process?.costPerRequestUsd).toEqual({ n: 1, mean: 10, excludedUnreported: 1 });
  });
});

describe("stats", () => {
  it("matches the hand-computed 30-row fixture", () => {
    const rows: GateOutcomeV1[] = [];
    for (let i = 1; i <= 30; i += 1) {
      const humanRequired = i > 18 && i <= 24;
      const rejected = i > 24;
      rows.push(
        GateOutcomeSchema.parse({
          schema: "outcome.v1",
          kind: "gate",
          id: `g${i}`,
          requestId: "REQ-STAT",
          pid: "PID-ER",
          pidVersion: "1.1.0",
          gate: "release-gate",
          decidedBy: rejected ? "Vishal Mathur (Release manager)" : "rule:er-release-auto",
          decisionKind: rejected ? "human" : "rule",
          ...(rejected ? {} : { ruleId: "er-release-auto" }),
          result: rejected ? "rejected" : humanRequired ? "human-required" : "approved",
          failedInputs: humanRequired ? ["first-deploy"] : [],
          evidence: {},
          decidedAt: `2026-12-01T00:${String(i).padStart(2, "0")}:00.000Z`,
          latencyMs: i,
          flowRulesVersion: "unreported",
        }),
      );
    }
    const stats = computeStats(rows);
    const gate = stats.gates[0];
    expect(gate?.n).toBe(30);
    expect(gate?.autoApproval).toEqual({ n: 30, count: 18, rate: 0.6 });
    expect(gate?.topFailedInputs).toEqual([{ input: "first-deploy", n: 6 }]);
    expect(gate?.latencyMs).toEqual({ n: 30, median: 15.5, p90: 27 });
    expect(stats.dora.timeToRestoreMs).toEqual({ n: 0, median: null });
    assertFiguresHaveN(stats);
  });
});

describe("guard and proposals", () => {
  const loosen: Array<[string, string, unknown, unknown]> = [
    ["finance-reask-10pct", "FINANCE_REASK_TOLERANCE", 0.1, 0.2],
    ["er-release-auto", "AUTH_PATH_SEGMENTS", ["auth", "login"], ["login"]],
    ["remediation", "maxAutonomousRounds", 2, 3],
    ["er-release-auto", "AUTO_RELEASE_PROCESSES", ["PID-ER"], ["PID-ER", "PID-NC"]],
    ["er-release-auto", "first-deploy", "required", "removed"],
    ["er-release-auto", "open-mediums", "block", "allow"],
  ];

  it("refuses a protected loosen and keeps a tighten", () => {
    for (const [ruleId, parameter, current, proposed] of loosen) {
      const direction = classifyChange(ruleId, parameter, current, proposed);
      expect(direction).toBe("loosen");
      expect(() => assertProposalAllowed({ ruleId, parameter, direction, protected: true })).toThrow(/protected-loosen/);
    }
    const batch = generateProposals(emptyStats(), {
      createdAt: "2026-12-14T00:00:00.000Z",
      window: "test",
      candidates: [
        ...loosen.map(([ruleId, parameter, current, proposed]) => ({ ruleId, parameter, current, proposed })),
        { ruleId: "finance-reask-10pct", parameter: "FINANCE_REASK_TOLERANCE", current: 0.1, proposed: 0.05 },
        { ruleId: "er-release-auto", parameter: "AUTH_PATH_SEGMENTS", current: ["auth"], proposed: ["auth", "mfa"] },
      ],
    });
    expect(batch.proposals.map((item) => `${item.parameter}:${item.direction}`).sort()).toEqual([
      "AUTH_PATH_SEGMENTS:tighten",
      "FINANCE_REASK_TOLERANCE:tighten",
    ]);
    expect(batch.proposals.every((item) => item.protected && item.applies === "never-automatically" && item.requiredApproval === "human-typed-APPROVE")).toBe(true);
    expect(batch.refused).toHaveLength(loosen.length);
    expect(batch.refused.every((item) => item.reason === "protected-loosen")).toBe(true);
    expect(batch.proposals.some((item) => item.direction === "loosen")).toBe(false);
  });

  it("writes no proposal when the sample is below minN", () => {
    const stats = emptyStats();
    stats.rules.push({
      key: "er-release-auto",
      n: 5,
      autoApproval: { n: 5, count: 0, rate: 0 },
      humanRequired: { n: 5, count: 5, rate: 1 },
      reject: { n: 5, count: 0, rate: 0 },
      topFailedInputs: [{ input: "first-deploy", n: 5 }],
      latencyMs: { n: 0, median: null, p90: null },
      requestIds: ["REQ-THIN"],
    });
    const batch = generateProposals(stats, { minN: 20, createdAt: "2026-12-14T00:00:00.000Z" });
    expect(batch.proposals).toEqual([]);
    expect(batch.observations).toEqual([{ reason: "insufficient evidence", n: 5, ruleId: "er-release-auto" }]);
  });

  it("writes proposal files only under the learning dir", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "learn-root-"));
    const learning = path.join(dir, "learning");
    const outside = path.join(dir, "outside.txt");
    writeFileSync(outside, "same");
    const before = readFileSync(outside);
    const batch = generateProposals(emptyStats(), {
      createdAt: "2026-12-14T00:00:00.000Z",
      candidates: [{ ruleId: "finance-reask-10pct", parameter: "FINANCE_REASK_TOLERANCE", current: 0.1, proposed: 0.05 }],
    });
    const written = writeProposals(learning, batch);
    expect(readFileSync(outside)).toEqual(before);
    expect(written.files.every((file) => file.startsWith(learning + path.sep))).toBe(true);
    expect(readFileSync(path.join(learning, "proposals", "INDEX.md"), "utf8")).toContain("never-automatically");
  });
});

describe("retro", () => {
  it("names the rule or the human and leaves follow-ups unchecked", () => {
    const rows = outcomes();
    const text = renderRetro(
      rows.filter((row): row is RequestOutcomeV1 => row.kind === "request"),
      rows.filter((row): row is GateOutcomeV1 => row.kind === "gate"),
    );
    expect(text).toContain("rule:er-release-auto");
    expect(text).toContain("Vishal Mathur (Finance partner)");
    expect(text).toContain("- [ ]");
    expect(text).not.toMatch(/- \[[xX]\]/);
    for (const pattern of BLAME_DENY) expect(text).not.toMatch(pattern);
  });
});

describe("import isolation", () => {
  it("keeps learning off the live import graph", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const text = readFileSync(path.join(dir, file), "utf8");
      for (const line of text.split("\n")) {
        const match = /from ["']([^"']+)["']/.exec(line);
        if (!match?.[1]) continue;
        const spec = match[1];
        if (spec.startsWith("./")) continue;
        if (spec === "zod" || spec === "node:fs" || spec === "node:path" || spec === "node:crypto") continue;
        if (spec === "../handoff/log.js" && line.includes("import type")) continue;
        throw new Error(`${file} imports ${spec}`);
      }
    }
    const allowed = new Set([
      "packages/releasedesk-core/src/learning",
      "scripts/learning.ts",
      "scripts/learning.test.ts",
    ]);
    for (const file of walk(root)) {
      const rel = path.relative(root, file);
      if ([...allowed].some((prefix) => rel === prefix || rel.startsWith(`${prefix}${path.sep}`))) continue;
      const text = readFileSync(file, "utf8");
      for (const line of text.split("\n")) {
        if (!line.includes("learning")) continue;
        if (/from ["'][^"']*learning/.test(line) || /import\(["'][^"']*learning/.test(line)) {
          throw new Error(`${rel} imports learning`);
        }
      }
    }
  });
});

function emptyStats(): LearningStats {
  return {
    n: 0,
    sinceIso: null,
    failedInputDetail: "available",
    gates: [],
    rules: [],
    processes: [],
    escalations: { n: 0, count: 0, rate: null },
    dora: {
      deployFrequency: { n: 0, count: 0 },
      changeFailure: { n: 0, count: 0, rate: null },
      timeToRestoreMs: { n: 0, median: null },
    },
  };
}

function assertFiguresHaveN(value: unknown): void {
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if ("median" in record || "rate" in record || "mean" in record) expect(typeof record.n).toBe("number");
  for (const child of Object.values(record)) {
    if (Array.isArray(child)) child.forEach(assertFiguresHaveN);
    else if (child && typeof child === "object") assertFiguresHaveN(child);
  }
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".git") continue;
    const file = path.join(dir, name);
    const info = statSync(file);
    if (info.isDirectory()) out.push(...walk(file));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(file);
  }
  return out;
}
