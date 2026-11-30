/**
 * Two-part quote helper: human effort (existing finance-estimate INR lines, unchanged)
 * plus Grok API token cost for the request.
 *
 * Billed USD is used only when a record already has billedUsd (from usage.cost_in_usd_ticks).
 * Otherwise an estimate is computed from recorded token counts and GROK_PRICE_TABLE.
 * A model with no verified price is "price-unknown" (never invented). A step with no
 * recorded tokens is "not-run", not a guess. Cursor cloud-agent tokens are not priced
 * from the Grok table unless a billed USD figure was reported.
 */
import {
  GROK_PRICE_TABLE_CHECKED,
  GROK_PRICE_TABLE_SOURCE,
  estimateGrokCostUsd,
  type GrokUsage,
} from "./grok-telemetry.js";
import {
  type ConsumptionSource,
  type UsageRecord,
} from "./delivery/usage.js";

export const QUOTE_GROK_STEP_STATUSES = [
  "not-run",
  "zero",
  "billed",
  "estimated",
  "mixed",
  "price-unknown",
] as const;
export type QuoteGrokStepStatus = (typeof QUOTE_GROK_STEP_STATUSES)[number];

export const QUOTE_GROK_TOTAL_KINDS = ["none", "billed", "estimated", "mixed", "price-unknown"] as const;
export type QuoteGrokTotalKind = (typeof QUOTE_GROK_TOTAL_KINDS)[number];

export type QuoteGrokStepId =
  | "fde-baseline"
  | "finance-estimate-mapping"
  | "release-intelligence"
  | "owasp-review"
  | "builder-cloud-agent"
  | "other-recorded";

export type QuoteGrokStepDef = {
  id: QuoteGrokStepId;
  label: string;
  sources: ConsumptionSource[];
  /** Cursor / Builder-reported tokens are not priced from the Grok table. */
  cursorPriced?: boolean;
};

/** Named quote steps, in display order. "other-recorded" is appended only when leftover usage exists. */
export const QUOTE_GROK_STEPS: readonly QuoteGrokStepDef[] = [
  { id: "fde-baseline", label: "FDE baseline", sources: ["fde"] },
  { id: "finance-estimate-mapping", label: "Finance-estimate Grok mapping", sources: ["change-analyst"] },
  { id: "release-intelligence", label: "Release intelligence", sources: ["release-intelligence"] },
  { id: "owasp-review", label: "OWASP review", sources: ["owasp-review"] },
  { id: "builder-cloud-agent", label: "Builder cloud-agent", sources: ["cursor-cloud-agent"], cursorPriced: true },
];

export type QuoteGrokStep = {
  id: QuoteGrokStepId | string;
  label: string;
  status: QuoteGrokStepStatus;
  tokens: number;
  billedUsd: number | null;
  estUsd: number | null;
  model: string | null;
  note: string;
};

export type QuoteGrokCost = {
  currency: "USD";
  steps: QuoteGrokStep[];
  billedTotalUsd: number | null;
  estTotalUsd: number | null;
  /** Billed amounts plus estimates for steps with no billed figure. Null when nothing is priced. */
  totalUsd: number | null;
  totalKind: QuoteGrokTotalKind;
  priceTableSource: string;
  priceTableChecked: string;
  note: string;
};

export type HumanEffortQuote = {
  totalInr: number;
  budgetBandsInr: { low: number; expected: number; high: number };
  lines: Array<{ serviceId: string; name?: string; qty: number; lineTotalInr: number }>;
  note?: string;
};

export type TwoPartQuote = HumanEffortQuote & {
  grokCost: QuoteGrokCost;
};

export type BuilderTokenReport = {
  tokensUsed: number;
  billedUsd?: number | null;
  model?: string | null;
};

const GROK_COST_NOTE =
  `Grok API token cost in USD. Billed amounts come from the API (usage.cost_in_usd_ticks). ` +
  `Estimates use the public price table of ${GROK_PRICE_TABLE_CHECKED} at ${GROK_PRICE_TABLE_SOURCE} and are not a bill. ` +
  `A step with no recorded tokens is not run, not a guess. ` +
  `Cursor cloud-agent tokens use billed cost when reported; otherwise the price is unknown (not taken from the Grok table).`;

