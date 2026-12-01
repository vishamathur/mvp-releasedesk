/**
 * Append and read usage.v1 JSONL beside the Release Desk Log.
 * Path: ${RELEASEDESK_LOG_DIR}/usage-<requestId>.jsonl
 * Falls back to RELEASEDESK_REPORT_DATA_DIR, then to DEFAULT_USAGE_LOG_DIR
 * (/workspace/releasedesk-log) when both env vars are unset, so bots record
 * usage.v1 without an environment change. A failed mkdir or write is skipped
 * (Grok calls must not fail because usage is off-box).
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseUsageV1Jsonl, type UsageV1 } from "./record.js";

export const USAGE_LOG_DIR_ENV = "RELEASEDESK_LOG_DIR";
export const USAGE_REPORT_DIR_ENV = "RELEASEDESK_REPORT_DATA_DIR";
/** Box default when neither env var is set. Bots record usage.v1 without env changes. */
export const DEFAULT_USAGE_LOG_DIR = "/workspace/releasedesk-log";

export function resolveUsageDir(env: Record<string, string | undefined> = process.env): string | null {
  const log = env[USAGE_LOG_DIR_ENV]?.trim();
  if (log) return log;
  const report = env[USAGE_REPORT_DIR_ENV]?.trim();
  if (report) return report;
  return DEFAULT_USAGE_LOG_DIR;
}

export function usageFilePath(requestId: string, dir: string): string {
  return join(dir, `usage-${requestId}.jsonl`);
}

export function appendUsageV1(
  record: UsageV1,
  env: Record<string, string | undefined> = process.env,
): { ok: true; path: string } | { ok: false; reason: string } {
  const dir = resolveUsageDir(env);
  if (!dir) return { ok: false, reason: `${USAGE_LOG_DIR_ENV} and ${USAGE_REPORT_DIR_ENV} are unset` };
  try {
    mkdirSync(dir, { recursive: true });
    const path = usageFilePath(record.requestId, dir);
    appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
    return { ok: true, path };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "write failed" };
  }
}

/** Best-effort: never throws into a Grok call path. */
export function recordUsageQuietly(
  record: UsageV1,
  env: Record<string, string | undefined> = process.env,
): void {
  appendUsageV1(record, env);
}

export function readUsageV1(
  requestId: string,
  env: Record<string, string | undefined> = process.env,
): { records: UsageV1[]; malformed: { line: number; error: string }[]; path: string | null } {
  const dir = resolveUsageDir(env);
  if (!dir) return { records: [], malformed: [], path: null };
  const path = usageFilePath(requestId, dir);
  try {
    const parsed = parseUsageV1Jsonl(readFileSync(path, "utf8"));
    return { ...parsed, path };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { records: [], malformed: [], path };
    return { records: [], malformed: [{ line: 0, error: err instanceof Error ? err.message : "read failed" }], path };
  }
}

export const USAGE_ROLLUP_PREFIX = "usage-rollup-";

export type SavedRollup = {
  requestId: string;
  criteriaCount: number;
  waves: number;
  files: number;
  actualTokens: number | null;
  actualCostUsd: number | null;
};

export function writeUsageRollup(dir: string, rollup: SavedRollup): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${USAGE_ROLLUP_PREFIX}${rollup.requestId}.json`);
  writeFileSync(path, `${JSON.stringify(rollup)}\n`, "utf8");
  return path;
}

export function loadUsageHistory(dir: string): SavedRollup[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: SavedRollup[] = [];
  for (const name of names) {
    if (!name.startsWith(USAGE_ROLLUP_PREFIX) || !name.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(readFileSync(join(dir, name), "utf8")) as SavedRollup;
      if (typeof raw.requestId === "string" && raw.requestId.startsWith("REQ-")) out.push(raw);
    } catch {
      // skip a bad rollup file; one file must not break history
    }
  }
  return out;
}
