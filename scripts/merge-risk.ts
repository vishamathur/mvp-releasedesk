#!/usr/bin/env npx tsx
/**
 * Classify a PR or file list against governance/merge-risk.json.
 *
 *   npm run merge:risk -- --pr <n>
 *   npm run merge:risk -- --files path [path...]
 *
 * Advisory only: prints the PR tier and the files that drive it.
 * Not a required CI check and not wired into branch protection.
 *
 * Exit 1 on missing args, a bad map, or a failed --pr lookup.
 * A high tier still exits 0.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TIERS = ["low", "medium", "high"] as const;
export type Tier = (typeof TIERS)[number];

export type RiskRule = {
  id: string;
  tier: Tier;
  kind?: string;
  reason: string;
  patterns: string[];
};

export type RiskMap = {
  schema: string;
  defaultTier: Tier;
  failureRemediationRounds: number;
  actions: Record<Tier, string>;
  rules: RiskRule[];
};

export type FileClassification = {
  path: string;
  tier: Tier;
  ruleId: string | null;
  reason: string;
};

export type RiskResult = {
  tier: Tier;
  action: string;
  failureRemediationRounds: number;
  driving: FileClassification[];
  files: FileClassification[];
};

export type RiskIo = {
  stdout?: { write(s: string): void };
  stderr?: { write(s: string): void };
  loadPrFiles?: (pr: number) => string[];
};

const TIER_RANK: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

export function isTier(value: string): value is Tier {
  return (TIERS as readonly string[]).includes(value);
}

export function higherTier(a: Tier, b: Tier): Tier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

/** Glob with `*`, `?`, and `**` (including a trailing `/**`). */
export function matchGlob(pattern: string, filePath: string): boolean {
  const path = normalizeRepoPath(filePath);
  const pat = normalizeRepoPath(pattern);
  return globToRegExp(pat).test(path);
}

export function normalizeRepoPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function escapeRegex(s: string): string {
  return s.replace(/[|\\{}()[\]^$+?.]/g, "\\$&").replace(/\*/g, "\\*");
}

export function globToRegExp(pattern: string): RegExp {
  let re = "^";
  let i = 0;
  const p = pattern;
  while (i < p.length) {
    if (p.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 3;
    } else if (p.startsWith("**", i) && (i === p.length - 2 || p[i + 2] === "/")) {
      // trailing ** or **/
      re += ".*";
      i += 2;
      if (p[i] === "/") i += 1;
    } else if (p[i] === "*") {
      re += "[^/]*";
      i += 1;
    } else if (p[i] === "?") {
      re += "[^/]";
      i += 1;
    } else {
      re += escapeRegex(p[i]!);
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re);
}

export function defaultMapPath(fromDir = process.cwd()): string {
  return join(fromDir, "governance", "merge-risk.json");
}

export function loadMap(mapPath: string): RiskMap {
  const raw = JSON.parse(readFileSync(mapPath, "utf8")) as Partial<RiskMap>;
  if (raw.schema !== "merge-risk.v1") {
    throw new Error(`Unsupported merge-risk schema: ${String(raw.schema)}`);
  }
  if (!raw.defaultTier || !isTier(raw.defaultTier)) {
    throw new Error("merge-risk map is missing a valid defaultTier");
  }
  if (
    typeof raw.failureRemediationRounds !== "number" ||
    !Number.isInteger(raw.failureRemediationRounds) ||
    raw.failureRemediationRounds < 1
  ) {
    throw new Error("merge-risk map is missing a valid failureRemediationRounds");
  }
  if (!raw.actions || !isTierActions(raw.actions)) {
    throw new Error("merge-risk map is missing actions for low, medium, and high");
  }
  if (!Array.isArray(raw.rules) || raw.rules.length === 0) {
    throw new Error("merge-risk map has no rules");
  }
  for (const rule of raw.rules) {
    if (!rule?.id || !isTier(rule.tier) || !rule.reason || !Array.isArray(rule.patterns)) {
      throw new Error(`Invalid merge-risk rule: ${JSON.stringify(rule)}`);
    }
  }
  return raw as RiskMap;
}

function isTierActions(actions: unknown): actions is Record<Tier, string> {
  if (!actions || typeof actions !== "object") return false;
  const a = actions as Record<string, unknown>;
  return TIERS.every((t) => typeof a[t] === "string" && a[t].length > 0);
}

export function classifyFile(filePath: string, map: RiskMap): FileClassification {
  const path = normalizeRepoPath(filePath);
  const matches: Array<{ rule: RiskRule }> = [];
  for (const rule of map.rules) {
    if (rule.patterns.some((pat) => matchGlob(pat, path))) {
      matches.push({ rule });
    }
  }

  const testMatch = matches.find((m) => m.rule.kind === "tests");
  if (testMatch) {
    return {
      path,
      tier: "low",
      ruleId: testMatch.rule.id,
      reason: testMatch.rule.reason,
    };
  }

  if (matches.length === 0) {
    return {
      path,
      tier: map.defaultTier,
      ruleId: null,
      reason: "unmatched path (default)",
    };
  }

  let best = matches[0]!.rule;
  for (const { rule } of matches.slice(1)) {
    if (TIER_RANK[rule.tier] > TIER_RANK[best.tier]) best = rule;
  }
  return { path, tier: best.tier, ruleId: best.id, reason: best.reason };
}

export function classifyFiles(filePaths: string[], map: RiskMap): RiskResult {
  const files = filePaths.map((p) => classifyFile(p, map));
  const tier = files.reduce<Tier>(
    (acc, file) => higherTier(acc, file.tier),
    "low",
  );
  // An empty file list is not a change — treat as medium default? No files
  // should be an error at parse time. If somehow empty, defaultTier.
  const effective = filePaths.length === 0 ? map.defaultTier : tier;
  const driving = files.filter((f) => f.tier === effective);
  return {
    tier: effective,
    action: map.actions[effective],
    failureRemediationRounds: map.failureRemediationRounds,
    driving,
    files,
  };
}

export function formatResult(result: RiskResult, opts?: { json?: boolean }): string {
  if (opts?.json) {
    return `${JSON.stringify(result, null, 2)}\n`;
  }
  const lines: string[] = [
    `tier: ${result.tier}`,
    `action: ${result.action}`,
    `failureRemediationRounds: ${result.failureRemediationRounds}`,
    "driving:",
  ];
  if (result.driving.length === 0) {
    lines.push("  (none)");
  } else {
    for (const file of result.driving) {
      const rule = file.ruleId ?? "default";
      lines.push(`  ${file.path}  (${file.tier}, ${rule}: ${file.reason})`);
    }
  }
  const other = result.files.length - result.driving.length;
  if (other > 0) {
    lines.push(`other: ${other} file${other === 1 ? "" : "s"} below ${result.tier}`);
  }
  return `${lines.join("\n")}\n`;
}

export type ParsedArgs =
  | {
      ok: true;
      pr?: number;
      files?: string[];
      mapPath?: string;
      json: boolean;
    }
  | { ok: false; error: string };

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) return undefined;
  return value;
}

