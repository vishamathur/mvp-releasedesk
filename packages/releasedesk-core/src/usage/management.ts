/**
 * Read-only xAI Management API usage for usage:report.
 *
 * Always-on when RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE is set. Does not read or
 * require RELEASEDESK_XAI_USAGE_RECONCILE (that flag stays off) and does not set
 * or invent XAI_TEAM_ID. The team id is read from GET /auth/management-keys/validation
 * (scopeId when scope is SCOPE_TEAM, else the deprecated teamId field).
 *
 * POST https://management-api.x.ai/v1/billing/teams/{team_id}/usage
 * Docs: https://docs.x.ai/developers/rest-api-reference/management/billing
 * Auth: https://docs.x.ai/developers/rest-api-reference/management/auth
 * The usage key needs the management ACL team-token:endpoint:BillingRead.
 */
import { XAI_MANAGEMENT_API_BASE, xaiValidateManagementKeyRequest } from "../customer-repo/index.js";
import {
  MANAGEMENT_USAGE_TIMEOUT_MS,
  USAGE_MANAGEMENT_KEY_ENV,
  parseKeyRoles,
  parseManagementUsage,
  type ManagementUsageRow,
  XAI_KEY_ROLES_ENV,
} from "../delivery/management-usage.js";

export const MANAGEMENT_USAGE_KEY_ACL = "team-token:endpoint:BillingRead";
export const MANAGEMENT_VALIDATION_PATH = "/auth/management-keys/validation";
export const MANAGEMENT_USAGE_PATH = "/v1/billing/teams/{team_id}/usage";

export type ResolvedManagementTeam = {
  teamId: string;
  source: "scopeId" | "teamId";
  scope: string | null;
  keyName: string | null;
  acls: string[];
};

export type ManagementTeamResult =
  | { status: "not-configured"; reason: string }
  | { status: "unavailable"; reason: string; httpStatus?: number; endpoint: string; acls?: string[] }
  | { status: "ok"; team: ResolvedManagementTeam };

function teamIdShape(id: string): boolean {
  return /^[A-Za-z0-9-]{1,80}$/.test(id);
}

/** Map a Management API groupLabel such as "RELEASEDESK_GROK_API_KEY_LEAD (xai-...abcd)" to an actor. */
export function actorFromKeyLabel(label: string, apiKeyId: string | null, keyRoles: Record<string, string>): string {
  if (apiKeyId && keyRoles[apiKeyId]) return keyRoles[apiKeyId];
  const m = label.match(/RELEASEDESK_GROK_API_KEY_([A-Z0-9_]+)/i);
  if (m?.[1]) return m[1].toLowerCase().replace(/_/g, "-");
  return "unmapped-key";
}

