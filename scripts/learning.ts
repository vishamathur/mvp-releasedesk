#!/usr/bin/env npx tsx
/**
 * Read-only learning plane. Off unless RELEASEDESK_LEARNING=1.
 * Writes only under the learning dir. No network. No rule edits.
 *
 *   npm run learning -- record --all
 *   npm run learning:stats -- --json
 *   npm run learning:propose
 *   npm run learning -- retro --request REQ-…
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildTrace } from "../packages/releasedesk-core/src/handoff/log.ts";
import { readLogDir } from "../packages/releasedesk-core/src/handoff/log-dir.ts";
import {
  LEARNING_SKIPPED_LINE,
  appendOutcomes,
  assertInside,
  buildOutcomes,
  computeStats,
  generateProposals,
  learningEnabled,
  readOutcomes,
  renderRetro,
  resolveLearningDir,
  writeProposals,
  type LearningExtras,
  type LearningUsageRecord,
} from "../packages/releasedesk-core/src/learning/index.ts";
import { arg, hasFlag, isDirectRun } from "./lib/cli.ts";

export function runLearning(argv: readonly string[], env: Record<string, string | undefined> = process.env): string {
  if (!learningEnabled(env)) return LEARNING_SKIPPED_LINE;
  const head = argv[0];
  const command = head && !head.startsWith("--") ? head : "";
  const rest = command ? argv.slice(1) : argv;
  if (command === "record") return record(rest, env);
  if (command === "stats") return stats(rest, env);
  if (command === "propose") return propose(env);
  if (command === "retro") return retro(rest, env);
  return "Learning: nothing to do. Use record, stats, propose, or retro.";
}

function record(argv: readonly string[], env: Record<string, string | undefined>): string {
  const logDir = env.RELEASEDESK_LOG_DIR?.trim();
  if (!logDir) return "Learning record: nothing to do.";
  const requestId = arg([...argv], "request");
  if (!requestId && !hasFlag([...argv], "all")) return "Learning record: nothing to do.";
  const { requests, malformed } = readLogDir(logDir);
  const ids = requestId ? [requestId] : Object.keys(requests).sort();
  const rows = ids.flatMap((id) => {
    const lines = requests[id] ?? [];
    if (lines.length === 0) return [];
    return buildOutcomes(buildTrace(lines, []), extrasFor(id, env));
  });
  const saved = appendOutcomes(rows, resolveLearningDir(env));
  return `Learning record: wrote ${saved.written}, skipped ${saved.skipped}, malformed log lines ${malformed.length}.`;
}

function stats(argv: readonly string[], env: Record<string, string | undefined>): string {
  const since = arg([...argv], "since");
  const { rows, malformed } = readOutcomes(resolveLearningDir(env));
  const computed = computeStats(rows, since ? { sinceIso: since } : {});
  if (hasFlag([...argv], "json")) return JSON.stringify(computed);
  const gate = computed.gates.map((item) => `${item.key} n=${item.n} auto=${item.autoApproval.rate ?? "n/a"}`).join("; ");
  return `Learning stats: rows ${computed.n}, malformed ${malformed.length}, failed-input detail ${computed.failedInputDetail}. ${gate || "no gates"}`;
}

function propose(env: Record<string, string | undefined>): string {
  const dir = resolveLearningDir(env);
  const { rows } = readOutcomes(dir);
  const batch = generateProposals(computeStats(rows), { window: "all", createdAt: new Date().toISOString() });
  const written = writeProposals(dir, batch);
  return `Learning propose: ${batch.proposals.length} proposals, ${batch.refused.length} refused, ${batch.observations.length} observations. ${written.dir}`;
}

function retro(argv: readonly string[], env: Record<string, string | undefined>): string {
  const requestId = arg([...argv], "request");
  if (!requestId || !/^REQ-[A-Za-z0-9-]+$/.test(requestId)) return "Learning retro: nothing to do.";
  const dir = resolveLearningDir(env);
  const { rows } = readOutcomes(dir);
  const requests = rows.filter((row) => row.kind === "request" && row.requestId === requestId);
  const gates = rows.filter((row) => row.kind === "gate" && row.requestId === requestId);
  const text = renderRetro(requests, gates);
  const file = assertInside(dir, path.join(dir, "retros", `retro-${requestId}.md`));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
  return text;
}

function extrasFor(requestId: string, env: Record<string, string | undefined>): LearningExtras {
  const dirs = [...new Set([env.RELEASEDESK_LOG_DIR, env.RELEASEDESK_REPORT_DATA_DIR].flatMap((dir) => (dir?.trim() ? [dir.trim()] : [])))];
  const usage = readUsage(requestId, dirs);
  const ledger = readLedger(requestId, dirs);
  const extras: LearningExtras = {};
  if (usage.length > 0) extras.usage = { records: usage };
  if (ledger) extras.ledger = ledger;
  return extras;
}

function readUsage(requestId: string, dirs: readonly string[]): LearningUsageRecord[] {
  const records: LearningUsageRecord[] = [];
  for (const dir of dirs) {
    let text: string;
    try {
      text = readFileSync(path.join(dir, `usage-${requestId}.jsonl`), "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      try {
        const parsed = JSON.parse(raw) as Partial<LearningUsageRecord> & { schema?: string };
        if (parsed.schema !== "usage.v1") continue;
        const measurement = parsed.measurement;
        if (measurement !== "measured" && measurement !== "proxy" && measurement !== "heuristic") continue;
        records.push({
          inputTokens: parsed.inputTokens ?? null,
          outputTokens: parsed.outputTokens ?? null,
          cachedTokens: parsed.cachedTokens ?? null,
          reasoningTokens: parsed.reasoningTokens ?? null,
          billedUsd: parsed.billedUsd ?? null,
          measurement,
        });
      } catch {
        // A bad usage line is skipped. The outcome stays unreported for the fields it cannot read.
      }
    }
  }
  return records;
}

function readLedger(requestId: string, dirs: readonly string[]): LearningExtras["ledger"] {
  for (const dir of dirs) {
    try {
      const parsed = JSON.parse(readFileSync(path.join(dir, `ledger-${requestId}.json`), "utf8")) as { rounds?: unknown };
      if (!Array.isArray(parsed.rounds)) continue;
      const rounds = parsed.rounds.flatMap((round) => {
        if (!round || typeof round !== "object" || !("round" in round)) return [];
        const value = (round as { round?: unknown }).round;
        return typeof value === "number" ? [{ round: value }] : [];
      });
      return { rounds };
    } catch {
      // Missing or unreadable ledger: rounds stay unmeasured (0 observed, first-pass unknown).
    }
  }
  return null;
}

if (isDirectRun(import.meta.url)) {
  try {
    process.stdout.write(`${runLearning(process.argv.slice(2))}\n`);
  } catch (err: unknown) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
