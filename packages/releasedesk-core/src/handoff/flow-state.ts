/**
 * Map a request state file to FlowState. Copies only structured orchestration
 * fields. Never copies customer, conversation, ask, or other prose.
 */
import {
  HUMAN_GATE_IDS,
  isTeammateId,
  type HumanGateId,
  type ProcessId,
  type TeammateId,
} from "./process-defs.js";
import { ESTIMATION_COMPLETES_ON, FLOW_PROCESS_VERSION, PARALLEL_GROUPS } from "./flow-rules.js";
import { initialFlowState, type FlowChecks, type FlowState, type HeadReview } from "./flow-engine.js";
import type { EvidenceRow } from "./evidence.js";

export const DEFAULT_STATE_DIR = "/workspace/releasedesk-state";

const SHA256_HEX = /^[0-9a-f]{64}$/i;
const PROCESS_IDS: readonly ProcessId[] = ["PID-ER", "PID-NC"];

/** Keys that must never appear on a FlowState or CLI state projection. */
export const PROSE_KEYS = [
  "customer",
  "conversation",
  "ask",
  "discovery",
  "scope",
  "proposal",
  "assumptions",
  "openQuestions",
  "openFollowUps",
  "questionRounds",
  "requirementsHistory",
  "nextSteps",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asHash(value: unknown): string | undefined {
  const text = asString(value);
  return text && SHA256_HEX.test(text) ? text.toLowerCase() : undefined;
}

function asProcessId(value: unknown): ProcessId | undefined {
  return typeof value === "string" && (PROCESS_IDS as readonly string[]).includes(value)
    ? (value as ProcessId)
    : undefined;
}

function asGate(value: unknown): HumanGateId | null {
  return typeof value === "string" && (HUMAN_GATE_IDS as readonly string[]).includes(value)
    ? (value as HumanGateId)
    : null;
}

function threadIdOf(raw: Record<string, unknown>): string | undefined {
  const top = asString(raw.threadId);
  if (top) return top;
  if (isRecord(raw.thread)) return asString(raw.thread.threadId);
  return undefined;
}

function requirementsOf(raw: Record<string, unknown>): {
  requirementsRef?: string;
  requirementsSha256?: string;
  requirementsRevision?: number;
  scopeSha256?: string;
} {
  const req = isRecord(raw.requirements) ? raw.requirements : {};
  const revision = req.revision ?? req.requirementsRevision;
  return {
    requirementsRef: asString(req.requirementsRef),
    requirementsSha256: asHash(req.requirementsSha256) ?? asHash(req.sha256),
    requirementsRevision: typeof revision === "number" && revision >= 1 ? revision : undefined,
    scopeSha256: asHash(req.scopeSha256) ?? asHash(raw.scopeSha256),
  };
}

function evidenceOf(raw: Record<string, unknown>, requestId: string): EvidenceRow[] {
  if (!Array.isArray(raw.evidence)) return [];
  const rows: EvidenceRow[] = [];
  for (const item of raw.evidence) {
    if (!isRecord(item)) continue;
    const sha256 = asHash(item.sha256);
    const producingActor = asString(item.producingActor);
    const artifactType = asString(item.artifactType);
    const at = asString(item.at);
    if (!sha256 || !producingActor || !artifactType || !at) continue;
    rows.push({
      requestId: asString(item.requestId) ?? requestId,
      artifactType,
      sha256,
      producingActor,
      policyVersion: asString(item.policyVersion) ?? null,
      commitSha: asString(item.commitSha) ?? null,
      at,
    });
  }
  return rows;
}

function reviewsOf(raw: Record<string, unknown>, evidence: EvidenceRow[], headSha?: string): HeadReview[] {
  const reviews: HeadReview[] = [];
  const push = (commitSha: string, actor: "security" | "standards") => {
    const sha = commitSha.toLowerCase();
    if (!reviews.some((row) => row.actor === actor && row.commitSha.toLowerCase() === sha)) {
      reviews.push({ commitSha, actor });
    }
  };
  for (const row of evidence) {
    if (!row.commitSha) continue;
    const type = row.artifactType.toLowerCase();
    if (row.producingActor === "security" || type.includes("security")) push(row.commitSha, "security");
    if (row.producingActor === "standards" || type.includes("standards")) push(row.commitSha, "standards");
  }
  const build = isRecord(raw.build) ? raw.build : {};
  const head = headSha ?? asString(build.headSha) ?? asString(build.head);
  if (head && (build.securityBlockers === 0 || asString(build.securityReport))) push(head, "security");
  if (head && asString(build.standardsReport)) push(head, "standards");
  return reviews;
}

function checksOf(raw: Record<string, unknown>): FlowChecks | undefined {
  const build = isRecord(raw.build) ? raw.build : {};
  const verified = asString(build.leadVerified) ?? "";
  const testsPassed = build.testsPassed === true;
  const ciGreen = testsPassed || /SUCCESS/i.test(verified) || /green/i.test(verified);
  const blockers = typeof build.securityBlockers === "number" ? build.securityBlockers : undefined;
  if (!ciGreen && blockers === undefined) return undefined;
  // Do not invent a QA pass. Only set qaGreen when a preview/QA signal is present.
  const qaMention = /qa-preview|qa green|lighthouse/i.test(verified);
  const qaFailed = /qa (failed|red)|qa-preview failed/i.test(verified);
  return {
    ciGreen,
    qaGreen: qaFailed ? false : qaMention ? true : null,
    blockers: blockers ?? 0,
  };
}

function lastSecurityApproved(raw: Record<string, unknown>): boolean {
  const decisions = Array.isArray(raw.decisions) ? raw.decisions : [];
  let approved = false;
  for (const item of decisions) {
    if (!isRecord(item)) continue;
    if (item.gate !== "security-compliance-approval") continue;
    const status = asString(item.status) ?? (isRecord(item.humanGate) ? asString(item.humanGate.status) : undefined);
    if (status === "approved") approved = true;
    if (status === "rejected") approved = false;
  }
  return approved;
}

function numberList(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0) : [];
}

