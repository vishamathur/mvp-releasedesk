import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildGrokChatCompletionBody, GROK_CHAT_COMPLETIONS_URL } from "../grok-guardrails.js";
import { buildGrokTelemetry } from "../grok-telemetry.js";
import { parseUsageV1Jsonl } from "../usage/index.js";
import { chatBodyToResponsesBody, responsesFirstFetch, usageContextFromEnv } from "./first.js";

const usage = { input_tokens: 70, output_tokens: 12, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 82 };
const respOk = { id: "r1", model: "grok-4.6", status: "completed", usage, output: [{ type: "message", content: [{ type: "output_text", text: '{"a":1}' }] }] };
const chatOk = { id: "c1", model: "grok-4.3", usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 }, choices: [{ finish_reason: "stop", message: { content: "chat" } }] };

function chatInit(signal?: AbortSignal): RequestInit {
  const body = buildGrokChatCompletionBody({
    model: "grok-4.3",
    safetySource: "t",
    temperature: 0.1,
    max_tokens: 500,
    promptCacheKey: "pk",
    response_format: { type: "json_schema", json_schema: { name: "x", strict: true, schema: { type: "object" } } },
    messages: [{ role: "system", content: "sys" }, { role: "user", content: "usr" }],
  });
  return { method: "POST", headers: { Authorization: "Bearer k", "x-grok-conv-id": "pk" }, body: JSON.stringify(body), signal };
}

function mock(handler: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  const bodies: Array<Record<string, any>> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    urls.push(String(url));
    bodies.push(JSON.parse(String(init.body)));
    return handler(String(url));
  }) as unknown as typeof fetch;
  return { urls, bodies, fetchImpl };
}

