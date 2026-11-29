#!/usr/bin/env npx tsx
/**
 * Harness entry for xAI Collections knowledge (off by default). Lead runs it; no bot gets a shell or
 * a Collections tool from it. See docs/knowledge/collections.md.
 *
 *   npm run knowledge:search -- --request REQ-... --bot fde|change-analyst|standards|security|builder \
 *     --customer <customer-id> --query-file <path> [--mandatory] [--limit 5] --out <dir>
 *
 * Prefer --query-file so visitor/FDE/card free text is never placed on a Shell command line.
 * --query is only for typed fields. Do not pass the live form card's ask on --query (F1).
 *
 * Writes knowledge.<bot>.<sha12>.json (evidence record) and .data.txt (fenced untrusted data for the bot).
 * Prints the status line only, never chunk text. Exit 0 for ok/disabled; exit 1 for error, or
 * unavailable when --mandatory (the caller reports it as unavailable and substitutes nothing).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  COLLECTIONS_ENV,
  parseCollectionsMap,
  renderKnowledgeAsData,
  resolveKnowledgeQuery,
  searchKnowledge,
  type KnowledgeBot,
} from "../packages/releasedesk-core/src/knowledge/collections.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function required(name: string): string {
  const v = arg(name);
  if (!v) throw new Error(`--${name} is required`);
  return v;
}

async function main(): Promise<number> {
  const mapFile = process.env[COLLECTIONS_ENV.mapFile];
  const map = mapFile ? parseCollectionsMap(JSON.parse(await readFile(mapFile, "utf8"))) : null;
  const queryFilePath = arg("query-file");
  let queryFileText: string | null = null;
  if (queryFilePath != null) {
    queryFileText = await readFile(queryFilePath, "utf8");
  }
  const { query } = resolveKnowledgeQuery({
    queryArg: arg("query"),
    queryFilePath,
    queryFileText,
  });
  const evidence = await searchKnowledge({
    requestId: required("request"),
    bot: required("bot") as KnowledgeBot,
    customerId: arg("customer") ?? null,
    query,
    mandatory: process.argv.includes("--mandatory"),
    limit: arg("limit") ? Number(arg("limit")) : undefined,
    map,
  });
  const out = required("out");
  await mkdir(out, { recursive: true });
  const stem = path.join(out, `knowledge.${evidence.bot}.${evidence.evidenceSha256.slice(0, 12)}`);
  await writeFile(`${stem}.json`, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  await writeFile(`${stem}.data.txt`, `${renderKnowledgeAsData(evidence)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({
    status: evidence.status,
    reason: evidence.reason,
    chunks: evidence.matches.length,
    collectionIds: evidence.collectionIds,
    evidenceSha256: evidence.evidenceSha256,
    json: `${stem}.json`,
    data: `${stem}.data.txt`,
  }));
  if (evidence.status === "error") return 1;
  if (evidence.status === "unavailable" && evidence.mandatory) return 1;
  return 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error((err as Error).message);
  process.exit(1);
});
