/**
 * Pure nextActions engine. Records evidence and returns the next handoffs.
 * Does not send messages, merge, or deploy. Skills are unchanged in phase 1.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  decideEvidenceReuse,
  type EvidenceRow,
} from "./evidence.js";
import {
  processById,
  stageOwner,
  type HumanGateId,
  type ProcessDefinition,
  type ProcessId,
  type TeammateId,
} from "./process-defs.js";
import { loadProcessDefinitionsSync } from "./processes.js";
import {
  validateHandoffMessage,
  type HandoffCode,
  type HandoffMessage,
} from "./schema.js";
import { decidedByForGate } from "./gate-record.js";
import {
  AUTO_RELEASE_PROCESSES,
  AUTO_TEST_GATE,
  ESTIMATION_COMPLETES_ON,
  COMBINED_CARD_GATES,
  COMBINED_FINANCE_SECURITY_CARD,
  FINANCE_REASK_MAX_PER_REQUEST,
  FINANCE_REASK_TOLERANCE,
  FLOW_PROCESS_VERSION,
  RULE_COMBINED_CARD,
  RULE_ER_RELEASE,
  RULE_FINANCE_REASK,
  matchesAuthDataPath,
  MERGE_METHOD,
  PARALLEL_GROUPS,
  REJECT_RETURNS_TO,
  SCOPE_FREEZE_GATE,
} from "./flow-rules.js";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export type FlowStatus =
  | "open"
  | "waiting-consult"
  | "waiting-human"
  | "waiting-build"
  | "waiting-checks"
  | "merged"
  | "rejected"
  | "blocked";

export type HeadReview = {
  commitSha: string;
  actor: "security" | "standards";
};

export type FlowChecks = {
  ciGreen: boolean;
  /** false = QA ran and failed. true = QA ran and passed. null = not configured or unknown; do not fail the test gate. */
  qaGreen: boolean | null;
  blockers: number;
};

/** Finance inputs for rule finance-reask-10pct (INR, numbers only). */
export type FinanceInputs = {
  /** Amount on the finance estimate being asked now. Missing = rule cannot run. */
  askedInr?: number;
  /** Amounts Vishal typed APPROVE for on this request (scope in approvedScopeSha256). */
  approvedInr: number[];
  approvedScopeSha256?: string;
  /** Automatic finance re-approvals already used on this request. */
  autoReapprovals: number;
};

/** Release inputs for rule er-release-auto. Every field must be explicit; missing = human. */
export type ReleaseInputs = {
  openMediums?: number;
  waiver?: boolean;
  changedFiles?: string[];
  /** Production deploys already made for this customer (0 = first deploy). */
  priorDeploys?: number;
};

export type GateDecisionRecord = {
  gate: HumanGateId;
  decision: "approved" | "rejected";
  /** Human name for a typed decision, or "rule:<id>" for an automatic one. Never a human name for a rule. */
  decidedBy: string;
  ruleId?: string;
  evidence: Record<string, string | number | boolean | string[] | number[] | null>;
  at: string;
};

export type WavePlan = {
  total: number;
  current: number;
  stagingBranch?: string;
};

export type FlowState = {
  requestId: string;
  pid: ProcessId;
  processVersion: string;
  stage: string;
  status: FlowStatus;
  owner: TeammateId;
  pendingGate: HumanGateId | null;
  threadId: string;
  requirementsRef?: string;
  requirementsSha256?: string;
  requirementsRevision?: number;
  scopeSha256?: string;
  scopeFrozen: boolean;
  headSha?: string;
  prUrl?: string;
  evidence: EvidenceRow[];
  waitingOn: TeammateId[];
  reviews: HeadReview[];
  checks?: FlowChecks;
  waves: WavePlan;
  /** PID-NC: already-active customer; skip customer-onboarding (intake → discovery). */
  customerActive?: boolean;
  finance?: FinanceInputs;
  release?: ReleaseInputs;
  /** Set while one card covers both gates (rule combined-fin-sec-card). */
  combinedGates?: HumanGateId[];
  gateDecisions: GateDecisionRecord[];
};

export type FlowHandoffKind = "stage-handoff" | "consult";
export type FlowHandoffAction = "start" | "consult" | "remediate";

export type FlowAction =
  | {
      type: "handoff";
      to: TeammateId;
      stage: string;
      kind: FlowHandoffKind;
      action: FlowHandoffAction;
      sameTurnAsHandoff?: boolean;
    }
  | { type: "reuse-evidence"; actor: TeammateId; stage: string; reason: string }
  | { type: "raise-human-gate"; gate: HumanGateId; owner: TeammateId; combines?: readonly HumanGateId[] }
  | {
      type: "record-gate-decision";
      gate: HumanGateId;
      decision: "approved" | "rejected";
      decidedBy: string;
      ruleId?: string;
      evidence: GateDecisionRecord["evidence"];
    }
  | { type: "rule-evaluated"; ruleId: string; gate: HumanGateId; result: "auto" | "human"; failed: string[] }
  | { type: "record-transition"; from: string | null; to: string; reason: string }
  | { type: "merge"; method: typeof MERGE_METHOD }
  | { type: "report-live" }
  | { type: "none"; reason: string };

