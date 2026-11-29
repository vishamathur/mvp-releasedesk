import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { deliveryReportForDesk } from "./delivery-desk";

const REQ = "REQ-20261129-000777";

describe("deliveryReportForDesk", () => {
  it("is off by default and makes no network call", async () => {
    const fetchImpl = vi.fn();
    const result = await deliveryReportForDesk(REQ, { env: {}, fetchImpl });
    expect(result).toMatchObject({ ok: false, disabled: true });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("builds the report from the log when on", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rd-desk-"));
    const line = { requestId: REQ, seq: 1, at: "2026-11-29T10:00:00+05:30", event: "transition", pid: "PID-ER", pidVersion: "1.1.0", from: "lead", to: "log", stage: "intake", summary: "opened" };
    writeFileSync(path.join(dir, `${REQ}.jsonl`), `${JSON.stringify(line)}\n`);
    const result = await deliveryReportForDesk(REQ, { env: { RELEASEDESK_DELIVERY_REPORT: "1", RELEASEDESK_LOG_DIR: dir } });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.status).toBe("in-progress");
      expect(result.report.llmCalls).toBe(0);
      expect(result.report.consumption.management?.status).toBe("disabled");
    }
  });
});
