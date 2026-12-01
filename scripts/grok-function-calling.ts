#!/usr/bin/env npx tsx
/**
 * Release Desk V2 Responses API function calling (on by default; set
 * RELEASEDESK_RESPONSES_API=0 to opt out). A Responses error falls back once
 * to chat-completions. Do not put the flag in box-secrets.json.
 *
 *   npm run grok:estimate -- --request REQ-… --pid PID-ER|PID-NC --requirements <approved FDE baseline file> \
 *       [--urgency standard|expedited|critical] [--budget <INR>] [--customer <name>]
 *   npm run grok:release-evidence -- --request REQ-… --repo owner/name --sha <commit>
 *
 * Prefer `npm run grok:estimate` / `grok:release-evidence` (they go through
 * scripts/run-grok-function-calling.mts), which finds the repo root and builds
 * @releasedesk/core if dist is missing, so the CLI works from any cwd.
 *
 * Output is JSON evidence for the existing human gates; it never approves.
 * For release-evidence, evaluation.conditions from the harness stay authoritative;
 * Grok only explains. If the API fails, keep those conditions and invent nothing.
 * With RELEASEDESK_REPORT_DATA_DIR set, results are cached there (unchanged input = no
 * new Grok call) and every Responses call is appended to usage-<id>.jsonl
 * (delivery-usage.v1) for the delivery report.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildTrace, loadProcessDefinitionsSync, readLogDir } from "../packages/releasedesk-core/src/index.ts";
import { runChangeAnalystEstimate, type EstimateRun } from "../apps/releasedesk/src/lib/function-calling/change-analyst-estimate.ts";
import {
  collectReleaseEvidence,
  fileInside,
  ledgerPath,
  runLeadReleaseEvidence,
  type ReleaseEvidenceRun,
} from "../apps/releasedesk/src/lib/function-calling/release-evidence.ts";

const REQUEST = /^REQ-[A-Za-z0-9-]+$/;

function arg(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readCache<T>(file: string | null): T | null {
  if (!file || !existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function persist(dataDir: string | null, cacheFile: string | null, requestId: string, run: { usage: Record<string, unknown>[] }) {
  if (!dataDir || !cacheFile) return;
  writeFileSync(cacheFile, `${JSON.stringify(run, null, 2)}\n`);
  if (run.usage.length) appendFileSync(fileInside(dataDir, `usage-${requestId}.jsonl`), run.usage.map((u) => JSON.stringify(u)).join("\n") + "\n");
}

export async function runCli(argv: readonly string[], env = process.env): Promise<unknown> {
  const mode = argv[0];
  const requestId = arg(argv, "--request") ?? "";
  if (!REQUEST.test(requestId)) throw new Error("--request REQ-… is required");
  const dataDir = env.RELEASEDESK_REPORT_DATA_DIR?.trim() || null;

  if (mode === "estimate") {
    const pid = arg(argv, "--pid");
    if (pid !== "PID-ER" && pid !== "PID-NC") throw new Error("--pid PID-ER|PID-NC is required");
    const file = arg(argv, "--requirements");
    if (!file) throw new Error("--requirements <approved FDE baseline file> is required");
    const urgency = (arg(argv, "--urgency") ?? "standard") as "standard" | "expedited" | "critical";
    if (!["standard", "expedited", "critical"].includes(urgency)) throw new Error("bad --urgency");
    const budgetRaw = arg(argv, "--budget");
    const budget = budgetRaw === undefined ? null : Number(budgetRaw);
    if (budget !== null && (!Number.isInteger(budget) || budget < 0)) throw new Error("bad --budget");
    const cacheFile = dataDir ? fileInside(dataDir, `fc-estimate-${requestId}.json`) : null;
    const run = await runChangeAnalystEstimate(
      { requestId, pid, requirements: readFileSync(file, "utf8"), urgency, customerBudgetInr: budget, customer: arg(argv, "--customer") },
      { env, cached: readCache<EstimateRun>(cacheFile) },
    );
    if (run.status !== "cached" && run.status !== "disabled") persist(dataDir, cacheFile, requestId, run);
    return run;
  }

  if (mode === "release-evidence") {
    const repo = arg(argv, "--repo") ?? "";
    const sha = arg(argv, "--sha") ?? "";
    const logDir = env.RELEASEDESK_LOG_DIR?.trim();
    if (!logDir) throw new Error("Set RELEASEDESK_LOG_DIR to the Release Desk Log folder.");
    const lines = readLogDir(logDir).requests[requestId];
    if (!lines) throw new Error(`No log lines for ${requestId}`);
    const trace = buildTrace(lines, loadProcessDefinitionsSync(process.cwd()));
    const evidence = await collectReleaseEvidence({ requestId, repo, commitSha: sha, trace, ledgerFile: ledgerPath(dataDir, requestId) });
    const cacheFile = dataDir ? fileInside(dataDir, `fc-release-${requestId}-${sha.slice(0, 12)}.json`) : null;
    const run = await runLeadReleaseEvidence(evidence, { env, cached: readCache<ReleaseEvidenceRun>(cacheFile) });
    if (run.status !== "cached" && run.status !== "disabled") persist(dataDir, cacheFile, requestId, run);
    return run;
  }
  throw new Error("mode must be estimate or release-evidence");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runCli(process.argv.slice(2)).then(
    (out) => console.log(JSON.stringify(out, null, 2)),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
