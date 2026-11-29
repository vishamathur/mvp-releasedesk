import { FindingLedgerSchema, totalTokens, type FindingLedger } from "./ledger.js";
import { RemediationLogEntrySchema, trendOf, type RemediationLogEntry } from "./log-entry.js";
import { DEFAULT_REMEDIATION_POLICY } from "./policy.js";

/** Log entries for every round in the ledger (or one round when `round` is given). */
export function remediationLogEntries(ledger: FindingLedger, round?: number): RemediationLogEntry[] {
  const parsed = FindingLedgerSchema.parse(ledger);
  const entries: RemediationLogEntry[] = [];
  parsed.rounds.forEach((r, index) => {
    const previous = index > 0 ? parsed.rounds[index - 1]!.blockingScore : null;
    const upTo = { ...parsed, rounds: parsed.rounds.slice(0, index + 1) };
    const tokens = totalTokens(upTo);
    if (round !== undefined && r.round !== round) return;
    entries.push(
      RemediationLogEntrySchema.parse({
        batchId: parsed.batchId,
        round: r.round,
        commitSha: r.commitSha,
        opened: r.introduced,
        closed: r.closed,
        reopened: r.reopened,
        deferred: r.deferred,
        blockingScore: r.blockingScore,
        previousBlockingScore: previous,
        trend: trendOf(previous, r.blockingScore),
        tokensUsed: r.tokensUsed,
        tokensTotal: tokens.total,
        tokenBudget: parsed.tokenBudget ?? DEFAULT_REMEDIATION_POLICY.tokenBudget,
        tokenBudgetSource: parsed.tokenBudget !== undefined ? "ledger" : "policy-default",
        unreportedRounds: tokens.unreportedRounds,
        action: r.decision?.action ?? null,
        stopReasons: r.decision?.stopReasons ?? [],
        coverage: (r.coverage ?? []).map((c) => ({
          source: c.source,
          filesSent: c.filesSent,
          filesTotal: c.filesTotal,
          filesRead: c.readPaths.length,
          complete: c.complete,
        })),
      }),
    );
  });
  return entries;
}
