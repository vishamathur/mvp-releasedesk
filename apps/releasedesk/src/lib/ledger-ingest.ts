import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import {
  attachDecision,
  createLedger,
  decideRemediation,
  ingestPrReviews,
  recordObservation,
  remediationLogEntries,
  type FindingLedger,
  type RemediationDecision,
  type RemediationLogEntry,
} from "@releasedesk/core/remediation";
import { fetchPullRequestFiles } from "./release-intel-diff";
import { LEDGER_DIR_ENV, ledgerFile, readLedger, resolveLedgerDir, type LedgerIngestEnv } from "./ledger-store";

export { LEDGER_DIR_ENV, ledgerFile, listLedgers, readLedger, resolveLedgerDir, type LedgerIngestEnv } from "./ledger-store";

/**
 * Ledger ingest from GitHub: read the PR head, its changed files, and the
 * `## owasp-review v1` and `## release-intel v1` comments posted by GitHub
 * Actions, fold them into the request's finding ledger, apply the policy, and
 * return the Release Desk Log entry for the round. Real GitHub calls only; a
 * missing token or ledger directory is an error.
 */
const ACTIONS_BOT = "github-actions[bot]";
const COMMENT_PAGES = 10;
const OWASP_HEADING = "## owasp-review v1";
const INTEL_HEADING = "## release-intel v1";





function headers(token: string) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "releasedesk-ledger-ingest",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

type GithubComment = { body?: string; updated_at?: string; user?: { login?: string } };

/** Latest comment with the heading, written by GitHub Actions only (a human can't forge a review). */
export function pickReviewComment(comments: readonly GithubComment[], heading: string): string | null {
  const matching = comments
    .filter((c) => c.user?.login === ACTIONS_BOT && typeof c.body === "string" && c.body.trimStart().startsWith(heading))
    .sort((a, b) => (a.updated_at ?? "").localeCompare(b.updated_at ?? ""));
  return matching.at(-1)?.body ?? null;
}

