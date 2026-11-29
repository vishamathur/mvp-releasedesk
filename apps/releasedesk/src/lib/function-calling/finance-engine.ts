/**
 * Typed read-only view of the existing deterministic finance engine (apps/intake-cloudflare/src/worker.mjs,
 * the same code behind /api/finance-estimate). Nothing is re-implemented here and worker.mjs is not changed.
 */
import {
  cataloguePublic as cataloguePublicJs,
  financeEstimate as financeEstimateJs,
  financePolicy as financePolicyJs,
  financePriceOption as financePriceOptionJs,
} from "../../../../intake-cloudflare/src/worker.mjs";

export type Pid = "PID-ER" | "PID-NC";
export type Urgency = "standard" | "expedited" | "critical";
export type Confidence = "high" | "medium" | "low";
export type Recommendation = "approve-recommended" | "review" | "reject-suggested";

export type FinanceEstimate = {
  currency: string;
  catalogueVersion: string;
  lines: Array<{ serviceId: string; name: string; qty: number; unitPriceInr: number; riskMultiplier: number; lineTotalInr: number; effortDays: number }>;
  subtotalInr: number;
  urgency: Urgency;
  urgencyMultiplier: number;
  contingencyPct: number;
  contingencyInr: number;
  totalInr: number;
  effortDays: number;
  maxRiskMultiplier: number;
  budgetBandsInr: { low: number; expected: number; high: number };
  artifactRefs: string[];
  catalogueOptionId?: string;
};

type CatalogueOption = { id: string; name: string; description?: string; addOns?: Array<{ id: string; name: string }> };
export type PublicCatalogue = {
  label: string;
  version: string;
  services: Array<{ id: string; name: string; unit: string; unitPriceInr: number; effortDays: number; riskMultiplier: number }>;
  enhancements: Array<{ id: string; name: string; options: CatalogueOption[] }>;
  newApplications: Array<CatalogueOption>;
};

export const cataloguePublic = cataloguePublicJs as unknown as () => PublicCatalogue;
export const financeEstimate = financeEstimateJs as unknown as (
  lines: Array<{ serviceId: string; qty: number }>,
  urgency: Urgency,
  confidence: Confidence,
) => FinanceEstimate;
export const financePriceOption = financePriceOptionJs as unknown as (optionId: string, addOnIds: string[], pid: Pid, urgency: Urgency) => FinanceEstimate;
export const financePolicy = financePolicyJs as unknown as (
  pid: Pid,
  est: FinanceEstimate,
  confidence: Confidence,
  customerBudget: number | null,
) => [Recommendation, string[]];