describe("responsesFirstFetch", () => {
  it("translates the chat request, keeps guardrails, and returns a chat-shaped reply whose tokens telemetry reads", async () => {
    const m = mock(() => Response.json(respOk));
    const res = await responsesFirstFetch(m.fetchImpl, { env: {} })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    expect(m.urls).toEqual(["https://api.x.ai/v1/responses"]);
    expect(m.bodies[0]).toMatchObject({
      model: "grok-4.3",
      instructions: "sys",
      input: [{ role: "user", content: "usr" }],
      temperature: 0.1,
      max_output_tokens: 500,
      prompt_cache_key: "pk",
      store: false,
      text: { format: { type: "json_schema", name: "x", strict: true } },
    });
    expect(m.bodies[0]!.guidelines).toBeTruthy();
    expect(typeof m.bodies[0]!.safety_identifier).toBe("string");
    const json = await res.json();
    expect(json.choices[0]).toMatchObject({ finish_reason: "stop", message: { content: '{"a":1}' } });
    expect(buildGrokTelemetry({ requestedModel: "grok-4.3", body: json, latencyMs: 1 })).toMatchObject({ promptTokens: 70, completionTokens: 12, reasoningTokens: 5, totalTokens: 82 });
  });

  it("maps an incomplete Responses reply to finish_reason length", async () => {
    const m = mock(() => Response.json({ ...respOk, status: "incomplete" }));
    const json = await (await responsesFirstFetch(m.fetchImpl, { env: {} })(GROK_CHAT_COMPLETIONS_URL, chatInit())).json();
    expect(json.choices[0].finish_reason).toBe("length");
  });

  it("falls back once to chat-completions with the original body on a Responses error", async () => {
    for (const bad of [() => new Response("x", { status: 503 }), () => Response.json({ nope: true })]) {
      const m = mock((url) => (url.endsWith("/responses") ? bad() : Response.json(chatOk)));
      const json = await (await responsesFirstFetch(m.fetchImpl, { env: {} })(GROK_CHAT_COMPLETIONS_URL, chatInit())).json();
      expect(m.urls).toEqual(["https://api.x.ai/v1/responses", GROK_CHAT_COMPLETIONS_URL]);
      expect(m.bodies[1]).toMatchObject({ model: "grok-4.3", max_tokens: 500 });
      expect(json.choices[0].message.content).toBe("chat");
    }
  });

  it("falls back after a thrown network error but not after the caller's timeout fired", async () => {
    const net = mock((url) => {
      if (url.endsWith("/responses")) throw new Error("socket");
      return Response.json(chatOk);
    });
    await responsesFirstFetch(net.fetchImpl, { env: {} })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    expect(net.urls).toHaveLength(2);
    const ctl = new AbortController();
    const timed = mock(() => {
      ctl.abort();
      throw new Error("aborted");
    });
    await expect(responsesFirstFetch(timed.fetchImpl, { env: {} })(GROK_CHAT_COMPLETIONS_URL, chatInit(ctl.signal))).rejects.toThrow();
    expect(timed.urls).toHaveLength(1);
  });

  it("RELEASEDESK_RESPONSES_API=0, a custom endpoint, or a bad responses model goes straight to chat-completions", async () => {
    const off = mock(() => Response.json(chatOk));
    await responsesFirstFetch(off.fetchImpl, { env: { RELEASEDESK_RESPONSES_API: "0" } })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    expect(off.urls).toEqual([GROK_CHAT_COMPLETIONS_URL]);
    const custom = mock(() => Response.json(chatOk));
    await responsesFirstFetch(custom.fetchImpl, { env: {} })("http://127.0.0.1:1/v1/chat/completions", chatInit());
    expect(custom.urls).toEqual(["http://127.0.0.1:1/v1/chat/completions"]);
    const badModel = mock(() => Response.json(chatOk));
    await responsesFirstFetch(badModel.fetchImpl, { env: { RELEASEDESK_RESPONSES_MODEL: "grok-4.3" } })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    expect(badModel.urls).toEqual([GROK_CHAT_COMPLETIONS_URL]);
    const explicit = mock(() => Response.json(respOk));
    await responsesFirstFetch(explicit.fetchImpl, { env: { RELEASEDESK_RESPONSES_MODEL: "grok-4.7" } })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    expect(explicit.bodies[0]).toMatchObject({ model: "grok-4.7" });
  });

  it("records usage.v1 with input/output tokens when a usageContext is given", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-first-"));
    const m = mock(() => Response.json(respOk));
    await responsesFirstFetch(m.fetchImpl, { env: { RELEASEDESK_LOG_DIR: dir }, usageContext: { requestId: "REQ-F1", actor: "security", stage: "review" } })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    const parsed = parseUsageV1Jsonl(readFileSync(join(dir, "usage-REQ-F1.jsonl"), "utf8"));
    expect(parsed.malformed).toEqual([]);
    expect(parsed.records[0]).toMatchObject({ schema: "usage.v1", actor: "security", inputTokens: 70, outputTokens: 12, reasoningTokens: 5, responseId: "r1", measurement: "measured" });
  });

  it("records usage.v1 from RELEASEDESK_REQUEST_ID and RELEASEDESK_USAGE_ACTOR, and writes nothing without them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-first-env-"));
    const m = mock(() => Response.json(respOk));
    const env = { RELEASEDESK_LOG_DIR: dir, RELEASEDESK_REQUEST_ID: "REQ-F2", RELEASEDESK_USAGE_ACTOR: "standards", RELEASEDESK_USAGE_STAGE: "estimation" };
    await responsesFirstFetch(m.fetchImpl, { env })(GROK_CHAT_COMPLETIONS_URL, chatInit());
    const parsed = parseUsageV1Jsonl(readFileSync(join(dir, "usage-REQ-F2.jsonl"), "utf8"));
    expect(parsed.records[0]).toMatchObject({ actor: "standards", stage: "estimation", inputTokens: 70, outputTokens: 12 });
    expect(usageContextFromEnv({ RELEASEDESK_REQUEST_ID: "REQ-F3" })).toBeUndefined();
    expect(usageContextFromEnv({ RELEASEDESK_REQUEST_ID: "bad id", RELEASEDESK_USAGE_ACTOR: "lead" })).toBeUndefined();
  });

  it("chatBodyToResponsesBody handles json_object and multiple system messages", () => {
    const b = chatBodyToResponsesBody({ messages: [{ role: "system", content: "a" }, { role: "system", content: "b" }, { role: "user", content: "u" }], response_format: { type: "json_object" } }, "grok-4.6");
    expect(b).toMatchObject({ instructions: "a\n\nb", text: { format: { type: "json_object" } } });
  });
});