export function resolveTeamFromValidationBody(body: unknown): ManagementTeamResult {
  const b = (body ?? {}) as Record<string, unknown>;
  const scope = typeof b.scope === "string" ? b.scope : null;
  const scopeId = typeof b.scopeId === "string" ? b.scopeId.trim() : "";
  const teamIdField = typeof b.teamId === "string" ? b.teamId.trim() : "";
  const acls = Array.isArray(b.acls) ? b.acls.map((a) => String(a)) : [];
  const keyName = typeof b.name === "string" ? b.name : null;
  let teamId = "";
  let source: "scopeId" | "teamId" = "scopeId";
  if (scope === "SCOPE_TEAM" && scopeId) {
    teamId = scopeId;
    source = "scopeId";
  } else if (teamIdField) {
    teamId = teamIdField;
    source = "teamId";
  } else if (scope === "SCOPE_ORGANIZATION") {
    return {
      status: "unavailable",
      reason: "management key is organization-scoped; scopeId is not a team id and XAI_TEAM_ID is not set or invented",
      endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_VALIDATION_PATH}`,
      acls,
    };
  } else {
    return {
      status: "unavailable",
      reason: "validation response did not include a team id",
      endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_VALIDATION_PATH}`,
      acls,
    };
  }
  if (!teamIdShape(teamId)) {
    return {
      status: "unavailable",
      reason: "team id from validation has an unexpected shape",
      endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_VALIDATION_PATH}`,
      acls,
    };
  }
  return { status: "ok", team: { teamId, source, scope, keyName, acls } };
}

export async function resolveManagementTeam(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ManagementTeamResult> {
  const env = input.env ?? process.env;
  const key = env[USAGE_MANAGEMENT_KEY_ENV]?.trim();
  if (!key) {
    return { status: "not-configured", reason: `${USAGE_MANAGEMENT_KEY_ENV} is not set` };
  }
  const spec = xaiValidateManagementKeyRequest();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? MANAGEMENT_USAGE_TIMEOUT_MS);
  try {
    const res = await (input.fetchImpl ?? fetch)(spec.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        status: "unavailable",
        reason: `validation returned HTTP ${res.status}`,
        httpStatus: res.status,
        endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_VALIDATION_PATH}`,
      };
    }
    return resolveTeamFromValidationBody(await res.json());
  } catch (err) {
    const reason = controller.signal.aborted ? "validation timed out" : err instanceof Error ? err.message : "validation failed";
    return { status: "unavailable", reason, endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_VALIDATION_PATH}` };
  } finally {
    clearTimeout(timer);
  }
}

function formatUtcLikeIst(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`bad timestamp ${iso}`);
  const ist = new Date(ms + 330 * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${ist.getUTCFullYear()}-${p(ist.getUTCMonth() + 1)}-${p(ist.getUTCDate())} ${p(ist.getUTCHours())}:${p(ist.getUTCMinutes())}:00`;
}

