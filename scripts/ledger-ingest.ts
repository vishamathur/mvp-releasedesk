#!/usr/bin/env npx tsx
/**
 * Fold a PR's OWASP review and release-intel comments (posted by GitHub Actions on
 * the current head) into the request's finding ledger, apply remediation-policy.v1,
 * and print { decision, logEntry, gaps, skipped, ledgerPath } as JSON.
 *
 *   npm run ledger:ingest -- --request REQ-… --pr 67 --round 1 [--repo owner/name] [--batch B1] [--token-budget 1000000]
 *
 * Needs GH_TOKEN or GITHUB_TOKEN and RELEASEDESK_LEDGER_DIR. Never prints a token.
 * Lead copies `logEntry` to Release Desk Log as event "remediation".
 */
import { pathToFileURL } from "node:url";
import { runLedgerIngest } from "../apps/releasedesk/src/lib/ledger-ingest.ts";

export function parseArgs(argv: readonly string[]): {
  requestId: string;
  pullRequest: number;
  round: number;
  repository?: string;
  batchId?: string;
  tokenBudget?: number;
} {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const requestId = value("--request");
  const pr = Number(value("--pr"));
  const round = Number(value("--round"));
  if (!requestId) throw new Error("--request REQ-… is required");
  if (!Number.isInteger(pr) || pr <= 0) throw new Error("--pr <number> is required");
  if (!Number.isInteger(round) || round < 0) throw new Error("--round <0..3> is required");
  const budget = value("--token-budget");
  return {
    requestId,
    pullRequest: pr,
    round,
    ...(value("--repo") ? { repository: value("--repo")! } : {}),
    ...(value("--batch") ? { batchId: value("--batch")! } : {}),
    ...(budget !== undefined ? { tokenBudget: Number(budget) } : {}),
  };
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(entry!).href;
}

if (isDirectRun()) {
  Promise.resolve()
    .then(() => runLedgerIngest(parseArgs(process.argv.slice(2))))
    .then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`))
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : "ledger ingest failed"}\n`);
      process.exitCode = 1;
    });
}
