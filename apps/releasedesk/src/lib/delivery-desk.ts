import { deliveryReportEnabled, loadDeliveryReport, REPORT_DATA_DIR_ENV, DELIVERY_REPORT_FLAG, type DeliveryLoadResult } from "@releasedesk/core";
import { processes, resolveLogDir, LOG_DIR_ENV } from "./handoff-desk";

/**
 * Lead's delivery completion report for the Desk UI. Built by code from Release Desk Log,
 * the finding ledger, acceptance and delivery-usage.v1 files. No LLM call.
 * Off unless RELEASEDESK_DELIVERY_REPORT=1.
 */
export async function deliveryReportForDesk(
  requestId: string,
  options?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch },
): Promise<DeliveryLoadResult & { disabled?: boolean }> {
  const env = options?.env ?? process.env;
  if (!deliveryReportEnabled(env)) {
    return { ok: false, disabled: true, error: `Delivery report is off. Set ${DELIVERY_REPORT_FLAG}=1 to turn it on.` };
  }
  const log = resolveLogDir({ env });
  if (!log.dir) return { ok: false, error: `Set ${LOG_DIR_ENV} to the Release Desk Log folder.` };
  return loadDeliveryReport({
    requestId,
    logDir: log.dir,
    dataDir: env[REPORT_DATA_DIR_ENV]?.trim() || null,
    processes: processes(),
    env,
    fetchImpl: options?.fetchImpl,
  });
}
