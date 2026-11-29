import { z } from "zod";
import {
  FINDING_SOURCES,
  FindingLedgerSchema,
  blockingScore,
  groupByRootCause,
  isActive,
  isBlockingSeverity,
  totalTokens,
  type FindingLedger,
  type LedgerFinding,
} from "./ledger.js";

/**
 * Remediation Controller policy (remediation-policy.v1).
 *
 * Deterministic rules Lead applies before it sends a request back to build.
 * No model call, no randomness: the same ledger and inputs give the same decision.
 *
 * The policy can stop autonomous remediation. It can never pass Security:
 * every decision carries autoPass false and both human gates stay required.
 * Hitting a limit means stop and escalate to the human, never "good enough".
 */
export const REMEDIATION_POLICY_SCHEMA = "remediation-policy.v1" as const;

export const RemediationPolicyConfigSchema = z
  .object({
    /** Autonomous build rounds per batch before mandatory escalation. Hard ceiling 3. */
    maxAutonomousRounds: z.number().int().min(1).max(3).default(3),
    /** Prompt + completion tokens for the whole request (reviews + build). */
    tokenBudget: z.number().int().positive().default(1_000_000),
    /** Rule ids that must be fixed even at low severity (e.g. hard-coded secrets). */
    alwaysFixRuleIds: z.array(z.string().min(1)).default(["X01"]),
  })
  .strict();
export type RemediationPolicyConfig = z.infer<typeof RemediationPolicyConfigSchema>;

export const DEFAULT_REMEDIATION_POLICY: RemediationPolicyConfig = RemediationPolicyConfigSchema.parse({});

export const ReviewerVerdictSchema = z
  .object({
    reviewer: z.enum(FINDING_SOURCES),
    commitSha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    verdict: z.enum(["pass", "blocking"]),
    /** Ledger ids this reviewer says block the release. */
    blockingFindingIds: z.array(z.string()).default([]),
    /** false when the reviewer saw only part of the diff (a truncated diff budget). */
    coverageComplete: z.boolean(),
  })
  .strict();
export type ReviewerVerdict = z.input<typeof ReviewerVerdictSchema>;

export const REMEDIATION_ACTIONS = ["remediate", "adjudicate", "escalate", "await-human-gate"] as const;
export type RemediationAction = (typeof REMEDIATION_ACTIONS)[number];

export const REMEDIATION_REASON_CODES = [
  "security_regression",
  "budget_exhausted",
  "iteration_cap",
  "no_progress",
  "out_of_scope_blocker",
  "reviewer_disagreement",
  "blocking_findings_open",
  "medium_needs_risk_decision",
  "low_to_backlog",
  "coverage_incomplete",
  "tokens_unreported",
  "no_blocking_findings",
] as const;
export type RemediationReasonCode = (typeof REMEDIATION_REASON_CODES)[number];

/** Reasons that stop autonomous remediation and go to the human. */
export const STOP_REASON_CODES: readonly RemediationReasonCode[] = [
  "security_regression",
  "budget_exhausted",
  "iteration_cap",
  "no_progress",
  "out_of_scope_blocker",
];

export type RemediationReason = {
  code: RemediationReasonCode;
  detail: string;
  findingIds?: string[];
};

export type RemediationDecision = {
  schema: typeof REMEDIATION_POLICY_SCHEMA;
  requestId: string;
  batchId: string;
  action: RemediationAction;
  /** Never true. The policy cannot pass Security. */
  autoPass: false;
  /** Always true: a human types security-compliance-approval. */
  humanSecurityGateRequired: true;
  /** Always true: a human types the release go/no-go. */
  humanReleaseGateRequired: true;
  /** true only when action is remediate. */
  builderDispatchAllowed: boolean;
  /** The round Builder would run next (1-based). */
  nextRound: number;
  roundsCompleted: number;
  maxAutonomousRounds: number;
  tokens: { used: number; budget: number; remaining: number; unreportedRounds: number[] };
  blockingScore: number;
  previousBlockingScore: number | null;
  /** Builder work, one entry per root cause. Builder must not touch anything else. */
  remediationBatches: Array<{ rootCause: string; findingIds: string[] }>;
  blockingFindingIds: string[];
  riskDecisionFindingIds: string[];
  backlogFindingIds: string[];
  deferredFindingIds: string[];
  reasons: RemediationReason[];
  /** One line Lead sends Vishal when action is escalate or adjudicate. */
  escalation: { to: "human"; gate: "security-compliance-approval"; message: string } | null;
};

function mustFix(f: LedgerFinding, config: RemediationPolicyConfig): boolean {
  if (isBlockingSeverity(f.severity)) return true;
  return f.ruleId !== undefined && config.alwaysFixRuleIds.includes(f.ruleId);
}

function ids(findings: readonly LedgerFinding[]): string[] {
  return findings.map((f) => f.id).sort();
}

