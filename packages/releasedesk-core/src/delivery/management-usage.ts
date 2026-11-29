/**
 * xAI Management API usage reconciliation for the delivery completion report.
 *
 * POST https://management-api.x.ai/v1/billing/teams/{team_id}/usage with a server-side
 * management key (https://docs.x.ai/developers/management-api-guide, "Usage reporting";
 * body per https://docs.x.ai/developers/rest-api-reference/management/billing "Daily token usage").
 *
 * Team usage is not attributable to one Release Desk request. The result is shown beside the
 * request's own telemetry as a team-wide window figure and is never added into request totals.
 * Off unless RELEASEDESK_XAI_USAGE_RECONCILE=1 and both RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE and XAI_TEAM_ID
 * are set. Any failure returns status "unavailable" and never throws, so completion is not blocked.
 */

import { XAI_MANAGEMENT_API_BASE, XAI_TEAM_ID_ENV } from "../customer-repo/index.js";

/**
 * Dedicated Release Desk management key for usage reads only. The shared XAI_MANAGEMENT_API_KEY
 * (key minting in create-customer-repo) is never read here.
 */
export const USAGE_MANAGEMENT_KEY_ENV = "RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE";

export const XAI_USAGE_RECONCILE_FLAG = "RELEASEDESK_XAI_USAGE_RECONCILE";
/** Optional: "<apiKeyId>=<role>,<apiKeyId>=<role>" so team usage can be split by Release Desk role key. Key ids, not keys. */
export const XAI_KEY_ROLES_ENV = "RELEASEDESK_XAI_KEY_ROLES";
export const MANAGEMENT_USAGE_TIMEOUT_MS = 8_000;

export type ManagementUsageRow = {
  unitType: string;
  description: string;
  apiKeyId: string | null;
  role: string | null;
  units: number;
  usd: number | null;
};

export type ManagementUsageResult =
  | { status: "disabled" | "not-configured"; reason: string }
  | { status: "unavailable"; reason: string }
  | {
      status: "ok";
      window: { startTime: string; endTime: string; timezone: string };
      rows: ManagementUsageRow[];
      /** Sum of token units across token unit types (cached is a separate unit type, not a subset here). */
      totalTokenUnits: number;
      totalUsd: number | null;
      limitReached: boolean;
      byRole: Record<string, { tokenUnits: number; usd: number | null }>;
      attribution: "team-window";
    };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** "YYYY-MM-DD HH:MM:SS" in Asia/Kolkata for an ISO instant. Day buckets need whole days. */
export function istDayStart(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`bad timestamp ${iso}`);
  const ist = new Date(ms + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())} 00:00:00`;
}

export function istNextDayStart(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`bad timestamp ${iso}`);
  return istDayStart(new Date(ms + 24 * 3600_000).toISOString());
}

export function buildManagementUsageRequest(input: {
  teamId: string;
  managementKey: string;
  startIso: string;
  endIso: string;
}): { url: string; init: { method: "POST"; headers: Record<string, string>; body: string } } {
  const teamId = input.teamId.trim();
  if (!/^[A-Za-z0-9-]{1,80}$/.test(teamId)) throw new Error("XAI_TEAM_ID has an unexpected shape");
  const body = {
    analyticsRequest: {
      timeRange: {
        startTime: istDayStart(input.startIso),
        endTime: istNextDayStart(input.endIso),
        timezone: "Asia/Kolkata",
      },
      timeUnit: "TIME_UNIT_DAY",
      values: [
        { name: "units", aggregation: "AGGREGATION_SUM" },
        { name: "usd", aggregation: "AGGREGATION_SUM" },
      ],
      groupBy: ["unit_type", "description", "api_key_id"],
      filters: [],
    },
  };
  return {
    url: `${XAI_MANAGEMENT_API_BASE}/v1/billing/teams/${encodeURIComponent(teamId)}/usage`,
    init: {
      method: "POST",
      headers: { Authorization: `Bearer ${input.managementKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

export function parseKeyRoles(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (raw ?? "").split(",")) {
    const [id, role] = pair.split("=").map((s) => s?.trim() ?? "");
    if (id && role) out[id] = role;
  }
  return out;
}

