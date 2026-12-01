/**
 * Versioned evidence rows stored on the existing request state file
 * (`evidence[]`). Not a separate store.
 *
 * Reuse when requestId, artifactType, sha256, producingActor, and
 * policyVersion/commitSha all match. A changed requirement hash, policy
 * version, or commit invalidates that row. `at` is when the row was
 * recorded; it is not part of the match.
 *
 * Reuse never replaces Security's independent review of a new head SHA
 * or a human gate (`mandatoryIndependent`).
 */
export type EvidenceRow = {
  requestId: string;
  artifactType: string;
  sha256: string;
  producingActor: string;
  policyVersion?: string | null;
  commitSha?: string | null;
  at: string;
};

export type EvidenceLookup = Omit<EvidenceRow, "at">;

export type EvidenceReuseDecision =
  | { action: "reuse"; row: EvidenceRow }
  | { action: "reassess"; reason: "missing" | "requirement_hash" | "policy_version" | "commit" | "mandatory_verification" };

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function evidenceMatches(row: EvidenceRow, current: EvidenceLookup): boolean {
  return (
    row.requestId === current.requestId &&
    row.artifactType === current.artifactType &&
    row.sha256 === current.sha256 &&
    row.producingActor === current.producingActor &&
    (row.policyVersion ?? "") === (current.policyVersion ?? "") &&
    norm(row.commitSha) === norm(current.commitSha)
  );
}

export function decideEvidenceReuse(input: {
  rows: readonly EvidenceRow[];
  current: EvidenceLookup;
  /** New Security head-SHA review, or a human gate: never reuse. */
  mandatoryIndependent?: boolean;
}): EvidenceReuseDecision {
  if (input.mandatoryIndependent) {
    return { action: "reassess", reason: "mandatory_verification" };
  }
  const match = input.rows.find((row) => evidenceMatches(row, input.current));
  if (match) return { action: "reuse", row: match };

  const prior = [...input.rows]
    .filter(
      (row) =>
        row.requestId === input.current.requestId &&
        row.artifactType === input.current.artifactType &&
        row.producingActor === input.current.producingActor,
    )
    .at(-1);
  if (prior) {
    if (prior.sha256 !== input.current.sha256) return { action: "reassess", reason: "requirement_hash" };
    if ((prior.policyVersion ?? "") !== (input.current.policyVersion ?? "")) {
      return { action: "reassess", reason: "policy_version" };
    }
    if (norm(prior.commitSha) !== norm(input.current.commitSha)) {
      return { action: "reassess", reason: "commit" };
    }
  }
  return { action: "reassess", reason: "missing" };
}

export type MetricSource = "measured" | "estimated" | "unavailable";
export type LabeledMetric<T> = { value: T | null; source: MetricSource };

function formatPart(name: string, metric: LabeledMetric<unknown> | undefined): string {
  if (!metric) return `${name}=unavailable (unavailable)`;
  if (metric.source === "unavailable" || metric.value === null || metric.value === undefined) {
    return `${name}=unavailable (unavailable)`;
  }
  return `${name}=${String(metric.value)} (${metric.source})`;
}

/** One per-request metrics note. Never invent a figure; label every field. */
export function formatMetricsNote(input: {
  requestId: string;
  consults?: LabeledMetric<number>;
  elapsed?: LabeledMetric<string>;
  tokens?: LabeledMetric<number>;
  cost?: LabeledMetric<number | string>;
}): string {
  const parts = [
    formatPart("consults", input.consults),
    formatPart("elapsed", input.elapsed),
    formatPart("tokens", input.tokens),
    formatPart("cost", input.cost),
  ];
  return `${input.requestId} metrics: ${parts.join("; ")}`;
}
