import { describe, expect, it } from "vitest";
import type { UsageRecord } from "./delivery/usage.js";
import {
  GROK_PRICE_TABLE,
  GROK_PRICE_TABLE_CHECKED,
  GROK_PRICE_TABLE_SOURCE,
} from "./grok-telemetry.js";
import {
  buildQuoteGrokCost,
  buildTwoPartQuote,
  formatTwoPartQuote,
  sanitizeQuoteGrokCost,
} from "./quote-cost.js";

const REQ = "REQ-2026-0006";

function rec(over: Partial<UsageRecord>): UsageRecord {
  return {
    schema: "delivery-usage.v1",
    requestId: REQ,
    source: "release-intelligence",
    at: "2026-11-30T12:00:00+05:30",
    measurement: "measured",
    inputTokens: 1000,
    outputTokens: 200,
    cachedTokens: null,
    reasoningTokens: null,
    totalTokens: 1200,
    apiCalls: 1,
    billedUsd: null,
    estUsd: null,
    ...over,
  };
}

describe("buildQuoteGrokCost", () => {
  it("marks every named step not-run when nothing was recorded", () => {
    const cost = buildQuoteGrokCost({});
    expect(cost.currency).toBe("USD");
    expect(cost.priceTableSource).toBe(GROK_PRICE_TABLE_SOURCE);
    expect(cost.priceTableChecked).toBe(GROK_PRICE_TABLE_CHECKED);
    expect(cost.steps.map((s) => s.id)).toEqual([
      "fde-baseline",
      "finance-estimate-mapping",
      "release-intelligence",
      "owasp-review",
      "builder-cloud-agent",
    ]);
    for (const s of cost.steps) {
      expect(s).toMatchObject({ status: "not-run", tokens: 0, billedUsd: null, estUsd: null, note: "not run" });
    }
    expect(cost.totalUsd).toBeNull();
    expect(cost.totalKind).toBe("none");
    expect(cost.steps.some((s) => s.id === "other-recorded")).toBe(false);
  });

  it("uses billed cost when reported and does not invent a price for an unknown model", () => {
    const cost = buildQuoteGrokCost({
      usage: [
        rec({
          source: "fde",
          model: "grok-4.3",
          inputTokens: 199,
          outputTokens: 1,
          totalTokens: 200,
          billedUsd: 0.0037756,
        }),
        rec({
          source: "owasp-review",
          model: "grok-mystery",
          inputTokens: 500,
          outputTokens: 50,
          totalTokens: 550,
        }),
      ],
    });
    const fde = cost.steps.find((s) => s.id === "fde-baseline")!;
    expect(fde.status).toBe("billed");
    expect(fde.billedUsd).toBeCloseTo(0.0037756, 6);
    expect(fde.tokens).toBe(200);
    const owasp = cost.steps.find((s) => s.id === "owasp-review")!;
    expect(owasp.status).toBe("price-unknown");
    expect(owasp.estUsd).toBeNull();
    expect(owasp.billedUsd).toBeNull();
    expect(owasp.tokens).toBe(550);
    expect(owasp.note).toMatch(/no price listed|price unknown/i);
    expect(cost.steps.find((s) => s.id === "finance-estimate-mapping")!.status).toBe("not-run");
    expect(cost.totalKind).toBe("price-unknown");
    expect(cost.totalUsd).toBeCloseTo(0.0037756, 6);
  });

  it("estimates from recorded tokens and the public price table when there is no billed figure", () => {
    const price = GROK_PRICE_TABLE["grok-4.3"]!;
    const expected = (10_000 * price.inputPerMTok + 2_000 * price.outputPerMTok) / 1_000_000;
    const cost = buildQuoteGrokCost({
      usage: [
        rec({
          source: "release-intelligence",
          model: "grok-4.3",
          inputTokens: 10_000,
          outputTokens: 2_000,
          totalTokens: 12_000,
        }),
      ],
    });
    const intel = cost.steps.find((s) => s.id === "release-intelligence")!;
    expect(intel.status).toBe("estimated");
    expect(intel.estUsd).toBeCloseTo(expected, 6);
    expect(intel.billedUsd).toBeNull();
    expect(intel.note).toMatch(/not a bill/);
    expect(intel.note).toContain(GROK_PRICE_TABLE_CHECKED);
    expect(cost.totalKind).toBe("estimated");
    expect(cost.totalUsd).toBeCloseTo(expected, 6);
  });

  it("does not price Cursor cloud-agent tokens from the Grok table unless billed USD was reported", () => {
    const unknown = buildQuoteGrokCost({
      builderTokens: [{ tokensUsed: 12_000 }],
    });
    const step = unknown.steps.find((s) => s.id === "builder-cloud-agent")!;
    expect(step.status).toBe("price-unknown");
    expect(step.tokens).toBe(12_000);
    expect(step.estUsd).toBeNull();
    expect(step.note).toMatch(/not priced from the Grok/i);

    const billed = buildQuoteGrokCost({
      builderTokens: [{ tokensUsed: 12_000, billedUsd: 0.42, model: "cursor-cloud-agent" }],
    });
    const billedStep = billed.steps.find((s) => s.id === "builder-cloud-agent")!;
    expect(billedStep.status).toBe("billed");
    expect(billedStep.billedUsd).toBeCloseTo(0.42, 6);
    expect(billedStep.estUsd).toBeNull();
  });

  it("counts finance-estimate intake usage and drops duplicate response ids", () => {
    const cost = buildQuoteGrokCost({
      usage: [
        rec({
          source: "intake",
          role: "finance-estimate",
          responseId: "resp-1",
          model: "grok-4.3",
          billedUsd: 0.01,
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
        }),
        rec({
          source: "intake",
          role: "finance-estimate",
          responseId: "resp-1",
          model: "grok-4.3",
          billedUsd: 0.01,
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
        }),
      ],
    });
    const mapping = cost.steps.find((s) => s.id === "finance-estimate-mapping")!;
    expect(mapping.status).toBe("billed");
    expect(mapping.tokens).toBe(120);
    expect(mapping.billedUsd).toBeCloseTo(0.01, 6);
  });

  it("puts leftover recorded usage on an other-recorded step and leaves named steps intact", () => {
    const cost = buildQuoteGrokCost({
      usage: [
        rec({
          source: "lead",
          model: "grok-4.3",
          inputTokens: 100,
          outputTokens: 10,
          totalTokens: 110,
        }),
      ],
    });
    expect(cost.steps.find((s) => s.id === "fde-baseline")!.status).toBe("not-run");
    const other = cost.steps.find((s) => s.id === "other-recorded")!;
    expect(other.status).toBe("estimated");
    expect(other.tokens).toBe(110);
  });
});

