#!/usr/bin/env npx tsx
/**
 * Lead's deterministic remediation step. Prints remediation-policy.v1's decision for a ledger file,
 * so Lead copies the printed action and reasons instead of re-deriving the policy from skill text.
 *
 *   npx tsx scripts/remediation-decide.ts --ledger <file>
 *   npx tsx scripts/remediation-decide.ts --ledger <file> --defer FND-<12hex> --round <n> --sha <commit> \
 *       --reason "<why>" --by "Vishal Mathur (<role>)" --at <ISO +05:30> --verbatim "<Vishal's reply>"
 *
 * --defer records a human deferral (it throws without a human name, IST time and verbatim reply),
 * writes the ledger back atomically, then prints the new decision. A deferred critical/high stays a
 * blocker on the card. Config comes from trusted policy defaults only; nothing here reads chat text.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decideRemediation, deferFinding, FindingLedgerSchema } from "../packages/releasedesk-core/src/remediation/index.ts";

function value(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function runRemediationDecide(argv: readonly string[]): string {
  const file = value(argv, "--ledger");
  if (!file) throw new Error("--ledger <file> is required");
  const parsed = FindingLedgerSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`Ledger is corrupt (${parsed.error.issues[0]?.message ?? "invalid"}). Stop and escalate; never start over.`);
  let ledger = parsed.data;
  const defer = value(argv, "--defer");
  if (defer) {
    const round = Number(value(argv, "--round"));
    if (!Number.isInteger(round) || round < 0) throw new Error("--round <n> is required with --defer");
    ledger = deferFinding(ledger, defer, {
      round,
      commitSha: value(argv, "--sha") ?? "",
      reason: value(argv, "--reason") ?? "",
      decidedBy: value(argv, "--by") ?? "",
      at: value(argv, "--at") ?? "",
      verbatim: value(argv, "--verbatim") ?? "",
    });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }
  return `${JSON.stringify(decideRemediation({ ledger }), null, 2)}\n`;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(entry!).href;
}

if (isDirectRun()) {
  try {
    process.stdout.write(runRemediationDecide(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : "remediation decide failed"}\n`);
    process.exitCode = 1;
  }
}
