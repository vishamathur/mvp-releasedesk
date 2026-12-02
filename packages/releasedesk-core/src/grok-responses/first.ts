import { GROK_CHAT_COMPLETIONS_URL } from "../grok-guardrails.js";
import { buildGrokTelemetry } from "../grok-telemetry.js";
import { recordUsageQuietly, usageV1FromTelemetry } from "../usage/index.js";
import { GROK_RESPONSES_URL, RESPONSES_MODEL_ENV, resolveResponsesModel, responsesEnabled } from "./index.js";

/**
 * Responses-first transport for single-shot Grok callers (Release Intelligence, OWASP review,
 * specialist grokComplete, red-team probes). The caller keeps building a chat-completions
 * request; for the official chat-completions URL this wrapper sends the equivalent
 * POST /v1/responses first and hands back a chat-shaped Response, so callers and their
 * telemetry (tokens from usage.input_tokens / output_tokens) need no other change.
 *
 * Model: the caller's own (GROK_MODEL) unless RELEASEDESK_RESPONSES_MODEL is set. Fallback: one chat-completions attempt (original body, GROK_MODEL) when Responses throws,
 * returns a non-2xx status, or returns no `output`. No fallback after the caller's own
 * timeout signal has fired. Opt out with RELEASEDESK_RESPONSES_API=0. A custom endpoint
 * (fault-injection tests) is passed straight through.
 */
type Env = Record<string, string | undefined>;
export type ResponsesFirstOptions = {
  env?: Env;
  /** When set, a usage.v1 row is appended for the Responses call. */
  usageContext?: { requestId: string; actor: string; stage: string | null };
};

type ChatBody = {
  model?: string;
  messages?: Array<{ role: string; content: string }>;
  temperature?: number;
  max_tokens?: number;
  response_format?: { type?: string; json_schema?: { name?: string; strict?: boolean; schema?: unknown } };
  guidelines?: unknown;
  safety_identifier?: string;
  prompt_cache_key?: string;
};
type OutputItem = { type?: string; content?: Array<{ type?: string; text?: string }> };

/** Chat-completions request body -> Responses request body. Exported for tests. */
export function chatBodyToResponsesBody(chat: ChatBody, model: string): Record<string, unknown> {
  const messages = chat.messages ?? [];
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const body: Record<string, unknown> = {
    model,
    input: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
    store: false,
  };
  if (system) body.instructions = system;
  if (chat.temperature !== undefined) body.temperature = chat.temperature;
  if (chat.max_tokens !== undefined) body.max_output_tokens = chat.max_tokens;
  if (chat.guidelines !== undefined) body.guidelines = chat.guidelines;
  if (chat.safety_identifier !== undefined) body.safety_identifier = chat.safety_identifier;
  if (chat.prompt_cache_key !== undefined) body.prompt_cache_key = chat.prompt_cache_key;
  const rf = chat.response_format;
  if (rf?.type === "json_schema" && rf.json_schema) {
    body.text = { format: { type: "json_schema", name: rf.json_schema.name ?? "response", schema: rf.json_schema.schema, strict: rf.json_schema.strict ?? true } };
  } else if (rf?.type === "json_object") {
    body.text = { format: { type: "json_object" } };
  }
  return body;
}

/** Responses JSON -> chat-completions-shaped JSON (usage keeps both naming styles). */
export function responsesJsonToChatJson(json: Record<string, unknown>): Record<string, unknown> | null {
  const output = json.output;
  if (!Array.isArray(output)) return null;
  const text = (output as OutputItem[])
    .filter((i) => i.type === "message")
    .flatMap((i) => i.content ?? [])
    .filter((c) => c.type === "output_text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");
  const incomplete = json.status === "incomplete";
  const usage = json.usage && typeof json.usage === "object" ? (json.usage as Record<string, unknown>) : undefined;
  return {
    id: json.id,
    model: json.model,
    ...(usage ? { usage: { ...usage, prompt_tokens: usage.prompt_tokens ?? usage.input_tokens, completion_tokens: usage.completion_tokens ?? usage.output_tokens } } : {}),
    choices: [{ index: 0, finish_reason: incomplete ? "length" : "stop", message: { role: "assistant", content: text } }],
  };
}

/**
 * usage.v1 context for any caller on this adapter. Explicit option wins; otherwise the run sets
 * RELEASEDESK_REQUEST_ID and RELEASEDESK_USAGE_ACTOR (optional RELEASEDESK_USAGE_STAGE) and every
 * Responses call it makes is recorded. Unset = nothing is written (CI on a customer repo).
 */
export function usageContextFromEnv(
  env: Record<string, string | undefined>,
): { requestId: string; actor: string; stage: string | null } | undefined {
  const requestId = env.RELEASEDESK_REQUEST_ID?.trim();
  const actor = env.RELEASEDESK_USAGE_ACTOR?.trim();
  if (!requestId || !actor || !/^REQ-[A-Za-z0-9-]+$/.test(requestId)) return undefined;
  return { requestId, actor, stage: env.RELEASEDESK_USAGE_STAGE?.trim() || null };
}

export function responsesFirstFetch(baseFetch: typeof fetch = fetch, opts: ResponsesFirstOptions = {}): typeof fetch {
  const env = opts.env ?? process.env;
  return (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const isChat = String(url) === GROK_CHAT_COMPLETIONS_URL && (init?.method ?? "GET").toUpperCase() === "POST" && typeof init?.body === "string";
    if (!isChat || !responsesEnabled(env)) return baseFetch(url, init);
    let model: string;
    let chat: ChatBody;
    try {
      chat = JSON.parse(init!.body as string) as ChatBody;
      // These callers keep the model they already run on (GROK_MODEL) unless RELEASEDESK_RESPONSES_MODEL is set explicitly:
      // a reasoning-heavy default made the OWASP review time out on large diffs.
      model = env[RESPONSES_MODEL_ENV]?.trim() ? resolveResponsesModel(env) : String(chat.model ?? "");
      if (!model) throw new Error("no model");
    } catch {
      return baseFetch(url, init);
    }
    const started = Date.now();
    try {
      const res = await baseFetch(GROK_RESPONSES_URL, { ...init, body: JSON.stringify(chatBodyToResponsesBody(chat, model)) });
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        const shaped = responsesJsonToChatJson(json);
        if (shaped) {
          const usageContext = opts.usageContext ?? usageContextFromEnv(env);
          if (usageContext) {
            recordUsageQuietly(
              usageV1FromTelemetry({
                ...usageContext,
                telemetry: buildGrokTelemetry({ requestedModel: model, body: json, latencyMs: Date.now() - started }),
                responseId: typeof json.id === "string" ? json.id : undefined,
              }),
              env,
            );
          }
          return new Response(JSON.stringify(shaped), { status: 200, headers: { "content-type": "application/json" } });
        }
      }
    } catch (err) {
      if (init?.signal?.aborted) throw err;
    }
    return baseFetch(url, init);
  }) as typeof fetch;
}