function isStepStatus(v: string): v is QuoteGrokStepStatus {
  return (QUOTE_GROK_STEP_STATUSES as readonly string[]).includes(v);
}

function isTotalKind(v: string): v is QuoteGrokTotalKind {
  return (QUOTE_GROK_TOTAL_KINDS as readonly string[]).includes(v);
}

function recordTotal(r: UsageRecord): number | null {
  if (r.totalTokens !== null) return r.totalTokens;
  if (r.inputTokens !== null && r.outputTokens !== null) return r.inputTokens + r.outputTokens;
  return null;
}

function addNullable(a: number | null, b: number | null): number | null {
  if (b === null) return a;
  return (a ?? 0) + b;
}

function roundUsd(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function formatUsd(value: number): string {
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/** Drop repeated lines for one response id (the same response logged twice is one call). */
function dedupe(records: readonly UsageRecord[]): UsageRecord[] {
  const seen = new Set<string>();
  const kept: UsageRecord[] = [];
  for (const r of records) {
    if (r.responseId) {
      const key = `${r.source}:${r.responseId}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    kept.push(r);
  }
  return kept;
}

function isFinanceIntake(r: UsageRecord): boolean {
  return r.source === "intake" && (r.role === "finance-estimate" || r.role === "change-analyst");
}

function recordsForStep(kept: readonly UsageRecord[], def: QuoteGrokStepDef): UsageRecord[] {
  if (def.id === "finance-estimate-mapping") {
    return kept.filter((r) => def.sources.includes(r.source) || isFinanceIntake(r));
  }
  return kept.filter((r) => def.sources.includes(r.source));
}

function assignedSources(kept: readonly UsageRecord[]): Set<UsageRecord> {
  const used = new Set<UsageRecord>();
  for (const def of QUOTE_GROK_STEPS) {
    for (const r of recordsForStep(kept, def)) used.add(r);
  }
  return used;
}

function usageFromRecord(r: UsageRecord): GrokUsage {
  return {
    promptTokens: r.inputTokens,
    completionTokens: r.outputTokens,
    reasoningTokens: r.reasoningTokens,
    totalTokens: r.totalTokens,
    cachedPromptTokens: r.cachedTokens,
    costInUsdTicks: null,
  };
}

function aggregateStep(
  def: { id: string; label: string; cursorPriced?: boolean },
  recs: readonly UsageRecord[],
  builderFallback?: BuilderTokenReport[] | null,
): QuoteGrokStep {
  const fallback =
    def.cursorPriced && recs.length === 0 && builderFallback?.length
      ? builderFallback.filter((b) => Number.isFinite(b.tokensUsed) && b.tokensUsed >= 0)
      : [];

  if (recs.length === 0 && fallback.length === 0) {
    return {
      id: def.id,
      label: def.label,
      status: "not-run",
      tokens: 0,
      billedUsd: null,
      estUsd: null,
      model: null,
      note: "not run",
    };
  }

  let tokens: number | null = null;
  let billedUsd: number | null = null;
  let estUsd: number | null = null;
  let billedCount = 0;
  let estCount = 0;
  let unknownCount = 0;
  const models: string[] = [];
  const notes: string[] = [];

  const addModel = (model: string | null | undefined) => {
    const m = model?.trim();
    if (m && !models.includes(m)) models.push(m);
  };

  for (const r of recs) {
    tokens = addNullable(tokens, recordTotal(r));
    addModel(r.model ?? null);
    if (r.billedUsd !== null) {
      billedUsd = addNullable(billedUsd, r.billedUsd);
      billedCount += 1;
      continue;
    }
    if (def.cursorPriced) {
      unknownCount += 1;
      continue;
    }
    if (!r.model) {
      unknownCount += 1;
      notes.push("model not recorded; price unknown");
      continue;
    }
    const cost = estimateGrokCostUsd(r.model, usageFromRecord(r));
    if (cost.estUsd === null) {
      unknownCount += 1;
      notes.push(cost.note);
    } else {
      estUsd = addNullable(estUsd, cost.estUsd);
      estCount += 1;
    }
  }

  for (const b of fallback) {
    tokens = addNullable(tokens, b.tokensUsed);
    addModel(b.model ?? null);
    if (b.billedUsd !== null && b.billedUsd !== undefined) {
      billedUsd = addNullable(billedUsd, b.billedUsd);
      billedCount += 1;
    } else {
      unknownCount += 1;
      notes.push("Cursor cloud-agent tokens are not priced from the Grok API table");
    }
  }

  const tokenCount = tokens ?? 0;
  if (tokenCount === 0 && billedUsd === null && estUsd === null && unknownCount === 0) {
    return {
      id: def.id,
      label: def.label,
      status: "zero",
      tokens: 0,
      billedUsd: 0,
      estUsd: null,
      model: models[0] ?? null,
      note: "recorded, 0 tokens",
    };
  }

  let status: QuoteGrokStepStatus;
  let note: string;
  if (unknownCount && !billedCount && !estCount) {
    status = "price-unknown";
    note = notes[0] ?? "price unknown";
  } else if (billedCount && !estCount && !unknownCount) {
    status = "billed";
    note = "billed cost from usage.cost_in_usd_ticks";
  } else if (estCount && !billedCount && !unknownCount) {
    status = "estimated";
    note = `estimate from the public price table of ${GROK_PRICE_TABLE_CHECKED}, not a bill`;
  } else if (unknownCount) {
    status = "price-unknown";
    note = [
      billedCount ? `billed ${formatUsd(billedUsd ?? 0)}` : "",
      estCount ? `estimate ${formatUsd(estUsd ?? 0)} (not a bill)` : "",
      "some recorded tokens have no verified price",
    ]
      .filter(Boolean)
      .join("; ");
  } else {
    status = "mixed";
    note = `billed ${formatUsd(billedUsd ?? 0)} plus estimate ${formatUsd(estUsd ?? 0)} (not a bill)`;
  }

  return {
    id: def.id,
    label: def.label,
    status,
    tokens: tokenCount,
    billedUsd: billedUsd === null ? null : roundUsd(billedUsd),
    estUsd: estUsd === null ? null : roundUsd(estUsd),
    model: models.length === 1 ? models[0]! : models.length ? models.join(", ") : null,
    note,
  };
}

function totalsFromSteps(steps: QuoteGrokStep[]): Pick<
  QuoteGrokCost,
  "billedTotalUsd" | "estTotalUsd" | "totalUsd" | "totalKind"
> {
  let billedTotalUsd: number | null = null;
  let estTotalUsd: number | null = null;
  let sawUnknown = false;
  for (const s of steps) {
    if (s.status === "not-run" || s.status === "zero") continue;
    // billedUsd and estUsd on a step come from different records (billed wins per record).
    if (s.billedUsd !== null) billedTotalUsd = addNullable(billedTotalUsd, s.billedUsd);
    if (s.estUsd !== null) estTotalUsd = addNullable(estTotalUsd, s.estUsd);
    if (s.status === "price-unknown") sawUnknown = true;
  }
  const totalUsd =
    billedTotalUsd === null && estTotalUsd === null ? null : roundUsd((billedTotalUsd ?? 0) + (estTotalUsd ?? 0));
  const sawPriced = billedTotalUsd !== null || estTotalUsd !== null;
  let totalKind: QuoteGrokTotalKind = "none";
  if (sawUnknown) totalKind = "price-unknown";
  else if (billedTotalUsd !== null && estTotalUsd !== null) totalKind = "mixed";
  else if (billedTotalUsd !== null) totalKind = "billed";
  else if (estTotalUsd !== null) totalKind = "estimated";
  if (!sawPriced && !sawUnknown) totalKind = "none";
  return {
    billedTotalUsd: billedTotalUsd === null ? null : roundUsd(billedTotalUsd),
    estTotalUsd: estTotalUsd === null ? null : roundUsd(estTotalUsd),
    totalUsd,
    totalKind,
  };
}

/**
 * Build the Grok / token-cost half of a quote from recorded usage only.
 * Missing steps are "not run". Existing human-effort figures are not modified.
 */
export function buildQuoteGrokCost(input: {
  usage?: readonly UsageRecord[] | null;
  builderTokens?: readonly BuilderTokenReport[] | null;
}): QuoteGrokCost {
  const kept = dedupe(input.usage ?? []);
  const steps: QuoteGrokStep[] = QUOTE_GROK_STEPS.map((def) =>
    aggregateStep(def, recordsForStep(kept, def), def.cursorPriced ? (input.builderTokens as BuilderTokenReport[] | null) : null),
  );
  const used = assignedSources(kept);
  const leftover = kept.filter((r) => !used.has(r));
  if (leftover.length) {
    steps.push(
      aggregateStep({ id: "other-recorded", label: "Other recorded Grok usage" }, leftover, null),
    );
  }
  const totals = totalsFromSteps(steps);
  return {
    currency: "USD",
    steps,
    ...totals,
    priceTableSource: GROK_PRICE_TABLE_SOURCE,
    priceTableChecked: GROK_PRICE_TABLE_CHECKED,
    note: GROK_COST_NOTE,
  };
}

const HUMAN_NOTE =
  "Indicative, EXAMPLE catalogue prices, excl. GST. Not an offer until finance approval by a person.";

/** Attach the Grok cost half to an existing finance-estimate quote. Human-effort fields are copied unchanged. */
export function buildTwoPartQuote(input: {
  estimate: HumanEffortQuote;
  usage?: readonly UsageRecord[] | null;
  builderTokens?: readonly BuilderTokenReport[] | null;
}): TwoPartQuote {
  return {
    totalInr: input.estimate.totalInr,
    budgetBandsInr: input.estimate.budgetBandsInr,
    lines: input.estimate.lines,
    note: input.estimate.note ?? HUMAN_NOTE,
    grokCost: buildQuoteGrokCost({ usage: input.usage, builderTokens: input.builderTokens }),
  };
}

export function formatUsdAmount(value: number | null, fallback = "n/a"): string {
  return value === null ? fallback : formatUsd(value);
}

/** Plain-text two-part quote for Lead's chat or a status message. */
export function formatTwoPartQuote(quote: {
  totalInr: number;
  budgetBandsInr: { low: number; expected: number; high: number };
  lines: Array<{ serviceId: string; name?: string; qty: number; lineTotalInr: number }>;
  note?: string;
  grokCost?: QuoteGrokCost | null;
}): string {
  const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
  const out: string[] = ["Human effort (INR, EXAMPLE catalogue, excl. GST):"];
  for (const l of quote.lines) {
    out.push(`  ${l.name || l.serviceId} × ${l.qty}  ${inr(l.lineTotalInr)}`);
  }
  out.push(`  Total (expected)  ${inr(quote.totalInr)}`);
  out.push(`  Range ${inr(quote.budgetBandsInr.low)} – ${inr(quote.budgetBandsInr.high)}.`);
  if (quote.note) out.push(`  ${quote.note}`);
  const g = quote.grokCost;
  if (!g) {
    out.push("", "Grok API token usage: not attached to this quote.");
    return out.join("\n");
  }
  out.push("", "Grok API token usage (USD):");
  for (const s of g.steps) {
    if (s.status === "not-run") {
      out.push(`  ${s.label}  not run`);
      continue;
    }
    const model = s.model ? `, ${s.model}` : "";
    const tokenBit = `${s.tokens.toLocaleString("en-IN")} tokens${model}`;
    let amount: string;
    if (s.status === "price-unknown" && s.billedUsd === null && s.estUsd === null) {
      amount = `${tokenBit}, price unknown`;
    } else {
      const parts = [
        s.billedUsd !== null ? `billed ${formatUsd(s.billedUsd)}` : "",
        s.estUsd !== null && s.status !== "billed" ? `estimate ${formatUsd(s.estUsd)} (not a bill)` : "",
        s.status === "price-unknown" ? "price unknown for some tokens" : "",
      ].filter(Boolean);
      amount = `${parts.join(", ") || "recorded"} (${tokenBit})`;
    }
    out.push(`  ${s.label}  ${amount}`);
  }
  const total =
    g.totalKind === "none"
      ? "none (no priced steps)"
      : [
          g.totalUsd !== null ? formatUsd(g.totalUsd) : "n/a",
          `(${g.totalKind}` +
            (g.billedTotalUsd !== null ? `; billed ${formatUsd(g.billedTotalUsd)}` : "") +
            (g.estTotalUsd !== null ? `; estimate ${formatUsd(g.estTotalUsd)}` : "") +
            ")",
        ].join(" ");
  out.push(`  Total  ${total}`);
  out.push(`  Prices: ${g.priceTableSource} (checked ${g.priceTableChecked}).`);
  return out.join("\n");
}

function isNonNegativeNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isNonNegativeInt(v: unknown): v is number {
  return isNonNegativeNumber(v) && Number.isInteger(v);
}

/**
 * Sanitize a posted grokCost object. Returns null when the shape is invalid.
 * Unknown extra keys are dropped. This never invents amounts.
 */
export function sanitizeQuoteGrokCost(raw: unknown): QuoteGrokCost | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.currency !== undefined && o.currency !== "USD") return null;
  if (!Array.isArray(o.steps) || o.steps.length > 16) return null;
  const steps: QuoteGrokStep[] = [];
  for (const item of o.steps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const s = item as Record<string, unknown>;
    const id = typeof s.id === "string" && s.id.trim() && s.id.length <= 64 ? s.id.trim() : "";
    const label = typeof s.label === "string" && s.label.trim() && s.label.length <= 120 ? s.label.trim() : "";
    const status = typeof s.status === "string" ? s.status : "";
    if (!id || !label || !isStepStatus(status)) return null;
    if (s.tokens !== undefined && s.tokens !== null && !isNonNegativeInt(s.tokens)) return null;
    if (s.billedUsd !== undefined && s.billedUsd !== null && !isNonNegativeNumber(s.billedUsd)) return null;
    if (s.estUsd !== undefined && s.estUsd !== null && !isNonNegativeNumber(s.estUsd)) return null;
    let model: string | null = null;
    if (s.model !== undefined && s.model !== null) {
      if (typeof s.model !== "string" || !s.model.trim() || s.model.length > 120) return null;
      model = s.model.trim();
    }
    const note = typeof s.note === "string" ? s.note.slice(0, 500) : "";
    steps.push({
      id,
      label,
      status,
      tokens: s.tokens === undefined || s.tokens === null ? 0 : s.tokens,
      billedUsd: s.billedUsd === undefined ? null : (s.billedUsd as number | null),
      estUsd: s.estUsd === undefined ? null : (s.estUsd as number | null),
      model,
      note,
    });
  }
  if (typeof o.totalKind !== "string" || !isTotalKind(o.totalKind)) return null;
  if (o.totalUsd !== undefined && o.totalUsd !== null && !isNonNegativeNumber(o.totalUsd)) return null;
  if (o.billedTotalUsd !== undefined && o.billedTotalUsd !== null && !isNonNegativeNumber(o.billedTotalUsd)) return null;
  if (o.estTotalUsd !== undefined && o.estTotalUsd !== null && !isNonNegativeNumber(o.estTotalUsd)) return null;
  const source =
    typeof o.priceTableSource === "string" && o.priceTableSource.trim()
      ? o.priceTableSource.trim().slice(0, 200)
      : GROK_PRICE_TABLE_SOURCE;
  const checked =
    typeof o.priceTableChecked === "string" && o.priceTableChecked.trim()
      ? o.priceTableChecked.trim().slice(0, 16)
      : "";
  const note = typeof o.note === "string" ? o.note.slice(0, 800) : "";
  return {
    currency: "USD",
    steps,
    billedTotalUsd: o.billedTotalUsd === undefined ? null : (o.billedTotalUsd as number | null),
    estTotalUsd: o.estTotalUsd === undefined ? null : (o.estTotalUsd as number | null),
    totalUsd: o.totalUsd === undefined ? null : (o.totalUsd as number | null),
    totalKind: o.totalKind,
    priceTableSource: source,
    priceTableChecked: checked,
    note,
  };
}