export type FlowErrorCode =
  | HandoffCode
  | "scope_frozen"
  | "request_mismatch"
  | "checks_not_green"
  | "reject_must_name_gate"
  | "combined_card_pending";

export type NextActionsResult =
  | { ok: true; state: FlowState; actions: FlowAction[] }
  | { ok: false; code: FlowErrorCode; errors: string[]; state: FlowState };

export type NextActionsOptions = {
  processes?: readonly ProcessDefinition[];
  now?: string;
  workspaceRoot?: string;
};

export function initialFlowState(input: {
  requestId: string;
  pid: ProcessId;
  threadId: string;
  processVersion?: string;
  waves?: WavePlan;
  customerActive?: boolean;
}): FlowState {
  return {
    requestId: input.requestId,
    pid: input.pid,
    processVersion: input.processVersion ?? FLOW_PROCESS_VERSION,
    stage: "intake",
    status: "open",
    owner: "lead",
    pendingGate: null,
    threadId: input.threadId,
    scopeFrozen: false,
    evidence: [],
    waitingOn: [],
    reviews: [],
    waves: input.waves ?? { total: 1, current: 1 },
    customerActive: input.customerActive,
    gateDecisions: [],
  };
}

function cloneState(state: FlowState): FlowState {
  return {
    ...state,
    evidence: [...state.evidence],
    waitingOn: [...state.waitingOn],
    reviews: [...state.reviews],
    waves: { ...state.waves },
    checks: state.checks ? { ...state.checks } : undefined,
    finance: state.finance ? { ...state.finance, approvedInr: [...state.finance.approvedInr] } : undefined,
    release: state.release
      ? { ...state.release, changedFiles: state.release.changedFiles ? [...state.release.changedFiles] : undefined }
      : undefined,
    combinedGates: state.combinedGates ? [...state.combinedGates] : undefined,
    gateDecisions: [...(state.gateDecisions ?? [])],
  };
}

function processesOf(opts?: NextActionsOptions): readonly ProcessDefinition[] {
  if (opts?.processes) return opts.processes;
  return loadProcessDefinitionsSync(opts?.workspaceRoot ?? DEFAULT_ROOT);
}

function nextStageId(process: ProcessDefinition, stageId: string): string | null {
  const index = process.stages.findIndex((stage) => stage.id === stageId);
  if (index < 0 || index === process.stages.length - 1) return null;
  return process.stages[index + 1]!.id;
}

function isHumanGate(process: ProcessDefinition, stageId: string): stageId is HumanGateId {
  return (process.humanGates as readonly string[]).includes(stageId);
}

function dropWaiting(state: FlowState, actor: TeammateId): void {
  state.waitingOn = state.waitingOn.filter((id) => id !== actor);
}

function copyHashes(state: FlowState, msg: HandoffMessage): void {
  if (msg.requirementsRef) state.requirementsRef = msg.requirementsRef;
  if (msg.requirementsSha256) state.requirementsSha256 = msg.requirementsSha256;
  if (msg.requirementsRevision) state.requirementsRevision = msg.requirementsRevision;
  if (msg.scopeSha256 && !state.scopeFrozen) state.scopeSha256 = msg.scopeSha256;
  if (msg.commitSha) state.headSha = msg.commitSha;
  if (msg.prUrl) state.prUrl = msg.prUrl;
}

function recordEvidence(state: FlowState, msg: HandoffMessage, now: string, artifactType: string): void {
  const sha256 = msg.requirementsSha256 ?? state.requirementsSha256;
  if (!sha256) return;
  const row: EvidenceRow = {
    requestId: msg.requestId,
    artifactType,
    sha256,
    producingActor: msg.from,
    policyVersion: null,
    commitSha: msg.commitSha ?? state.headSha ?? null,
    at: now,
  };
  const exists = state.evidence.some(
    (item) =>
      item.requestId === row.requestId &&
      item.artifactType === row.artifactType &&
      item.sha256 === row.sha256 &&
      item.producingActor === row.producingActor &&
      (item.commitSha ?? "") === (row.commitSha ?? ""),
  );
  if (!exists) state.evidence.push(row);
}

function recordReview(state: FlowState, actor: TeammateId, commitSha: string): void {
  if (actor !== "security" && actor !== "standards") return;
  const sha = commitSha.toLowerCase();
  if (!state.reviews.some((row) => row.actor === actor && row.commitSha.toLowerCase() === sha)) {
    state.reviews.push({ commitSha, actor });
  }
}

