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
 * Diff-content checks run only when --pr is given (a patch per file):
 * - .github/workflows/ci.yml is medium if the diff only adds a test
 *   step/script to the existing test job. Any other workflow change stays high.
 * - apps/intake-cloudflare/src/worker.mjs and apps/fde-relay-hosted/worker.mjs
 *   stay medium unless the diff touches webhook-key / auth / Bearer / secret
 *   handling lines (see WORKER_AUTH_LINE_PATTERNS). Path-only --files leaves
 *   both workers medium.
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

/** One changed file from a PR, including its unified diff when GitHub returns it. */
export type PrChange = {
  path: string;
  /** Unified diff. Undefined or empty means GitHub omitted the patch. */
  patch?: string;
  status?: string;
};

export type ClassifyOptions = {
  /** True when classifying a PR with per-file patches (the --pr path). */
  hasDiffs?: boolean;
  /** Map of repo path → unified diff. Missing/empty patch is treated as omitted. */
  diffs?: Record<string, string | undefined>;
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
  loadPrChanges?: (pr: number) => PrChange[];
  /** @deprecated Prefer loadPrChanges; used only when patches are not available. */
  loadPrFiles?: (pr: number) => string[];
};

const TIER_RANK: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

export function isTier(value: string): value is Tier {
  return (TIERS as readonly string[]).includes(value);
}

export function higherTier(a: Tier, b: Tier): Tier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";

export const WORKER_AUTH_PATHS = [
  "apps/intake-cloudflare/src/worker.mjs",
  "apps/fde-relay-hosted/worker.mjs",
] as const;

/**
 * Patterns for webhook-key / auth / Bearer / secret handling lines in
 * intake and FDE worker diffs. Only added and removed lines are tested,
 * not unchanged context.
 *
 * Limits:
 * - `--files` (path-only) does not run this check; workers stay medium.
 * - KV/storage keys (convKey, chatKey, DIRECTORY_KEY, CATALOGUE_KEY) are
 *   not matches.
 * - SSRF webhook host allow-lists (webhookHostAllowed, FDE_WEBHOOK_ALLOWED_HOSTS)
 *   are not matches unless the same line also hits a pattern below.
 * - A generic "key", "secret", or "webhook" in a comment or identifier is
 *   not enough. "Do not put secrets in this file" does not match.
 * - Comments that do name Bearer / a webhook key / unauthorized() do match.
 * - Authorization / Bearer matches any such header in these workers, including
 *   the Grok API key header, not only webhook keys.
 * - If GitHub omits the patch (file too large), the worker is treated as high
 *   because the auth lines cannot be verified.
 */
