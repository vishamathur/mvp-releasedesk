import type { GateOutcomeV1, OutcomeV1, RequestOutcomeV1 } from "./schema.js";

export type CountRate = { n: number; count: number; rate: number | null };

export type LatencyStats = { n: number; median: number | null; p90: number | null };

export type GroupStats = {
  key: string;
  n: number;
  autoApproval: CountRate;
  humanRequired: CountRate;
  reject: CountRate;
  topFailedInputs: { input: string; n: number }[];
  latencyMs: LatencyStats;
  requestIds: string[];
};

export type ProcessStats = {
  pid: string;
  n: number;
  leadTimeMs: { n: number; median: number | null };
  remediationRoundsMean: { n: number; mean: number | null };
  firstPassGreen: CountRate;
  costPerRequestUsd: { n: number; mean: number | null; excludedUnreported: number };
  requestIds: string[];
};

export type LearningStats = {
  n: number;
  sinceIso: string | null;
  /** "unavailable" when no rule evaluation recorded a failed[] list. */
  failedInputDetail: "available" | "partial" | "unavailable";
  gates: GroupStats[];
  rules: GroupStats[];
  processes: ProcessStats[];
  escalations: CountRate;
  dora: {
    deployFrequency: { n: number; count: number };
    changeFailure: CountRate;
    timeToRestoreMs: { n: number; median: number | null };
  };
};

export function computeStats(rows: readonly OutcomeV1[], opts?: { sinceIso?: string }): LearningStats {
  const since = opts?.sinceIso;
  const gates = rows.filter(isGate).filter((row) => inWindow(row.decidedAt, since));
  const requests = rows.filter(isRequest).filter((row) => inWindow(row.endedAt ?? row.startedAt, since));
  const detail = failedDetail(gates);
  return {
    n: gates.length + requests.length,
    sinceIso: since ?? null,
    failedInputDetail: detail,
    gates: groupBy(gates, (row) => row.gate),
    rules: groupBy(
      gates.filter((row) => row.ruleId),
      (row) => row.ruleId ?? "",
    ),
    processes: processStats(requests),
    escalations: rate(requests.filter((row) => row.escalations > 0).length, requests.length),
    dora: dora(requests, gates),
  };
}

function groupBy(rows: readonly GateOutcomeV1[], keyOf: (row: GateOutcomeV1) => string): GroupStats[] {
  const buckets = new Map<string, GateOutcomeV1[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, bucket]) => summarize(key, bucket));
}

function summarize(key: string, rows: readonly GateOutcomeV1[]): GroupStats {
  const n = rows.length;
  const failed = new Map<string, number>();
  const latencies: number[] = [];
  for (const row of rows) {
    if (typeof row.latencyMs === "number") latencies.push(row.latencyMs);
    if (row.evidence.failedInputDetail === "unavailable") continue;
    for (const input of row.failedInputs) failed.set(input, (failed.get(input) ?? 0) + 1);
  }
  latencies.sort((a, b) => a - b);
  return {
    key,
    n,
    autoApproval: rate(rows.filter((row) => row.decisionKind === "rule" && row.result === "approved").length, n),
    humanRequired: rate(rows.filter((row) => row.result === "human-required").length, n),
    reject: rate(rows.filter((row) => row.result === "rejected").length, n),
    topFailedInputs: [...failed.entries()]
      .map(([input, count]) => ({ input, n: count }))
      .sort((a, b) => b.n - a.n || a.input.localeCompare(b.input))
      .slice(0, 5),
    latencyMs: { n: latencies.length, median: median(latencies), p90: quantile(latencies, 0.9) },
    requestIds: unique(rows.map((row) => row.requestId)),
  };
}

function processStats(rows: readonly RequestOutcomeV1[]): ProcessStats[] {
  const buckets = new Map<string, RequestOutcomeV1[]>();
  for (const row of rows) {
    const bucket = buckets.get(row.pid) ?? [];
    bucket.push(row);
    buckets.set(row.pid, bucket);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pid, bucket]) => {
      const leads = bucket
        .filter((row) => row.endedAt)
        .map((row) => Date.parse(row.endedAt ?? "") - Date.parse(row.startedAt))
        .filter((ms) => Number.isFinite(ms) && ms >= 0)
        .sort((a, b) => a - b);
      const costs = bucket.map((row) => row.costUsd).filter((cost): cost is number => typeof cost === "number");
      const green = bucket.filter((row) => row.firstPassGreen !== null);
      return {
        pid,
        n: bucket.length,
        leadTimeMs: { n: leads.length, median: median(leads) },
        remediationRoundsMean: {
          n: bucket.length,
          mean: bucket.length === 0 ? null : bucket.reduce((sum, row) => sum + row.remediationRounds, 0) / bucket.length,
        },
        firstPassGreen: rate(green.filter((row) => row.firstPassGreen === true).length, green.length),
        costPerRequestUsd: {
          n: costs.length,
          mean: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0) / costs.length,
          excludedUnreported: bucket.length - costs.length,
        },
        requestIds: unique(bucket.map((row) => row.requestId)),
      };
    });
}

function dora(requests: readonly RequestOutcomeV1[], gates: readonly GateOutcomeV1[]): LearningStats["dora"] {
  const er = requests.filter((row) => row.pid === "PID-ER");
  const releaseRejects = new Set(
    gates.filter((gate) => gate.gate === "release-gate" && gate.result === "rejected").map((gate) => gate.requestId),
  );
  const changeFails = requests.filter((row) => row.remediationRounds > 0 || releaseRejects.has(row.requestId));
  return {
    deployFrequency: { n: er.length, count: er.filter((row) => row.finalStatus === "done").length },
    changeFailure: rate(changeFails.length, requests.length),
    timeToRestoreMs: { n: 0, median: null },
  };
}

function failedDetail(rows: readonly GateOutcomeV1[]): LearningStats["failedInputDetail"] {
  const relevant = rows.filter((row) => row.decisionKind === "rule" || row.result === "human-required");
  if (relevant.length === 0) return "available";
  const missing = relevant.filter((row) => row.evidence.failedInputDetail === "unavailable").length;
  if (missing === 0) return "available";
  if (missing === relevant.length) return "unavailable";
  return "partial";
}

function rate(count: number, n: number): CountRate {
  return { n, count, rate: n === 0 ? null : count / n };
}

/** Nearest rank: ceil(p * n), 1-based. Even median is the mean of the two middle values. */
export function quantile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

export function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const left = sorted[mid - 1];
  const right = sorted[mid];
  if (left === undefined || right === undefined) return null;
  return (left + right) / 2;
}

function inWindow(iso: string, since: string | undefined): boolean {
  if (!since) return true;
  return iso >= since;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function isGate(row: OutcomeV1): row is GateOutcomeV1 {
  return row.kind === "gate";
}

function isRequest(row: OutcomeV1): row is RequestOutcomeV1 {
  return row.kind === "request";
}
