#!/usr/bin/env npx tsx
/**
 * Print the scopeSha256 of an approved scope document (estimate, proposal, or FDE requirements).
 *   npx tsx scripts/scope-hash.ts <file.md>
 * Change Analyst and Security quote this hash on their gate cards; Builder builds only that hash.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { scopeSha256Of } from "../packages/releasedesk-core/src/scope-hash.ts";

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    const file = process.argv[2];
    if (!file) throw new Error("usage: scope-hash.ts <file>");
    process.stdout.write(`${scopeSha256Of(readFileSync(file, "utf8"))}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : "scope hash failed"}\n`);
    process.exitCode = 1;
  }
}