function reviewsReady(state: FlowState): boolean {
  const head = state.headSha?.toLowerCase();
  if (!head) return false;
  const actors = new Set(
    state.reviews.filter((row) => row.commitSha.toLowerCase() === head).map((row) => row.actor),
  );
  return actors.has("security") && actors.has("standards");
}

function emitConsults(
  state: FlowState,
  stageId: string,
  kind: "consult" | "review",
): FlowAction[] {
  const groups = (PARALLEL_GROUPS[state.pid][stageId] ?? []).filter((group) => group.kind === kind);
  const actions: FlowAction[] = [];
  for (const group of groups) {
    for (const actor of group.actors) {
      const sha256 = state.requirementsSha256 ?? "";
      const commitSha = group.reuseKeys.includes("commitSha") ? (state.headSha ?? null) : null;
      const alreadyReviewed =
        kind === "review" &&
        (actor === "security" || actor === "standards") &&
        Boolean(state.headSha) &&
        state.reviews.some(
          (row) => row.actor === actor && row.commitSha.toLowerCase() === state.headSha!.toLowerCase(),
        );
      const newSecurityHead =
        kind === "review" &&
        actor === "security" &&
        Boolean(state.headSha) &&
        !state.reviews.some(
          (row) => row.actor === "security" && row.commitSha.toLowerCase() === state.headSha!.toLowerCase(),
        );
      const priorStageMatch =
        !alreadyReviewed && kind === "consult" && sha256
          ? (group.reuseFromStages ?? []).some((prior) =>
              decideEvidenceReuse({
                rows: state.evidence,
                current: {
                  requestId: state.requestId,
                  artifactType: prior,
                  sha256,
                  producingActor: actor,
                  policyVersion: null,
                  commitSha: null,
                },
              }).action === "reuse",
            )
          : false;
      const decision = alreadyReviewed || priorStageMatch
        ? ({ action: "reuse" as const, row: state.evidence[0]! })
        : decideEvidenceReuse({
            rows: state.evidence,
            current: {
              requestId: state.requestId,
              artifactType: kind === "review" ? "review" : stageId,
              sha256,
              producingActor: actor,
              policyVersion: null,
              commitSha,
            },
            mandatoryIndependent: newSecurityHead,
          });
      if (decision.action === "reuse" && sha256) {
        actions.push({ type: "reuse-evidence", actor, stage: stageId, reason: alreadyReviewed ? "head-sha" : priorStageMatch ? "prior-stage" : "match" });
        if (kind === "review") recordReview(state, actor, state.headSha!);
      } else {
        actions.push({
          type: "handoff",
          to: actor,
          stage: stageId,
          kind: "consult",
          action: "consult",
          sameTurnAsHandoff: group.sameTurnAsHandoff,
        });
        if (!state.waitingOn.includes(actor)) state.waitingOn.push(actor);
      }
    }
  }
  return actions;
}

type RuleEval = { auto: boolean; failed: string[]; evidence: GateDecisionRecord["evidence"] };

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Rule finance-reask-10pct. Only evaluated on a re-ask (a typed approval already exists). */
function evaluateFinanceReask(state: FlowState): RuleEval | null {
  const fin = state.finance;
  if (!fin || fin.approvedInr.length === 0) return null; // first ask: always human, no rule record
  const failed: string[] = [];
  const asked = fin.askedInr;
  if (!isCount(asked) || asked <= 0) failed.push("asked-amount-missing");
  if (!state.scopeSha256 || !fin.approvedScopeSha256) failed.push("scope-hash-missing");
  else if (state.scopeSha256.toLowerCase() !== fin.approvedScopeSha256.toLowerCase()) failed.push("scope-hash-changed");
  if (fin.autoReapprovals >= FINANCE_REASK_MAX_PER_REQUEST) failed.push("auto-reapproval-already-used");
  const approved = fin.approvedInr.filter(isCount).filter((n) => n > 0);
  let base: number | null = null;
  if (isCount(asked) && asked > 0) {
    base = approved.filter((n) => asked <= n * (1 + FINANCE_REASK_TOLERANCE)).sort((a, b) => a - b)[0] ?? null;
    if (base === null) failed.push("over-10pct-of-approved");
  }
  return {
    auto: failed.length === 0,
    failed,
    evidence: {
      requestId: state.requestId,
      scopeSha256: state.scopeSha256 ?? null,
      requirementsSha256: state.requirementsSha256 ?? null,
      askedInr: isCount(asked) ? asked : null,
      approvedInr: [...approved],
      matchedApprovedInr: base,
      ratio: base && isCount(asked) ? Math.round((asked / base) * 10000) / 10000 : null,
      tolerance: FINANCE_REASK_TOLERANCE,
      autoReapprovals: fin.autoReapprovals,
    },
  };
}

