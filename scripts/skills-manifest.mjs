#!/usr/bin/env node
// Hybrid skill loading: per-bot manifests (name, purpose, triggers, tier, sha256, path) for the stored skill bodies.
//   npm run skills:manifest              regenerate grok-bots/bots/<bot>/skills.manifest.{json,md} and shared/skills.manifest.{json,md}
//   npm run skills:manifest -- --check   fail if a manifest is stale, a hash differs from its body, a skill lacks a manifest line,
//                                        or the shared context block pins an old body
//   npm run skills:manifest -- --repin   after re-reading the context block against the bodies, record the current body hashes
// Authored fields live in grok-bots/skills.authoring.json. Everything else is generated.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GB = join(ROOT, "grok-bots");
const MAX_LINE_TOKENS = 60; // rendered manifest line cap (target is ~30-45; triggers are generous on purpose)
const BLOCK = "grok-bots/shared/context-block.md";
const BLOCK_SKILLS = ["validate-handoff", "raise-human-gate"]; // inlined once through the shared context block
const BLOCK_SECTION = { "validate-handoff": "handoff-check", "raise-human-gate": "gate-core" };

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const tokens = (s) => Math.ceil(s.length / 4);
const rel = (p) => p.slice(ROOT.length + 1);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const mdFiles = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : []);

