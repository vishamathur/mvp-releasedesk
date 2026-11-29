import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readGrokUsage } from "../grok-telemetry.js";
import { resolveResponsesModel, responsesUsageLines, runFunctionCallingLoop, type FunctionTool } from "./index.js";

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
