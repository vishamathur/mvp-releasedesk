import { z } from "zod";
import type { GrokTelemetry } from "../grok-telemetry.js";

/**
 * delivery-usage.v1: one line per AI call (or per reported batch) that a Release Desk request spent.
 *
 * Writers append JSONL lines to `usage-<requestId>.jsonl` in RELEASEDESK_REPORT_DATA_DIR.
 * Nothing here calls a model. Values the source did not report stay null ("unreported"),
 * never 0 and never a guess. `measurement` says whether the numbers came from an API
 * response ("measured") or from a count a bot or Cursor reported or a heuristic ("estimated").
 */
export const DELIVERY_USAGE_SCHEMA = "delivery-usage.v1" as const;

/** The consumption lines on the delivery completion report (Release Desk V2 spec). */
export const CONSUMPTION_SOURCES = [
  "fde",
  "intake",
  "lead",
  "change-analyst",
  "standards",
  "security",
  "builder",
  "cursor-cloud-agent",
  "release-intelligence",
  "owasp-review",
  "collections-retrieval",
  "responses-api",
] as const;
export type ConsumptionSource = (typeof CONSUMPTION_SOURCES)[number];

/**
 * Where the spend is billed, kept apart on the report:
 * grok-api      xAI inference API keys (Release Intelligence, OWASP, Intake site, Responses API, Collections)
 * grok-bot-app  Grok Bot app chats (FDE, Lead, Change Analyst, Standards, Security, Builder bots)
 * cursor        Cursor cloud agents
 */
export const CONSUMPTION_SURFACES = ["grok-api", "grok-bot-app", "cursor"] as const;
export type ConsumptionSurface = (typeof CONSUMPTION_SURFACES)[number];

export const DEFAULT_SURFACE: Record<ConsumptionSource, ConsumptionSurface> = {
  fde: "grok-bot-app",
  intake: "grok-api",
  lead: "grok-bot-app",
  "change-analyst": "grok-bot-app",
  standards: "grok-bot-app",
  security: "grok-bot-app",
  builder: "grok-bot-app",
  "cursor-cloud-agent": "cursor",
  "release-intelligence": "grok-api",
  "owasp-review": "grok-api",
  "collections-retrieval": "grok-api",
  "responses-api": "grok-api",
};

const Count = z.number().int().nonnegative().nullable();
const Usd = z.number().nonnegative().nullable();

export const UsageRecordSchema = z
  .object({
    schema: z.literal(DELIVERY_USAGE_SCHEMA),
    requestId: z.string().regex(/^REQ-[A-Za-z0-9-]+$/),
    source: z.enum(CONSUMPTION_SOURCES),
    surface: z.enum(CONSUMPTION_SURFACES).optional(),
    /** Teammate that made the call, e.g. "lead" for a Responses API call Lead made. */
    role: z.string().min(1).optional(),
    customer: z.string().min(1).optional(),
    at: z.string().min(1),
    /** Unique response id from the API (`id`). Used to drop duplicate lines for one response. */
    responseId: z.string().min(1).optional(),
    model: z.string().min(1).nullable().optional(),
    measurement: z.enum(["measured", "estimated"]),
    inputTokens: Count,
    outputTokens: Count,
    /** Subset of inputTokens. Never added to the total. */
    cachedTokens: Count,
    /** Reasoning tokens as the API reported them. Never added on top of totalTokens. */
    reasoningTokens: Count,
    totalTokens: Count,
    apiCalls: z.number().int().nonnegative(),
    /** From usage.cost_in_usd_ticks only. null = billed cost not reported. */
    billedUsd: Usd,
    /** Price-table estimate. Never a bill. */
    estUsd: Usd,
    /** Remediation round (1-3) this spend belongs to. Absent or 0 = baseline work. */
    remediationRound: z.number().int().nonnegative().optional(),
    /** responseId of the call this one retried. The retry still counts once as its own call. */
    retryOf: z.string().min(1).optional(),
    toolCalls: z.array(z.string().min(1)).optional(),
    note: z.string().optional(),
  })
  .strict();
export type UsageRecord = z.infer<typeof UsageRecordSchema>;

export type MalformedUsageLine = { line: number; error: string };

/** Parse a usage JSONL file. A bad line is reported and skipped; one bad line never throws. */
export function parseUsageJsonl(text: string): { records: UsageRecord[]; malformed: MalformedUsageLine[] } {
  const records: UsageRecord[] = [];
  const malformed: MalformedUsageLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const parsed = UsageRecordSchema.safeParse(JSON.parse(trimmed));
      if (parsed.success) records.push(parsed.data);
      else malformed.push({ line: index + 1, error: parsed.error.issues[0]?.message ?? "invalid" });
    } catch (err) {
      malformed.push({ line: index + 1, error: err instanceof Error ? err.message : "invalid JSON" });
    }
  });
  return { records, malformed };
}

/** A measured usage record from existing Grok telemetry (grok-telemetry.ts). No values are invented. */
export function usageRecordFromTelemetry(input: {
  requestId: string;
  source: ConsumptionSource;
  telemetry: GrokTelemetry;
  at: string;
  responseId?: string;
  role?: string;
  customer?: string;
  remediationRound?: number;
  toolCalls?: string[];
}): UsageRecord {
  const t = input.telemetry;
  const record: UsageRecord = {
    schema: DELIVERY_USAGE_SCHEMA,
    requestId: input.requestId,
    source: input.source,
    surface: DEFAULT_SURFACE[input.source],
    at: input.at,
    model: t.servedModel ?? t.requestedModel,
    measurement: "measured",
    inputTokens: t.promptTokens,
    outputTokens: t.completionTokens,
    cachedTokens: t.cachedPromptTokens,
    reasoningTokens: t.reasoningTokens,
    totalTokens: t.totalTokens,
    apiCalls: 1,
    billedUsd: t.billedCostUsd,
    estUsd: t.estUsd,
  };
  if (input.responseId) record.responseId = input.responseId;
  if (input.role) record.role = input.role;
  if (input.customer) record.customer = input.customer;
  if (input.remediationRound !== undefined) record.remediationRound = input.remediationRound;
  if (input.toolCalls?.length) record.toolCalls = input.toolCalls;
  return record;
}