export const WORKER_AUTH_LINE_PATTERNS: readonly RegExp[] = [
  /\bINTAKE_WEBHOOK_KEY\b/,
  /\bLEAD_WEBHOOK_KEY\b/,
  /\bLEAD_WEBHOOK_URL\b/,
  /\bFDE_ROUTINE_WEBHOOK_SECRET\b/,
  /\bFDE_ROUTINE_WEBHOOK_URL\b/,
  /\bLEAD_HMAC_SECRET\b/,
  /\bFDE_WEBHOOK_SERVICE\b/,
  /\bsiteBearer\b/,
  /\bbearerOf\b/,
  /\bsameSecret\b/,
  /\bfdeConversationBearer\b/,
  /\bpurposeKeyBytes\b/,
  /\bhmacBytes\b/,
  /\bhmacHex\b/,
  /\bHMAC_PURPOSES\b/,
  /\bunauthorized\s*\(/,
  /\bAuthorization\b/i,
  /\bBearer\s+/i,
  /\bWEBHOOK_KEY\b/,
  /\bWEBHOOK_SECRET\b/,
  /\bHMAC_SECRET\b/,
];

/** Markers that a ci.yml hunk is in a job other than `test`. */
const CI_OTHER_JOB_MARKERS: readonly RegExp[] = [
  /^ {2}(?!test:)[A-Za-z0-9_-]+:\s*$/,
  /\bintake-cloudflare:/,
  /Build Pages output/,
  /Cloudflare intake tests/,
  /Check the generated catalogue/,
  /apps\/intake-cloudflare\/scripts\/build\.mjs/,
];

const CI_TEST_RUN_RE =
  /^(?:npm test|npm run test(?::[A-Za-z0-9:-]+)?|node --test\b.*|python3 -m unittest\b.*|bash \S*tests\/\S+)$/;

export function isWorkerAuthPath(filePath: string): boolean {
  const path = normalizeRepoPath(filePath);
  return (WORKER_AUTH_PATHS as readonly string[]).includes(path);
}

/** Added and removed lines from a unified diff, excluding headers and context. */
export function diffChangedLines(patch: string): string[] {
  const lines: string[] = [];
  for (const raw of patch.split(/\r?\n/)) {
    if (
      raw.startsWith("+++") ||
      raw.startsWith("---") ||
      raw.startsWith("@@") ||
      raw.startsWith("diff ") ||
      raw.startsWith("index ") ||
      raw.startsWith("\\") ||
      raw.startsWith("new file") ||
      raw.startsWith("deleted file")
    ) {
      continue;
    }
    if (raw.startsWith("+") || raw.startsWith("-")) {
      lines.push(raw.slice(1));
    }
  }
  return lines;
}

export function workerAuthLineHit(line: string): string | null {
  for (const re of WORKER_AUTH_LINE_PATTERNS) {
    if (re.test(line)) return re.source;
  }
  return null;
}

export function workerDiffTouchesAuth(patch: string): boolean {
  return diffChangedLines(patch).some((line) => workerAuthLineHit(line) !== null);
}

function isCiOtherJobLine(line: string): boolean {
  return CI_OTHER_JOB_MARKERS.some((re) => re.test(line));
}

function isAllowedCiTestRun(value: string): boolean {
  const v = value.trim();
  if (v.startsWith("|") || v.startsWith(">")) return false;
  return CI_TEST_RUN_RE.test(v);
}

/**
 * True when a ci.yml unified diff only adds a test step/script to the
 * existing `test` job: no deletions, no other jobs, no uses/env/with/if,
 * and every added run line is a test command.
 *
 * Limits: multiline `run: |` blocks are not a carve-out; a missing or
 * empty patch is not a carve-out; a new or deleted ci.yml is not a
 * carve-out; adding a test step to `intake-cloudflare` (or any other job)
 * stays high.
 */
export function isCiTestOnlyCarveOut(patch: string): boolean {
  const trimmed = patch.trim();
  if (!trimmed) return false;
  if (
    /^new file mode /m.test(patch) ||
    /^deleted file mode /m.test(patch) ||
    patch.includes("dev/null")
  ) {
    return false;
  }

  const added: string[] = [];
  const hunkLines: string[] = [];
  for (const raw of patch.split(/\r?\n/)) {
    if (raw.startsWith("@@") || raw.startsWith(" ") || raw.startsWith("+") || raw.startsWith("-")) {
      if (!raw.startsWith("+++") && !raw.startsWith("---")) hunkLines.push(raw);
    }
    if (raw.startsWith("-") && !raw.startsWith("---")) {
      if (raw.slice(1).trim() !== "") return false;
    }
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      added.push(raw.slice(1));
    }
  }
  if (added.length === 0) return false;
  if (hunkLines.some((l) => isCiOtherJobLine(l.slice(1)))) return false;

  const significant = added.map((l) => l.trim()).filter(Boolean);
  if (significant.length === 0) return false;

  // Parse as one or more steps: optional "- name: ..." then "- run:" or "run:".
  let i = 0;
  let steps = 0;
  while (i < significant.length) {
    const line = significant[i]!;
    const name = line.match(/^- name:\s*(.+)$/);
    if (name) {
      i += 1;
      if (i >= significant.length) return false;
      const run = significant[i]!.match(/^(?:- )?run:\s*(.+)$/);
      if (!run || !isAllowedCiTestRun(run[1]!)) return false;
      i += 1;
      steps += 1;
      continue;
    }
    const runOnly = line.match(/^- run:\s*(.+)$/);
    if (runOnly && isAllowedCiTestRun(runOnly[1]!)) {
      i += 1;
      steps += 1;
      continue;
    }
    return false;
  }
  return steps > 0;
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

export function classifyFile(
  filePath: string,
  map: RiskMap,
  opts?: ClassifyOptions,
): FileClassification {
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

  let base: FileClassification;
  if (matches.length === 0) {
    base = {
      path,
      tier: map.defaultTier,
      ruleId: null,
      reason: "unmatched path (default)",
    };
  } else {
    let best = matches[0]!.rule;
    for (const { rule } of matches.slice(1)) {
      if (TIER_RANK[rule.tier] > TIER_RANK[best.tier]) best = rule;
    }
    base = { path, tier: best.tier, ruleId: best.id, reason: best.reason };
  }

  if (!opts?.hasDiffs) return base;

  if (isWorkerAuthPath(path)) {
    const patch = opts.diffs?.[path];
    if (!patch || patch.trim() === "") {
      return {
        path,
        tier: "high",
        ruleId: "worker-auth-lines",
        reason: "Worker patch omitted; cannot verify auth, Bearer, or secret handling lines",
      };
    }
    if (workerDiffTouchesAuth(patch)) {
      return {
        path,
        tier: "high",
        ruleId: "worker-auth-lines",
        reason: "Worker diff touches webhook-key, auth, Bearer, or secret handling lines",
      };
    }
  }

  if (path === CI_WORKFLOW_PATH && base.tier === "high") {
    const patch = opts.diffs?.[path];
    if (patch && isCiTestOnlyCarveOut(patch)) {
      return {
        path,
        tier: "medium",
        ruleId: "ci-test-only-carve-out",
        reason: "ci.yml only adds a test step or script to the existing test job",
      };
    }
  }

  return base;
}

export function classifyFiles(
  filePaths: string[],
  map: RiskMap,
  opts?: ClassifyOptions,
): RiskResult {
  const files = filePaths.map((p) => classifyFile(p, map, opts));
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
  return loadPrChangesFromGh(pr, cwd).map((f) => f.path);
}

export function loadPrChangesFromGh(pr: number, cwd = process.cwd()): PrChange[] {
  const stdout = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      `repos/{owner}/{repo}/pulls/${pr}/files`,
      "--jq",
      ".[] | {path: .filename, patch, status}",
    ],
    { cwd, encoding: "utf8" },
  );
  const changes: PrChange[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const row = JSON.parse(trimmed) as {
      path?: string;
      patch?: string | null;
      status?: string;
    };
    if (!row.path) continue;
    const change: PrChange = { path: row.path };
    if (typeof row.patch === "string" && row.patch.length > 0) {
      change.patch = row.patch;
    }
    if (row.status) change.status = row.status;
    changes.push(change);
  }
  if (changes.length === 0) {
    throw new Error(`PR #${pr} has no files (or gh returned an empty list)`);
  }
  return changes;
}

function diffsFromChanges(changes: PrChange[]): Record<string, string | undefined> {
  const diffs: Record<string, string | undefined> = {};
  for (const change of changes) {
    diffs[normalizeRepoPath(change.path)] = change.patch;
  }
  return diffs;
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
  let classifyOpts: ClassifyOptions | undefined;
  try {
    if (parsed.pr !== undefined) {
      if (io.loadPrChanges) {
        const changes = io.loadPrChanges(parsed.pr);
        files = changes.map((c) => c.path);
        classifyOpts = { hasDiffs: true, diffs: diffsFromChanges(changes) };
      } else if (io.loadPrFiles) {
        files = io.loadPrFiles(parsed.pr);
      } else {
        const changes = loadPrChangesFromGh(parsed.pr, cwd);
        files = changes.map((c) => c.path);
        classifyOpts = { hasDiffs: true, diffs: diffsFromChanges(changes) };
      }
    } else {
      files = parsed.files ?? [];
    }
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const result = classifyFiles(files, map, classifyOpts);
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
