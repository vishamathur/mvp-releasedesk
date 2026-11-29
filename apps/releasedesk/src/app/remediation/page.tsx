import { DeskHeader } from "@/components/DeskHeader";
import { RemediationTrend } from "@/components/RemediationTrend";
import { listRemediation } from "@/lib/remediation-desk";

export const dynamic = "force-dynamic";

export default function RemediationPage() {
  const list = listRemediation();
  return (
    <div className="min-h-screen">
      <DeskHeader />
      <main className="mx-auto max-w-6xl px-6 pb-24 pt-6">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-rd-forest/50">
          Remediation Controller · remediation-policy.v1
        </p>
        <h1 className="mt-2 font-display text-4xl tracking-tight text-rd-ink sm:text-5xl">Risk by round</h1>
        <p className="mt-3 max-w-2xl text-rd-forest/75">
          Blocking risk across remediation rounds and token use against the budget, read from each request&apos;s
          finding ledger. At most 3 autonomous rounds; a stop goes to Vishal and is never a pass.
        </p>
        <div className="mt-10">
          <RemediationTrend list={list} />
        </div>
      </main>
    </div>
  );
}