/** Rule inputs. Numbers, booleans and file paths only; anything absent stays undefined (= human card). */
function financeOf(raw: Record<string, unknown>): FlowState["finance"] {
  const fin = isRecord(raw.finance) ? raw.finance : {};
  const asked = typeof fin.totalInr === "number" && fin.totalInr > 0 ? fin.totalInr : undefined;
  const auto = typeof fin.autoReapprovals === "number" && fin.autoReapprovals >= 0 ? fin.autoReapprovals : 0;
  return {
    askedInr: asked,
    approvedInr: numberList(fin.approvedInr),
    approvedScopeSha256: asHash(fin.approvedScopeSha256),
    autoReapprovals: auto,
  };
}

function releaseOf(raw: Record<string, unknown>): FlowState["release"] {
  const rel = isRecord(raw.release) ? raw.release : {};
  const build = isRecord(raw.build) ? raw.build : {};
  const pick = (key: string): unknown => (rel[key] !== undefined ? rel[key] : build[key]);
  const files = pick("changedFiles");
  const waiver = pick("waiver");
  const waivers = pick("waivers");
  const mediums = pick("openMediums");
  const prior = pick("priorDeploys");
  return {
    openMediums: typeof mediums === "number" && mediums >= 0 ? mediums : undefined,
    waiver: typeof waiver === "boolean" ? waiver : Array.isArray(waivers) ? waivers.length > 0 : undefined,
    changedFiles: Array.isArray(files) && files.every((f) => typeof f === "string") ? (files as string[]) : undefined,
    priorDeploys: typeof prior === "number" && prior >= 0 ? prior : undefined,
  };
}

const KNOWN_STAGES = new Set([
  "intake",
  "customer-onboarding",
  "discovery",
  "scope",
  "proposal",
  "estimation",
  "finance-approval",
  "security-compliance-approval",
  "build",
  "test-gate",
  "release-gate",
]);

