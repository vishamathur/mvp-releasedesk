/**
 * Public API for the read-only learning plane.
 * Not re-exported from the package root, so live modules do not import it.
 */
export {
  DEFAULT_LEARNING_DIR,
  LEARNING_DIR_ENV,
  LEARNING_FLAG,
  LEARNING_SKIPPED_LINE,
  learningEnabled,
  resolveLearningDir,
} from "./flag.js";
export {
  BLOCKING_INPUTS,
  LIST_ADD_LOOSENS,
  LIST_ADD_TIGHTENS,
  MERGE_RISK_TIERS,
  PROTECTED_PARAMETERS,
  PROTECTED_RULES,
  assertProposalAllowed,
  classifyChange,
  isProtected,
} from "./guard.js";
export type { ChangeDirection } from "./guard.js";
export { generateProposals, writeProposals } from "./proposals.js";
export type { LearningObservation, ProposalBatch, ProposalCandidate, RefusedChange } from "./proposals.js";
export { buildOutcomes, outcomeId } from "./recorder.js";
export type { LearningExtras, LearningUsageRecord } from "./recorder.js";
export { BLAME_DENY, renderRetro, retroTriggers, toIst } from "./retro.js";
export {
  GateOutcomeSchema,
  OutcomeSchema,
  PROPOSAL_SCHEMA,
  OUTCOME_SCHEMA,
  RequestOutcomeSchema,
  RuleProposalSchema,
} from "./schema.js";
export type { GateOutcomeV1, OutcomeV1, RequestOutcomeV1, RuleProposalV1 } from "./schema.js";
export { computeStats, median, quantile } from "./stats.js";
export type { LearningStats } from "./stats.js";
export { FileOutcomeStore, appendOutcomes, assertInside, readOutcomes } from "./store.js";
export type { OutcomeStore } from "./store.js";