/** Rule er-release-auto (PID-ER only). Missing or ambiguous input = human card. */
function evaluateReleaseRule(state: FlowState): RuleEval | null {
  if (!(AUTO_RELEASE_PROCESSES as readonly string[]).includes(state.pid)) return null;
  const failed: string[] = [];
  const head = state.headSha?.toLowerCase();
  if (!head) failed.push("head-sha-missing");
  const checks = state.checks;
  if (!checks) failed.push("checks-missing");
  else {
    if (!checks.ciGreen) failed.push("ci-not-green");
    if (checks.qaGreen === false) failed.push("qa-failed");
    if (checks.blockers !== 0) failed.push("security-blockers");
  }
  if (head && !state.reviews.some((row) => row.actor === "security" && row.commitSha.toLowerCase() === head)) {
    failed.push("security-review-not-on-head");
  }
  const rel = state.release;
  if (!rel || !isCount(rel.openMediums)) failed.push("open-mediums-unknown");
  else if (rel.openMediums !== 0) failed.push("open-mediums");
  if (!rel || typeof rel.waiver !== "boolean") failed.push("waiver-unknown");
  else if (rel.waiver) failed.push("waiver");
  let authHits: string[] = [];
  if (!rel || !Array.isArray(rel.changedFiles) || rel.changedFiles.length === 0) failed.push("changed-files-unknown");
  else {
    authHits = rel.changedFiles.filter(matchesAuthDataPath);
    if (authHits.length > 0) failed.push("auth-or-data-model-path");
  }
  if (!rel || !isCount(rel.priorDeploys)) failed.push("prior-deploys-unknown");
  else if (rel.priorDeploys === 0) failed.push("first-deploy");
  return {
    auto: failed.length === 0,
    failed,
    evidence: {
      requestId: state.requestId,
      commitSha: head ?? null,
      scopeSha256: state.scopeSha256 ?? null,
      requirementsSha256: state.requirementsSha256 ?? null,
      ciGreen: checks?.ciGreen ?? null,
      qaGreen: checks?.qaGreen ?? null,
      securityBlockers: checks?.blockers ?? null,
      openMediums: rel?.openMediums ?? null,
      waiver: rel?.waiver ?? null,
      changedFileCount: rel?.changedFiles?.length ?? null,
      authDataPathHits: authHits,
      priorDeploys: rel?.priorDeploys ?? null,
    },
  };
}

function pushDecision(
  state: FlowState,
  gate: HumanGateId,
  decision: "approved" | "rejected",
  decidedBy: string,
  evidence: GateDecisionRecord["evidence"],
  now: string,
  ruleId?: string,
): FlowAction {
  // Automatic decisions stay rule:<id>. Typed decisions get the role for this gate
  // (a combined card therefore records Finance partner and Security partner separately).
  const by = ruleId ? `rule:${ruleId}` : decidedByForGate(decidedBy, gate);
  state.gateDecisions.push({ gate, decision, decidedBy: by, ruleId, evidence, at: now });
  return { type: "record-gate-decision", gate, decision, decidedBy: by, ruleId, evidence };
}

function noteTargets(note: string): Array<"finance" | "security"> | null {
  const text = (note.split(/verbatim:/i)[1] ?? note).toLowerCase();
  if (/\bboth\b/.test(text)) return ["finance", "security"];
  const out: Array<"finance" | "security"> = [];
  if (/\bfinance\b/.test(text)) out.push("finance");
  if (/\bsecurity\b/.test(text)) out.push("security");
  return out.length > 0 ? out : null;
}

function enterStage(
  state: FlowState,
  process: ProcessDefinition,
  from: string | null,
  to: string,
  reason: string,
  now: string,
): FlowAction[] {
  if (to === "customer-onboarding" && state.customerActive) {
    const discovery = nextStageId(process, "customer-onboarding") ?? "discovery";
    return enterStage(state, process, from, discovery, "customer already active", now);
  }
  if (to === "finance-approval" && COMBINED_FINANCE_SECURITY_CARD && nextStageId(process, "finance-approval") === "security-compliance-approval") {
    return enterFinanceApproval(state, process, from, reason, now);
  }
  const owner = stageOwner(process, to) ?? "lead";
  const actions: FlowAction[] = [{ type: "record-transition", from, to, reason }];
  state.stage = to;
  state.owner = owner;
  state.pendingGate = isHumanGate(process, to) ? to : null;
  state.waitingOn = [];

  if (to === "test-gate" && AUTO_TEST_GATE) {
    return [...actions, ...tryAutoTestGate(state, process, now)];
  }

  if (to === "build") {
    state.status = "waiting-build";
    actions.push({ type: "handoff", to: "builder", stage: "build", kind: "stage-handoff", action: "start" });
    if (!state.waitingOn.includes("builder")) state.waitingOn.push("builder");
    return actions;
  }

  if (owner !== "lead") {
    actions.push({ type: "handoff", to: owner, stage: to, kind: "stage-handoff", action: "start" });
    if (!state.waitingOn.includes(owner)) state.waitingOn.push(owner);
  }

  actions.push(...emitConsults(state, to, "consult"));

  if (isHumanGate(process, to)) {
    state.status = "waiting-human";
    actions.push({ type: "raise-human-gate", gate: to, owner });
  } else if (state.waitingOn.length > 0) {
    state.status = "waiting-consult";
  } else if (owner === "lead") {
    // Lead-owned non-gate stage with no outstanding consults: advance again.
    const following = nextStageId(process, to);
    if (following) return [...actions, ...enterStage(state, process, to, following, "lead-owned skip", now)];
    state.status = "open";
  } else {
    state.status = "open";
  }
  return actions;
}

