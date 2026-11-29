/**
 * Incremental PR review scope (review-scope.v1).
 *
 * The OWASP review and release-intel used to re-read the whole PR diff on every
 * push. PR 67 (56 files) cost 203,059 prompt tokens per OWASP run, 13 times.
 * Now:
 * - opened, reopened, a `review-full` label, or no earlier completed review on
 *   this PR: review the full PR diff against its base, as before.
 * - synchronize with an earlier reviewed head: review only what the new commits
 *   changed (GitHub compare <priorReviewedSha>...<head>), plus every PR file that
 *   still carries an open finding (from the earlier reports, or the ledger).
 *
 * An incremental review is evidence about the files it read. It never closes a
 * finding by not mentioning it: recordObservation with scope "incremental"
 * closes nothing, even when coveredPaths lists the file (see remediation/ledger.ts).
 * Real GitHub calls
 * only; a compare that can't be trusted (force-push, rebase, >= 300 files, API
 * error) means a full review with the reason recorded, never a guess.
 */

export const REVIEW_SCOPE_SCHEMA = "review-scope.v1" as const;
export const REVIEW_FULL_LABEL = "review-full";
/** GitHub's compare API lists at most 300 files; at that size the range is not trustworthy. */
export const GITHUB_COMPARE_FILE_CAP = 300;
const ACTIONS_BOT = "github-actions[bot]";
const FULL_SHA = /^[0-9a-f]{40}$/;

export type ReviewScopeMode = "full" | "incremental";

export type ReviewScope = {
  schema: typeof REVIEW_SCOPE_SCHEMA;
  mode: ReviewScopeMode;
  /** Why this mode (opened, reopened, label, no prior review, force-push, ...). */
  reason: string;
  /** Last head SHA a completed review of the same kind covered. Null on the first review. */
  priorReviewedSha: string | null;
  headSha: string | null;
  /** Files sent to the reviewer this run. */
  paths: string[];
  /** Files the new commits changed (incremental only). */
  newCommitPaths: string[];
  /** PR files re-read because an earlier finding on them is still open. */
  carriedPaths: string[];
  /** PR files on the PR that this run did not send (incremental only). */
  notReviewedThisRun: number;
};

export type ScopeDiffFile = { path: string; patch: string; status?: string };

function cleanSha(value: string | null | undefined): string | null {
  const sha = value?.trim().toLowerCase() ?? "";
  return FULL_SHA.test(sha) ? sha : null;
}

function truthy(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value?.trim() ?? "");
}

/** Paths from REVIEW_CARRY_PATHS: a JSON array of strings, or empty. A malformed value is an error. */
export function parseCarryPaths(raw: string | undefined): string[] {
  const text = raw?.trim() ?? "";
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("REVIEW_CARRY_PATHS must be a JSON array of file paths");
  }
  if (!Array.isArray(parsed) || parsed.some((p) => typeof p !== "string")) {
    throw new Error("REVIEW_CARRY_PATHS must be a JSON array of file paths");
  }
  return [...new Set((parsed as string[]).map((p) => p.trim()).filter(Boolean))].sort();
}

export type ReviewModeDecision = { mode: ReviewScopeMode; reason: string; priorReviewedSha: string | null };

/** Pick full or incremental from the workflow inputs. Pure. */
export function decideReviewMode(input: {
  eventAction?: string | null;
  fullReviewRequested?: boolean;
  priorReviewedSha?: string | null;
  headSha?: string | null;
}): ReviewModeDecision {
  const prior = cleanSha(input.priorReviewedSha);
  const head = cleanSha(input.headSha);
  const action = input.eventAction?.trim() ?? "";
  if (input.fullReviewRequested) return { mode: "full", reason: `label ${REVIEW_FULL_LABEL}`, priorReviewedSha: prior };
  if (action === "opened" || action === "reopened") return { mode: "full", reason: `pull request ${action}`, priorReviewedSha: prior };
  if (action !== "synchronize") return { mode: "full", reason: action ? `event ${action}` : "no pull request event", priorReviewedSha: prior };
  if (!prior) return { mode: "full", reason: "no earlier completed review on this pull request", priorReviewedSha: null };
  if (!head) return { mode: "full", reason: "head SHA unknown", priorReviewedSha: prior };
  if (prior === head) return { mode: "full", reason: "same head as the last review (re-run)", priorReviewedSha: prior };
  return { mode: "incremental", reason: `new commits since ${prior.slice(0, 7)}`, priorReviewedSha: prior };
}

