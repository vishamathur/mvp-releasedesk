/**
 * usage.v1: one measured Grok API call, or a labelled proxy for unmetered bot turns.
 *
 * Always-on. Independent of RELEASEDESK_DELIVERY_REPORT and RELEASEDESK_XAI_USAGE_RECONCILE
 * (those flags stay off). Records are numbers and IDs only: no customer or spec prose (F1).
 */
import { z } from "zod";
import {
  estimateGrokCostUsd,
  type GrokTelemetry,
} from "../grok-telemetry.js";

export const USAGE_SCHEMA = "usage.v1" as const;

export const USAGE_SOURCES = ["grok-api", "grok-bot-app", "cursor", "management-api"] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

export const USAGE_MEASUREMENTS = ["measured", "proxy", "heuristic"] as const;
export type UsageMeasurement = (typeof USAGE_MEASUREMENTS)[number];

const Count = z.number().int().nonnegative().nullable();
const Usd = z.number().nonnegative().nullable();

export const UsageV1Schema = z
  .object({
    schema: z.literal(USAGE_SCHEMA),
    requestId: z.string().regex(/^REQ-[A-Za-z0-9-]+$/),
    stage: z.string().min(1).nullable(),
    actor: z.string().min(1),
    model: z.string().min(1).nullable(),
    inputTokens: Count,
    cachedTokens: Count,
    outputTokens: Count,
    reasoningTokens: Count,
    /** Price-table estimate. Never a bill. */
    costUsd: Usd,
    /** From usage.cost_in_usd_ticks only. null = not reported. */
    billedUsd: Usd,
    durationMs: z.number().int().nonnegative().nullable(),
    at: z.string().min(1),
    measurement: z.enum(USAGE_MEASUREMENTS),
    source: z.enum(USAGE_SOURCES),
    responseId: z.string().min(1).optional(),
    /** Proxy only: bot messages attributed to this actor. */
    messages: z.number().int().nonnegative().optional(),
    /** Proxy only: bot turns (handoff / consult / return / gate-ask) for this actor. */
    turns: z.number().int().nonnegative().optional(),
  })
  .strict();
export type UsageV1 = z.infer<typeof UsageV1Schema>;

export type MalformedUsageV1Line = { line: number; error: string };

export function parseUsageV1Jsonl(text: string): { records: UsageV1[]; malformed: MalformedUsageV1Line[] } {
  const records: UsageV1[] = [];
  const malformed: MalformedUsageV1Line[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const json: unknown = JSON.parse(trimmed);
      // usage-<id>.jsonl is shared with delivery-usage.v1 lines (grok:estimate, grok:release-evidence). Not malformed, not counted here.
      if (json && typeof json === "object" && (json as { schema?: unknown }).schema === "delivery-usage.v1") return;
      const parsed = UsageV1Schema.safeParse(json);
      if (parsed.success) records.push(parsed.data);
      else malformed.push({ line: index + 1, error: parsed.error.issues[0]?.message ?? "invalid" });
    } catch (err) {
      malformed.push({ line: index + 1, error: err instanceof Error ? err.message : "invalid JSON" });
    }
  });
  return { records, malformed };
}

export function usageV1FromTelemetry(input: {
  requestId: string;
  stage: string | null;
  actor: string;
  telemetry: GrokTelemetry;
  at?: string;
  responseId?: string;
  source?: Extract<UsageSource, "grok-api" | "cursor">;
}): UsageV1 {
  const t = input.telemetry;
  const model = t.servedModel ?? t.requestedModel;
  const priced = t.estUsd !== null ? { estUsd: t.estUsd, note: t.estNote } : estimateGrokCostUsd(model, t);
  const record: UsageV1 = {
    schema: USAGE_SCHEMA,
    requestId: input.requestId,
    stage: input.stage,
    actor: input.actor,
    model,
    inputTokens: t.promptTokens,
    cachedTokens: t.cachedPromptTokens,
    outputTokens: t.completionTokens,
    reasoningTokens: t.reasoningTokens,
    costUsd: priced.estUsd,
    billedUsd: t.billedCostUsd,
    durationMs: t.latencyMs,
    at: input.at ?? new Date().toISOString(),
    measurement: "measured",
    source: input.source ?? "grok-api",
  };
  if (input.responseId) record.responseId = input.responseId;
  return record;
}

export function proxyUsageV1(input: {
  requestId: string;
  stage: string | null;
  actor: string;
  messages: number;
  turns: number;
  at: string;
}): UsageV1 {
  return {
    schema: USAGE_SCHEMA,
    requestId: input.requestId,
    stage: input.stage,
    actor: input.actor,
    model: null,
    inputTokens: null,
    cachedTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    costUsd: null,
    billedUsd: null,
    durationMs: null,
    at: input.at,
    measurement: "proxy",
    source: "grok-bot-app",
    messages: input.messages,
    turns: input.turns,
  };
}
