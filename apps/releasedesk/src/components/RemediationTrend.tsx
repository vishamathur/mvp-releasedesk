import type { RemediationList, RemediationRequestView } from "@/lib/remediation-desk";

const TREND_LABEL: Record<string, string> = { baseline: "baseline", down: "falling", flat: "flat", up: "rising" };

function BudgetBar({ view }: { view: RemediationRequestView }) {
  const pct = Math.min(100, view.budgetPct);
  const over = view.budgetPct >= 100;
  return (
    <div>
      <div className="flex justify-between text-xs text-rd-forest/70">
        <span>
          Tokens {view.tokensTotal.toLocaleString("en-IN")} of {view.tokenBudget.toLocaleString("en-IN")}
          {view.tokenBudgetSource === "policy-default" ? " (policy default)" : ""}
        </span>
        <span data-testid="budget-pct">{view.budgetPct}%</span>
      </div>
      <div className="mt-1 h-2 w-full rounded bg-rd-forest/10" role="meter" aria-valuenow={view.budgetPct} aria-valuemin={0} aria-valuemax={100} aria-label="token budget used">
        <div className={`h-2 rounded ${over ? "bg-red-600" : "bg-rd-forest"}`} style={{ width: `${pct}%` }} />
      </div>
      {view.unreportedRounds.length > 0 ? (
        <p className="mt-1 text-xs text-amber-700">Token use not reported for round {view.unreportedRounds.join(", ")}.</p>
      ) : null}
    </div>
  );
}

export function RemediationRequestCard({ view }: { view: RemediationRequestView }) {
  const stopped = view.latestStopReasons.length > 0;
  return (
    <section className="rounded-2xl border border-rd-fog bg-white p-5" aria-label={`Remediation ${view.requestId}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl text-rd-ink">
          {view.requestId} <span className="text-sm text-rd-forest/60">batch {view.batchId}</span>
        </h2>
        <span className={`text-xs font-bold uppercase tracking-wide ${stopped ? "text-red-700" : "text-rd-forest/70"}`}>
          {view.latestAction ?? "no decision"}
          {stopped ? ` · stopped: ${view.latestStopReasons.join(", ")}` : ""}
        </span>
      </div>
      <p className="mt-1 text-xs text-rd-forest/70">
        {view.openFindings} open finding(s). A stopped loop is never a security pass; the human gates decide.
      </p>
      <svg viewBox="0 0 100 40" className="mt-3 h-16 w-full" role="img" aria-label="blocking risk by round">
        <polyline points={view.sparkline} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-rd-forest" />
      </svg>
      <div className="mt-3">
        <BudgetBar view={view} />
      </div>
      <table className="mt-4 w-full text-left text-xs">
        <thead className="text-rd-forest/60">
          <tr>
            <th className="py-1">Round</th>
            <th>Commit</th>
            <th>Risk</th>
            <th>Trend</th>
            <th>Opened</th>
            <th>Closed</th>
            <th>Reopened</th>
            <th>Tokens</th>
            <th>Decision</th>
          </tr>
        </thead>
        <tbody>
          {view.rounds.map((r) => (
            <tr key={r.round} className="border-t border-rd-forest/10 align-top">
              <td className="py-1">{r.round}</td>
              <td className="font-mono">{r.sha7}</td>
              <td>{r.blockingScore}</td>
              <td>{TREND_LABEL[r.trend] ?? r.trend}</td>
              <td className="font-mono">{r.opened.join(" ") || "-"}</td>
              <td className="font-mono">{r.closed.join(" ") || "-"}</td>
              <td className="font-mono">{r.reopened.join(" ") || "-"}</td>
              <td>{r.tokensUsed === null ? "not reported" : r.tokensUsed.toLocaleString("en-IN")}</td>
              <td>
                {r.action ?? "-"}
                {r.stopReasons.length ? ` (${r.stopReasons.join(", ")})` : ""}
                {r.coverage.length ? <div className="text-rd-forest/60">{r.coverage.join("; ")}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function RemediationTrend({ list }: { list: RemediationList }) {
  if (list.source === "unset") {
    return <p className="text-rd-forest/75">Set {list.ledgerDirEnv} to the folder that holds the finding ledgers.</p>;
  }
  return (
    <div className="space-y-6">
      {list.errors.map((e) => (
        <p key={e.file} className="text-sm text-red-700">
          {e.file}: {e.error}
        </p>
      ))}
      {list.requests.length === 0 ? <p className="text-rd-forest/75">No finding ledgers yet.</p> : null}
      {list.requests.map((view) => (
        <RemediationRequestCard key={`${view.requestId}-${view.batchId}`} view={view} />
      ))}
    </div>
  );
}
