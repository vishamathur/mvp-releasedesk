#!/usr/bin/env node
// Writes apps/intake/public/how-it-works-data.json for the public "How it works" page.
// Public by design: only numbers, request IDs (as SHA-256 hashes), stage names, gate names and up/idle per bot.
// Never reads or writes customer names, text, costs, keys, summaries or transcripts.
//   node scripts/public-status-snapshot.mjs --state-dir DIR --log-dir DIR [--out FILE] [--now ISO]
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const BOTS = ["lead", "fde", "change-analyst", "standards", "security", "builder", "log"];
export const UP_WINDOW_MIN = 60;
const GATE_LABEL = {
  proposal: "Proposal approval",
  "finance-approval": "Finance approval",
  "security-compliance-approval": "Security and compliance approval",
  "release-gate": "Release GO",
};
const STAGE_LABEL = { ...GATE_LABEL, intake: "Intake", "customer-onboarding": "Customer check", discovery: "Discovery", scope: "Scope", estimation: "Estimate", build: "Build", "test-gate": "Automated tests", done: "Delivered", blocked: "On hold" };
const reqIdOk = (id) => /^REQ-[A-Za-z0-9-]+$/.test(id) && !/PROBE|SEC-/.test(id);
export const hashId = (id) => createHash("sha256").update(id.trim().toUpperCase()).digest("hex");

export function nextGate(def, stage) {
  if (stage === "done") return null;
  const ids = def.stages.map((s) => s.id);
  const i = ids.indexOf(stage);
  if (i < 0) return null;
  const g = ids.slice(i).find((s) => def.humanGates.includes(s));
  return g ? GATE_LABEL[g] : null;
}

export function requestEntry(state, def) {
  const stage = state.stage;
  const status = stage === "done" ? "Delivered" : state.status === "blocked" || stage === "blocked" ? "On hold" : state.status === "ready-for-human" ? "Waiting for an approver" : "In progress";
  const last = (state.transitions ?? []).at(-1)?.at ?? state.openedAt ?? null;
  return { process: state.pid, stage: STAGE_LABEL[stage] ?? stage, status, nextGate: nextGate(def, stage), updated: last };
}

export function botStatus(lastIso, nowMs) {
  if (!lastIso) return "idle";
  return nowMs - Date.parse(lastIso) <= UP_WINDOW_MIN * 60000 ? "up" : "idle";
}

export function snapshot({ stateDir, logDir, now = new Date() }) {
  const defs = {};
  for (const [pid, f] of [["PID-ER", "pid-er.v1.json"], ["PID-NC", "pid-nc.v1.json"]]) defs[pid] = JSON.parse(readFileSync(join(root, "grok-bots", "processes", f), "utf8"));
  const requests = {};
  for (const f of readdirSync(stateDir)) {
    const m = /^(REQ-[A-Za-z0-9-]+)\.json$/.exec(f);
    if (!m || !reqIdOk(m[1])) continue;
    let s; try { s = JSON.parse(readFileSync(join(stateDir, f), "utf8")); } catch { continue; }
    if (!defs[s.pid] || !s.stage) continue;
    requests[hashId(m[1])] = requestEntry(s, defs[s.pid]);
  }
  const last = {};
  for (const f of readdirSync(logDir).filter((x) => x.endsWith(".jsonl"))) {
    for (const line of readFileSync(join(logDir, f), "utf8").split("\n")) {
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const t = e.loggedAt; if (!t || Number.isNaN(Date.parse(t))) continue;
      for (const a of [e.from, e.to]) if (BOTS.includes(a) && (!last[a] || Date.parse(t) > Date.parse(last[a]))) last[a] = t;
    }
  }
  const bots = Object.fromEntries(BOTS.map((b) => [b, botStatus(last[b], now.getTime())]));
  return { generatedAt: now.toISOString(), upWindowMinutes: UP_WINDOW_MIN, bots, requests };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const stateDir = arg("--state-dir"), logDir = arg("--log-dir");
  if (!stateDir || !logDir) { console.error("usage: --state-dir DIR --log-dir DIR [--out FILE] [--now ISO]"); process.exit(2); }
  const out = arg("--out") ?? join(root, "apps", "intake", "public", "how-it-works-data.json");
  const snap = snapshot({ stateDir, logDir, now: arg("--now") ? new Date(arg("--now")) : new Date() });
  writeFileSync(out, JSON.stringify(snap, null, 1) + "\n");
  console.log(`wrote ${out}: ${Object.keys(snap.requests).length} requests, bots up: ${Object.entries(snap.bots).filter(([, v]) => v === "up").length}/${BOTS.length}`);
}
