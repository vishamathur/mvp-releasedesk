import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { FindingLedgerSchema, type FindingLedger } from "@releasedesk/core/remediation";

/** Ledger files on disk (`<REQ>.ledger.json` in RELEASEDESK_LEDGER_DIR). No network imports, so the Desk page stays light. */
export const LEDGER_DIR_ENV = "RELEASEDESK_LEDGER_DIR";

export type LedgerIngestEnv = Record<string, string | undefined>;

export function resolveLedgerDir(env: LedgerIngestEnv): string | null {
  const dir = env[LEDGER_DIR_ENV]?.trim();
  return dir ? dir : null;
}

export function ledgerFile(dir: string, requestId: string): string {
  if (!/^REQ-[A-Za-z0-9-]+$/.test(requestId)) throw new Error(`Invalid requestId ${requestId}`);
  return path.join(dir, `${requestId}.ledger.json`);
}

export function readLedger(file: string): FindingLedger | undefined {
  if (!existsSync(file)) return undefined;
  const parsed = FindingLedgerSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) {
    throw new Error(`Ledger ${path.basename(file)} is corrupt (${parsed.error.issues[0]?.message ?? "invalid"}). Stop and escalate; never start over.`);
  }
  return parsed.data;
}

/** Every ledger in the directory (for the Desk). Corrupt files are reported, not hidden. */
export function listLedgers(dir: string): { ledgers: FindingLedger[]; errors: Array<{ file: string; error: string }> } {
  const ledgers: FindingLedger[] = [];
  const errors: Array<{ file: string; error: string }> = [];
  if (!existsSync(dir)) return { ledgers, errors: [{ file: dir, error: "folder does not exist" }] };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".ledger.json")) continue;
    try {
      const l = readLedger(path.join(dir, name));
      if (l) ledgers.push(l);
    } catch (err) {
      errors.push({ file: name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { ledgers: ledgers.sort((a, b) => a.requestId.localeCompare(b.requestId)), errors };
}