export function decideRemediation(input: {
  ledger: FindingLedger;
  config?: Partial<RemediationPolicyConfig>;
  /** Reviewer verdicts on the current head SHA. */
  reviews?: ReviewerVerdict[];
}): RemediationDecision {
  const ledger = FindingLedgerSchema.parse(input.ledger);
  const config = RemediationPolicyConfigSchema.parse({
    ...DEFAULT_REMEDIATION_POLICY,
    ...(ledger.tokenBudget !== undefined ? { tokenBudget: ledger.tokenBudget } : {}),
    ...(input.config ?? {}),
  });
  const reviews = (input.reviews ?? []).map((r) => ReviewerVerdictSchema.parse(r));

  const latest = ledger.rounds[ledger.rounds.length - 1];
  const previous = ledger.rounds.length >= 2 ? ledger.rounds[ledger.rounds.length - 2] : undefined;
  const roundsCompleted = ledger.rounds.filter((r) => r.round >= 1).length;
  const active = ledger.findings.filter(isActive);
  const inScope = active.filter((f) => f.classification !== "out-of-scope");
  const blocking = inScope.filter((f) => mustFix(f, config));
  const medium = inScope.filter((f) => !mustFix(f, config) && f.severity === "medium");
  const backlog = inScope.filter((f) => !mustFix(f, config) && (f.severity === "low" || f.severity === "info"));
  const deferred = ledger.findings.filter((f) => f.status === "deferred");
  const score = blockingScore(ledger.findings);
  const tokenInfo = totalTokens(ledger);
  const reasons: RemediationReason[] = [];

  // 1. Security regression: stop and reassess the design.
  const regressions = active.filter(
    (f) =>
      (f.classification === "regression" || f.reopenCount > 0) &&
      (f.severity === "critical" || f.severity === "high" || f.severity === "medium"),
  );
  if (regressions.length > 0) {
    reasons.push({
      code: "security_regression",
      detail: `${regressions.length} finding(s) introduced or reopened by a remediation round. Stop and reassess the design before another build.`,
      findingIds: ids(regressions),
    });
  }

  // 2. Token budget per request.
  if (tokenInfo.total >= config.tokenBudget) {
    reasons.push({
      code: "budget_exhausted",
      detail: `${tokenInfo.total} tokens used of a ${config.tokenBudget} budget.`,
    });
  }
  if (tokenInfo.unreportedRounds.length > 0) {
    reasons.push({
      code: "tokens_unreported",
      detail: `Token use not reported for round(s) ${tokenInfo.unreportedRounds.join(", ")}. The budget check covers reported rounds only.`,
    });
  }

  // 3. Iteration cap. Reaching it never passes Security.
  if (roundsCompleted >= config.maxAutonomousRounds && blocking.length > 0) {
    reasons.push({
      code: "iteration_cap",
      detail: `${roundsCompleted} of ${config.maxAutonomousRounds} autonomous rounds used and ${blocking.length} blocking finding(s) are still open. This is not a pass.`,
      findingIds: ids(blocking),
    });
  }

  // 4. No measurable progress since the last round.
  if (latest && previous && latest.round >= 1 && blocking.length > 0 && latest.blockingScore >= previous.blockingScore) {
    reasons.push({
      code: "no_progress",
      detail: `Blocking score went ${previous.blockingScore} -> ${latest.blockingScore} in round ${latest.round}.`,
    });
  }

  // 5. Out-of-scope critical/high: not Builder's to fix in this batch.
  const outOfScopeBlocking = active.filter((f) => f.classification === "out-of-scope" && isBlockingSeverity(f.severity));
  const deferredOutOfScopeBlocking = ledger.findings.filter(
    (f) => f.status === "deferred" && f.classification === "out-of-scope" && isBlockingSeverity(f.severity),
  );
  const oosBlocking = [...outOfScopeBlocking, ...deferredOutOfScopeBlocking];
  if (oosBlocking.length > 0) {
    reasons.push({
      code: "out_of_scope_blocker",
      detail: `${oosBlocking.length} critical/high finding(s) outside this batch. A human decides: new batch, or accept the risk. Builder does not widen scope.`,
      findingIds: ids(oosBlocking),
    });
  }

  // 6. Reviewers disagree on the same SHA: evidence-based adjudication, no code request.
  const headSha = latest?.commitSha?.toLowerCase();
  const onHead = reviews.filter((r) => headSha === undefined || headSha.startsWith(r.commitSha.toLowerCase()) || r.commitSha.toLowerCase().startsWith(headSha));
  const passes = onHead.filter((r) => r.verdict === "pass");
  const blocks = onHead.filter((r) => r.verdict === "blocking");
  if (passes.length > 0 && blocks.length > 0) {
    reasons.push({
      code: "reviewer_disagreement",
      detail: `${passes.map((r) => r.reviewer).join(", ")} pass and ${blocks.map((r) => r.reviewer).join(", ")} block on ${headSha ?? "the head"}. Lead adjudicates on evidence before any build.`,
      findingIds: [...new Set(blocks.flatMap((r) => r.blockingFindingIds))].sort(),
    });
  }
  const partial = onHead.filter((r) => !r.coverageComplete);
  if (partial.length > 0) {
    reasons.push({
      code: "coverage_incomplete",
      detail: `${partial.map((r) => r.reviewer).join(", ")} saw only part of the diff. Its result is not evidence of full coverage and closes nothing it did not read.`,
    });
  }

  if (blocking.length > 0) {
    reasons.push({ code: "blocking_findings_open", detail: `${blocking.length} critical/high or must-fix finding(s) open.`, findingIds: ids(blocking) });
  } else {
    reasons.push({ code: "no_blocking_findings", detail: "No critical/high finding is open in this batch. This is not a security pass." });
  }
  if (medium.length > 0) {
    reasons.push({ code: "medium_needs_risk_decision", detail: "Medium findings go to the human as a risk decision.", findingIds: ids(medium) });
  }
  if (backlog.length > 0) {
    reasons.push({ code: "low_to_backlog", detail: "Low and info findings go to the tracked backlog.", findingIds: ids(backlog) });
  }

  const stop = reasons.some((r) => STOP_REASON_CODES.includes(r.code));
  const disagree = reasons.some((r) => r.code === "reviewer_disagreement");
  let action: RemediationAction;
  if (stop) action = "escalate";
  else if (disagree) action = "adjudicate";
  else if (blocking.length > 0) action = "remediate";
  else action = "await-human-gate";

  const stopCodes = reasons.filter((r) => STOP_REASON_CODES.includes(r.code) || r.code === "reviewer_disagreement").map((r) => r.code);
  const escalation =
    action === "escalate" || action === "adjudicate"
      ? {
          to: "human" as const,
          gate: "security-compliance-approval" as const,
          message: `${ledger.requestId} ${ledger.batchId}: autonomous remediation stopped (${stopCodes.join(", ")}) after ${roundsCompleted} round(s); ${blocking.length} blocking finding(s) open. Security is NOT passed. Decide: reassess design, new batch, accept risk, or reject.`,
        }
      : null;

  const groups = groupByRootCause(blocking);
  return {
    schema: REMEDIATION_POLICY_SCHEMA,
    requestId: ledger.requestId,
    batchId: ledger.batchId,
    action,
    autoPass: false,
    humanSecurityGateRequired: true,
    humanReleaseGateRequired: true,
    builderDispatchAllowed: action === "remediate",
    nextRound: roundsCompleted + 1,
    roundsCompleted,
    maxAutonomousRounds: config.maxAutonomousRounds,
    tokens: {
      used: tokenInfo.total,
      budget: config.tokenBudget,
      remaining: Math.max(0, config.tokenBudget - tokenInfo.total),
      unreportedRounds: tokenInfo.unreportedRounds,
    },
    blockingScore: score,
    previousBlockingScore: previous ? previous.blockingScore : null,
    remediationBatches:
      action === "remediate"
        ? Object.keys(groups)
            .sort()
            .map((rootCause) => ({ rootCause, findingIds: [...groups[rootCause]!].sort() }))
        : [],
    blockingFindingIds: ids(blocking),
    riskDecisionFindingIds: ids(medium),
    backlogFindingIds: ids(backlog),
    deferredFindingIds: ids(deferred),
    reasons,
    escalation,
  };
}

/** Guard for callers: refuses to treat any policy decision as a security pass. */
export function assertNotAutoPass(decision: RemediationDecision): void {
  if ((decision as { autoPass: boolean }).autoPass !== false) {
    throw new Error("A remediation decision can never pass Security. A human types security-compliance-approval.");
  }
}

/** Write the decision onto the ledger's latest round (for the Log and the Desk). Pure. */
export function attachDecision(ledger: FindingLedger, decision: RemediationDecision): FindingLedger {
  const parsed = FindingLedgerSchema.parse(ledger);
  if (parsed.rounds.length === 0) throw new Error("No round to attach a decision to.");
  if (decision.requestId !== parsed.requestId || decision.batchId !== parsed.batchId) {
    throw new Error("Decision is for another ledger.");
  }
  const rounds = parsed.rounds.map((r, i) =>
    i === parsed.rounds.length - 1
      ? {
          ...r,
          decision: {
            action: decision.action,
            stopReasons: decision.reasons.filter((x) => STOP_REASON_CODES.includes(x.code) || x.code === "reviewer_disagreement").map((x) => x.code),
            reasons: decision.reasons.map((x) => x.code),
          },
        }
      : r,
  );
  return FindingLedgerSchema.parse({ ...parsed, rounds });
}