export async function fetchPrReviewInputs(opts: {
  fetchImpl: typeof fetch;
  repository: string;
  pullRequest: number;
  token: string;
}): Promise<{ headSha: string; prFiles: string[]; apiPageCapHit: boolean; owaspBody: string | null; releaseIntelBody: string | null }> {
  const base = `https://api.github.com/repos/${opts.repository}`;
  const pullRes = await opts.fetchImpl(`${base}/pulls/${opts.pullRequest}`, { headers: headers(opts.token) });
  if (!pullRes.ok) throw new Error(`GitHub pull request request failed (${pullRes.status})`);
  const pull = (await pullRes.json()) as { head?: { sha?: string } };
  const headSha = pull.head?.sha?.trim().toLowerCase();
  if (!headSha || !/^[0-9a-f]{40}$/.test(headSha)) throw new Error("GitHub did not return the PR head SHA");

  const listed = await fetchPullRequestFiles(opts);
  const comments: GithubComment[] = [];
  for (let page = 1; page <= COMMENT_PAGES; page += 1) {
    const res = await opts.fetchImpl(`${base}/issues/${opts.pullRequest}/comments?per_page=100&page=${page}`, {
      headers: headers(opts.token),
    });
    if (!res.ok) throw new Error(`GitHub comments request failed (${res.status}) on page ${page}`);
    const batch = (await res.json()) as GithubComment[];
    if (!Array.isArray(batch)) throw new Error("GitHub comments response was not an array");
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  return {
    headSha,
    prFiles: listed.files.map((f) => f.path),
    apiPageCapHit: listed.apiPageCapHit,
    owaspBody: pickReviewComment(comments, OWASP_HEADING),
    releaseIntelBody: pickReviewComment(comments, INTEL_HEADING),
  };
}

export async function fetchChangedPaths(opts: {
  fetchImpl: typeof fetch;
  repository: string;
  token: string;
  base: string;
  head: string;
}): Promise<string[]> {
  const res = await opts.fetchImpl(`https://api.github.com/repos/${opts.repository}/compare/${opts.base}...${opts.head}`, {
    headers: headers(opts.token),
  });
  if (!res.ok) throw new Error(`GitHub compare request failed (${res.status})`);
  const body = (await res.json()) as { files?: Array<{ filename?: string }> };
  return (body.files ?? []).map((f) => f.filename).filter((f): f is string => typeof f === "string" && f.length > 0);
}

export type LedgerIngestResult = {
  ledgerPath: string;
  headSha: string;
  decision: RemediationDecision;
  logEntry: RemediationLogEntry;
  skipped: Array<{ source: string; reason: string }>;
  gaps: string[];
};

export async function runLedgerIngest(input: {
  requestId: string;
  pullRequest: number;
  round: number;
  repository?: string;
  batchId?: string;
  tokenBudget?: number;
  env?: LedgerIngestEnv;
  fetchImpl?: typeof fetch;
}): Promise<LedgerIngestResult> {
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  const token = env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim();
  if (!token) throw new Error("GH_TOKEN or GITHUB_TOKEN is required to read the pull request");
  const dir = resolveLedgerDir(env);
  if (!dir) throw new Error(`Set ${LEDGER_DIR_ENV} to the folder that holds the finding ledgers`);
  if (!Number.isInteger(input.round) || input.round < 0) throw new Error("round must be an integer >= 0");
  const repository = input.repository ?? (env.GITHUB_REPOSITORY?.trim() || "vishamathur/mvp-releasedesk");
  const file = ledgerFile(dir, input.requestId);

  const prior = readLedger(file);
  if (!prior && input.round !== 0) throw new Error(`No ledger for ${input.requestId}. Ingest round 0 first.`);
  if (prior?.rounds.some((r) => r.round === input.round)) throw new Error(`Round ${input.round} is already in the ledger.`);

  const pr = await fetchPrReviewInputs({ fetchImpl, repository, pullRequest: input.pullRequest, token });
  const previous = prior?.rounds.at(-1);
  if (previous && previous.commitSha.toLowerCase() === pr.headSha) {
    throw new Error(`PR head ${pr.headSha.slice(0, 7)} is the same commit as round ${previous.round}. No new round to record.`);
  }
  const changedPaths =
    input.round > 0 && previous
      ? await fetchChangedPaths({ fetchImpl, repository, token, base: previous.commitSha, head: pr.headSha })
      : [];

  const ingested = ingestPrReviews({
    round: input.round,
    commitSha: pr.headSha,
    prFiles: pr.prFiles,
    changedPaths,
    owaspCommentBody: pr.owaspBody,
    releaseIntelCommentBody: pr.releaseIntelBody,
  });
  if ((ingested.observation.reviewers ?? []).length === 0) {
    throw new Error(
      `No review on ${pr.headSha.slice(0, 7)} to ingest: ${ingested.skipped.map((s) => `${s.source}: ${s.reason}`).join("; ")}`,
    );
  }
  const gaps = pr.apiPageCapHit ? [...ingested.gaps, "GitHub file list hit its page cap; coverage is partial"] : ingested.gaps;

  let ledger =
    prior ??
    createLedger({
      requestId: input.requestId,
      batchId: input.batchId ?? "B1",
      ...(input.tokenBudget !== undefined ? { tokenBudget: input.tokenBudget } : {}),
    });
  ledger = recordObservation(ledger, ingested.observation);
  const decision = decideRemediation({ ledger });
  ledger = attachDecision(ledger, decision);

  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);

  const [logEntry] = remediationLogEntries(ledger, input.round);
  if (!logEntry) throw new Error("Internal: no log entry for the recorded round");
  return { ledgerPath: file, headSha: pr.headSha, decision, logEntry, skipped: ingested.skipped, gaps };
}