export function build() {
  const errors = [];
  const authoring = readJson(join(GB, "skills.authoring.json")).skills;
  const catalog = readJson(join(GB, "definitions", "catalog.json"));
  const shared = catalog.sharedSkills ?? [];
  const bots = readdirSync(join(GB, "bots")).filter((b) => existsSync(join(GB, "bots", b, "skills"))).sort();
  const used = new Set();
  const entry = (key, file, extra = {}) => {
    const a = authoring[key];
    used.add(key);
    const body = readFileSync(file, "utf8");
    if (!a) {
      errors.push(`skill lacks a manifest line: ${rel(file)} (add "${key}" to grok-bots/skills.authoring.json)`);
      return null;
    }
    if (!a.purpose || !Array.isArray(a.triggers) || a.triggers.length < 3) errors.push(`${key}: needs a purpose and at least 3 trigger phrasings`);
    if (!["inline", "on-demand"].includes(a.tier)) errors.push(`${key}: tier must be inline or on-demand`);
    return {
      name: key.split("/")[1],
      purpose: a.purpose,
      triggers: a.triggers,
      tier: a.tier,
      ...(a.stages ? { stages: a.stages } : {}),
      path: rel(file),
      sha256: sha256(body),
      bytes: Buffer.byteLength(body),
      ...extra,
    };
  };

  const outputs = new Map(); // repo-relative path -> content
  const sharedEntries = shared.map((s) => entry(`shared/${s.name}`, join(ROOT, s.source), { owners: s.usedBy })).filter(Boolean);
  for (const bot of bots) {
    const skills = [];
    for (const f of mdFiles(join(GB, "bots", bot, "skills"))) {
      const e = entry(`${bot}/${f.slice(0, -3)}`, join(GB, "bots", bot, "skills", f));
      if (e) skills.push(e);
    }
    const sections = [];
    for (const s of shared.filter((x) => x.usedBy.includes(bot))) {
      const e = sharedEntries.find((x) => x.name === s.name);
      if (!e) continue;
      const viaBlock = BLOCK_SKILLS.includes(s.name);
      if (viaBlock) sections.push(BLOCK_SECTION[s.name]);
      skills.push({ ...e, ...(viaBlock ? { via: "context-block" } : {}) });
      delete skills[skills.length - 1].owners;
    }
    const manifest = { version: 1, bot, contextBlock: BLOCK, contextSections: sections, skills };
    outputs.set(`grok-bots/bots/${bot}/skills.manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
    outputs.set(`grok-bots/bots/${bot}/skills.manifest.md`, render(manifest, `grok-bots/bots/${bot}/skills`));
  }
  const sm = { version: 1, bot: "shared", skills: sharedEntries };
  outputs.set("grok-bots/shared/skills.manifest.json", JSON.stringify(sm, null, 2) + "\n");
  outputs.set("grok-bots/shared/skills.manifest.md", render(sm, "grok-bots/shared/skills"));
  for (const k of Object.keys(authoring)) if (!used.has(k)) errors.push(`manifest line has no skill body: ${k}`);
  return { outputs, errors, sharedEntries };
}

export function renderLine(s) {
  if (s.via === "context-block") return `- ${s.name} [I] ${s.purpose}; core in the context block (section ${BLOCK_SECTION[s.name]}), full body on edge cases. #${s.sha256.slice(0, 8)}`;
  const flag = s.tier === "inline" ? "I" : "L";
  return `- ${s.name} [${flag}] ${s.purpose}. WHEN: ${s.triggers.join("; ")} #${s.sha256.slice(0, 8)}`;
}

function render(m, dir) {
  const head =
    m.bot === "shared"
      ? `# Shared skills manifest (generated by npm run skills:manifest; do not edit)\n`
      : `# ${m.bot} skills manifest (generated by npm run skills:manifest; do not edit)\n` +
        `Context block: ${m.contextBlock} (${m.contextSections.length ? "sections " + m.contextSections.join(", ") : "none"}), loaded once per conversation.\n`;
  return (
    head +
    `Bodies: ${dir}/<name>.md (shared ones: grok-bots/shared/skills/<name>.md). [I]=inline now, [L]=load the body when any WHEN matches; if unsure, load. #=sha256 prefix to verify.\n` +
    m.skills.map(renderLine).join("\n") +
    "\n"
  );
}

function pins(text) {
  const m = /<!-- pins:start -->\n([\s\S]*?)<!-- pins:end -->/.exec(text);
  const out = {};
  if (m) for (const l of m[1].split("\n")) { const x = /^(\S+) sha256=(\S+)$/.exec(l.trim()); if (x) out[x[1]] = x[2]; }
  return out;
}

function main() {
  const check = process.argv.includes("--check");
  const repin = process.argv.includes("--repin");
  const { outputs, errors, sharedEntries } = build();
  const blockPath = join(ROOT, BLOCK);
  let block = readFileSync(blockPath, "utf8");
  if (repin) {
    const lines = BLOCK_SKILLS.map((n) => `${n} sha256=${sharedEntries.find((e) => e.name === n).sha256}`).join("\n");
    block = block.replace(/<!-- pins:start -->\n[\s\S]*?<!-- pins:end -->/, `<!-- pins:start -->\n${lines}\n<!-- pins:end -->`);
    writeFileSync(blockPath, block);
    console.log("context block pins updated");
  }
  const have = pins(block);
  for (const n of BLOCK_SKILLS) {
    const cur = sharedEntries.find((e) => e.name === n)?.sha256;
    if (have[n] !== cur) errors.push(`${BLOCK} pins ${n} at ${have[n]?.slice(0, 8)} but the body is ${cur?.slice(0, 8)}: re-read the core against the body, then run npm run skills:manifest -- --repin`);
  }
  for (const sec of Object.values(BLOCK_SECTION)) if (!block.includes(`<!-- section:${sec} -->`)) errors.push(`${BLOCK} lacks section ${sec}`);
  for (const [p, c] of outputs) {
    const lines = c.endsWith(".md") ? c.split("\n").filter((l) => l.startsWith("- ")) : [];
    for (const l of lines) if (tokens(l) > MAX_LINE_TOKENS) errors.push(`${p}: manifest line over ${MAX_LINE_TOKENS} tokens (${tokens(l)}): ${l.slice(0, 60)}...`);
    const f = join(ROOT, p);
    if (check) {
      if (!existsSync(f) || readFileSync(f, "utf8") !== c) errors.push(`${p} is stale: run npm run skills:manifest`);
    } else if (!errors.length) writeFileSync(f, c);
  }
  // definitions must point at their manifest and the shared block, once
  for (const f of readdirSync(join(GB, "definitions")).filter((x) => x.endsWith(".json") && x !== "catalog.json")) {
    const d = readJson(join(GB, "definitions", f));
    if (!outputs.has(`grok-bots/bots/${d.id}/skills.manifest.json`)) continue;
    if (d.skillManifest !== `grok-bots/bots/${d.id}/skills.manifest.json`) errors.push(`definitions/${f}: skillManifest must be grok-bots/bots/${d.id}/skills.manifest.json`);
    if (d.contextBlock !== BLOCK) errors.push(`definitions/${f}: contextBlock must be ${BLOCK}`);
  }
  if (errors.length) {
    console.error(errors.map((e) => `skills:manifest: ${e}`).join("\n"));
    process.exit(1);
  }
  const all = [...outputs].filter(([p]) => p.endsWith(".md")).flatMap(([, c]) => c.split("\n").filter((l) => l.startsWith("- ")));
  console.log(`${check ? "checked" : "wrote"} ${outputs.size} files, ${all.length} manifest lines, avg ${Math.round(all.reduce((a, l) => a + tokens(l), 0) / all.length)} tokens/line`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
