/**
 * flow-rules v1.0.0 — orchestration overlay on process definitions v1.1.0.
 *
 * Do not bump pid-er / pid-nc version here: live handoffs still send 1.1.0.
 * Stages, owners, consulting lists, and human gates stay in
 * grok-bots/processes/pid-*.v1.json. This file adds parallel groups,
 * evidence-reuse keys, scope freeze, waves, the auto test gate, and merge
 * after a typed release GO.
 */
import type { HumanGateId, ProcessId, TeammateId } from "./process-defs.js";

export const FLOW_RULES_ID = "flow-rules" as const;
export const FLOW_RULES_VERSION = "1.0.0" as const;
/** Process JSON version this overlay was written against. */
export const FLOW_PROCESS_VERSION = "1.1.0" as const;

export const EVIDENCE_KEYS = ["requirementsSha256", "scopeSha256", "commitSha"] as const;
export type EvidenceKey = (typeof EVIDENCE_KEYS)[number];

export type ParallelKind = "consult" | "review";

export type ParallelGroup = {
  actors: readonly TeammateId[];
  kind: ParallelKind;
  reuseKeys: readonly EvidenceKey[];
  sameTurnAsHandoff?: boolean;
};

export const PARALLEL_GROUPS: Record<
  ProcessId,
  Partial<Record<string, readonly ParallelGroup[]>>
> = {
  "PID-ER": {
    intake: [{ actors: ["fde"], kind: "consult", reuseKeys: ["requirementsSha256"] }],
    estimation: [
      { actors: ["standards"], kind: "consult", reuseKeys: ["requirementsSha256", "scopeSha256"] },
    ],
    "security-compliance-approval": [
      {
        actors: ["standards", "change-analyst"],
        kind: "consult",
        reuseKeys: ["requirementsSha256", "scopeSha256"],
        sameTurnAsHandoff: true,
      },
    ],
    build: [
      {
        actors: ["security", "standards"],
        kind: "review",
        reuseKeys: ["requirementsSha256", "scopeSha256", "commitSha"],
      },
    ],
  },
  "PID-NC": {
    intake: [{ actors: ["fde"], kind: "consult", reuseKeys: ["requirementsSha256"] }],
    "customer-onboarding": [
      { actors: ["change-analyst"], kind: "consult", reuseKeys: ["requirementsSha256"] },
    ],
    estimation: [
      {
        actors: ["builder", "security", "standards"],
        kind: "consult",
        reuseKeys: ["requirementsSha256", "scopeSha256"],
      },
    ],
    "security-compliance-approval": [
      {
        actors: ["standards", "change-analyst"],
        kind: "consult",
        reuseKeys: ["requirementsSha256", "scopeSha256"],
        sameTurnAsHandoff: true,
      },
    ],
    build: [
      {
        actors: ["security", "standards"],
        kind: "review",
        reuseKeys: ["requirementsSha256", "scopeSha256", "commitSha"],
      },
    ],
  },
};

/** Human-gate stage → stage to return to on REJECT. */
export const REJECT_RETURNS_TO: Record<HumanGateId, string> = {
  proposal: "proposal",
  "finance-approval": "estimation",
  "security-compliance-approval": "security-compliance-approval",
  "release-gate": "build",
};

export const SCOPE_FREEZE_GATE: HumanGateId = "security-compliance-approval";

export const AUTO_TEST_GATE = true;
export const MERGE_METHOD = "merge-commit" as const;
export const DEPLOY_BY = "customer-repo-ci" as const;
