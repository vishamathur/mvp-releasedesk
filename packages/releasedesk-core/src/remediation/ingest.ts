import { z } from "zod";
import { parseOwaspReviewComment } from "../owasp-review/comment.js";
import type { OwaspReviewReport } from "../owasp-review/types.js";
import type { FindingSeverity, ObservedFinding, ReviewObservation, ReviewerCoverage } from "./ledger.js";

/**
 * Ledger ingest: turn the OWASP review and Grok release-intel PR comments into
 * ledger observations. Pure (no network). Coverage is taken from what each
 * reviewer reports it actually read; a file it did not read can't close a finding.
 */

export const RELEASE_INTEL_COMMENT_HEADING = "## release-intel v1";
export const RELEASE_INTEL_JSON_OPEN = "<!-- release-intel-json:v1";
const JSON_CLOSE = "-->";

const SEVERITY = z.enum(["low", "medium", "high", "critical"]);

const ReleaseIntelMachineSchema = z
  .object({
    schema: z.string(),
    headSha: z.string().nullable(),
    filesTotal: z.number().int().nonnegative(),
    filesSent: z.number().int().nonnegative(),
    diffTruncated: z.boolean(),
    apiPageCapHit: z.boolean().optional(),
    /** Files sent whole (release-intel.v2 from 29 Nov 2026). Absent on older comments. */
    filesRead: z.array(z.string()).optional(),
    /** File cut by the diff budget. Counts as not read. */
    filesPartial: z.array(z.string()).optional(),
    /** review-scope.v1. Incremental reports close nothing. Absent = full. */
    reviewScope: z.object({ mode: z.enum(["full", "incremental"]), paths: z.array(z.string()) }).passthrough().optional(),
    intel: z
      .object({
        groundedBlockers: z
          .array(z.object({ path: z.string().min(1), line: z.number(), evidence: z.string(), severity: SEVERITY }).passthrough())
          .optional(),
        telemetry: z
          .object({
            promptTokens: z.number().nullable().optional(),
            completionTokens: z.number().nullable().optional(),
            totalTokens: z.number().nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();
export type ReleaseIntelMachineReport = z.infer<typeof ReleaseIntelMachineSchema>;

export type ParsedReview<T> = { ok: true; report: T } | { ok: false; reason: string };

export function parseReleaseIntelMachineBlock(body: string): ParsedReview<ReleaseIntelMachineReport> {
  if (!body.trimStart().startsWith(RELEASE_INTEL_COMMENT_HEADING)) {
    return { ok: false, reason: "not a release-intel v1 comment" };
  }
  const open = body.indexOf(RELEASE_INTEL_JSON_OPEN);
  if (open < 0) return { ok: false, reason: "machine block is missing" };
  const start = open + RELEASE_INTEL_JSON_OPEN.length;
  const end = body.indexOf(JSON_CLOSE, start);
  if (end < 0) return { ok: false, reason: "machine block is not closed" };
  let raw: unknown;
  try {
    raw = JSON.parse(body.slice(start, end));
  } catch {
    return { ok: false, reason: "machine block is not valid JSON" };
  }
  const parsed = ReleaseIntelMachineSchema.safeParse(raw);
  return parsed.success ? { ok: true, report: parsed.data } : { ok: false, reason: "machine block failed schema validation" };
}

export function parseOwaspMachineBlock(body: string): ParsedReview<OwaspReviewReport> {
  return parseOwaspReviewComment(body);
}

function tokensFrom(t: { promptTokens?: number | null; completionTokens?: number | null; totalTokens?: number | null } | null | undefined): number | null {
  if (!t) return null;
  if (typeof t.totalTokens === "number") return Math.round(t.totalTokens);
  if (typeof t.promptTokens === "number" && typeof t.completionTokens === "number") {
    return Math.round(t.promptTokens + t.completionTokens);
  }
  return null;
}

export type ReviewerIngest = {
  findings: ObservedFinding[];
  coverage: ReviewerCoverage;
  headSha: string | null;
};

/**
 * OWASP: findings are `failures[]` (ruleId = control id, root cause = control).
 * Coverage is per selected control on the paths that control was reviewed on.
 * A failed or skipped review reads nothing and finds nothing (never a pass).
 */
export function ingestOwaspReport(report: OwaspReviewReport, prFiles: readonly string[]): ReviewerIngest {
  const assessed = report.status === "completed" && report.risk === "assessed";
  const findings: ObservedFinding[] = assessed
    ? report.failures.map((f) => ({
        title: `${f.id} at ${f.path}`,
        severity: f.severity as FindingSeverity,
        ruleId: f.id,
        path: f.path,
        rootCause: f.id,
        source: "owasp-review" as const,
      }))
    : [];
  const wholeDiff = !report.diffTruncated && report.filesSent === report.filesTotal && report.filesTotal === prFiles.length;
  const ruleReadPaths: Record<string, string[]> = {};
  if (assessed) {
    for (const control of report.controls) {
      if (!control.selected) continue;
      ruleReadPaths[control.id] = control.paths.length > 0 ? [...control.paths] : wholeDiff ? [...prFiles] : [];
    }
  }
  const readPaths = [...new Set(Object.values(ruleReadPaths).flat())].sort();
  const incremental = report.reviewScope?.mode === "incremental";
  return {
    findings,
    headSha: report.headSha,
    coverage: {
      source: "owasp-review",
      filesTotal: report.filesTotal,
      filesSent: assessed ? report.filesSent : 0,
      // An incremental run reads only the new commits and carried files: it closes nothing.
      readPaths: incremental ? [] : readPaths,
      partialPaths: [],
      checkedRuleIds: assessed ? [...report.selectedControlIds] : [],
      ruleReadPaths: incremental ? {} : ruleReadPaths,
      complete: false, // OWASP checks selected controls only; it is never whole-diff coverage for every rule.
      tokensUsed: tokensFrom(report.telemetry),
      ...(incremental ? { scope: "incremental" as const, reviewedPaths: readPaths } : {}),
    },
  };
}

/**
 * Release-intel: findings are grounded blockers (root cause = the file). Coverage
 * is `filesRead` when the report lists it; an older report that was not truncated
 * read every PR file; an older truncated report has unknown coverage and reads nothing.
 */
export function ingestReleaseIntelReport(report: ReleaseIntelMachineReport, prFiles: readonly string[]): ReviewerIngest {
  const findings: ObservedFinding[] = (report.intel.groundedBlockers ?? []).map((b) => ({
    title: `release-intel blocker at ${b.path}`,
    severity: b.severity,
    ruleId: "release-intel",
    path: b.path,
    rootCause: `file:${b.path}`,
    source: "release-intel" as const,
  }));
  const truncated = report.diffTruncated || report.apiPageCapHit === true;
  const whole = !truncated && report.filesSent === report.filesTotal && report.filesTotal === prFiles.length;
  const incremental = report.reviewScope?.mode === "incremental";
  const readPaths = report.filesRead ? [...report.filesRead] : whole && !incremental ? [...prFiles] : [];
  return {
    findings,
    headSha: report.headSha,
    coverage: {
      source: "release-intel",
      filesTotal: report.filesTotal,
      filesSent: report.filesSent,
      // An incremental run reads only the new commits and carried files: it closes nothing.
      readPaths: incremental ? [] : readPaths.sort(),
      partialPaths: [...(report.filesPartial ?? [])],
      checkedRuleIds: null,
      complete: whole && !incremental,
      tokensUsed: tokensFrom(report.intel.telemetry ?? null),
      ...(incremental ? { scope: "incremental" as const, reviewedPaths: readPaths.sort() } : {}),
    },
  };
}

function sameSha(a: string | null, b: string): boolean {
  if (!a) return false;
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

export type PrReviewIngestResult = {
  observation: ReviewObservation;
  /** Reviewer comments that were not used, and why (another SHA, missing, unparseable). */
  skipped: Array<{ source: "owasp-review" | "release-intel"; reason: string }>;
  /** Coverage gaps worth showing: "release-intel read 19 of 56 files". */
  gaps: string[];
};

/**
 * Build one ledger observation for a PR head from the two review comments.
 * A report for another SHA is skipped, never used as if it were this one.
 */
export function ingestPrReviews(input: {
  round: number;
  commitSha: string;
  prFiles: readonly string[];
  changedPaths?: readonly string[];
  owaspCommentBody?: string | null;
  releaseIntelCommentBody?: string | null;
}): PrReviewIngestResult {
  const skipped: PrReviewIngestResult["skipped"] = [];
  const parts: ReviewerIngest[] = [];

  if (input.owaspCommentBody) {
    const parsed = parseOwaspMachineBlock(input.owaspCommentBody);
    if (!parsed.ok) skipped.push({ source: "owasp-review", reason: parsed.reason });
    else if (!sameSha(parsed.report.headSha, input.commitSha)) {
      skipped.push({ source: "owasp-review", reason: `report is for ${parsed.report.headSha ?? "no SHA"}, not ${input.commitSha}` });
    } else parts.push(ingestOwaspReport(parsed.report, input.prFiles));
  } else skipped.push({ source: "owasp-review", reason: "no owasp-review comment" });

  if (input.releaseIntelCommentBody) {
    const parsed = parseReleaseIntelMachineBlock(input.releaseIntelCommentBody);
    if (!parsed.ok) skipped.push({ source: "release-intel", reason: parsed.reason });
    else if (!sameSha(parsed.report.headSha, input.commitSha)) {
      skipped.push({ source: "release-intel", reason: `report is for ${parsed.report.headSha ?? "no SHA"}, not ${input.commitSha}` });
    } else parts.push(ingestReleaseIntelReport(parsed.report, input.prFiles));
  } else skipped.push({ source: "release-intel", reason: "no release-intel comment" });

  const gaps: string[] = [];
  for (const p of parts) {
    const c = p.coverage;
    if (c.scope === "incremental") {
      gaps.push(`${c.source} reviewed incrementally (${c.reviewedPaths?.length ?? 0} file(s)); it closes nothing this round`);
      continue;
    }
    if (c.source === "release-intel" && !c.complete) {
      gaps.push(
        c.readPaths.length > 0
          ? `release-intel read ${c.readPaths.length} of ${input.prFiles.length} files whole (${c.filesSent}/${c.filesTotal} sent)`
          : `release-intel sent ${c.filesSent} of ${c.filesTotal} files and did not list them; it closes nothing this round`,
      );
    }
    if (c.source === "owasp-review") {
      const unread = input.prFiles.filter((f) => !c.readPaths.includes(f));
      if (unread.length > 0) gaps.push(`owasp-review did not review ${unread.length} of ${input.prFiles.length} files under any selected control`);
    }
  }

  return {
    observation: {
      round: input.round,
      commitSha: input.commitSha,
      findings: parts.flatMap((p) => p.findings),
      changedPaths: [...(input.changedPaths ?? [])],
      reviewers: parts.map((p) => p.coverage),
    },
    skipped,
    gaps,
  };
}
