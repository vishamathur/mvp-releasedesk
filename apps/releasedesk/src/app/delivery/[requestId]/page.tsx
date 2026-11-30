import { DeskHeader } from "@/components/DeskHeader";
import { deliveryReportForDesk } from "@/lib/delivery-desk";
import type { DeliveryReport } from "@releasedesk/core";

export const dynamic = "force-dynamic";

const n = (v: number | null) => (v === null ? "unreported" : v.toLocaleString("en-IN"));
const usd = (v: number | null) => (v === null ? "not reported" : `$${v.toFixed(4)}`);

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-rd-fog py-2 text-sm">
      <span className="text-rd-forest/70">{label}</span>
      <span className="text-right text-rd-ink">{value}</span>
    </div>
  );
}

function Summary({ r }: { r: DeliveryReport }) {
  return (
    <section className="rounded-2xl border border-rd-fog bg-white p-5">
      <Row label="Customer / application" value={`${r.customer ?? "not recorded"} / ${r.application ?? "not recorded"}`} />
      <Row label="Request" value={`${r.requestId} · ${r.requestType ?? "unknown"} · ${r.status}`} />
      <Row label="Approved scope" value={r.approvedScope.refs.join(", ") || "no scope refs recorded"} />
      <Row label="Acceptance criteria" value={r.acceptanceCriteria ? r.acceptanceCriteria.map((c) => `${c.id} ${c.status}`).join(", ") || "none" : "unreported"} />
      <Row label="Started / completed" value={`${r.startedAt ?? "unknown"} / ${r.completedAt ?? "not yet"}`} />
      <Row label="Duration" value={r.durationText ?? "n/a"} />
      <Row label="Requirements verified" value={r.requirements ? `${r.requirements.verified}/${r.requirements.total}` : "unreported"} />
      <Row label="Tests" value={r.tests.passed === null ? "unreported" : `${r.tests.passed ? "passed" : "failed"}${r.tests.summary ? ` · ${r.tests.summary}` : ""}`} />
      <Row label="Security findings" value={r.security.findingsTotal === null ? "unreported" : `${r.security.findingsTotal} total · ${r.security.open} open · ${r.security.deferred} deferred · ${r.security.remediationRounds} round(s)`} />
      <Row label="Human approvals" value={r.approvals.map((g) => `${g.gate} ${g.status}${g.decidedBy ? ` (${g.decidedBy})` : ""}`).join("; ") || "none recorded"} />
      <Row label="Final PR / commit" value={`${r.finalPr ?? "none"} @ ${r.finalCommitSha ?? "no SHA"}`} />
      {r.risks.length ? (
        <ul className="mt-3 list-disc pl-5 text-sm text-rd-canopy">
          {r.risks.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function GrokQuote({ r }: { r: DeliveryReport }) {
  const g = r.consumption.grokCost;
  if (!g) return null;
  return (
    <section className="mt-8 rounded-2xl border border-rd-fog bg-white p-5">
      <h2 className="font-display text-2xl text-rd-ink">Quote · Grok API token cost</h2>
      <p className="mt-1 text-sm text-rd-forest/70">
        Part 2 of the quote (USD). Human effort (catalogue INR) stays on the public status quote and is not converted.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="text-rd-forest/60">
              {["Step", "Status", "Tokens", "Model", "Billed", "Estimate", "Note"].map((h) => (
                <th key={h} className="py-1 pr-3">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {g.steps.map((s) => (
              <tr key={s.id} className="border-t border-rd-fog">
                <td className="py-1 pr-3">{s.label}</td>
                <td className="pr-3">{s.status}</td>
                <td className="pr-3">{s.status === "not-run" ? "not run" : n(s.tokens)}</td>
                <td className="pr-3">{s.model ?? "—"}</td>
                <td className="pr-3">{s.billedUsd === null ? "—" : usd(s.billedUsd)}</td>
                <td className="pr-3">{s.estUsd === null ? "—" : `${usd(s.estUsd)} est.`}</td>
                <td className="pr-3">{s.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-sm text-rd-ink">
        Total {g.totalUsd === null ? "n/a" : usd(g.totalUsd)} ({g.totalKind}
        {g.billedTotalUsd !== null ? ` · billed ${usd(g.billedTotalUsd)}` : ""}
        {g.estTotalUsd !== null ? ` · estimate ${usd(g.estTotalUsd)}` : ""})
      </p>
      <p className="text-xs text-rd-forest/60">Prices: {g.priceTableSource} (checked {g.priceTableChecked}). Estimates are not a bill.</p>
    </section>
  );
}

function Consumption({ r }: { r: DeliveryReport }) {
  const c = r.consumption;
  const m = c.management;
  return (
    <section className="mt-8 rounded-2xl border border-rd-fog bg-white p-5">
      <h2 className="font-display text-2xl text-rd-ink">Approximate AI consumption</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="text-rd-forest/60">
              {["Source", "Surface", "Basis", "Input", "Output", "Cached", "Reasoning", "Total", "Calls", "Model", "Billed", "Estimate", "Remediation"].map((h) => (
                <th key={h} className="py-1 pr-3">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.lines.map((l) => (
              <tr key={l.source} className="border-t border-rd-fog" title={l.note}>
                <td className="py-1 pr-3">{l.source}</td>
                <td className="pr-3">{l.surface}</td>
                <td className="pr-3">{l.measurement}</td>
                <td className="pr-3">{n(l.input)}</td>
                <td className="pr-3">{n(l.output)}</td>
                <td className="pr-3">{n(l.cached)}</td>
                <td className="pr-3">{n(l.reasoning)}</td>
                <td className="pr-3">{n(l.total)}</td>
                <td className="pr-3">{l.apiCalls}</td>
                <td className="pr-3">{l.models.join(", ") || "-"}</td>
                <td className="pr-3">{usd(l.billedUsd)}</td>
                <td className="pr-3">{l.estUsd === null ? "n/a" : `${usd(l.estUsd)} est.`}</td>
                <td className="pr-3">{n(l.remediationTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-sm text-rd-ink">
        {n(c.total.measured)} measured + {n(c.total.estimated)} estimated tokens · billed {usd(c.total.billedUsd)} · estimate{" "}
        {c.total.estUsd === null ? "n/a" : usd(c.total.estUsd)} (not a bill) · remediation {n(c.remediation)}
      </p>
      <p className="text-sm text-rd-forest/70">
        Grok API {n(c.bySurface["grok-api"].total)} · Grok Bot app {n(c.bySurface["grok-bot-app"].total)} · Cursor {n(c.bySurface.cursor.total)}
      </p>
      {c.budget ? (
        <p className="text-sm text-rd-forest/70">
          Budget: {n(c.budget.used)} of {n(c.budget.tokenBudget)} ({c.budget.pct}%), {c.budget.basis}
        </p>
      ) : null}
      <p className="text-sm text-rd-forest/70">
        xAI Management API:{" "}
        {!m ? "not queried" : m.status === "ok" ? `team-wide ${m.window.startTime} to ${m.window.endTime} ${m.window.timezone}: ${n(m.totalTokenUnits)} token units, ${usd(m.totalUsd)} (not request-attributed)` : `${m.status} (${m.reason})`}
      </p>
      {c.notes.map((x) => (
        <p key={x} className="text-xs text-rd-forest/60">{x}</p>
      ))}
    </section>
  );
}

export default async function DeliveryPage({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = await params;
  const result = await deliveryReportForDesk(requestId);
  return (
    <div className="min-h-screen">
      <DeskHeader />
      <main className="mx-auto max-w-6xl px-6 pb-24 pt-6">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-rd-forest/50">Lead · delivery-report.v1 · no LLM call</p>
        <h1 className="mt-2 font-display text-4xl tracking-tight text-rd-ink">Delivery completion · {requestId}</h1>
        {result.ok ? (
          <div className="mt-8">
            {result.warnings.map((w) => (
              <p key={w} className="text-xs text-rd-canopy">{w}</p>
            ))}
            <Summary r={result.report} />
            <GrokQuote r={result.report} />
            <Consumption r={result.report} />
          </div>
        ) : (
          <p className="mt-8 text-rd-canopy">{result.error}</p>
        )}
      </main>
    </div>
  );
}
