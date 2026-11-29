import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AcceptanceReport } from "../acceptance/index.js";
import { readLogDir } from "../handoff/log-dir.js";
import { buildTrace } from "../handoff/log.js";
import type { ProcessDefinition } from "../handoff/process-defs.js";
import { FindingLedgerSchema, type FindingLedger } from "../remediation/ledger.js";
import { fetchManagementUsage } from "./management-usage.js";
import { buildDeliveryReport, renderDeliveryReportMarkdown, DELIVERY_REPORT_FLAG, type DeliveryReport } from "./report.js";
import { parseUsageJsonl } from "./usage.js";

/** Folder with ledger-<id>.json, acceptance-<id>.json, usage-<id>.jsonl, meta-<id>.json; reports are written here. */
export const REPORT_DATA_DIR_ENV = "RELEASEDESK_REPORT_DATA_DIR";
const REQUEST_ID = /^REQ-[A-Za-z0-9-]+$/;

export function deliveryReportEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[DELIVERY_REPORT_FLAG]?.trim() === "1";
}

/** A file directly inside `dir`. Rejects names that would escape it. */
export function dataFile(dir: string, name: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith(".")) throw new Error("bad file name");
  const root = path.resolve(dir);
  const file = path.resolve(root, name);
  if (path.dirname(file) !== root) throw new Error("path escapes the data folder");
  return file;
}

function readJson(file: string): unknown | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

export type DeliveryLoadResult =
  | { ok: true; report: DeliveryReport; warnings: string[] }
  | { ok: false; error: string };

export async function loadDeliveryReport(input: {
  requestId: string;
  logDir: string;
  dataDir: string | null;
  processes: readonly ProcessDefinition[];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<DeliveryLoadResult> {
  if (!REQUEST_ID.test(input.requestId)) return { ok: false, error: "bad requestId" };
  const lines = readLogDir(input.logDir).requests[input.requestId];
  if (!lines) return { ok: false, error: `No log lines for ${input.requestId}` };
  const trace = buildTrace(lines, input.processes);
  const warnings: string[] = [];
  let ledger: FindingLedger | null = null;
  let acceptance: AcceptanceReport | null = null;
  let usage: ReturnType<typeof parseUsageJsonl>["records"] = [];
  let meta: { customer?: string; application?: string } = {};
  if (input.dataDir) {
    const dir = input.dataDir;
    const at = (name: string) => dataFile(dir, `${name}-${input.requestId}`);
    try {
      const raw = readJson(`${at("ledger")}.json`);
      if (raw !== null) {
        const parsed = FindingLedgerSchema.safeParse(raw);
        if (parsed.success) ledger = parsed.data;
        else warnings.push("ledger file is corrupt; security findings unreported");
      }
    } catch {
      warnings.push("ledger file is unreadable");
    }
    try {
      acceptance = readJson(`${at("acceptance")}.json`) as AcceptanceReport | null;
    } catch {
      warnings.push("acceptance file is unreadable");
    }
    try {
      meta = (readJson(`${at("meta")}.json`) as typeof meta | null) ?? {};
    } catch {
      warnings.push("meta file is unreadable");
    }
    const usageFile = `${at("usage")}.jsonl`;
    if (existsSync(usageFile)) {
      const parsed = parseUsageJsonl(readFileSync(usageFile, "utf8"));
      usage = parsed.records.filter((r) => r.requestId === input.requestId);
      if (parsed.malformed.length) warnings.push(`${parsed.malformed.length} malformed usage line(s) skipped`);
    }
  } else {
    warnings.push(`${REPORT_DATA_DIR_ENV} is not set: ledger, acceptance and usage are unreported`);
  }
  const start = trace.timeline[0]?.at;
  const end = trace.timeline[trace.timeline.length - 1]?.at;
  const management =
    start && end
      ? await fetchManagementUsage({ startIso: start, endIso: end, env: input.env, fetchImpl: input.fetchImpl })
      : null;
  const report = buildDeliveryReport({
    trace,
    ledger,
    acceptance,
    usage,
    management,
    customer: typeof meta.customer === "string" ? meta.customer : null,
    application: typeof meta.application === "string" ? meta.application : null,
    now: input.now,
  });
  return { ok: true, report, warnings };
}

/** Write delivery-<id>.json and .md atomically next to the inputs. Returns the paths. */
export function writeDeliveryReport(dataDir: string, report: DeliveryReport): { json: string; md: string } {
  if (!REQUEST_ID.test(report.requestId)) throw new Error("bad requestId");
  const base = dataFile(dataDir, `delivery-${report.requestId}`);
  const json = `${base}.json`;
  const md = `${base}.md`;
  writeFileSync(`${json}.tmp`, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(`${json}.tmp`, json);
  writeFileSync(`${md}.tmp`, `${renderDeliveryReportMarkdown(report)}\n`);
  renameSync(`${md}.tmp`, md);
  return { json, md };
}
