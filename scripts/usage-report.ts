/**
 * Always-on usage rollup and token/cost estimate. Code only, no LLM call.
 *
 *   npm run usage:report -- --request REQ-…
 *   npm run usage:report -- --request REQ-… --criteria 8 --waves 2 --files 12
 *   npm run usage:report -- --criteria 8 --waves 2 --files 12
 *
 * Does not read or set RELEASEDESK_DELIVERY_REPORT, RELEASEDESK_XAI_USAGE_RECONCILE,
 * RELEASEDESK_RESPONSES_API, GROK_MODEL, or XAI_TEAM_ID.
 */
import {
  buildUsageReport,
  estimateRequestUsage,
  formatUsageReportMarkdown,
  loadUsageHistory,
  resolveUsageDir,
} from "../packages/releasedesk-core/src/usage/index.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  return process.argv[i + 1];
}

function intArg(name: string): number | undefined {
  const raw = arg(name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

const requestId = arg("--request") ?? arg("-r");
const criteriaCount = intArg("--criteria");
const waves = intArg("--waves");
const files = intArg("--files");
const jsonOnly = hasFlag("--json");

const scope =
  criteriaCount !== undefined || waves !== undefined || files !== undefined
    ? { criteriaCount: criteriaCount ?? 0, waves: waves ?? 0, files: files ?? 0 }
    : undefined;

async function main(): Promise<string> {
  if (!requestId && !scope) {
    return "usage: npm run usage:report -- --request <id> [--criteria N --waves N --files N]\n";
  }
  if (!requestId && scope) {
    const dir = resolveUsageDir(process.env);
    const estimate = estimateRequestUsage({ scope, history: dir ? loadUsageHistory(dir) : [] });
    return jsonOnly ? `${JSON.stringify(estimate, null, 2)}\n` : `${JSON.stringify(estimate, null, 2)}\n`;
  }
  const report = await buildUsageReport({ requestId: requestId!, scope });
  if (jsonOnly) return `${JSON.stringify(report, null, 2)}\n`;
  return formatUsageReportMarkdown(report);
}

main()
  .then((out) => {
    process.stdout.write(out);
  })
  .catch((err) => {
    const message = err instanceof Error ? err.message : "usage report failed";
    process.stdout.write(`Usage report not produced: ${message}\n`);
    process.exitCode = 0;
  });