function lastProcessStage(raw: Record<string, unknown>): string | undefined {
  const transitions = Array.isArray(raw.transitions) ? raw.transitions : [];
  for (let i = transitions.length - 1; i >= 0; i -= 1) {
    const item = transitions[i];
    if (!isRecord(item)) continue;
    const to = asString(item.toStage);
    if (to && KNOWN_STAGES.has(to)) return to;
  }
  return undefined;
}

export type FlowStateLoad =
  | { ok: true; state: FlowState }
  | { ok: false; errors: string[] };


function waitingOnOf(
  raw: Record<string, unknown>,
  stage: string,
  pid: ProcessId,
  evidence: EvidenceRow[],
  owner: TeammateId,
): TeammateId[] {
  if (Array.isArray(raw.waitingOn)) {
    return raw.waitingOn.filter((id): id is TeammateId => typeof id === "string" && isTeammateId(id));
  }
  if (stage === "intake") return [];
  const actors = new Set<TeammateId>();
  if (owner && owner !== "lead") actors.add(owner);
  if (stage === "estimation") actors.add(ESTIMATION_COMPLETES_ON);
  const groups = PARALLEL_GROUPS[pid][stage] ?? [];
  for (const group of groups) {
    for (const actor of group.actors) actors.add(actor);
  }
  const dispatch = raw.dispatch;
  if (isRecord(dispatch)) {
    for (const key of Object.keys(dispatch)) {
      const parts = key.split("|");
      const actor = parts[1];
      if (parts.length >= 5 && parts[3] === stage && actor && isTeammateId(actor)) actors.add(actor);
    }
  }
  const returned = new Set(evidence.filter((row) => row.artifactType === stage).map((row) => row.producingActor));
  return [...actors].filter((actor) => !returned.has(actor));
}

export function flowStateFromRequestRecord(raw: unknown): FlowStateLoad {
  if (!isRecord(raw)) return { ok: false, errors: ["State file must be a JSON object"] };
  const requestId = asString(raw.requestId);
  const pid = asProcessId(raw.pid);
  const threadId = threadIdOf(raw);
  if (!requestId) return { ok: false, errors: ["requestId is required"] };
  if (!pid) return { ok: false, errors: ["pid must be PID-ER or PID-NC"] };
  if (!threadId) return { ok: false, errors: ["threadId is required"] };

  const hashes = requirementsOf(raw);
  const build = isRecord(raw.build) ? raw.build : {};
  const headSha = asString(build.headSha) ?? asString(build.head);
  const evidence = evidenceOf(raw, requestId);
  const recordedStage = asString(raw.stage) ?? asString(raw.currentStage);
  const statusRaw = asString(raw.status);
  const merged = isRecord(build.merged) || statusRaw === "done" || recordedStage === "done";
  const blocked = statusRaw === "blocked" || recordedStage === "blocked";
  const stage = merged
    ? "release-gate"
    : recordedStage && KNOWN_STAGES.has(recordedStage)
      ? recordedStage
      : lastProcessStage(raw) ?? "intake";
  const ownerRaw = asString(raw.owner);
  const owner: TeammateId = ownerRaw && isTeammateId(ownerRaw) ? ownerRaw : "lead";

  const state = initialFlowState({
    requestId,
    pid,
    threadId,
    processVersion: asString(raw.processVersion) ?? FLOW_PROCESS_VERSION,
  });
  state.stage = stage;
  state.owner = owner;
  state.pendingGate = asGate(raw.pendingGate);
  state.requirementsRef = hashes.requirementsRef;
  state.requirementsSha256 = hashes.requirementsSha256;
  state.requirementsRevision = hashes.requirementsRevision;
  state.scopeSha256 = hashes.scopeSha256;
  state.scopeFrozen = lastSecurityApproved(raw);
  state.headSha = headSha;
  state.prUrl = asString(build.prUrl);
  state.evidence = evidence;
  state.reviews = reviewsOf(raw, evidence, headSha);
  state.checks = checksOf(raw);
  state.finance = financeOf(raw);
  state.release = releaseOf(raw);
  if (raw.customerActive === true) state.customerActive = true;
  state.waitingOn = waitingOnOf(raw, stage, pid, evidence, owner);
  if (merged) state.status = "merged";
  else if (blocked) state.status = "blocked";
  else if (state.pendingGate) state.status = "waiting-human";
  else if (stage === "build") state.status = "waiting-build";
  else if (stage === "test-gate") state.status = "waiting-checks";
  else if (state.waitingOn.length > 0) state.status = "waiting-consult";
  return { ok: true, state };
}


