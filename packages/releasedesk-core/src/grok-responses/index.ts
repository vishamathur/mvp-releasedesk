import type { ZodType } from "zod";
import { GROK_CHAT_COMPLETIONS_URL, GROK_GUIDELINES, hashSafetyIdentifier, resolveGrokModel } from "../grok-guardrails.js";
import { buildGrokTelemetry, type GrokTelemetry } from "../grok-telemetry.js";
import { recordUsageQuietly, usageV1FromTelemetry } from "../usage/index.js";

/**
 * Bounded xAI Responses API function-calling loop for Release Desk's two V2 use cases
 * (Change Analyst commercial estimation, Lead release readiness). On by default;
 * set RELEASEDESK_RESPONSES_API=0 to opt out. A Responses error falls back once
 * to chat-completions. Existing Chat Completions callers (Release Intelligence,
 * OWASP review, Intake, specialist grokComplete) are not migrated.
 *
 * Request and response shapes follow
 * https://docs.x.ai/developers/rest-api-reference/inference/responses and
 * https://docs.x.ai/developers/tools/function-calling:
 * POST /v1/responses with `tools: [{type:"function", name, description, parameters}]`;
 * `output[]` items of type `function_call` carry `call_id`, `name`, `arguments` (JSON string);
 * results go back as `{type:"function_call_output", call_id, output}` with `previous_response_id`.
 *
 * Controls: allowlisted tools only, zod-validated arguments, read-only handlers, a cap on tool
 * calls, model turns and total tokens, `guidelines` and a hashed `safety_identifier` on every
 * request, and no tool can approve, merge or release. Off unless RELEASEDESK_RESPONSES_API=1.
 */
export const GROK_RESPONSES_URL = "https://api.x.ai/v1/responses";
export const RESPONSES_FLAG = "RELEASEDESK_RESPONSES_API";
export const RESPONSES_MODEL_ENV = "RELEASEDESK_RESPONSES_MODEL";
/** Responses calls request grok-4.6 or later. The repo default GROK_MODEL (grok-4.3) is unchanged. */
export const RESPONSES_MODEL_DEFAULT = "grok-4.6";
export const RESPONSES_TIMEOUT_MS = 45_000;

export const RESPONSES_LIMITS = {
  maxToolCalls: 6,
  maxTurns: 4,
  maxOutputTokens: 1_500,
  tokenBudget: 40_000,
} as const;

/** On by default. Set RELEASEDESK_RESPONSES_API=0 to opt out. Any other value, including unset, is on. */
export function responsesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = env[RESPONSES_FLAG];
  if (v === undefined) return true;
  return v.trim() !== "0";
}

/** grok-<major>.<minor>[-suffix] at or above 4.6, or throws. Multi-agent ids are refused (guidelines). */
export function resolveResponsesModel(env: Record<string, string | undefined> = process.env): string {
  const model = env[RESPONSES_MODEL_ENV]?.trim() || RESPONSES_MODEL_DEFAULT;
  const m = /^grok-(\d+)\.(\d+)(?:[-.].*)?$/.exec(model);
  if (!m || /multi-agent/i.test(model)) throw new Error(`${RESPONSES_MODEL_ENV} must be grok-4.6 or later, got ${model}`);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major < 4 || (major === 4 && minor < 6)) {
    throw new Error(`${RESPONSES_MODEL_ENV} must be grok-4.6 or later, got ${model}`);
  }
  return model;
}

export type FunctionTool<A = unknown> = {
  name: string;
  description: string;
  /** JSON schema sent to the model. Root must be an object. */
  parameters: Record<string, unknown>;
  /** Validates the model's arguments before the handler runs. */
  args: ZodType<A>;
  /** Read-only. Returns JSON-serialisable data. */
  handler: (args: A) => unknown | Promise<unknown>;
};

export type ToolCallRecord = { name: string; callId: string; ok: boolean; error?: string; args?: unknown };
export type GrokFunctionApi = "responses" | "chat-completions";
export type ResponseCallRecord = { responseId: string | null; telemetry: GrokTelemetry; api: GrokFunctionApi };

export type FunctionLoopResult = {
  status: "ok" | "tool-limit" | "turn-limit" | "token-budget" | "error";
  text: string;
  reason?: string;
  toolCalls: ToolCallRecord[];
  calls: ResponseCallRecord[];
  totalTokens: number;
  api: GrokFunctionApi;
};

type OutputItem = { type?: string; call_id?: string; name?: string; arguments?: string; content?: Array<{ type?: string; text?: string }> };

