import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Finding ledger (remediation-ledger.v1).
 *
 * One ledger per request and remediation batch. It keeps a persistent id for
 * every security finding across commits, rounds and bot handoffs, so a finding
 * that comes back is the same finding (reopened), not a new one.
 *
 * The ledger is evidence for Lead and the humans. It never approves anything.
 */
export const REMEDIATION_LEDGER_SCHEMA = "remediation-ledger.v1" as const;

export const FINDING_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_STATUSES = ["open", "closed", "reopened", "deferred"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

/**
 * baseline      found by the assessment that opened the batch (the batch scope)
 * regression    first seen after a remediation round, on a path that round changed
 * pre-existing  first seen later, on a path the batch did not change, same root-cause group
 * out-of-scope  first seen later, outside the batch's paths and root causes
 */
export const FINDING_CLASSIFICATIONS = ["baseline", "regression", "pre-existing", "out-of-scope"] as const;
export type FindingClassification = (typeof FINDING_CLASSIFICATIONS)[number];

export const FINDING_SOURCES = ["security-bot", "owasp-review", "release-intel", "static", "human"] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];

const Sha = z.string().regex(/^[0-9a-f]{7,40}$/i, "commit SHA (7-40 hex)");
export const FINDING_ID = /^FND-[0-9a-f]{12}$/;
/** ISO-8601 time in the user's zone (Asia/Calcutta), as gate records use. */
export const ISO_IST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\+05:30$/;

export const LedgerEventSchema = z
  .object({
    round: z.number().int().nonnegative(),
    commitSha: Sha,
    event: z.enum(["introduced", "seen", "closed", "reopened", "deferred"]),
    source: z.enum(FINDING_SOURCES).optional(),
    note: z.string().optional(),
  })
  .strict();

export const LedgerFindingSchema = z
  .object({
    id: z.string().regex(FINDING_ID),
    fingerprint: z.string().min(1),
    title: z.string().min(1),
    severity: z.enum(FINDING_SEVERITIES),
    status: z.enum(FINDING_STATUSES),
    classification: z.enum(FINDING_CLASSIFICATIONS),
    rootCause: z.string().min(1),
    ruleId: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    sources: z.array(z.enum(FINDING_SOURCES)).min(1),
    introducedAtSha: Sha,
    introducedRound: z.number().int().nonnegative(),
    closedAtSha: Sha.nullable(),
    reopenCount: z.number().int().nonnegative(),
    deferredReason: z.string().min(1).optional(),
    /**
     * Who deferred it. Required for a deferral to count (Vishal's rule: a confirmed security
     * blocker is never let go silently). A deferred critical/high without it is treated as open.
     */
    deferral: z
      .object({
        decidedBy: z.string().min(1),
        at: z.string().regex(ISO_IST, "ISO time with +05:30"),
        verbatim: z.string().min(1),
      })
      .strict()
      .optional(),
    history: z.array(LedgerEventSchema).min(1),
  })
  .strict();
export type LedgerFinding = z.infer<typeof LedgerFindingSchema>;

export const LedgerRoundSchema = z
  .object({
    round: z.number().int().nonnegative(),
    commitSha: Sha,
    /** Prompt + completion tokens reported for this round's reviews and build. null = not reported. */
    tokensUsed: z.number().int().nonnegative().nullable(),
    changedPaths: z.array(z.string()),
    /** Weighted open critical/high score after this round (see blockingScore). */
    blockingScore: z.number().nonnegative(),
    /** Cursor/Builder tokens for this round's build, when Builder reports them. Absent/null = not reported. */
    buildTokensUsed: z.number().int().nonnegative().nullable().optional(),
    closed: z.array(z.string()),
    introduced: z.array(z.string()),
    reopened: z.array(z.string()),
    deferred: z.array(z.string()),
    /**
     * review-scope.v1 mode for this round. "incremental" means the reviewers read only
     * the new commits plus files with open findings, and this round closed nothing.
     * Absent on older rounds means the round used the full-review closure rule.
     */
    scope: z.enum(["full", "incremental"]).optional(),
  })
  .strict();
export type LedgerRound = z.infer<typeof LedgerRoundSchema>;

export const FindingLedgerSchema = z
  .object({
    schema: z.literal(REMEDIATION_LEDGER_SCHEMA),
    requestId: z.string().min(1),
    batchId: z.string().min(1),
    /** Root-cause groups and paths that define the batch. Anything else is out of scope. */
    scope: z
      .object({
        rootCauses: z.array(z.string().min(1)),
        paths: z.array(z.string().min(1)),
      })
      .strict(),
    rounds: z.array(LedgerRoundSchema),
    findings: z.array(LedgerFindingSchema),
  })
  .strict();
