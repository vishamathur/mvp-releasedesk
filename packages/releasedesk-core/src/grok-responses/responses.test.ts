import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readGrokUsage } from "../grok-telemetry.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageV1Jsonl } from "../usage/index.js";
import { GROK_CHAT_COMPLETIONS_URL } from "../grok-guardrails.js";
import {
  resolveResponsesModel,
  responsesEnabled,
  responsesUsageLines,
  runFunctionCallingLoop,
  runFunctionCallingLoopWithFallback,
  type FunctionTool,
} from "./index.js";

const usage = { input_tokens: 32, input_tokens_details: { cached_tokens: 8 }, output_tokens: 9, output_tokens_details: { reasoning_tokens: 110 }, total_tokens: 151 };

function recorded(bodies: unknown[]) {
  const sent: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(bodies.shift()));
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

const echo: FunctionTool<{ x: number }> = {
  name: "echo",
  description: "echo",
  parameters: { type: "object", properties: { x: { type: "integer" } }, required: ["x"] },
  args: z.object({ x: z.number().int() }).strict(),
  handler: (a) => ({ x: a.x }),
};

describe("Responses API function calling loop", () => {
  it("reads Responses usage fields", () => {
    expect(readGrokUsage({ usage })).toMatchObject({ promptTokens: 32, completionTokens: 9, reasoningTokens: 110, totalTokens: 151, cachedPromptTokens: 8 });
  });

  it("requires grok-4.6 or later and keeps the default at grok-4.6", () => {
    expect(resolveResponsesModel({})).toBe("grok-4.6");
    expect(resolveResponsesModel({ RELEASEDESK_RESPONSES_MODEL: "grok-4.7" })).toBe("grok-4.7");
    expect(() => resolveResponsesModel({ RELEASEDESK_RESPONSES_MODEL: "grok-4.3" })).toThrow(/4\.6/);
    expect(() => resolveResponsesModel({ RELEASEDESK_RESPONSES_MODEL: "grok-4.20-multi-agent" })).toThrow();
  });

  it("runs allowlisted tools, rejects unknown tools and bad args, and continues with previous_response_id", async () => {
    const { sent, fetchImpl } = recorded([
      {
        id: "resp_1",
        model: "grok-4.6",
        usage,
        output: [
          { type: "function_call", call_id: "c1", name: "echo", arguments: '{"x":2}' },
          { type: "function_call", call_id: "c2", name: "run_shell", arguments: '{"cmd":"rm -rf /"}' },
          { type: "function_call", call_id: "c3", name: "echo", arguments: '{"x":"no"}' },
        ],
      },
      { id: "resp_2", model: "grok-4.6", usage, output: [{ type: "message", content: [{ type: "output_text", text: "done" }] }] },
    ]);
    const r = await runFunctionCallingLoop({ apiKey: "k", model: "grok-4.6", instructions: "i", input: "u", tools: [echo], safetySource: "t", fetchImpl });
    expect(r.status).toBe("ok");
    expect(r.text).toBe("done");
    expect(r.toolCalls.map((t) => [t.name, t.ok])).toEqual([["echo", true], ["run_shell", false], ["echo", false]]);
    expect(sent[0]).toMatchObject({ model: "grok-4.6", instructions: "i", tool_choice: "auto", max_output_tokens: 1500 });
    expect(sent[0]!.guidelines).toBeTruthy();
    expect(typeof sent[0]!.safety_identifier).toBe("string");
    expect(sent[1]).toMatchObject({ previous_response_id: "resp_1" });
    expect(sent[1]!.instructions).toBeUndefined();
    expect((sent[1]!.input as Array<{ output: string }>)[1]!.output).toContain("not available");
    const lines = responsesUsageLines({ requestId: "REQ-1", role: "lead", result: r });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ source: "responses-api", responseId: "resp_1", measurement: "measured", totalTokens: 151, billedUsd: null });
  });

  it("stops at the tool-call cap and on HTTP errors without inventing an answer", async () => {
    const many = { id: "r", usage, output: Array.from({ length: 7 }, (_, i) => ({ type: "function_call", call_id: `c${i}`, name: "echo", arguments: '{"x":1}' })) };
    const capped = await runFunctionCallingLoop({ apiKey: "k", model: "grok-4.6", instructions: "i", input: "u", tools: [echo], safetySource: "t", fetchImpl: recorded([many]).fetchImpl });
    expect(capped).toMatchObject({ status: "tool-limit", text: "" });
    const err = await runFunctionCallingLoop({ apiKey: "k", model: "grok-4.6", instructions: "i", input: "u", tools: [echo], safetySource: "t", fetchImpl: (async () => new Response("x", { status: 400 })) as unknown as typeof fetch });
    expect(err).toMatchObject({ status: "error", text: "" });
  });
});


describe("responsesEnabled", () => {
  it("is on by default and only RELEASEDESK_RESPONSES_API=0 opts out", () => {
    expect(responsesEnabled({})).toBe(true);
    expect(responsesEnabled({ RELEASEDESK_RESPONSES_API: undefined })).toBe(true);
    expect(responsesEnabled({ RELEASEDESK_RESPONSES_API: "" })).toBe(true);
    expect(responsesEnabled({ RELEASEDESK_RESPONSES_API: "1" })).toBe(true);
    expect(responsesEnabled({ RELEASEDESK_RESPONSES_API: "0" })).toBe(false);
    expect(responsesEnabled({ RELEASEDESK_RESPONSES_API: " 0 " })).toBe(false);
  });
});

