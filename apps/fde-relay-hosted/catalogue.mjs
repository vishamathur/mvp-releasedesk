// Catalogue match (Workers AI BGE-small + cosine over KV) and proposal gate.
// No lexical index. No Vectorize binding: none exists on the account; do not create one here.
import { CATALOGUE_RAW } from "../intake-cloudflare/src/catalogue-data.mjs";

export const EMBEDDING_MODEL = "@cf/baai/bge-small-en-v1.5";
export const MATCH_THRESHOLD = 0.75;
export const APPROVED_BY = "Vishal Mathur";
export const CATALOGUE_ID_RE = /^CAT-[a-z0-9][a-z0-9_-]*$/;
export const FIN_URGENCY = { standard: 1.0, expedited: 1.15, critical: 1.3 };
export const FIN_POLICY = {
  contingencyBasePct: 10, contingencyHighRiskPct: 5, contingencyCriticalPct: 5, contingencyLowConfidencePct: 5,
  highRiskThreshold: 1.3, maxQtyPerLine: 24, bandLowPct: 85, bandHighPct: 125,
};

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/gi;
const PHONE_RE = /\+?\d[\d\s().-]{7,}\d/g;

export function anonymize(text) {
  return String(text ?? "").replace(EMAIL_RE, " ").replace(PHONE_RE, " ").replace(/\s+/g, " ").trim();
}

export function signatureOf(text) {
  const normalized = anonymize(text).toLowerCase();
  const tokens = [...new Set(normalized.replace(/[^a-z0-9]+/g, " ").split(" ").filter((t) => t.length > 2))].sort();
  return { tokens: tokens.slice(0, 48), normalized: normalized.slice(0, 500) };
}

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0, y = Number(b[i]) || 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function finRoundTo(v, step = 1000) {
  return Math.round(v / step) * step;
}

/** Same model as Pages financeEstimate (low confidence adds contingency). */
export function financeApproximate(lines, servicesById, urgency = "standard", confidence = "low") {
  const urg = FIN_URGENCY[urgency] ?? FIN_URGENCY.standard;
  const out = []; let subtotal = 0, effort = 0, maxRisk = 1;
  for (const l of lines ?? []) {
    const s = typeof l?.serviceId === "string" ? servicesById[l.serviceId] : null;
    if (!s) continue;
    const qty = Math.max(1, Math.min(FIN_POLICY.maxQtyPerLine, Math.trunc(Number(l.qty ?? 1) || 1)));
    const risk = Number(s.riskMultiplier) || 1;
    const days = Number(s.effortDays) || 0;
    const lineTotal = s.unitPriceInr * qty * risk;
    out.push({
      serviceId: s.id, name: s.name, unit: s.unit, qty,
      unitPriceInr: s.unitPriceInr, riskMultiplier: s.riskMultiplier,
      lineTotalInr: Math.round(lineTotal), effortDays: Math.round(days * qty * risk * 10) / 10,
    });
    subtotal += lineTotal; effort += days * qty * risk; maxRisk = Math.max(maxRisk, risk);
  }
  const pct = FIN_POLICY.contingencyBasePct
    + (maxRisk >= FIN_POLICY.highRiskThreshold ? FIN_POLICY.contingencyHighRiskPct : 0)
    + (urgency === "critical" ? FIN_POLICY.contingencyCriticalPct : 0)
    + (confidence === "low" ? FIN_POLICY.contingencyLowConfidencePct : 0);
  const afterUrgency = subtotal * urg;
  const contingency = afterUrgency * pct / 100;
  const total = Math.round(afterUrgency + contingency);
  return {
    currency: "INR", taxNote: "excl. GST", example: true, lines: out,
    subtotalInr: Math.round(subtotal), urgency: FIN_URGENCY[urgency] ? urgency : "standard",
    urgencyMultiplier: urg, contingencyPct: pct, contingencyInr: Math.round(contingency),
    totalInr: total, effortDays: Math.round(effort * 10) / 10, maxRiskMultiplier: maxRisk,
    budgetBandsInr: {
      low: finRoundTo(total * FIN_POLICY.bandLowPct / 100),
      expected: finRoundTo(total),
      high: finRoundTo(total * FIN_POLICY.bandHighPct / 100),
    },
    confidence, notice: "Estimate only, never an approval.",
  };
}

export function builtInServices() {
  return (CATALOGUE_RAW.services ?? []).map((s) => ({
    id: s.id, name: s.name, description: s.description, unit: s.unit,
    unitPriceInr: s.unitPriceInr, effortDays: s.effortDays, riskMultiplier: s.riskMultiplier,
    status: "approved", source: "catalogue",
  }));
}