export function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

export function parseArgs(argv: string[]): ParsedArgs {
  const json = hasFlag(argv, "json");
  const mapPath = arg(argv, "map");
  const prRaw = arg(argv, "pr");
  const filesIdx = argv.indexOf("--files");

  if (prRaw !== undefined && filesIdx >= 0) {
    return { ok: false, error: "Use either --pr <n> or --files, not both" };
  }

  if (prRaw !== undefined) {
    if (!/^\d+$/.test(prRaw)) {
      return { ok: false, error: "--pr must be a pull request number" };
    }
    return { ok: true, pr: Number(prRaw), mapPath, json };
  }

  if (filesIdx >= 0) {
    const files: string[] = [];
    for (let i = filesIdx + 1; i < argv.length; i += 1) {
      const value = argv[i]!;
      if (value.startsWith("--")) break;
      files.push(...value.split(",").map((s) => s.trim()).filter(Boolean));
    }
    if (files.length === 0) {
      return { ok: false, error: "--files requires at least one path" };
    }
    return { ok: true, files, mapPath, json };
  }

  return {
    ok: false,
    error: "Usage: npm run merge:risk -- --pr <n> | --files <path> [path...]",
  };
}

export function resolveMapPath(argv: string[], cwd = process.cwd()): string {
  const given = arg(argv, "map");
  if (!given) return defaultMapPath(cwd);
  return isAbsolute(given) ? given : join(cwd, given);
}

export function loadPrFilesFromGh(pr: number, cwd = process.cwd()): string[] {
  const stdout = execFileSync(
    "gh",
    ["pr", "view", String(pr), "--json", "files", "--jq", ".files[].path"],
    { cwd, encoding: "utf8" },
  );
  const files = stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (files.length === 0) {
    throw new Error(`PR #${pr} has no files (or gh returned an empty list)`);
  }
  return files;
}

export function runMergeRisk(argv: string[], io: RiskIo = {}, cwd = process.cwd()): number {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    stderr.write(`${parsed.error}\n`);
    return 1;
  }

  let map: RiskMap;
  try {
    map = loadMap(resolveMapPath(argv, cwd));
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  let files: string[];
  try {
    if (parsed.pr !== undefined) {
      const loader = io.loadPrFiles ?? ((n: number) => loadPrFilesFromGh(n, cwd));
      files = loader(parsed.pr);
    } else {
      files = parsed.files ?? [];
    }
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const result = classifyFiles(files, map);
  stdout.write(formatResult(result, { json: parsed.json }));
  return 0;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(entry).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = join(here, "..");
  process.exitCode = runMergeRisk(process.argv.slice(2), {}, repoRoot);
}