export type FindingLedger = z.infer<typeof FindingLedgerSchema>;

/** A finding as one reviewer reports it on one commit, before it has a ledger id. */
export const ObservedFindingSchema = z
  .object({
    title: z.string().min(1),
    severity: z.enum(FINDING_SEVERITIES),
    /** Control or rule id (OWASP control, release-intel rule, Security finding id). */
    ruleId: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    /** Root-cause group. Defaults to ruleId, then path, then title. */
    rootCause: z.string().min(1).optional(),
    source: z.enum(FINDING_SOURCES),
  })
  .strict();
export type ObservedFinding = z.infer<typeof ObservedFindingSchema>;

export const ReviewObservationSchema = z
  .object({
    round: z.number().int().nonnegative(),
    commitSha: Sha,
    findings: z.array(ObservedFindingSchema),
    /** Paths the remediation round changed (empty on round 0). */
    changedPaths: z.array(z.string()).default([]),
    /** Builder's reported Cursor build tokens for this round (build-result buildTokensUsed). */
    buildTokensUsed: z.number().int().nonnegative().nullable().optional(),
    /**
     * Paths every reviewer in this observation actually read. A finding is closed
     * only when its path was covered and nobody reported it. A truncated diff
     * (release-intel 19/56 files) never closes findings on the files it skipped.
     */
    coveredPaths: z.array(z.string()).default([]),
    /** true only when every reviewer saw the whole diff. */
    coverageComplete: z.boolean().default(false),
    /**
     * review-scope.v1 mode. "incremental" closes nothing, including by absence,
     * even when coverageComplete is true or coveredPaths lists the file.
     * Absent means a full review (the closure rule below).
     */
    scope: z.enum(["full", "incremental"]).optional(),
    tokensUsed: z.number().int().nonnegative().nullable().default(null),
  })
  .strict();
export type ReviewObservation = z.input<typeof ReviewObservationSchema>;

export const SEVERITY_WEIGHT: Record<FindingSeverity, number> = {
  critical: 8,
  high: 4,
  medium: 0,
  low: 0,
  info: 0,
};

export function isBlockingSeverity(severity: FindingSeverity): boolean {
  return severity === "critical" || severity === "high";
}

export function isActive(finding: Pick<LedgerFinding, "status">): boolean {
  return finding.status === "open" || finding.status === "reopened";
}