export function reviewModeFromEnv(env: Record<string, string | undefined>, headSha: string | null): ReviewModeDecision {
  return decideReviewMode({
    eventAction: env.PR_EVENT_ACTION,
    fullReviewRequested: truthy(env.REVIEW_FULL),
    priorReviewedSha: env.PRIOR_REVIEWED_SHA,
    headSha,
  });
}

export type CommitRange =
  | { ok: true; files: ScopeDiffFile[] }
  | { ok: false; reason: string };

/** GitHub compare for the new commits. Anything but a clean fast-forward is not usable. */
export async function fetchCommitRange(opts: {
  fetchImpl: typeof fetch;
  repository: string;
  token: string;
  base: string;
  head: string;
  userAgent?: string;
}): Promise<CommitRange> {
  const res = await opts.fetchImpl(`https://api.github.com/repos/${opts.repository}/compare/${opts.base}...${opts.head}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${opts.token}`,
      "User-Agent": opts.userAgent ?? "releasedesk-review-scope",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) return { ok: false, reason: `GitHub compare failed (${res.status})` };
  const body = (await res.json()) as { status?: string; files?: Array<{ filename?: string; status?: string; patch?: string }> };
  if (body.status !== "ahead") {
    return { ok: false, reason: `head is ${body.status ?? "unknown"} of ${opts.base.slice(0, 7)} (force-push or rebase)` };
  }
  const files = (body.files ?? [])
    .filter((f) => typeof f.filename === "string" && f.filename.length > 0)
    .map((f) => ({ path: f.filename!, patch: typeof f.patch === "string" ? f.patch : "", ...(f.status ? { status: f.status } : {}) }));
  if (files.length >= GITHUB_COMPARE_FILE_CAP) return { ok: false, reason: `new commits touch ${files.length}+ files (compare cap)` };
  return { ok: true, files };
}

/**
 * Files for one review run. Full: every PR file. Incremental: the new commits'
 * patches for files that are still in the PR, then the full PR patch for each
 * carried file (an open finding lives there) not already included.
 */
export function selectReviewFiles<T extends ScopeDiffFile>(input: {
  decision: ReviewModeDecision;
  headSha: string | null;
  prFiles: readonly T[];
  range?: CommitRange;
  carryPaths?: readonly string[];
}): { files: T[]; scope: ReviewScope } {
  const prByPath = new Map(input.prFiles.map((f) => [f.path, f]));
  const full = (reason: string): { files: T[]; scope: ReviewScope } => ({
    files: [...input.prFiles],
    scope: {
      schema: REVIEW_SCOPE_SCHEMA,
      mode: "full",
      reason,
      priorReviewedSha: input.decision.priorReviewedSha,
      headSha: input.headSha,
      paths: input.prFiles.map((f) => f.path),
      newCommitPaths: [],
      carriedPaths: [],
      notReviewedThisRun: 0,
    },
  });
  if (input.decision.mode === "full") return full(input.decision.reason);
  if (!input.range) return full("incremental requested but the commit range was not read");
  if (!input.range.ok) return full(`full review: ${input.range.reason}`);

  const files: T[] = [];
  const newCommitPaths: string[] = [];
  for (const f of input.range.files) {
    const pr = prByPath.get(f.path);
    if (!pr) continue; // reverted to base, or only changed by a merge from the base branch
    files.push({ ...pr, patch: f.patch });
    newCommitPaths.push(f.path);
  }
  const carriedPaths: string[] = [];
  for (const path of input.carryPaths ?? []) {
    if (newCommitPaths.includes(path) || carriedPaths.includes(path)) continue;
    const pr = prByPath.get(path);
    if (!pr) continue;
    files.push(pr);
    carriedPaths.push(path);
  }
  return {
    files,
    scope: {
      schema: REVIEW_SCOPE_SCHEMA,
      mode: "incremental",
      reason: input.decision.reason,
      priorReviewedSha: input.decision.priorReviewedSha,
      headSha: input.headSha,
      paths: files.map((f) => f.path),
      newCommitPaths,
      carriedPaths,
      notReviewedThisRun: input.prFiles.length - files.length,
    },
  };
}

