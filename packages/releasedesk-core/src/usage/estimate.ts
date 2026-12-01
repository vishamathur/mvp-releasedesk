/**
 * Token and USD estimate for a customer request, attached at estimation time.
 *
 * Until closed-request rollups exist, this is "heuristic v0" — documented constants,
 * not measured history. History, when present, is preferred and blended while n < 3.
 * Unsized rollups (criteria, waves and files all 0) are ignored, and scaled
 * predictions more than 3× the median (or less than one third) are dropped so
 * one huge run cannot dominate. Scope is counts only (criteria, waves, files).
 * This module never reads requirements text (F1).
 */
import {
  GROK_PRICE_TABLE_CHECKED,
  GROK_PRICE_TABLE_SOURCE,
  estimateGrokCostUsd,
  type GrokUsage,
} from "../grok-telemetry.js";
import type { SavedRollup } from "./store.js";

export const USAGE_ESTIMATE_HEURISTIC = "heuristic v0" as const;
export const USAGE_ESTIMATE_MODEL = "grok-4.3";

/**
 * heuristic v0 constants. These are a starting point only: earlier Release Desk runs
 * did not record per-call tokens, so these numbers are not fitted to those runs.
 *
 * tokens = BASE + criteriaCount * PER_CRITERION + waves * PER_WAVE + files * PER_FILE
 * Mix: 70% input (20% of input cached), 30% output, 0 reasoning, priced as grok-4.3.
 */
export const HEURISTIC_V0 = {
  model: USAGE_ESTIMATE_MODEL,
  baseTokens: 40_000,
  perCriterion: 20_000,
  perWave: 60_000,
  perFile: 6_000,
  inputShare: 0.7,
  cachedShareOfInput: 0.2,
  outputShare: 0.3,
} as const;

export type ScopeSize = {
  criteriaCount: number;
  waves: number;
  files: number;
};

export type UsageCostEstimate = {
  estimatedTokens: number;
  estimatedCostUsd: number;
  basis: string;
  model: string;
  priceTableSource: string;
  priceTableChecked: string;
  scope: ScopeSize;
};

function nonnegInt(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function heuristicV0Tokens(scope: ScopeSize): number {
  return (
    HEURISTIC_V0.baseTokens +
    nonnegInt(scope.criteriaCount) * HEURISTIC_V0.perCriterion +
    nonnegInt(scope.waves) * HEURISTIC_V0.perWave +
    nonnegInt(scope.files) * HEURISTIC_V0.perFile
  );
}

export function sizeWeight(scope: ScopeSize): number {
  return heuristicV0Tokens(scope);
}

export function splitTokens(total: number): GrokUsage {
  const tokens = Math.max(0, Math.round(total));
  const promptTokens = Math.round(tokens * HEURISTIC_V0.inputShare);
  const completionTokens = tokens - promptTokens;
  const cachedPromptTokens = Math.round(promptTokens * HEURISTIC_V0.cachedShareOfInput);
  return {
    promptTokens,
    cachedPromptTokens,
    completionTokens,
    reasoningTokens: 0,
    totalTokens: tokens,
    costInUsdTicks: null,
  };
}

export function costUsdForTokens(totalTokens: number, model = USAGE_ESTIMATE_MODEL): number {
  const usage = splitTokens(totalTokens);
  const priced = estimateGrokCostUsd(model, usage);
  return priced.estUsd ?? 0;
}

function scopeCounts(scope: ScopeSize): number {
  return nonnegInt(scope.criteriaCount) + nonnegInt(scope.waves) + nonnegInt(scope.files);
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Drop values outside [median/3, 3*median]. If every value would go, keep the set. */
export function excludeMedianOutliers(values: number[]): number[] {
  if (values.length <= 1) return values;
  const m = median(values);
  if (!(m > 0)) return values;
  const kept = values.filter((v) => v <= 3 * m && v >= m / 3);
  return kept.length > 0 ? kept : values;
}

function historyPrediction(scope: ScopeSize, history: SavedRollup[]): { tokens: number; costUsd: number; n: number } | null {
  // Unsized rollups have only the heuristic base weight. Scaling a whole-run
  // total (for example REQ-2026-0001) by target/base would dominate the mean.
  const usable = history.filter((h) => {
    if (h.actualTokens === null || h.actualTokens <= 0) return false;
    const sized = { criteriaCount: h.criteriaCount, waves: h.waves, files: h.files };
    return scopeCounts(sized) > 0 && sizeWeight(sized) > 0;
  });
  if (usable.length === 0) return null;
  const target = sizeWeight(scope);
  const scaled = usable.map((h) => {
    const w = sizeWeight({ criteriaCount: h.criteriaCount, waves: h.waves, files: h.files });
    const tokens = (h.actualTokens as number) * (target / w);
    const cost = h.actualCostUsd !== null ? h.actualCostUsd * (target / w) : null;
    return { tokens, cost };
  });
  const tokenInliers = excludeMedianOutliers(scaled.map((s) => s.tokens));
  const inlierSet = new Set(tokenInliers);
  const kept = scaled.filter((s) => inlierSet.has(s.tokens));
  const tokens = Math.round(median(kept.map((s) => s.tokens)));
  const costs = kept.map((s) => s.cost).filter((c): c is number => c !== null);
  const costUsd = costs.length > 0 ? median(costs) : costUsdForTokens(tokens);
  return { tokens, costUsd, n: kept.length };
}

export function estimateRequestUsage(input: {
  scope: ScopeSize;
  history?: SavedRollup[];
  model?: string;
}): UsageCostEstimate {
  const model = input.model ?? USAGE_ESTIMATE_MODEL;
  const hTokens = heuristicV0Tokens(input.scope);
  const hCost = costUsdForTokens(hTokens, model);
  const hist = input.history?.length ? historyPrediction(input.scope, input.history) : null;
  let estimatedTokens = hTokens;
  let estimatedCostUsd = hCost;
  let basis: string;
  if (!hist) {
    basis =
      `${USAGE_ESTIMATE_HEURISTIC}; tokens = ${HEURISTIC_V0.baseTokens} + ` +
      `${HEURISTIC_V0.perCriterion}*criteria + ${HEURISTIC_V0.perWave}*waves + ${HEURISTIC_V0.perFile}*files; ` +
      `mix ${HEURISTIC_V0.inputShare * 100}% input (${HEURISTIC_V0.cachedShareOfInput * 100}% of input cached), ` +
      `${HEURISTIC_V0.outputShare * 100}% output; model ${model}; no historical rollups`;
  } else if (hist.n < 3) {
    estimatedTokens = Math.round(0.5 * hist.tokens + 0.5 * hTokens);
    estimatedCostUsd = 0.5 * hist.costUsd + 0.5 * hCost;
    basis = `history n=${hist.n} blended 50/50 with ${USAGE_ESTIMATE_HEURISTIC}; model ${model}`;
  } else {
    estimatedTokens = hist.tokens;
    estimatedCostUsd = hist.costUsd;
    basis = `history n=${hist.n}; model ${model}`;
  }
  return {
    estimatedTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
    basis,
    model,
    priceTableSource: GROK_PRICE_TABLE_SOURCE,
    priceTableChecked: GROK_PRICE_TABLE_CHECKED,
    scope: {
      criteriaCount: nonnegInt(input.scope.criteriaCount),
      waves: nonnegInt(input.scope.waves),
      files: nonnegInt(input.scope.files),
    },
  };
}
