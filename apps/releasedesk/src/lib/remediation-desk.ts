import {
  remediationLogEntries,
  type FindingLedger,
  type RemediationLogEntry,
} from "@releasedesk/core/remediation";
import { LEDGER_DIR_ENV, listLedgers, resolveLedgerDir } from "./ledger-store";

/**
 * Desk view of the finding ledgers: per request, the blocking-risk trend across
 * remediation rounds and token use against the budget. Reads the ledger files in
 * RELEASEDESK_LEDGER_DIR; unset means nothing to show (no stand-in data).
 */
export type RemediationRoundView = {
  round: number;
  sha7: string;
  blockingScore: number;
  trend: RemediationLogEntry["trend"];
  opened: string[];
  closed: string[];
  reopened: string[];
  tokensUsed: number | null;
  tokensTotal: number;
  action: string | null;
  stopReasons: string[];
  coverage: string[];
};

export type RemediationRequestView = {
  requestId: string;
  batchId: string;
  rounds: RemediationRoundView[];
  openFindings: number;
  tokenBudget: number;
  tokenBudgetSource: RemediationLogEntry["tokenBudgetSource"];
  tokensTotal: number;
  /** 0-100+, reported tokens over budget. */
  budgetPct: number;
  unreportedRounds: number[];
  latestAction: string | null;
  latestStopReasons: string[];
  /** SVG polyline points for the blocking score per round (viewBox 0 0 100 40). */
  sparkline: string;
};

export type RemediationList = {
  source: "ledger" | "unset";
  ledgerDirEnv: typeof LEDGER_DIR_ENV;
  requests: RemediationRequestView[];
  errors: Array<{ file: string; error: string }>;
};

export function sparklinePoints(scores: readonly number[]): string {
  if (scores.length === 0) return "";
  const max = Math.max(...scores, 1);
  const step = scores.length > 1 ? 100 / (scores.length - 1) : 0;
  return scores
    .map((score, i) => `${(i * step).toFixed(1)},${(40 - (score / max) * 36 - 2).toFixed(1)}`)
    .join(" ");
}

function coverageLine(c: RemediationLogEntry["coverage"][number]): string {
  return `${c.source}: read ${c.filesRead} whole, sent ${c.filesSent}/${c.filesTotal}${c.complete ? "" : " (partial)"}`;
}

export function remediationView(ledger: FindingLedger): RemediationRequestView {
  const entries = remediationLogEntries(ledger);
  const last = entries.at(-1);
  const tokenBudget = last?.tokenBudget ?? ledger.tokenBudget ?? 0;
  const tokensTotal = last?.tokensTotal ?? 0;
  return {
    requestId: ledger.requestId,
    batchId: ledger.batchId,
    rounds: entries.map((e) => ({
      round: e.round,
      sha7: e.commitSha.slice(0, 7),
      blockingScore: e.blockingScore,
      trend: e.trend,
      opened: e.opened,
      closed: e.closed,
      reopened: e.reopened,
      tokensUsed: e.tokensUsed,
      tokensTotal: e.tokensTotal,
      action: e.action,
      stopReasons: e.stopReasons,
      coverage: e.coverage.map(coverageLine),
    })),
    openFindings: ledger.findings.filter((f) => f.status === "open" || f.status === "reopened").length,
    tokenBudget,
    tokenBudgetSource: last?.tokenBudgetSource ?? (ledger.tokenBudget !== undefined ? "ledger" : "policy-default"),
    tokensTotal,
    budgetPct: tokenBudget > 0 ? Math.round((tokensTotal / tokenBudget) * 1000) / 10 : 0,
    unreportedRounds: last?.unreportedRounds ?? [],
    latestAction: last?.action ?? null,
    latestStopReasons: last?.stopReasons ?? [],
    sparkline: sparklinePoints(entries.map((e) => e.blockingScore)),
  };
}

export function listRemediation(options?: { env?: Record<string, string | undefined> }): RemediationList {
  const dir = resolveLedgerDir(options?.env ?? process.env);
  if (!dir) return { source: "unset", ledgerDirEnv: LEDGER_DIR_ENV, requests: [], errors: [] };
  const { ledgers, errors } = listLedgers(dir);
  return { source: "ledger", ledgerDirEnv: LEDGER_DIR_ENV, requests: ledgers.map(remediationView), errors };
}