function outputText(body: { output?: OutputItem[] }): string {
  return (body.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((c) => c.type === "output_text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n")
    .trim();
}

export async function runFunctionCallingLoop(input: {
  apiKey: string;
  model: string;
  instructions: string;
  input: string;
  tools: readonly FunctionTool<any>[];
  safetySource: string;
  promptCacheKey?: string;
  limits?: Partial<Record<keyof typeof RESPONSES_LIMITS, number>>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** When set, append usage.v1 to the request log dir. Independent of delivery-report flags. */
  usageContext?: { requestId: string; actor: string; stage: string | null; env?: Record<string, string | undefined> };
}): Promise<FunctionLoopResult> {
  const limits = { ...RESPONSES_LIMITS, ...input.limits };
  const allow = new Map(input.tools.map((t) => [t.name, t]));
  const toolSpecs = input.tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }));
  const base: Record<string, unknown> = {
    model: input.model,
    tools: toolSpecs,
    tool_choice: "auto",
    parallel_tool_calls: true,
    max_output_tokens: limits.maxOutputTokens,
    guidelines: GROK_GUIDELINES.map((g) => ({ ...g })),
    safety_identifier: hashSafetyIdentifier(input.safetySource),
    store: true,
  };
  if (input.promptCacheKey) base.prompt_cache_key = input.promptCacheKey;
  const result: FunctionLoopResult = { status: "ok", text: "", toolCalls: [], calls: [], totalTokens: 0, api: "responses" };
  let previous: string | null = null;
  let pending: unknown[] | null = null;

  for (let turn = 0; turn < limits.maxTurns; turn++) {
    const body: Record<string, unknown> =
      previous === null
        ? { ...base, instructions: input.instructions, input: [{ role: "user", content: input.input }] }
        : { ...base, previous_response_id: previous, input: pending };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? RESPONSES_TIMEOUT_MS);
    const started = Date.now();
    let json: { id?: string; output?: OutputItem[] } & Record<string, unknown>;
    try {
      const res = await (input.fetchImpl ?? fetch)(GROK_RESPONSES_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
          "Content-Type": "application/json",
          ...(input.promptCacheKey ? { "x-grok-conv-id": input.promptCacheKey } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = res.status === 400 || res.status === 422 ? "request or guidelines rejected" : "request failed";
        return { ...result, status: "error", reason: `Responses API HTTP ${res.status}: ${detail}` };
      }
      json = (await res.json()) as typeof json;
    } catch (err) {
      return { ...result, status: "error", reason: controller.signal.aborted ? "Responses API timed out" : err instanceof Error ? err.message : "request failed" };
    } finally {
      clearTimeout(timer);
    }
    const telemetry = buildGrokTelemetry({ requestedModel: input.model, body: json, latencyMs: Date.now() - started });
    const responseId = typeof json.id === "string" ? json.id : null;
    result.calls.push({ responseId, telemetry, api: "responses" });
    if (input.usageContext) {
      recordUsageQuietly(
        usageV1FromTelemetry({
          requestId: input.usageContext.requestId,
          stage: input.usageContext.stage,
          actor: input.usageContext.actor,
          telemetry,
          responseId: responseId ?? undefined,
        }),
        input.usageContext.env,
      );
    }
    result.totalTokens += telemetry.totalTokens ?? (telemetry.promptTokens ?? 0) + (telemetry.completionTokens ?? 0);

    const calls = (json.output ?? []).filter((item) => item.type === "function_call");
    if (calls.length === 0) {
      result.text = outputText(json);
      return result;
    }
    if (result.totalTokens >= limits.tokenBudget) {
      return { ...result, status: "token-budget", reason: `token budget ${limits.tokenBudget} reached` };
    }
    if (result.toolCalls.length + calls.length > limits.maxToolCalls) {
      return { ...result, status: "tool-limit", reason: `more than ${limits.maxToolCalls} tool calls requested` };
    }
    if (typeof json.id !== "string") return { ...result, status: "error", reason: "response had no id to continue from" };
    pending = [];
    for (const call of calls) {
      const callId = String(call.call_id ?? "");
      const name = String(call.name ?? "");
      const tool = allow.get(name);
      let output: unknown;
      if (!tool) {
        result.toolCalls.push({ name, callId, ok: false, error: "not allowlisted" });
        output = { error: `Function ${name} is not available.` };
      } else {
        let raw: unknown;
        try {
          raw = JSON.parse(call.arguments ?? "{}");
        } catch {
          raw = undefined;
        }
        const parsed = tool.args.safeParse(raw);
        if (!parsed.success) {
          const error = parsed.error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ");
          result.toolCalls.push({ name, callId, ok: false, error });
          output = { error: `Invalid arguments: ${error}` };
        } else {
          try {
            output = await tool.handler(parsed.data);
            result.toolCalls.push({ name, callId, ok: true, args: parsed.data });
          } catch (err) {
            const error = err instanceof Error ? err.message : "tool failed";
            result.toolCalls.push({ name, callId, ok: false, error, args: parsed.data });
            output = { error };
          }
        }
      }
      pending.push({ type: "function_call_output", call_id: callId, output: JSON.stringify(output) });
    }
    previous = json.id;
  }
  return { ...result, status: "turn-limit", reason: `no final answer within ${limits.maxTurns} turns` };
}