/** Resolve mode, read the range if needed, and select files. The one entry point both reviewers use. */
export async function resolveReviewScope<T extends ScopeDiffFile>(opts: {
  env: Record<string, string | undefined>;
  fetchImpl: typeof fetch;
  repository: string;
  token: string;
  headSha: string | null;
  prFiles: readonly T[];
  userAgent?: string;
}): Promise<{ files: T[]; scope: ReviewScope }> {
  const decision = reviewModeFromEnv(opts.env, opts.headSha);
  const carryPaths = parseCarryPaths(opts.env.REVIEW_CARRY_PATHS);
  if (decision.mode === "full") return selectReviewFiles({ decision, headSha: opts.headSha, prFiles: opts.prFiles });
  const range = await fetchCommitRange({
    fetchImpl: opts.fetchImpl,
    repository: opts.repository,
    token: opts.token,
    base: decision.priorReviewedSha!,
    head: opts.headSha!,
    ...(opts.userAgent ? { userAgent: opts.userAgent } : {}),
  });
  return selectReviewFiles({ decision, headSha: opts.headSha, prFiles: opts.prFiles, range, carryPaths });
}

// ---------------------------------------------------------------- prior review (workflow step)

export type PriorReviewKind = "owasp-review" | "release-intel";
const HEADINGS: Record<PriorReviewKind, string> = {
  "owasp-review": "## owasp-review v1",
  "release-intel": "## release-intel v1",
};
const MACHINE_OPEN: Record<PriorReviewKind, string> = {
  "owasp-review": "<!-- owasp-review-json:v1",
  "release-intel": "<!-- release-intel-json:v1",
};

export type PriorReviewComment = { body?: string; user?: { login?: string } };

function machineJson(body: string, kind: PriorReviewKind): Record<string, unknown> | null {
  const open = body.indexOf(MACHINE_OPEN[kind]);
  if (open < 0) return null;
  const start = open + MACHINE_OPEN[kind].length;
  const end = body.indexOf("-->", start);
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(body.slice(start, end)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function botComment(comments: readonly PriorReviewComment[], kind: PriorReviewKind): Record<string, unknown> | null {
  // The workflows edit one comment in place; only GitHub Actions' own comment counts (a human can't forge one).
  for (const c of comments) {
    if (c.user?.login !== ACTIONS_BOT || typeof c.body !== "string") continue;
    if (!c.body.trimStart().startsWith(HEADINGS[kind])) continue;
    return machineJson(c.body, kind);
  }
  return null;
}

function stringsAt(list: unknown, key: string): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>)[key] : undefined))
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
}

/**
 * From the PR's comments: the last head the given reviewer completed, and every
 * file either reviewer still has a finding on (carried into the next incremental run).
 * A failed or skipped OWASP review is not a reviewed head.
 */
export function priorReviewFromComments(
  comments: readonly PriorReviewComment[],
  kind: PriorReviewKind,
): { priorReviewedSha: string | null; carryPaths: string[] } {
  const owasp = botComment(comments, "owasp-review");
  const intel = botComment(comments, "release-intel");
  const own = kind === "owasp-review" ? owasp : intel;
  let priorReviewedSha: string | null = null;
  if (own) {
    const completed = kind === "release-intel" || (own.status === "completed" && own.risk === "assessed");
    if (completed) priorReviewedSha = cleanSha(typeof own.headSha === "string" ? own.headSha : null);
  }
  const intelBlock = intel?.intel && typeof intel.intel === "object" ? (intel.intel as Record<string, unknown>) : null;
  const carry = new Set<string>([
    ...stringsAt(owasp?.failures, "path"),
    ...stringsAt(owasp?.exceptions, "path"),
    ...stringsAt(intelBlock?.groundedBlockers, "path"),
  ]);
  return { priorReviewedSha, carryPaths: [...carry].sort() };
}
