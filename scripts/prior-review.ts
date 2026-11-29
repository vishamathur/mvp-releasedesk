#!/usr/bin/env npx tsx
/**
 * Workflow step for incremental review. Reads the PR's comments, takes only the
 * `## owasp-review v1` / `## release-intel v1` comments written by github-actions[bot],
 * and prints GitHub step outputs:
 *   sha=<last head this reviewer completed, or empty>
 *   carry_paths=<JSON array of files either reviewer still has a finding on>
 *
 *   tsx scripts/prior-review.ts --kind owasp-review|release-intel >> "$GITHUB_OUTPUT"
 *
 * Needs GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER. A GitHub error exits 1 (fail visibly).
 * Never prints a token.
 */
import { pathToFileURL } from "node:url";
import { priorReviewFromComments, type PriorReviewComment, type PriorReviewKind } from "../packages/releasedesk-core/src/review-scope.ts";

const COMMENT_PAGES = 10;

export async function priorReviewOutputs(opts: {
  kind: PriorReviewKind;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const token = opts.env.GITHUB_TOKEN?.trim();
  const repository = opts.env.GITHUB_REPOSITORY?.trim();
  const pr = Number(opts.env.PR_NUMBER);
  if (!token || !repository || !Number.isInteger(pr) || pr <= 0) {
    throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY and PR_NUMBER are required");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const comments: PriorReviewComment[] = [];
  for (let page = 1; page <= COMMENT_PAGES; page += 1) {
    const res = await fetchImpl(`https://api.github.com/repos/${repository}/issues/${pr}/comments?per_page=100&page=${page}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "releasedesk-prior-review",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!res.ok) throw new Error(`GitHub comments request failed (${res.status}) on page ${page}`);
    const batch = (await res.json()) as PriorReviewComment[];
    if (!Array.isArray(batch)) throw new Error("GitHub comments response was not an array");
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  const prior = priorReviewFromComments(comments, opts.kind);
  return `sha=${prior.priorReviewedSha ?? ""}\ncarry_paths=${JSON.stringify(prior.carryPaths)}\n`;
}

function kindArg(argv: readonly string[]): PriorReviewKind {
  const i = argv.indexOf("--kind");
  const value = i >= 0 ? argv[i + 1] : undefined;
  if (value !== "owasp-review" && value !== "release-intel") throw new Error("--kind owasp-review|release-intel is required");
  return value;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(entry!).href;
}

if (isDirectRun()) {
  Promise.resolve()
    .then(() => priorReviewOutputs({ kind: kindArg(process.argv.slice(2)), env: process.env }))
    .then((out) => process.stdout.write(out))
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : "prior review lookup failed"}\n`);
      process.exitCode = 1;
    });
}