function enterFinanceApproval(
  state: FlowState,
  process: ProcessDefinition,
  from: string | null,
  reason: string,
  now: string,
): FlowAction[] {
  const actions: FlowAction[] = [{ type: "record-transition", from, to: "finance-approval", reason }];
  const security = "security-compliance-approval";
  const rule = evaluateFinanceReask(state);
  if (rule) {
    actions.push({
      type: "rule-evaluated",
      ruleId: RULE_FINANCE_REASK,
      gate: "finance-approval",
      result: rule.auto ? "auto" : "human",
      failed: rule.failed,
    });
  }
  if (rule?.auto) {
    const by = `rule:${RULE_FINANCE_REASK}`;
    actions.push(pushDecision(state, "finance-approval", "approved", by, rule.evidence, now, RULE_FINANCE_REASK));
    const fin = state.finance!;
    fin.autoReapprovals += 1;
    // The security card is then raised on its own (finance is already decided).
    actions.push(...enterStage(state, process, "finance-approval", security, "finance auto-approved by rule", now));
    return actions;
  }
  // One card for both gates, owned by Security. Security's handoff and consults go out in this same turn.
  state.combinedGates = [...COMBINED_CARD_GATES];
  state.stage = "finance-approval";
  const entered = enterStage(state, process, "finance-approval", security, `combined card ${RULE_COMBINED_CARD}`, now);
  for (const action of entered) {
    actions.push(action.type === "raise-human-gate" ? { ...action, combines: [...COMBINED_CARD_GATES] } : action);
  }
  return actions;
}

function tryAutoTestGate(state: FlowState, process: ProcessDefinition, now: string): FlowAction[] {
  const actions: FlowAction[] = [];
  state.stage = "test-gate";
  state.owner = stageOwner(process, "test-gate") ?? "lead";
  state.pendingGate = null;

  const reviewActions = emitConsults(state, "build", "review");
  const pendingReviews = reviewActions.filter((action) => action.type === "handoff");
  if (pendingReviews.length > 0) {
    state.status = "waiting-consult";
    return [...actions, ...reviewActions];
  }
  actions.push(...reviewActions);

  const checks = state.checks;
  if (!checks) {
    state.status = "waiting-checks";
    actions.push({ type: "none", reason: "waiting for CI and QA checks" });
    return actions;
  }
  if (!checks.ciGreen || checks.qaGreen === false || checks.blockers > 0) {
    state.stage = "build";
    state.owner = "builder";
    state.status = "waiting-build";
    state.waitingOn = ["builder"];
    actions.push({
      type: "handoff",
      to: "builder",
      stage: "build",
      kind: "stage-handoff",
      action: "remediate",
    });
    return actions;
  }

  if (!reviewsReady(state)) {
    state.status = "waiting-consult";
    actions.push({ type: "none", reason: "waiting for head-SHA reviews" });
    return actions;
  }

  const releaseOwner = stageOwner(process, "release-gate") ?? "builder";
  const from = "test-gate";
  const rule = evaluateReleaseRule(state);
  if (rule) {
    actions.push({
      type: "rule-evaluated",
      ruleId: RULE_ER_RELEASE,
      gate: "release-gate",
      result: rule.auto ? "auto" : "human",
      failed: rule.failed,
    });
  }
  if (rule?.auto) {
    state.stage = "release-gate";
    state.owner = releaseOwner;
    state.pendingGate = null;
    state.status = "merged";
    state.waitingOn = [];
    actions.push({ type: "record-transition", from, to: "release-gate", reason: "auto test gate" });
    actions.push(
      pushDecision(state, "release-gate", "approved", `rule:${RULE_ER_RELEASE}`, rule.evidence, now, RULE_ER_RELEASE),
    );
    actions.push({ type: "merge", method: MERGE_METHOD }, { type: "report-live" });
    return actions;
  }
  state.stage = "release-gate";
  state.owner = releaseOwner;
  state.pendingGate = "release-gate";
  state.status = "waiting-human";
  state.waitingOn = [];
  actions.push({ type: "record-transition", from, to: "release-gate", reason: "auto test gate" });
  actions.push({ type: "raise-human-gate", gate: "release-gate", owner: releaseOwner });
  return actions;
}