const TOKEN_UNIT = /tokens?$/i;

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** Fold `timeSeries[].group` (groupBy order) and `dataPoints[].values` ([units, usd]) into rows. */
export function parseManagementUsage(
  body: unknown,
  keyRoles: Record<string, string> = {},
): { rows: ManagementUsageRow[]; limitReached: boolean } {
  const b = body as { timeSeries?: unknown; limitReached?: unknown } | null;
  if (!b || !Array.isArray(b.timeSeries)) throw new Error("usage response has no timeSeries");
  const rows: ManagementUsageRow[] = [];
  for (const series of b.timeSeries as Array<Record<string, unknown>>) {
    const group = Array.isArray(series.group) ? series.group.map((g) => String(g ?? "")) : [];
    let units = 0;
    let usd: number | null = null;
    for (const point of Array.isArray(series.dataPoints) ? (series.dataPoints as Array<Record<string, unknown>>) : []) {
      const values = Array.isArray(point.values) ? point.values : [];
      units += num(values[0]) ?? 0;
      const u = num(values[1]);
      if (u !== null) usd = (usd ?? 0) + u;
    }
    const apiKeyId = group[2] ? group[2] : null;
    rows.push({
      unitType: group[0] ?? "",
      description: group[1] ?? "",
      apiKeyId,
      role: apiKeyId ? (keyRoles[apiKeyId] ?? null) : null,
      units,
      usd,
    });
  }
  return { rows, limitReached: b.limitReached === true };
}

export async function fetchManagementUsage(input: {
  startIso: string;
  endIso: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ManagementUsageResult> {
  const env = input.env ?? process.env;
  if (env[XAI_USAGE_RECONCILE_FLAG]?.trim() !== "1") {
    return { status: "disabled", reason: `${XAI_USAGE_RECONCILE_FLAG} is not 1` };
  }
  const key = env[USAGE_MANAGEMENT_KEY_ENV]?.trim();
  const teamId = env[XAI_TEAM_ID_ENV]?.trim();
  if (!key || !teamId) {
    return { status: "not-configured", reason: `${USAGE_MANAGEMENT_KEY_ENV} or ${XAI_TEAM_ID_ENV} is not set` };
  }
  let request: ReturnType<typeof buildManagementUsageRequest>;
  try {
    request = buildManagementUsageRequest({ teamId, managementKey: key, startIso: input.startIso, endIso: input.endIso });
  } catch (err) {
    return { status: "unavailable", reason: err instanceof Error ? err.message : "bad request" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? MANAGEMENT_USAGE_TIMEOUT_MS);
  try {
    const res = await (input.fetchImpl ?? fetch)(request.url, { ...request.init, signal: controller.signal });
    if (!res.ok) return { status: "unavailable", reason: `Management API returned HTTP ${res.status}` };
    const parsed = parseManagementUsage(await res.json(), parseKeyRoles(env[XAI_KEY_ROLES_ENV]));
    let totalTokenUnits = 0;
    let totalUsd: number | null = null;
    const byRole: Record<string, { tokenUnits: number; usd: number | null }> = {};
    for (const row of parsed.rows) {
      if (row.usd !== null) totalUsd = (totalUsd ?? 0) + row.usd;
      if (!TOKEN_UNIT.test(row.unitType)) continue;
      totalTokenUnits += row.units;
      const role = row.role ?? "unmapped key";
      const slot = (byRole[role] ??= { tokenUnits: 0, usd: null });
      slot.tokenUnits += row.units;
      if (row.usd !== null) slot.usd = (slot.usd ?? 0) + row.usd;
    }
    const body = JSON.parse(request.init.body) as { analyticsRequest: { timeRange: { startTime: string; endTime: string; timezone: string } } };
    return {
      status: "ok",
      window: body.analyticsRequest.timeRange,
      rows: parsed.rows,
      totalTokenUnits,
      totalUsd,
      limitReached: parsed.limitReached,
      byRole,
      attribution: "team-window",
    };
  } catch (err) {
    const reason = controller.signal.aborted ? "Management API timed out" : err instanceof Error ? err.message : "request failed";
    return { status: "unavailable", reason };
  } finally {
    clearTimeout(timer);
  }
}
