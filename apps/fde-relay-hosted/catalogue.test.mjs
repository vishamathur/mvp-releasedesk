import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MATCH_THRESHOLD, anonymize, cosine, matchCatalogue, draftProposal, decideEntry,
  financeApproximate, builtInServices, approvedForMatch, APPROVED_BY,
} from "./catalogue.mjs";
import { financeEstimate } from "../intake-cloudflare/src/worker.mjs";

const axis = (i, n = 8) => Array.from({ length: n }, (_, j) => (j === i ? 1 : 0));
const fakeAi = (table) => ({
  async run(_model, { text }) {
    const key = String(text[0] || "").toLowerCase();
    for (const [needle, vec] of table) if (key.includes(needle)) return { data: [vec] };
    return { data: [axis(7)] };
  },
});

test("anonymize strips email and phone", () => {
  const out = anonymize("Call Ada at ada@example.test or +1 202-555-0100 about KYC");
  assert.equal(out.includes("@"), false);
  assert.equal(/\d{3}/.test(out.replace(/kyc/i, "")), false);
  assert.match(out, /KYC/i);
});

test("cosine is 1 for the same vector and 0 for orthogonal", () => {
  assert.ok(Math.abs(cosine(axis(0), axis(0)) - 1) < 1e-9);
  assert.ok(Math.abs(cosine(axis(0), axis(1))) < 1e-9);
});

test("match: confidence at or above threshold is not unique; below is unique", async () => {
  const kyc = builtInServices().find((s) => s.id === "SVC-KYC");
  assert.ok(kyc);
  const ai = fakeAi([
    ["kyc", axis(0)],
    ["identity", axis(0)],
    ["quantum weather", axis(3)],
  ]);
  const hit = await matchCatalogue("KYC identity checks for onboarding", [], ai);
  assert.ok(hit.confidence >= MATCH_THRESHOLD, hit);
  assert.equal(hit.unique, false);
  assert.equal(hit.bestId, "SVC-KYC");
  const miss = await matchCatalogue("quantum weather balloon telemetry grid", [], ai);
  assert.ok(miss.confidence < MATCH_THRESHOLD, miss);
  assert.equal(miss.unique, true);
});

test("proposed entries are not used for matching; approved ones are", async () => {
  const proposed = draftProposal({
    text: "quantum weather balloon telemetry grid",
    workflow: "ingest telemetry",
    scope: "balloon network",
    risks: "radio interference",
    match: { confidence: 0.1, bestId: null },
    now: "2026-11-30T12:00:00.000Z",
  });
  assert.equal(proposed.status, "proposed");
  assert.equal(approvedForMatch([proposed]).some((e) => e.id === proposed.id), false);
  const ai = fakeAi([["quantum", axis(3)], ["kyc", axis(0)], ["identity", axis(0)]]);
  const before = await matchCatalogue("quantum weather balloon telemetry", [proposed], ai);
  assert.equal(before.unique, true);
  const decided = decideEntry(proposed, "approve", { at: "2026-11-30T12:05:00.000Z" });
  assert.equal(decided.ok, true);
  assert.equal(decided.entry.status, "approved");
  assert.equal(decided.entry.approvedBy, APPROVED_BY);
  assert.equal(decided.entry.approvedAt, "2026-11-30T12:05:00.000Z");
  const after = await matchCatalogue("quantum weather balloon telemetry", [decided.entry], ai);
  assert.equal(after.unique, false);
  assert.equal(after.bestId, proposed.id);
  const again = decideEntry(decided.entry, "approve");
  assert.equal(again.ok, false);
  assert.equal(again.code, "not_proposed");
  const rejected = decideEntry(proposed, "reject", { at: "2026-11-30T12:06:00.000Z" });
  assert.equal(rejected.entry.status, "rejected");
  assert.equal(approvedForMatch([rejected.entry]).some((e) => e.id === proposed.id), false);
});

test("financeApproximate matches Pages financeEstimate for the same lines at low confidence", () => {
  const lines = [{ serviceId: "SVC-API", qty: 1 }, { serviceId: "SVC-REL", qty: 1 }];
  const a = financeApproximate(lines, Object.fromEntries(builtInServices().map((s) => [s.id, s])), "standard", "low");
  const b = financeEstimate(lines, "standard", "low");
  assert.equal(a.totalInr, b.totalInr);
  assert.equal(a.subtotalInr, b.subtotalInr);
  assert.equal(a.contingencyPct, b.contingencyPct);
  assert.deepEqual(a.budgetBandsInr, b.budgetBandsInr);
  assert.match(a.notice, /never an approval/i);
});