function applyGate(
  state: FlowState,
  process: ProcessDefinition,
  msg: HandoffMessage,
  now: string,
): NextActionsResult {
  const gate = msg.humanGate!;
  const combined = state.combinedGates && state.combinedGates.length > 0 ? state.combinedGates : null;
  if (combined && gate.gate === "finance-approval") {
    return {
      ok: false,
      code: "combined_card_pending",
      errors: ["Finance and security are one card. Security returns the single typed decision for both gates."],
      state,
    };
  }
  if (combined && gate.gate === "security-compliance-approval") {
    const cardEvidence: GateDecisionRecord["evidence"] = {
      requestId: state.requestId,
      cardRule: RULE_COMBINED_CARD,
      scopeSha256: state.scopeSha256 ?? null,
      requirementsSha256: state.requirementsSha256 ?? null,
      askedInr: state.finance?.askedInr ?? null,
      verbatimNote: gate.note,
    };
    if (gate.status === "rejected") {
      const targets = noteTargets(gate.note);
      if (!targets) {
        return {
          ok: false,
          code: "reject_must_name_gate",
          errors: ["A REJECT on the combined card must name finance, security or both. Re-ask the human."],
          state,
        };
      }
      const rejectedParts = targets;
      const evidence = { ...cardEvidence, rejectedParts };
      const decisions = combined.map((g) => pushDecision(state, g, "rejected", gate.decidedBy ?? "", evidence, now));
      state.combinedGates = undefined;
      const backTo = targets.includes("finance") ? REJECT_RETURNS_TO["finance-approval"] : REJECT_RETURNS_TO["security-compliance-approval"];
      const owner = stageOwner(process, backTo) ?? "lead";
      state.stage = backTo;
      state.owner = owner;
      state.pendingGate = isHumanGate(process, backTo) ? backTo : null;
      state.status = "rejected";
      state.waitingOn = owner === "lead" ? [] : [owner];
      const actions: FlowAction[] = [
        ...decisions,
        { type: "record-transition", from: msg.stage, to: backTo, reason: `combined card rejected (${targets.join("+")})` },
      ];
      if (owner !== "lead") actions.push({ type: "handoff", to: owner, stage: backTo, kind: "stage-handoff", action: "start" });
      return { ok: true, state, actions };
    }
    const decisions = combined.map((g) => pushDecision(state, g, "approved", gate.decidedBy ?? "", cardEvidence, now));
    const fin = state.finance;
    if (fin && isCount(fin.askedInr) && fin.askedInr > 0) {
      fin.approvedInr.push(fin.askedInr);
      if (state.scopeSha256) fin.approvedScopeSha256 = state.scopeSha256;
    }
    state.combinedGates = undefined;
    state.scopeFrozen = true;
    const following = nextStageId(process, state.stage);
    if (!following) return { ok: true, state, actions: [...decisions, { type: "none", reason: "no further stage" }] };
    return {
      ok: true,
      state,
      actions: [...decisions, ...enterStage(state, process, state.stage, following, `${RULE_COMBINED_CARD} approved`, now)],
    };
  }
  const humanRecord = pushDecision(state, gate.gate, gate.status === "rejected" ? "rejected" : "approved", gate.decidedBy ?? "", {
    requestId: state.requestId,
    scopeSha256: state.scopeSha256 ?? null,
    requirementsSha256: state.requirementsSha256 ?? null,
    verbatimNote: gate.note,
  }, now);
  if (gate.status === "approved" && gate.gate === "finance-approval" && state.finance && isCount(state.finance.askedInr) && state.finance.askedInr > 0) {
    state.finance.approvedInr.push(state.finance.askedInr);
    if (state.scopeSha256) state.finance.approvedScopeSha256 = state.scopeSha256;
  }
  const lead = (r: NextActionsResult): NextActionsResult => (r.ok ? { ...r, actions: [humanRecord, ...r.actions] } : r);
  return lead(applyGateRest(state, process, msg, now));
}

