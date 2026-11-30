#!/usr/bin/env npx tsx
/**
 * Lead's delivery completion report (delivery-report.v1). Code only, no LLM call.
 *
 *   npm run report:delivery -- REQ-YYYYMMDD-NNNNNN
 *
 * Reads RELEASEDESK_LOG_DIR (Release Desk Log JSONL) and RELEASEDESK_REPORT_DATA_DIR
 * (ledger-<id>.json, acceptance-<id>.json, usage-<id>.jsonl, meta-<id>.json), writes
 * delivery-<id>.json and delivery-<id>.md there and prints the Markdown.
 * Does nothing unless RELEASEDESK_DELIVERY_REPORT=1. The optional xAI Management API
 * reconciliation (RELEASEDESK_XAI_USAGE_RECONCILE=1) never blocks the report.
 *
 * Lead runs this after status is already done. If the report cannot be produced
 * (missing log dir, no lines, unexpected error), this prints
 * "Delivery report not produced: …" and exits 0 so delivery is not blocked.
 */
import { pathToFileURL } from "node:url";
import { loadProcessDefinitionsSync } from "../packages/releasedesk-core/src/handoff/processes.ts";
import {
  DELIVERY_REPORT_FLAG,
  deliveryReportEnabled,
  loadDeliveryReport,
  renderDeliveryReportMarkdown,
  REPORT_DATA_DIR_ENV,
  writeDeliveryReport,
} from "../packages/releasedesk-core/src/delivery/index.ts";

export async function runDeliveryReport(argv: readonly string[], env = process.env): Promise<string> {
  if (!deliveryReportEnabled(env)) return `Delivery report skipped: ${DELIVERY_REPORT_FLAG} is not 1.`;
  const requestId = argv.find((a) => a.startsWith("REQ-"));
  if (!requestId) return "Delivery report not produced: usage: report:delivery -- REQ-…";
  const logDir = env.RELEASEDESK_LOG_DIR?.trim();
  if (!logDir) return "Delivery report not produced: Set RELEASEDESK_LOG_DIR to the Release Desk Log folder.";
  try {
    const dataDir = env[REPORT_DATA_DIR_ENV]?.trim() || null;
    const result = await loadDeliveryReport({
      requestId,
      logDir,
      dataDir,
      processes: loadProcessDefinitionsSync(process.cwd()),
      env,
    });
    if (!result.ok) return `Delivery report not produced: ${result.error}`;
    const written = dataDir ? writeDeliveryReport(dataDir, result.report) : null;
    return [
      renderDeliveryReportMarkdown(result.report),
      ...result.warnings.map((w) => `Warning: ${w}`),
      written ? `Written: ${written.json}` : `Not written: ${REPORT_DATA_DIR_ENV} is not set.`,
    ].join("\n");
  } catch (err: unknown) {
    return `Delivery report not produced: ${err instanceof Error ? err.message : String(err)}`;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runDeliveryReport(process.argv.slice(2)).then(
    (out) => console.log(out),
    (err: unknown) => {
      // Still exit 0: Lead has already marked delivery done.
      console.error(`Delivery report not produced: ${err instanceof Error ? err.message : String(err)}`);
    },
  );
}