describe("buildTwoPartQuote and formatTwoPartQuote", () => {
  it("copies human-effort figures unchanged and formats a synthetic two-part quote", () => {
    const estimate = {
      totalInr: 187000,
      budgetBandsInr: { low: 159000, expected: 187000, high: 234000 },
      lines: [
        { serviceId: "SVC-UI-S", name: "UI screens", qty: 2, lineTotalInr: 90000 },
        { serviceId: "SVC-API-S", name: "API work", qty: 1, lineTotalInr: 80000 },
      ],
    };
    const quote = buildTwoPartQuote({
      estimate,
      usage: [
        rec({
          source: "fde",
          model: "grok-4.3",
          inputTokens: 199,
          outputTokens: 1,
          totalTokens: 200,
          billedUsd: 0.0037756,
        }),
        rec({
          source: "release-intelligence",
          model: "grok-4.3",
          inputTokens: 10_000,
          outputTokens: 2_000,
          totalTokens: 12_000,
        }),
      ],
      builderTokens: [{ tokensUsed: 12_000 }],
    });
    expect(quote.totalInr).toBe(187000);
    expect(quote.budgetBandsInr).toEqual(estimate.budgetBandsInr);
    expect(quote.lines).toEqual(estimate.lines);
    expect(quote.grokCost.steps.find((s) => s.id === "finance-estimate-mapping")!.status).toBe("not-run");
    expect(quote.grokCost.steps.find((s) => s.id === "owasp-review")!.status).toBe("not-run");

    const text = formatTwoPartQuote(quote);
    expect(text).toContain("Human effort");
    expect(text).toContain("UI screens × 2  ₹90,000");
    expect(text).toContain("Total (expected)  ₹1,87,000");
    expect(text).toContain("Grok API token usage (USD)");
    expect(text).toContain("FDE baseline");
    expect(text).toContain("billed");
    expect(text).toContain("Release intelligence");
    expect(text).toContain("not a bill");
    expect(text).toContain("OWASP review  not run");
    expect(text).toContain("Finance-estimate Grok mapping  not run");
    expect(text).toContain("price unknown");
    expect(text).toContain(GROK_PRICE_TABLE_SOURCE);
    expect(text).toContain(GROK_PRICE_TABLE_CHECKED);
  });
});

describe("sanitizeQuoteGrokCost", () => {
  it("accepts a generated cost and rejects an invalid one", () => {
    const cost = buildQuoteGrokCost({
      usage: [rec({ source: "fde", model: "grok-4.3", billedUsd: 0.01, inputTokens: 10, outputTokens: 1, totalTokens: 11 })],
    });
    expect(sanitizeQuoteGrokCost(cost)).toMatchObject({ currency: "USD", totalKind: "billed" });
    expect(sanitizeQuoteGrokCost(null)).toBeNull();
    expect(sanitizeQuoteGrokCost({ currency: "INR", steps: [], totalKind: "none" })).toBeNull();
    expect(sanitizeQuoteGrokCost({ currency: "USD", steps: [{ id: "x", label: "X", status: "guessed", tokens: 1 }], totalKind: "none" })).toBeNull();
    expect(sanitizeQuoteGrokCost({ currency: "USD", steps: [], totalKind: "none", totalUsd: -1 })).toBeNull();
  });
});