function applyGateRest(
  state: FlowState,
  process: ProcessDefinition,
  msg: HandoffMessage,
  now: string,
): NextActionsResult {
  const gate = msg.humanGate!;
  if (gate.status === "rejected") {
    const backTo = REJECT_RETURNS_TO[gate.gate];
    const owner = stageOwner(process, backTo) ?? "lead";
    state.stage = backTo;
    state.owner = owner;
    state.pendingGate = isHumanGate(process, backTo) ? backTo : null;
    state.status = "rejected";
    state.waitingOn = owner === "lead" ? [] : [owner];
    const actions: FlowAction[] = [
      { type: "record-transition", from: msg.stage, to: backTo, reason: `${gate.gate} rejected` },
    ];
    if (backTo === "build") {
      state.status = "waiting-build";
      actions.push({ type: "handoff", to: "builder", stage: "build", kind: "stage-handoff", action: "remediate" });
    } else if (owner !== "lead") {
      actions.push({ type: "handoff", to: owner, stage: backTo, kind: "stage-handoff", action: "start" });
    }
    return { ok: true, state, actions };
  }

  if (gate.gate === SCOPE_FREEZE_GATE) {
    state.scopeFrozen = true;
  }

  if (gate.gate === "release-gate") {
    const checks = state.checks;
    if (!checks || !checks.ciGreen || checks.qaGreen === false || checks.blockers > 0) {
      return {
        ok: false,
        code: "checks_not_green",
        errors: ["Release GO is recorded only with green CI, green QA, and zero blockers."],
        state,
      };
    }
    state.status = "merged";
    state.pendingGate = null;
    state.waitingOn = [];
    return {
      ok: true,
      state,
      actions: [
        { type: "record-transition", from: "release-gate", to: "release-gate", reason: "typed GO" },
        { type: "merge", method: MERGE_METHOD },
        { type: "report-live" },
      ],
    };
  }

  const following = nextStageId(process, state.stage);
  if (!following) {
    return { ok: true, state, actions: [{ type: "none", reason: "no further stage" }] };
  }
  return { ok: true, state, actions: enterStage(state, process, state.stage, following, `${gate.gate} approved`, now) };
}

function applyBuildResult(state: FlowState, process: ProcessDefinition, msg: HandoffMessage, now: string): NextActionsResult {
  dropWaiting(state, "builder");
  copyHashes(state, msg);
  if (msg.testsPassed === false) {
    state.stage = "build";
    state.owner = "builder";
    state.status = "waiting-build";
    state.waitingOn = ["builder"];
    return {
      ok: true,
      state,
      actions: [
        { type: "handoff", to: "builder", stage: "build", kind: "stage-handoff", action: "remediate" },
      ],
    };
  }

  if (state.waves.current < state.waves.total) {
    state.waves.current += 1;
    state.status = "waiting-build";
    state.stage = "build";
    state.owner = "builder";
    state.waitingOn = ["builder"];
    return {
      ok: true,
      state,
      actions: [
        {
          type: "handoff",
          to: "builder",
          stage: "build",
          kind: "stage-handoff",
          action: "start",
        },
      ],
    };
  }

  state.status = "waiting-checks";
  return { ok: true, state, actions: tryAutoTestGate(state, process, now) };
}


/** Rebuild waitingOn when the state file did not persist it (Live CLI loads). */
function fillWaitingOn(state: FlowState): void {
  if (state.waitingOn.length > 0) return;
  if (state.status === "merged" || state.status === "blocked" || state.status === "rejected") return;
  if (state.pendingGate) return;
  if (state.stage === "intake" && state.status === "open") return;
  const actors = new Set<TeammateId>();
  if (state.owner && state.owner !== "lead") actors.add(state.owner);
  if (state.stage === "estimation") actors.add(ESTIMATION_COMPLETES_ON);
  for (const group of PARALLEL_GROUPS[state.pid][state.stage] ?? []) {
    for (const actor of group.actors) actors.add(actor);
  }
  const returned = new Set(
    state.evidence.filter((row) => row.artifactType === state.stage).map((row) => row.producingActor),
  );
  state.waitingOn = [...actors].filter((actor) => !returned.has(actor));
}

function ownerStageReturn(state: FlowState, process: ProcessDefinition, msg: HandoffMessage): boolean {
  const owner = stageOwner(process, state.stage) ?? "lead";
  return msg.kind === "stage-return" && msg.from === owner && (msg.action === "return" || msg.action === "block");
}