describe("usage.v1 from Responses and chat-completions fallback", () => {
  it("records usage.input_tokens / output_tokens on a Responses call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-usage-"));
    const { fetchImpl } = recorded([
      { id: "resp_u", model: "grok-4.6", usage, output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] },
    ]);
    const r = await runFunctionCallingLoop({
      apiKey: "k",
      model: "grok-4.6",
      instructions: "i",
      input: "u",
      tools: [echo],
      safetySource: "t",
      fetchImpl,
      usageContext: { requestId: "REQ-U1", actor: "change-analyst", stage: "estimation", env: { RELEASEDESK_LOG_DIR: dir } },
    });
    expect(r.status).toBe("ok");
    expect(r.api).toBe("responses");
    const lines = readFileSync(join(dir, "usage-REQ-U1.jsonl"), "utf8");
    const parsed = parseUsageV1Jsonl(lines);
    expect(parsed.malformed).toEqual([]);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toMatchObject({
      schema: "usage.v1",
      requestId: "REQ-U1",
      actor: "change-analyst",
      stage: "estimation",
      inputTokens: 32,
      outputTokens: 9,
      reasoningTokens: 110,
      measurement: "measured",
      source: "grok-api",
      responseId: "resp_u",
    });
  });

  it("falls back to chat-completions on a Responses error and records prompt_tokens / completion_tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-usage-"));
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const chatUsage = { prompt_tokens: 40, completion_tokens: 6, total_tokens: 46 };
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      if (String(url).includes("/responses")) return new Response("no", { status: 503 });
      return new Response(
        JSON.stringify({
          id: "chat_1",
          model: "grok-4.3",
          usage: chatUsage,
          choices: [{ message: { role: "assistant", content: "fallback ok" } }],
        }),
      );
    }) as unknown as typeof fetch;
    const r = await runFunctionCallingLoopWithFallback({
      apiKey: "k",
      model: "grok-4.6",
      fallbackModel: "grok-4.3",
      instructions: "i",
      input: "u",
      tools: [echo],
      safetySource: "t",
      fetchImpl,
      usageContext: { requestId: "REQ-U2", actor: "lead", stage: "release-gate", env: { RELEASEDESK_LOG_DIR: dir } },
    });
    expect(r.status).toBe("ok");
    expect(r.api).toBe("chat-completions");
    expect(r.text).toBe("fallback ok");
    expect(r.reason).toMatch(/fallback to chat-completions after Responses error/);
    expect(sent.map((s) => s.url)).toEqual(["https://api.x.ai/v1/responses", GROK_CHAT_COMPLETIONS_URL]);
    expect(sent[1]!.body).toMatchObject({ model: "grok-4.3", tool_choice: "auto" });
    expect(sent[1]!.body.guidelines).toBeTruthy();
    const lines = responsesUsageLines({ requestId: "REQ-U2", role: "lead", result: r });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ source: "chat-completions", responseId: "chat_1", totalTokens: 46, measurement: "measured" });
    const parsed = parseUsageV1Jsonl(readFileSync(join(dir, "usage-REQ-U2.jsonl"), "utf8"));
    expect(parsed.malformed).toEqual([]);
    expect(parsed.records[0]).toMatchObject({
      schema: "usage.v1",
      inputTokens: 40,
      outputTokens: 6,
      source: "grok-api",
      responseId: "chat_1",
    });
  });

  it("does not fall back when Responses succeeds", async () => {
    const sent: string[] = [];
    const fetchImpl = (async (url: string) => {
      sent.push(String(url));
      return new Response(JSON.stringify({ id: "resp_ok", model: "grok-4.6", usage, output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] }));
    }) as unknown as typeof fetch;
    const r = await runFunctionCallingLoopWithFallback({
      apiKey: "k",
      model: "grok-4.6",
      fallbackModel: "grok-4.3",
      instructions: "i",
      input: "u",
      tools: [echo],
      safetySource: "t",
      fetchImpl,
    });
    expect(r).toMatchObject({ status: "ok", api: "responses", text: "ok" });
    expect(sent).toEqual(["https://api.x.ai/v1/responses"]);
  });

  it("falls back through a chat tool call and then a final message", async () => {
    const bodies = [
      {
        id: "chat_t1",
        model: "grok-4.3",
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: '{"x":2}' } }],
            },
          },
        ],
      },
      {
        id: "chat_t2",
        model: "grok-4.3",
        usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        choices: [{ message: { role: "assistant", content: "echoed" } }],
      },
    ];
    const sent: string[] = [];
    const fetchImpl = (async (url: string) => {
      sent.push(String(url));
      if (String(url).includes("/responses")) return new Response("no", { status: 500 });
      return new Response(JSON.stringify(bodies.shift()));
    }) as unknown as typeof fetch;
    const r = await runFunctionCallingLoopWithFallback({
      apiKey: "k",
      model: "grok-4.6",
      fallbackModel: "grok-4.3",
      instructions: "i",
      input: "u",
      tools: [echo],
      safetySource: "t",
      fetchImpl,
    });
    expect(r.status).toBe("ok");
    expect(r.text).toBe("echoed");
    expect(r.toolCalls).toEqual([{ name: "echo", callId: "c1", ok: true, args: { x: 2 } }]);
    expect(sent).toEqual(["https://api.x.ai/v1/responses", GROK_CHAT_COMPLETIONS_URL, GROK_CHAT_COMPLETIONS_URL]);
  });
});