type ChatToolCall = { id?: string; type?: string; function?: { name?: string; arguments?: string } };
type ChatMessage = { role?: string; content?: string | null; tool_calls?: ChatToolCall[] };

function chatOutputText(message: ChatMessage | undefined): string {
  return typeof message?.content === "string" ? message.content.trim() : "";
}

/**
 * Chat-completions function-calling loop used only as a fallback when the Responses API errors.
 * Same allowlist, limits, guidelines, safety_identifier, and usage.v1 recording.
 * Uses GROK_MODEL (via the provided model), not RELEASEDESK_RESPONSES_MODEL.
 */
export async function runChatCompletionsFunctionLoop(input: {
  apiKey: string;
  model: string;
  instructions: string;
  input: string;
  tools: readonly FunctionTool<any>[];
  safetySource: string;
  promptCacheKey?: string;
  limits?: Partial<Record<keyof typeof RESPONSES_LIMITS, number>>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  usageContext?: { requestId: string; actor: string; stage: string | null; env?: Record<string, string | undefined> };
}): Promise<FunctionLoopResult> {
  const limits = { ...RESPONSES_LIMITS, ...input.limits };
  const allow = new Map(input.tools.map((t) => [t.name, t]));
  const toolSpecs = input.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: input.instructions },
    { role: "user", content: input.input },
  ];
  const result: FunctionLoopResult = { status: "ok", text: "", toolCalls: [], calls: [], totalTokens: 0, api: "chat-completions" };

  for (let turn = 0; turn < limits.maxTurns; turn++) {
    const body: Record<string, unknown> = {
      model: input.model,
      messages,
      tools: toolSpecs,
      tool_choice: "auto",
      max_tokens: limits.maxOutputTokens,
      guidelines: GROK_GUIDELINES.map((g) => ({ ...g })),
      safety_identifier: hashSafetyIdentifier(input.safetySource),
    };
    if (input.promptCacheKey) body.prompt_cache_key = input.promptCacheKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? RESPONSES_TIMEOUT_MS);
    const started = Date.now();
    let json: { id?: string; choices?: Array<{ message?: ChatMessage }> } & Record<string, unknown>;
    try {
      const res = await (input.fetchImpl ?? fetch)(GROK_CHAT_COMPLETIONS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
          "Content-Type": "application/json",
          ...(input.promptCacheKey ? { "x-grok-conv-id": input.promptCacheKey } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = res.status === 400 || res.status === 422 ? "request or guidelines rejected" : "request failed";
        return { ...result, status: "error", reason: `Chat Completions API HTTP ${res.status}: ${detail}` };
      }
      json = (await res.json()) as typeof json;
    } catch (err) {
      return { ...result, status: "error", reason: controller.signal.aborted ? "Chat Completions API timed out" : err instanceof Error ? err.message : "request failed" };
    } finally {
      clearTimeout(timer);
    }
    const telemetry = buildGrokTelemetry({ requestedModel: input.model, body: json, latencyMs: Date.now() - started });
    const responseId = typeof json.id === "string" ? json.id : null;
    result.calls.push({ responseId, telemetry, api: "chat-completions" });
    if (input.usageContext) {
      recordUsageQuietly(
        usageV1FromTelemetry({
          requestId: input.usageContext.requestId,
          stage: input.usageContext.stage,
          actor: input.usageContext.actor,
          telemetry,
          responseId: responseId ?? undefined,
        }),
        input.usageContext.env,
      );
    }
    result.totalTokens += telemetry.totalTokens ?? (telemetry.promptTokens ?? 0) + (telemetry.completionTokens ?? 0);

    const message = json.choices?.[0]?.message;
    const calls = (message?.tool_calls ?? []).filter((c) => (c.type ?? "function") === "function" || c.function?.name);
    if (calls.length === 0) {
      result.text = chatOutputText(message);
      return result;
    }
    if (result.totalTokens >= limits.tokenBudget) {
      return { ...result, status: "token-budget", reason: `token budget ${limits.tokenBudget} reached` };
    }
    if (result.toolCalls.length + calls.length > limits.maxToolCalls) {
      return { ...result, status: "tool-limit", reason: `more than ${limits.maxToolCalls} tool calls requested` };
    }
    const assistantToolCalls = calls.map((call) => ({
      id: String(call.id ?? ""),
      type: "function",
      function: { name: String(call.function?.name ?? ""), arguments: String(call.function?.arguments ?? "{}") },
    }));
    messages.push({ role: "assistant", content: message?.content ?? null, tool_calls: assistantToolCalls });
    for (const call of assistantToolCalls) {
      const callId = call.id;
      const name = call.function.name;
      const tool = allow.get(name);
      let output: unknown;
      if (!tool) {
        result.toolCalls.push({ name, callId, ok: false, error: "not allowlisted" });
        output = { error: `Function ${name} is not available.` };
      } else {
        let raw: unknown;
        try {
          raw = JSON.parse(call.function.arguments || "{}");
        } catch {
          raw = undefined;
        }
        const parsed = tool.args.safeParse(raw);
        if (!parsed.success) {
          const error = parsed.error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ");
          result.toolCalls.push({ name, callId, ok: false, error });
          output = { error: `Invalid arguments: ${error}` };
        } else {
          try {
            output = await tool.handler(parsed.data);
            result.toolCalls.push({ name, callId, ok: true, args: parsed.data });
          } catch (err) {
            const error = err instanceof Error ? err.message : "tool failed";
            result.toolCalls.push({ name, callId, ok: false, error, args: parsed.data });
            output = { error };
          }
        }
      }
      messages.push({ role: "tool", tool_call_id: callId, content: JSON.stringify(output) });
    }
  }
  return { ...result, status: "turn-limit", reason: `no final answer within ${limits.maxTurns} turns` };
}

