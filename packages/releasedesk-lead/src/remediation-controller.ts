import {
  createLedger,
  decideRemediation,
  FindingLedgerSchema,
  recordObservation,
  SecurityFindingSchema,
  type FindingLedger,
  type ObservedFinding,
  type RemediationDecision,
  type RemediationPolicyConfig,
  type ReviewObservation,
  type RunContext,
  type TaskRecord,
} from "@releasedesk/core";

/**
 * Remediation Controller (Lead orchestration layer).
 *
 * Deterministic. Before Lead sends a request back to Builder it folds the latest
 * Security result into the finding ledger and asks the core policy what to do.
 * The controller can only stop or narrow remediation. It never passes Security,
 * never skips the human security-compliance gate and never approves a release.
 */

const SHA = /^[0-9a-f]{7,40}$/i;

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function roundOf(task: TaskRecord): number {
  const value = task.input?.remediationCycle;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function completed(run: RunContext, role: string, round: number): TaskRecord[] {
  return run.tasks.filter((t) => t.agentRole === role && t.status === "completed" && roundOf(t) === round);
}

/** The commit the round's Security result refers to. No SHA means no ledger entry (never a made-up one). */
export function resolveRoundSha(run: RunContext, round: number): string | undefined {
  const candidates: unknown[] = [];
  for (const t of completed(run, "security", round)) {
    candidates.push(t.output?.headSha, t.output?.commitSha);
  }
  if (round > 0) {
    for (const t of completed(run, "builder", round)) {
      candidates.push(t.output?.headSha, t.output?.commitSha);
    }
  }
  candidates.push(run.target.headRef);
  for (const c of candidates) {
    const s = str(c);
    if (s && SHA.test(s)) return s.toLowerCase();
  }
  return undefined;
}

function tokensOf(task: TaskRecord): number | null {
  const out = task.output ?? {};
  const telemetry = (out.telemetry ?? {}) as Record<string, unknown>;
  for (const v of [out.tokensUsed, telemetry.totalTokens]) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.round(v);
  }
  return null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

export function buildSecurityObservation(
  run: RunContext,
  round: number,
): { observation: ReviewObservation } | { skipped: string } {
  const security = completed(run, "security", round);
  if (security.length === 0) return { skipped: `No completed Security result for round ${round}.` };
  const commitSha = resolveRoundSha(run, round);
  if (!commitSha) return { skipped: `No commit SHA for round ${round}. The ledger records real SHAs only.` };

  const findings: ObservedFinding[] = [];
  let coverageComplete = true;
  let incremental = false;
  const coveredPaths: string[] = [];
  for (const task of security) {
    const out = task.output ?? {};
    if (out.coverageComplete === false) coverageComplete = false;
    if (out.scope === "incremental") incremental = true;
    const reviewScope = out.reviewScope;
    if (reviewScope && typeof reviewScope === "object" && (reviewScope as { mode?: unknown }).mode === "incremental") {
      incremental = true;
    }
    coveredPaths.push(...stringArray(out.coveredPaths));
    const raw = Array.isArray(out.findings) ? out.findings : [];
    for (const item of raw) {
      const parsed = SecurityFindingSchema.safeParse(item);
      if (!parsed.success) continue;
      const f = parsed.data;
      findings.push({
        title: f.title,
        severity: f.severity,
        ruleId: f.advisoryId ?? f.id,
        ...(f.component ? { path: f.component } : {}),
        source: "security-bot",
      });
    }
  }

  const changedPaths =
    round > 0
      ? completed(run, "builder", round).flatMap((t) => [...stringArray(t.output?.changedPaths), ...stringArray(t.output?.files)])
      : [];

  const tasksThisRound = run.tasks.filter((t) => t.status === "completed" && roundOf(t) === round);
  const tokenValues = tasksThisRound.map(tokensOf).filter((v): v is number => v !== null);
  const tokensUsed = tokenValues.length > 0 ? tokenValues.reduce((a, b) => a + b, 0) : null;

  return {
    observation: {
      round,
      commitSha,
      findings,
      changedPaths,
      coveredPaths,
      coverageComplete,
      tokensUsed,
      // An incremental Security result closes nothing, even if it also claims full coverage.
      ...(incremental ? { scope: "incremental" as const } : {}),
    },
  };
}

export type RemediationRoundResult =
  | { status: "decided"; ledger: FindingLedger; decision: RemediationDecision }
  | { status: "skipped"; ledger: FindingLedger | undefined; reason: string };

/** Record round `round` (0 = baseline) into the ledger and decide the next step. */
export function applyRemediationRound(input: {
  run: RunContext;
  round: number;
  ledger?: unknown;
  config?: Partial<RemediationPolicyConfig>;
  requestId?: string;
  batchId?: string;
}): RemediationRoundResult {
  const parsed = input.ledger === undefined ? undefined : FindingLedgerSchema.safeParse(input.ledger);
  if (parsed && !parsed.success) {
    throw new Error(
      `The remediation ledger is corrupt (${parsed.error.issues[0]?.message ?? "invalid"}). Lead stops and escalates; it never starts a fresh ledger over a broken one.`,
    );
  }
  const prior = parsed?.data;
  const built = buildSecurityObservation(input.run, input.round);
  if ("skipped" in built) return { status: "skipped", ledger: prior, reason: built.skipped };

  let ledger =
    prior ??
    createLedger({
      requestId: input.requestId ?? input.run.runId,
      batchId: input.batchId ?? `${input.run.runId}-B1`,
    });
  if (!ledger.rounds.some((r) => r.round === input.round)) {
    ledger = recordObservation(ledger, built.observation);
  }
  const decision = decideRemediation({ ledger, ...(input.config ? { config: input.config } : {}) });
  return { status: "decided", ledger, decision };
}
