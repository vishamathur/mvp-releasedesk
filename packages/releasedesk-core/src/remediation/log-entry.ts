import { z } from "zod";
import { FINDING_SOURCES } from "./sources.js";

/**
 * Release Desk Log payload for one remediation round (event "remediation").
 * Built from the finding ledger, so the Log copies ids and numbers and never
 * computes or approves anything.
 */
export const REMEDIATION_TRENDS = ["baseline", "down", "flat", "up"] as const;
export type RemediationTrend = (typeof REMEDIATION_TRENDS)[number];

const FindingIdList = z.array(z.string().regex(/^FND-[0-9a-f]{12}$/));

export const RemediationLogEntrySchema = z
  .object({
    batchId: z.string().min(1),
    round: z.number().int().nonnegative(),
    commitSha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    opened: FindingIdList,
    closed: FindingIdList,
    reopened: FindingIdList,
    deferred: FindingIdList,
    blockingScore: z.number().nonnegative(),
    previousBlockingScore: z.number().nonnegative().nullable(),
    trend: z.enum(REMEDIATION_TRENDS),
    /** Tokens this round; null = not reported. */
    tokensUsed: z.number().int().nonnegative().nullable(),
    /** Reported tokens across all rounds so far. */
    tokensTotal: z.number().int().nonnegative(),
    tokenBudget: z.number().int().positive(),
    /** ledger = set on the ledger; policy-default = remediation-policy.v1 default the policy applied. */
    tokenBudgetSource: z.enum(["ledger", "policy-default"]),
    unreportedRounds: z.array(z.number().int().nonnegative()),
    /** Policy action after this round; null when no decision was recorded. */
    action: z.string().min(1).nullable(),
    /** Stop reasons (escalate/adjudicate). Empty = the loop was not stopped this round. */
    stopReasons: z.array(z.string()),
    coverage: z.array(
      z
        .object({
          source: z.enum(FINDING_SOURCES),
          filesSent: z.number().int().nonnegative(),
          filesTotal: z.number().int().nonnegative(),
          filesRead: z.number().int().nonnegative(),
          complete: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export type RemediationLogEntry = z.infer<typeof RemediationLogEntrySchema>;

export function trendOf(previous: number | null, current: number): RemediationTrend {
  if (previous === null) return "baseline";
  if (current < previous) return "down";
  if (current > previous) return "up";
  return "flat";
}