export function flowStateFromHandoff(
  raw: unknown,
  opts?: { customerActive?: boolean },
): FlowStateLoad {
  if (!isRecord(raw)) return { ok: false, errors: ["Return file must be a JSON object"] };
  const requestId = asString(raw.requestId);
  const pid = asProcessId(raw.pid);
  const threadId = threadIdOf(raw);
  if (!requestId) return { ok: false, errors: ["requestId is required"] };
  if (!pid) return { ok: false, errors: ["pid must be PID-ER or PID-NC"] };
  if (!threadId) return { ok: false, errors: ["threadId is required"] };
  const state = initialFlowState({
    requestId,
    pid,
    threadId,
    processVersion: asString(raw.pidVersion),
    customerActive: opts?.customerActive,
  });
  const stage = asString(raw.stage);
  if (stage) state.stage = stage;
  state.requirementsRef = asString(raw.requirementsRef);
  state.requirementsSha256 = asHash(raw.requirementsSha256);
  const revision = raw.requirementsRevision;
  if (typeof revision === "number" && revision >= 1) state.requirementsRevision = revision;
  state.scopeSha256 = asHash(raw.scopeSha256);
  const commit = asString(raw.commitSha);
  if (commit) state.headSha = commit;
  const prUrl = asString(raw.prUrl);
  if (prUrl) state.prUrl = prUrl;
  return { ok: true, state };
}

export function assertNoProse(value: unknown, path = "state"): string[] {
  const errors: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => errors.push(...assertNoProse(item, `${path}[${i}]`)));
    return errors;
  }
  if (!isRecord(value)) return errors;
  for (const key of Object.keys(value)) {
    if ((PROSE_KEYS as readonly string[]).includes(key)) {
      errors.push(`${path}.${key} must not appear on engine state`);
    } else {
      errors.push(...assertNoProse(value[key], `${path}.${key}`));
    }
  }
  return errors;
}

/** Fields Lead must write after build/security so rule er-release-auto can run. */
export type BuildReleaseFieldInputs = {
  openMediums: number;
  waivers: unknown[];
  changedFiles: string[];
};

/**
 * Record build.openMediums, waivers and changedFiles on the request state file.
 * Missing or invalid fields stay absent so er-release-auto falls back to the human card.
 * Does not guess values.
 */
export function writeBuildReleaseInputs(
  record: Record<string, unknown>,
  inputs: BuildReleaseFieldInputs,
): Record<string, unknown> {
  if (!Number.isFinite(inputs.openMediums) || inputs.openMediums < 0 || !Number.isInteger(inputs.openMediums)) {
    throw new Error("openMediums must be a non-negative integer");
  }
  if (!Array.isArray(inputs.waivers)) {
    throw new Error("waivers must be an array (empty when none)");
  }
  if (!Array.isArray(inputs.changedFiles) || inputs.changedFiles.length === 0 || inputs.changedFiles.some((f) => typeof f !== "string" || !f.trim())) {
    throw new Error("changedFiles must be a non-empty array of paths");
  }
  const build = isRecord(record.build) ? { ...record.build } : {};
  build.openMediums = inputs.openMediums;
  build.waivers = [...inputs.waivers];
  build.changedFiles = [...inputs.changedFiles];
  record.build = build;
  return record;
}

/** Keys still missing from build/release; any one of these makes er-release-auto fall back. */
export function missingBuildReleaseFields(record: Record<string, unknown>): string[] {
  const release = releaseOf(record) ?? {};
  const missing: string[] = [];
  if (!Number.isFinite(release.openMediums)) missing.push("openMediums");
  if (typeof release.waiver !== "boolean") missing.push("waivers");
  if (!release.changedFiles || release.changedFiles.length === 0) missing.push("changedFiles");
  return missing;
}