/**
 * Responses first. On a Responses `error` (HTTP, timeout, or network), one chat-completions
 * attempt with the same tools and limits. Limit stops (tool/turn/token) are not retried.
 * `fallbackModel` defaults to GROK_MODEL / grok-4.3; RELEASEDESK_RESPONSES_MODEL is unchanged.
 */
export async function runFunctionCallingLoopWithFallback(
  input: Parameters<typeof runFunctionCallingLoop>[0] & {
    fallbackModel?: string;
    env?: Record<string, string | undefined>;
  },
): Promise<FunctionLoopResult> {
  const primary = await runFunctionCallingLoop(input);
  if (primary.status !== "error") return primary;
  const fallbackModel = input.fallbackModel?.trim() || resolveGrokModel(input.env);
  const fallback = await runChatCompletionsFunctionLoop({ ...input, model: fallbackModel });
  const suffix = `fallback to chat-completions after Responses error: ${primary.reason ?? "request failed"}`;
  return {
    ...fallback,
    calls: [...primary.calls, ...fallback.calls],
    totalTokens: primary.totalTokens + fallback.totalTokens,
    reason: fallback.reason ? `${fallback.reason}; ${suffix}` : suffix,
  };
}

/** delivery-usage.v1 lines (see docs/grok-responses.md) for every Responses call, so the spend is recorded. */
export function responsesUsageLines(input: {
  requestId: string;
  role: string;
  customer?: string;
  at?: string;
  result: FunctionLoopResult;
}): Record<string, unknown>[] {
  const at = input.at ?? new Date().toISOString();
  const tools = input.result.toolCalls.map((t) => t.name);
  return input.result.calls.map((c, index) => ({
    schema: "delivery-usage.v1",
    requestId: input.requestId,
    source: c.api === "chat-completions" ? "chat-completions" : "responses-api",
    surface: "grok-api",
    role: input.role,
    ...(input.customer ? { customer: input.customer } : {}),
    at,
    ...(c.responseId ? { responseId: c.responseId } : {}),
    model: c.telemetry.servedModel ?? c.telemetry.requestedModel,
    measurement: "measured",
    inputTokens: c.telemetry.promptTokens,
    outputTokens: c.telemetry.completionTokens,
    cachedTokens: c.telemetry.cachedPromptTokens,
    reasoningTokens: c.telemetry.reasoningTokens,
    totalTokens: c.telemetry.totalTokens,
    apiCalls: 1,
    billedUsd: c.telemetry.billedCostUsd,
    estUsd: c.telemetry.estUsd,
    ...(index === 0 && tools.length ? { toolCalls: tools } : {}),
  }));
}