export function approvedForMatch(entries) {
  const extra = (entries ?? []).filter((e) => e && e.status === "approved" && e.id);
  const seen = new Set(extra.map((e) => e.id));
  return [...builtInServices().filter((s) => !seen.has(s.id)), ...extra];
}

export function entryText(entry) {
  return [entry.id, entry.name, entry.description, entry.workflow, entry.scope]
    .filter((x) => typeof x === "string" && x).join(" ");
}

export async function embedText(text, ai) {
  if (!ai || typeof ai.run !== "function") {
    const err = new Error("ai_unavailable");
    err.code = "ai_unavailable";
    throw err;
  }
  const input = anonymize(text).slice(0, 512);
  const out = await ai.run(EMBEDDING_MODEL, { text: [input] });
  const vec = Array.isArray(out?.data) ? out.data[0] : Array.isArray(out) ? out[0] : null;
  if (!Array.isArray(vec) || !vec.length) {
    const err = new Error("embed_failed");
    err.code = "embed_failed";
    throw err;
  }
  return vec.map((n) => Number(n) || 0);
}

export async function matchCatalogue(text, entries, ai, vectorCache = {}) {
  const pool = approvedForMatch(entries);
  const query = await embedText(text, ai);
  let bestId = null, best = 0;
  const vectors = { ...vectorCache };
  for (const entry of pool) {
    const key = entry.id;
    if (!vectors[key]) vectors[key] = await embedText(entryText(entry), ai);
    const score = cosine(query, vectors[key]);
    if (score > best) { best = score; bestId = entry.id; }
  }
  const confidence = Math.round(best * 1000) / 1000;
  return {
    confidence, threshold: MATCH_THRESHOLD, bestId,
    unique: confidence < MATCH_THRESHOLD, vectors,
  };
}

function slugId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return "CAT-" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function isValidCatalogueId(id) {
  return typeof id === "string" && id.length >= 6 && CATALOGUE_ID_RE.test(id);
}

export function draftProposal({ text, workflow, scope, risks, name, description, unit, unitPriceInr, effortDays, riskMultiplier, match, now }) {
  const sig = signatureOf(text ?? "");
  const nearest = builtInServices().find((s) => s.id === match?.bestId) ?? builtInServices()[0];
  const service = {
    id: slugId(),
    name: (name && anonymize(name).slice(0, 80)) || "Proposed service",
    description: (description && anonymize(description).slice(0, 300)) || sig.normalized.slice(0, 200),
    unit: unit || nearest?.unit || "change",
    unitPriceInr: Number.isInteger(unitPriceInr) && unitPriceInr >= 0 ? unitPriceInr : (nearest?.unitPriceInr ?? 0),
    effortDays: Number(effortDays) > 0 ? Number(effortDays) : (nearest?.effortDays ?? 1),
    riskMultiplier: Number(riskMultiplier) > 0 ? Number(riskMultiplier) : (nearest?.riskMultiplier ?? 1),
  };
  const byId = Object.fromEntries(builtInServices().map((s) => [s.id, s]));
  byId[service.id] = service;
  const lines = match?.bestId && byId[match.bestId]
    ? [{ serviceId: match.bestId, qty: 1 }, { serviceId: service.id, qty: 1 }]
    : [{ serviceId: service.id, qty: 1 }];
  const at = now || new Date().toISOString();
  return {
    id: service.id,
    status: "proposed",
    signature: sig,
    name: service.name,
    description: service.description,
    workflow: anonymize(workflow ?? "").slice(0, 1000),
    scope: anonymize(scope ?? "").slice(0, 1000),
    risks: anonymize(risks ?? "").slice(0, 1000),
    unit: service.unit,
    unitPriceInr: service.unitPriceInr,
    effortDays: service.effortDays,
    riskMultiplier: service.riskMultiplier,
    finance: financeApproximate(lines, byId, "standard", "low"),
    match: {
      confidence: match?.confidence ?? 0,
      threshold: MATCH_THRESHOLD,
      bestId: match?.bestId ?? null,
    },
    createdAt: at,
    updatedAt: at,
  };
}

export function decideEntry(entry, action, { at } = {}) {
  if (!entry || entry.status !== "proposed") return { ok: false, code: "not_proposed" };
  const when = at || new Date().toISOString();
  if (action === "approve") {
    return { ok: true, entry: { ...entry, status: "approved", approvedBy: APPROVED_BY, approvedAt: when, updatedAt: when } };
  }
  if (action === "reject") {
    return { ok: true, entry: { ...entry, status: "rejected", rejectedBy: APPROVED_BY, rejectedAt: when, updatedAt: when } };
  }
  return { ok: false, code: "invalid_action" };
}