function normalisePath(path: string | undefined): string {
  return (path ?? "").trim().replace(/^\.\//, "").replace(/:\d+(?::\d+)?$/, "");
}

function normaliseText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function rootCauseOf(finding: ObservedFinding): string {
  return finding.rootCause ?? finding.ruleId ?? (normalisePath(finding.path) || normaliseText(finding.title));
}

/**
 * Stable fingerprint. Line numbers and the reviewer are left out on purpose:
 * lines move between commits and two reviewers reporting the same problem are
 * one finding.
 */
export function fingerprintFinding(finding: ObservedFinding): string {
  const key = [
    rootCauseOf(finding),
    finding.ruleId ?? "",
    normalisePath(finding.path),
    finding.ruleId ? "" : normaliseText(finding.title),
  ].join("|");
  return createHash("sha256").update(key).digest("hex");
}

export function findingIdFor(fingerprint: string): string {
  return `FND-${fingerprint.slice(0, 12)}`;
}

export function blockingScore(findings: readonly LedgerFinding[]): number {
  return findings.filter(isActive).reduce((sum, f) => sum + SEVERITY_WEIGHT[f.severity], 0);
}

export function createLedger(input: {
  requestId: string;
  batchId: string;
  rootCauses?: string[];
  paths?: string[];
}): FindingLedger {
  return {
    schema: REMEDIATION_LEDGER_SCHEMA,
    requestId: input.requestId,
    batchId: input.batchId,
    scope: { rootCauses: [...(input.rootCauses ?? [])], paths: [...(input.paths ?? [])] },
    rounds: [],
    findings: [],
  };
}

function maxSeverity(a: FindingSeverity, b: FindingSeverity): FindingSeverity {
  return FINDING_SEVERITIES.indexOf(a) <= FINDING_SEVERITIES.indexOf(b) ? a : b;
}

function classifyNew(
  ledger: FindingLedger,
  round: number,
  finding: ObservedFinding,
  changedPaths: ReadonlySet<string>,
): FindingClassification {
  if (round === 0 || ledger.rounds.length === 0) return "baseline";
  const path = normalisePath(finding.path);
  if (path && changedPaths.has(path)) return "regression";
  const cause = rootCauseOf(finding);
  if (ledger.scope.rootCauses.includes(cause) || (path && ledger.scope.paths.includes(path))) {
    return "pre-existing";
  }
  return "out-of-scope";
}

/**
 * Fold one review observation into the ledger. Pure: returns a new ledger.
 *
 * - Same fingerprint as an active finding: "seen" (dedup, severity keeps the max).
 * - Same fingerprint as a closed finding: reopened (counts as a regression).
 * - New fingerprint: introduced, classified against the batch scope.
 * - Active finding not reported on a covered path: closed at this SHA.
 * - Active finding on a path no reviewer covered: stays open (no silent close).
 * - scope "incremental": record what was reported, and close nothing. Silence on a
 *   file this run re-read is not evidence the finding is gone. A full review
 *   (scope omitted or "full") still closes under the rule above.
 */
export function recordObservation(ledger: FindingLedger, raw: ReviewObservation): FindingLedger {
  const obs = ReviewObservationSchema.parse(raw);
  const prior = FindingLedgerSchema.parse(ledger);
  if (prior.rounds.some((r) => r.round === obs.round)) {
    throw new Error(`Round ${obs.round} is already in the ledger. Rounds are append-only.`);
  }
  const lastRound = prior.rounds[prior.rounds.length - 1];
  if (lastRound && obs.round < lastRound.round) {
    throw new Error(`Round ${obs.round} is older than round ${lastRound.round}.`);
  }
  const expected = lastRound ? lastRound.round + 1 : 0;
  if (obs.round !== expected) {
    throw new Error(`Round ${obs.round} skips ahead: the next round is ${expected}. Rounds are monotonic (last + 1).`);
  }

  const changed = new Set(obs.changedPaths.map(normalisePath));
  const covered = new Set(obs.coveredPaths.map(normalisePath));
  const findings = prior.findings.map((f) => ({ ...f, sources: [...f.sources], history: [...f.history] }));
  const byFingerprint = new Map(findings.map((f) => [f.fingerprint, f]));
  const seenThisRound = new Set<string>();
  const introduced: string[] = [];
  const reopened: string[] = [];
  const closed: string[] = [];
  const deferred: string[] = [];

  const scope = {
    rootCauses: [...prior.scope.rootCauses],
    paths: [...prior.scope.paths],
  };

  for (const item of obs.findings) {
    const fingerprint = fingerprintFinding(item);
    if (seenThisRound.has(fingerprint)) {
      const existing = byFingerprint.get(fingerprint)!;
      if (!existing.sources.includes(item.source)) existing.sources.push(item.source);
      existing.severity = maxSeverity(existing.severity, item.severity);
      continue;
    }
    seenThisRound.add(fingerprint);
    const existing = byFingerprint.get(fingerprint);
    if (existing) {
      if (!existing.sources.includes(item.source)) existing.sources.push(item.source);
      existing.severity = maxSeverity(existing.severity, item.severity);
      if (existing.status === "closed") {
        existing.status = "reopened";
        existing.reopenCount += 1;
        existing.closedAtSha = null;
        existing.history.push({ round: obs.round, commitSha: obs.commitSha, event: "reopened", source: item.source });
        reopened.push(existing.id);
      } else {
        existing.history.push({ round: obs.round, commitSha: obs.commitSha, event: "seen", source: item.source });
      }
      continue;
    }
    const classification = classifyNew(prior, obs.round, item, changed);
    const id = findingIdFor(fingerprint);
    const rootCause = rootCauseOf(item);
    const path = normalisePath(item.path);
    const created: LedgerFinding = {
      id,
      fingerprint,
      title: item.title,
      severity: item.severity,
      status: classification === "out-of-scope" ? "deferred" : "open",
      classification,
      rootCause,
      ...(item.ruleId ? { ruleId: item.ruleId } : {}),
      ...(path ? { path } : {}),
      sources: [item.source],
      introducedAtSha: obs.commitSha,
      introducedRound: obs.round,
      closedAtSha: null,
      reopenCount: 0,
      ...(classification === "out-of-scope"
        ? { deferredReason: "Outside the batch scope. Lead opens a new batch or the human accepts the risk." }
        : {}),
      history: [{ round: obs.round, commitSha: obs.commitSha, event: "introduced", source: item.source }],
    };
    if (classification === "out-of-scope") {
      created.history.push({ round: obs.round, commitSha: obs.commitSha, event: "deferred" });
      deferred.push(id);
    }
    if (classification === "baseline") {
      if (!scope.rootCauses.includes(rootCause)) scope.rootCauses.push(rootCause);
      if (path && !scope.paths.includes(path)) scope.paths.push(path);
    }
    findings.push(created);
    byFingerprint.set(fingerprint, created);
    introduced.push(id);
  }

  // An incremental review never closes by silence, even if the caller claims the path was read.
  if (obs.scope !== "incremental") {
    for (const f of findings) {
      if (!isActive(f) || seenThisRound.has(f.fingerprint)) continue;
      const pathCovered = obs.coverageComplete || (f.path !== undefined && covered.has(f.path));
      if (!pathCovered) continue;
      f.status = "closed";
      f.closedAtSha = obs.commitSha;
      f.history.push({ round: obs.round, commitSha: obs.commitSha, event: "closed" });
      closed.push(f.id);
    }
  }

  const next: FindingLedger = {
    ...prior,
    scope,
    findings,
    rounds: [
      ...prior.rounds,
      {
        round: obs.round,
        commitSha: obs.commitSha,
        tokensUsed: obs.tokensUsed,
        changedPaths: [...changed],
        blockingScore: blockingScore(findings),
        ...(obs.buildTokensUsed !== undefined ? { buildTokensUsed: obs.buildTokensUsed } : {}),
        closed,
        introduced,
        reopened,
        deferred,
        ...(obs.scope ? { scope: obs.scope } : {}),
      },
    ],
  };
  return FindingLedgerSchema.parse(next);
}

/** Names that are never a human decision-maker (teammate slugs, sub-agents, the Log). */
const NOT_HUMAN = new Set([
  "lead",
  "change-analyst",
  "standards",
  "security",
  "builder",
  "intake",
  "log",
  "release-desk-log",
  "coding",
  "testing",
  "review",
  "grok",
  "system",
]);

/** Lead may defer a finding only on a recorded human decision; the note carries it. */
export function deferFinding(
  ledger: FindingLedger,
  findingId: string,
  input: {
    round: number;
    commitSha: string;
    reason: string;
    /** The human who typed the deferral in the owning bot's chat (never a bot slug). */
    decidedBy: string;
    /** ISO time with +05:30. */
    at: string;
    /** The human's reply, verbatim. */
    verbatim: string;
  },
): FindingLedger {
  const prior = FindingLedgerSchema.parse(ledger);
  const target = prior.findings.find((f) => f.id === findingId);
  if (!target) throw new Error(`Unknown finding ${findingId}`);
  if (!input.reason.trim()) throw new Error("A deferral needs a reason.");
  const by = (input.decidedBy ?? "").trim();
  if (!by || NOT_HUMAN.has(by.toLowerCase())) {
    throw new Error("A deferral needs the human who decided it (decidedBy). A bot, sub-agent or empty name can't defer a finding.");
  }
  if (!ISO_IST.test(input.at ?? "")) throw new Error("A deferral needs the decision time as ISO-8601 with +05:30.");
  if (!(input.verbatim ?? "").trim()) throw new Error("A deferral needs the human's reply verbatim.");
  return FindingLedgerSchema.parse({
    ...prior,
    findings: prior.findings.map((f) =>
      f.id === findingId
        ? {
            ...f,
            status: "deferred",
            deferredReason: input.reason,
            deferral: { decidedBy: by, at: input.at, verbatim: input.verbatim },
            history: [
              ...f.history,
              { round: input.round, commitSha: input.commitSha, event: "deferred", note: `${input.at} | ${by} | verbatim: ${input.verbatim}` },
            ],
          }
        : f,
    ),
  });
}

export function groupByRootCause(findings: readonly LedgerFinding[]): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const f of findings) {
    (groups[f.rootCause] ??= []).push(f.id);
  }
  return groups;
}

export function totalTokens(ledger: FindingLedger): { total: number; unreportedRounds: number[]; buildUnreportedRounds: number[] } {
  let total = 0;
  const unreportedRounds: number[] = [];
  const buildUnreportedRounds: number[] = [];
  for (const r of ledger.rounds) {
    if (r.tokensUsed === null) unreportedRounds.push(r.round);
    else total += r.tokensUsed;
    if (typeof r.buildTokensUsed === "number") total += r.buildTokensUsed;
    else if (r.round >= 1) buildUnreportedRounds.push(r.round);
  }
  return { total, unreportedRounds, buildUnreportedRounds };
}