function applyReturn(state: FlowState, process: ProcessDefinition, msg: HandoffMessage, now: string): NextActionsResult {
  fillWaitingOn(state);
  copyHashes(state, msg);

  if (msg.action === "block") {
    state.status = "blocked";
    return { ok: true, state, actions: [{ type: "none", reason: "blocked" }] };
  }

  if (msg.kind === "build-result") {
    recordEvidence(state, msg, now, "build-result");
    return applyBuildResult(state, process, msg, now);
  }

  const reviewStage = state.headSha && (msg.from === "security" || msg.from === "standards") &&
    (state.stage === "build" || state.stage === "test-gate" || state.stage === "release-gate" || state.status === "waiting-checks");
  recordEvidence(state, msg, now, reviewStage ? "review" : msg.stage);
  if (reviewStage && msg.commitSha) recordReview(state, msg.from, msg.commitSha);

  dropWaiting(state, msg.from);

  if (msg.humanGate && (msg.humanGate.status === "approved" || msg.humanGate.status === "rejected")) {
    // Combined return (for example estimation + finance-approval, one owner): the state is still on
    // the owner's earlier stage. Complete that stage first so the gate is applied once, not raised again.
    const gateStage = msg.humanGate.gate;
    if (state.stage !== gateStage && !isHumanGate(process, state.stage) && nextStageId(process, state.stage) === gateStage) {
      if (state.waitingOn.length > 0) {
        state.status = "waiting-consult";
        return {
          ok: true,
          state,
          actions: [{ type: "none", reason: `waiting on ${state.waitingOn.join(", ")} before the combined ${state.stage} + ${gateStage} return` }],
        };
      }
      const from = state.stage;
      state.stage = gateStage;
      state.owner = stageOwner(process, gateStage) ?? "lead";
      state.pendingGate = gateStage;
      const applied = applyGate(state, process, msg, now);
      if (!applied.ok) return applied;
      return {
        ok: true,
        state: applied.state,
        actions: [
          { type: "record-transition", from, to: gateStage, reason: `${from} complete (combined with ${gateStage} decision)` },
          ...applied.actions,
        ],
      };
    }
    return applyGate(state, process, msg, now);
  }

  if (reviewStage) {
    return { ok: true, state, actions: tryAutoTestGate(state, process, now) };
  }

  const owner = stageOwner(process, state.stage) ?? "lead";
  // A specialist consult-return is evidence only. Estimation (and any teammate-owned
  // work stage) completes only after the owner's stage-return — never because waitingOn
  // was empty after a state-file load.
  const ownerReturned =
    ownerStageReturn(state, process, msg) ||
    state.evidence.some((row) => row.producingActor === owner && row.artifactType === state.stage);
  if (owner !== "lead" && !isHumanGate(process, state.stage) && !ownerReturned) {
    if (!state.waitingOn.includes(owner)) state.waitingOn.push(owner);
    if (state.stage === "estimation" && !state.waitingOn.includes(ESTIMATION_COMPLETES_ON)) {
      state.waitingOn.push(ESTIMATION_COMPLETES_ON);
    }
    dropWaiting(state, msg.from);
    if (state.waitingOn.length === 0) state.waitingOn.push(owner);
    state.status = "waiting-consult";
    return { ok: true, state, actions: [{ type: "none", reason: `waiting on ${state.waitingOn.join(", ")}` }] };
  }

  if (state.waitingOn.length > 0) {
    state.status = state.pendingGate ? "waiting-human" : "waiting-consult";
    return { ok: true, state, actions: [{ type: "none", reason: `waiting on ${state.waitingOn.join(", ")}` }] };
  }

  const following = nextStageId(process, state.stage);
  if (!following) {
    return { ok: true, state, actions: [{ type: "none", reason: "no further stage" }] };
  }
  return { ok: true, state, actions: enterStage(state, process, state.stage, following, `${state.stage} complete`, now) };
}

export function nextActions(
  state: FlowState,
  stageReturn: unknown | null,
  opts?: NextActionsOptions,
): NextActionsResult {
  const processes = processesOf(opts);
  const now = opts?.now ?? new Date().toISOString();
  const next = cloneState(state);

  if (stageReturn != null) {
    const validated = validateHandoffMessage(stageReturn, processes);
    if (!validated.ok) {
      return { ok: false, code: validated.code, errors: validated.errors, state };
    }
    const msg = validated.message;
    if (msg.requestId !== state.requestId || msg.pid !== state.pid) {
      return {
        ok: false,
        code: "request_mismatch",
        errors: ["stage-return requestId and pid must match the flow state"],
        state,
      };
    }
    if (state.scopeFrozen && msg.scopeSha256 && state.scopeSha256 && msg.scopeSha256 !== state.scopeSha256) {
      return {
        ok: false,
        code: "scope_frozen",
        errors: ["Scope was frozen at security approval; a different scopeSha256 is rejected."],
        state,
      };
    }
    const process = processById(processes, next.pid);
    return applyReturn(next, process, msg, now);
  }

  const process = processById(processes, next.pid);
  if (next.status === "waiting-checks" || (next.stage === "test-gate" && AUTO_TEST_GATE)) {
    return { ok: true, state: next, actions: tryAutoTestGate(next, process, now) };
  }
  if (next.stage === "intake" && next.status === "open" && next.waitingOn.length === 0) {
    const actions = emitConsults(next, "intake", "consult");
    if (actions.length === 0) {
      // No FDE consult needed (unexpected): start the next stage.
      const following = nextStageId(process, "intake");
      if (following) return { ok: true, state: next, actions: enterStage(next, process, "intake", following, "intake complete", now) };
    }
    if (next.waitingOn.length > 0) next.status = "waiting-consult";
    return { ok: true, state: next, actions };
  }
  return { ok: true, state: next, actions: [{ type: "none", reason: `no action in ${next.status} at ${next.stage}` }] };
}
