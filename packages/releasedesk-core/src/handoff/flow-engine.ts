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
import {
  AUTO_TEST_GATE,
  FLOW_PROCESS_VERSION,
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
  | { type: "raise-human-gate"; gate: HumanGateId; owner: TeammateId }
  | { type: "record-transition"; from: string | null; to: string; reason: string }
  | { type: "merge"; method: typeof MERGE_METHOD }
  | { type: "report-live" }
  | { type: "none"; reason: string };

export type FlowErrorCode = HandoffCode | "scope_frozen" | "request_mismatch" | "checks_not_green";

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

function enterStage(
  state: FlowState,
  process: ProcessDefinition,
  from: string | null,
  to: string,
  reason: string,
): FlowAction[] {
  if (to === "customer-onboarding" && state.customerActive) {
    const discovery = nextStageId(process, "customer-onboarding") ?? "discovery";
    return enterStage(state, process, from, discovery, "customer already active");
  }
  const owner = stageOwner(process, to) ?? "lead";
  const actions: FlowAction[] = [{ type: "record-transition", from, to, reason }];
  state.stage = to;
  state.owner = owner;
  state.pendingGate = isHumanGate(process, to) ? to : null;
  state.waitingOn = [];

  if (to === "test-gate" && AUTO_TEST_GATE) {
    return [...actions, ...tryAutoTestGate(state, process)];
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
    if (following) return [...actions, ...enterStage(state, process, to, following, "lead-owned skip")];
    state.status = "open";
  } else {
    state.status = "open";
  }
  return actions;
}

function tryAutoTestGate(state: FlowState, process: ProcessDefinition): FlowAction[] {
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
  return { ok: true, state, actions: enterStage(state, process, state.stage, following, `${gate.gate} approved`) };
}

function applyBuildResult(state: FlowState, process: ProcessDefinition, msg: HandoffMessage): NextActionsResult {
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
  return { ok: true, state, actions: tryAutoTestGate(state, process) };
}

function applyReturn(state: FlowState, process: ProcessDefinition, msg: HandoffMessage, now: string): NextActionsResult {
  copyHashes(state, msg);

  if (msg.action === "block") {
    state.status = "blocked";
    return { ok: true, state, actions: [{ type: "none", reason: "blocked" }] };
  }

  if (msg.kind === "build-result") {
    recordEvidence(state, msg, now, "build-result");
    return applyBuildResult(state, process, msg);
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
      const applied = applyGate(state, process, msg);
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
    return applyGate(state, process, msg);
  }

  if (reviewStage) {
    return { ok: true, state, actions: tryAutoTestGate(state, process) };
  }

  if (state.waitingOn.length > 0) {
    state.status = state.pendingGate ? "waiting-human" : "waiting-consult";
    return { ok: true, state, actions: [{ type: "none", reason: `waiting on ${state.waitingOn.join(", ")}` }] };
  }

  const following = nextStageId(process, state.stage);
  if (!following) {
    return { ok: true, state, actions: [{ type: "none", reason: "no further stage" }] };
  }
  return { ok: true, state, actions: enterStage(state, process, state.stage, following, `${state.stage} complete`) };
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
    return { ok: true, state: next, actions: tryAutoTestGate(next, process) };
  }
  if (next.stage === "intake" && next.status === "open" && next.waitingOn.length === 0) {
    const actions = emitConsults(next, "intake", "consult");
    if (actions.length === 0) {
      // No FDE consult needed (unexpected): start the next stage.
      const following = nextStageId(process, "intake");
      if (following) return { ok: true, state: next, actions: enterStage(next, process, "intake", following, "intake complete") };
    }
    if (next.waitingOn.length > 0) next.status = "waiting-consult";
    return { ok: true, state: next, actions };
  }
  return { ok: true, state: next, actions: [{ type: "none", reason: `no action in ${next.status} at ${next.stage}` }] };
}