export function buildTeamUsageRequest(input: {
  teamId: string;
  managementKey: string;
  startIso: string;
  endIso: string;
  timeUnit?: "TIME_UNIT_HOUR" | "TIME_UNIT_DAY";
}): { url: string; init: { method: "POST"; headers: Record<string, string>; body: string } } {
  if (!teamIdShape(input.teamId)) throw new Error("team id has an unexpected shape");
  const body = {
    analyticsRequest: {
      timeRange: {
        startTime: formatUtcLikeIst(input.startIso),
        endTime: formatUtcLikeIst(input.endIso),
        timezone: "Asia/Kolkata",
      },
      timeUnit: input.timeUnit ?? "TIME_UNIT_HOUR",
      values: [
        { name: "units", aggregation: "AGGREGATION_SUM" },
        { name: "usd", aggregation: "AGGREGATION_SUM" },
      ],
      groupBy: ["unit_type", "description", "api_key_id"],
      filters: [],
    },
  };
  return {
    url: `${XAI_MANAGEMENT_API_BASE}/v1/billing/teams/${encodeURIComponent(input.teamId)}/usage`,
    init: {
      method: "POST",
      headers: { Authorization: `Bearer ${input.managementKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

export type TeamUsageResult =
  | { status: "not-configured" | "unavailable"; reason: string; httpStatus?: number; endpoint?: string; acls?: string[] }
  | {
      status: "ok";
      window: { startTime: string; endTime: string; timezone: string; timeUnit: string };
      rows: Array<ManagementUsageRow & { actor: string }>;
      totalTokenUnits: number;
      totalUsd: number | null;
      limitReached: boolean;
      byActor: Record<string, { tokenUnits: number; usd: number | null }>;
      teamSource: "scopeId" | "teamId";
      keyAcls: string[];
      attribution: "management-api";
    };

const TOKEN_UNIT = /tokens?$/i;

export async function fetchTeamUsage(input: {
  startIso: string;
  endIso: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  timeUnit?: "TIME_UNIT_HOUR" | "TIME_UNIT_DAY";
}): Promise<TeamUsageResult> {
  const env = input.env ?? process.env;
  const key = env[USAGE_MANAGEMENT_KEY_ENV]?.trim();
  if (!key) return { status: "not-configured", reason: `${USAGE_MANAGEMENT_KEY_ENV} is not set` };

  const resolved = await resolveManagementTeam({ env, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
  if (resolved.status !== "ok") return resolved;

  let request: ReturnType<typeof buildTeamUsageRequest>;
  try {
    request = buildTeamUsageRequest({
      teamId: resolved.team.teamId,
      managementKey: key,
      startIso: input.startIso,
      endIso: input.endIso,
      timeUnit: input.timeUnit,
    });
  } catch (err) {
    return { status: "unavailable", reason: err instanceof Error ? err.message : "bad request", endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_USAGE_PATH}` };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? MANAGEMENT_USAGE_TIMEOUT_MS);
  try {
    const res = await (input.fetchImpl ?? fetch)(request.url, { ...request.init, signal: controller.signal });
    if (!res.ok) {
      const acls = resolved.team.acls;
      const missing = acls.includes("team-token:endpoint:BillingRead") ? "" : ` key ACLs are [${acls.join(", ") || "none"}]; needs ${MANAGEMENT_USAGE_KEY_ACL}`;
      return {
        status: "unavailable",
        reason: `Management API returned HTTP ${res.status}${missing}`,
        httpStatus: res.status,
        endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_USAGE_PATH}`,
        acls,
      };
    }
    const json = (await res.json()) as { timeSeries?: unknown; limitReached?: unknown };
    const keyRoles = parseKeyRoles(env[XAI_KEY_ROLES_ENV]);
    const parsed = parseManagementUsage(json, keyRoles);
    const labelActors = actorsFromUsageBody(json, keyRoles);
    const rows = parsed.rows.map((row) => ({
      ...row,
      actor: row.role ?? (row.apiKeyId ? labelActors[row.apiKeyId] : undefined) ?? "unmapped-key",
    }));
    let totalTokenUnits = 0;
    let totalUsd: number | null = null;
    const byActor: Record<string, { tokenUnits: number; usd: number | null }> = {};
    for (const row of rows) {
      if (row.usd !== null) totalUsd = (totalUsd ?? 0) + row.usd;
      if (!TOKEN_UNIT.test(row.unitType)) continue;
      totalTokenUnits += row.units;
      const slot = (byActor[row.actor] ??= { tokenUnits: 0, usd: null });
      slot.tokenUnits += row.units;
      if (row.usd !== null) slot.usd = (slot.usd ?? 0) + row.usd;
    }
    const body = JSON.parse(request.init.body) as {
      analyticsRequest: { timeRange: { startTime: string; endTime: string; timezone: string }; timeUnit: string };
    };
    return {
      status: "ok",
      window: { ...body.analyticsRequest.timeRange, timeUnit: body.analyticsRequest.timeUnit },
      rows,
      totalTokenUnits,
      totalUsd,
      limitReached: parsed.limitReached,
      byActor,
      teamSource: resolved.team.source,
      keyAcls: resolved.team.acls,
      attribution: "management-api",
    };
  } catch (err) {
    const reason = controller.signal.aborted ? "Management API timed out" : err instanceof Error ? err.message : "request failed";
    return { status: "unavailable", reason, endpoint: `${XAI_MANAGEMENT_API_BASE}${MANAGEMENT_USAGE_PATH}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Enrich rows with actor names from a raw usage body that includes groupLabels
 * (groupBy order: unit_type, description, api_key_id). Used when we have the raw JSON.
 */
export function actorsFromUsageBody(
  body: unknown,
  keyRoles: Record<string, string> = {},
): Record<string, string> {
  const map: Record<string, string> = {};
  const series = (body as { timeSeries?: Array<Record<string, unknown>> } | null)?.timeSeries;
  if (!Array.isArray(series)) return map;
  for (const s of series) {
    const group = Array.isArray(s.group) ? s.group.map((g) => String(g ?? "")) : [];
    const labels = Array.isArray(s.groupLabels) ? s.groupLabels.map((g) => String(g ?? "")) : [];
    const apiKeyId = group[2] || null;
    const label = labels[2] ?? "";
    if (apiKeyId) map[apiKeyId] = actorFromKeyLabel(label, apiKeyId, keyRoles);
  }
  return map;
}
