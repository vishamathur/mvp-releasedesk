import { describe, expect, it, vi } from "vitest";
import { MissingCredentialError } from "@releasedesk/core";
import {
  classifyReleaseFindings,
  extractReleaseActions,
  scoreReleaseRisk,
  summarizeReleaseFindings,
} from "./grok-api-intel.js";

const sample = [
  {
    id: "f1",
    sourceAgent: "security",
    summary: "CVE-2024-0001 affects lodash in workspace",
    severity: "high",
  },
  {
    id: "f2",
    sourceAgent: "standards",
    summary: "Retention label missing on KYC export path",
    severity: "medium",
  },
];

describe("grok-api-intel (Builder exclusive key)", () => {
  it("uses RELEASEDESK_GROK_API_KEY_BUILDER and ignores shared XAI_API_KEY", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("should not call Grok without builder key");
    });

    await expect(
      classifyReleaseFindings(sample, {
        env: {
          XAI_API_KEY: "shared-must-not-be-used",
          GROK_API_KEY: "also-shared",
        },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(MissingCredentialError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("calls Grok through Responses first with the Builder key, and falls back to chat-completions once on error", async () => {
    const urls: string[] = [];
    const chat = { choices: [{ message: { content: "Themes: security, standards" } }] };
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer builder-exclusive-key");
      urls.push(String(url));
      if (String(url).endsWith("/responses")) {
        return Response.json({ id: "r", model: "grok-4.6", usage: { input_tokens: 9, output_tokens: 3 }, output: [{ type: "message", content: [{ type: "output_text", text: "Themes: security, standards" }] }] });
      }
      return Response.json(chat);
    });
    const ok = await classifyReleaseFindings(sample, { env: { RELEASEDESK_GROK_API_KEY_BUILDER: "builder-exclusive-key" }, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(ok.text).toContain("security");
    expect(urls).toEqual(["https://api.x.ai/v1/responses"]);
    urls.length = 0;
    const failing = vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return String(url).endsWith("/responses") ? new Response("x", { status: 503 }) : Response.json(chat);
    });
    const fb = await classifyReleaseFindings(sample, { env: { RELEASEDESK_GROK_API_KEY_BUILDER: "builder-exclusive-key" }, fetchImpl: failing as unknown as typeof fetch });
    expect(fb.text).toContain("security");
    expect(urls).toEqual(["https://api.x.ai/v1/responses", "https://api.x.ai/v1/chat/completions"]);
  });

  it("calls Grok with Builder key via explicit resolve path", async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer builder-exclusive-key");
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Themes: security, standards" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await classifyReleaseFindings(sample, {
      env: {
        RELEASEDESK_GROK_API_KEY_BUILDER: "builder-exclusive-key",
        XAI_API_KEY: "shared-ignored",
        RELEASEDESK_RESPONSES_API: "0",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.mocked).toBe(false);
    expect(result.keyRole).toBe("builder");
    expect(result.text).toContain("security");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("extract / score / summarize throw without the Builder key", async () => {
    const env = { CURSOR_API_KEY: "irrelevant", XAI_API_KEY: "shared" };
    await expect(extractReleaseActions(sample, { env })).rejects.toBeInstanceOf(MissingCredentialError);
    await expect(scoreReleaseRisk(sample, { env })).rejects.toBeInstanceOf(MissingCredentialError);
    await expect(summarizeReleaseFindings(sample, { env })).rejects.toBeInstanceOf(
      MissingCredentialError,
    );
  });

  it("can opt into Security exclusive key for intel", async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer security-key");
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "high — advisory correlation" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await scoreReleaseRisk(sample, {
      role: "security",
      env: {
        RELEASEDESK_GROK_API_KEY_SECURITY: "security-key",
        RELEASEDESK_GROK_API_KEY_BUILDER: "builder-unused-here",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.mocked).toBe(false);
    expect(result.keyRole).toBe("security");
    expect(result.text).toMatch(/high/i);
  });
});
