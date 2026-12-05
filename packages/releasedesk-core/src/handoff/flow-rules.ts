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
export const FLOW_RULES_VERSION = "1.2.1" as const;
/** Estimation completes only on the Change Analyst stage-return, never on a specialist consult-return. */
export const ESTIMATION_COMPLETES_ON: TeammateId = "change-analyst";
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
  /**
   * Earlier stages whose evidence (same requestId, actor, requirementsSha256)
   * may be reused instead of a fresh consult. Never used for human-gate
   * decisions themselves, only for teammate consult input.
   */
  reuseFromStages?: readonly string[];
};

export const PARALLEL_GROUPS: Record<
  ProcessId,
  Partial<Record<string, readonly ParallelGroup[]>>
> = {
  "PID-ER": {
    intake: [{ actors: ["fde"], kind: "consult", reuseKeys: ["requirementsSha256"] }],
    estimation: [
      {
        actors: ["security", "standards"],
        kind: "consult",
        reuseKeys: ["requirementsSha256", "scopeSha256"],
        sameTurnAsHandoff: true,
      },
    ],
    "security-compliance-approval": [
      {
        actors: ["standards", "change-analyst"],
        kind: "consult",
        reuseKeys: ["requirementsSha256", "scopeSha256"],
        sameTurnAsHandoff: true,
        reuseFromStages: ["estimation"],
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
        sameTurnAsHandoff: true,
      },
    ],
    "security-compliance-approval": [
      {
        actors: ["standards", "change-analyst"],
        kind: "consult",
        reuseKeys: ["requirementsSha256", "scopeSha256"],
        sameTurnAsHandoff: true,
        reuseFromStages: ["estimation"],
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

// ---------------------------------------------------------------------------
// Gate automation (flow-rules 1.2.0, Vishal t790u). Proposal, customer
// onboarding activation and the security blocker waiver are NOT automated.
// Every automatic decision is recorded as decidedBy "rule:<id>" with evidence,
// never as a typed APPROVE. Any rule input missing or ambiguous = human card.
// ---------------------------------------------------------------------------

export const RULE_FINANCE_REASK = "finance-reask-10pct" as const;
export const RULE_COMBINED_CARD = "combined-fin-sec-card" as const;
export const RULE_ER_RELEASE = "er-release-auto" as const;
export type GateRuleId = typeof RULE_FINANCE_REASK | typeof RULE_COMBINED_CARD | typeof RULE_ER_RELEASE;

/** Rule 1: a re-asked finance estimate is auto-approved when <= approved * (1 + tolerance). */
export const FINANCE_REASK_TOLERANCE = 0.1;
/** Rule 1: at most this many automatic finance re-approvals per request. */
export const FINANCE_REASK_MAX_PER_REQUEST = 1;

/** Rule 2: finance-approval and security-compliance-approval are raised as one card (owner: security). */
export const COMBINED_FINANCE_SECURITY_CARD = true;
export const COMBINED_CARD_GATES = ["finance-approval", "security-compliance-approval"] as const;
export const COMBINED_CARD_OWNER: TeammateId = "security";

/** Rule 3: process ids whose release gate may be decided by rule. PID-NC always stays human. */
export const AUTO_RELEASE_PROCESSES: readonly ProcessId[] = ["PID-ER"];

/**
 * Rule 3 path list. A changed file matches when any path segment, or any part of the
 * file name split on . - _, is in a set below, or its extension is listed. Segment based,
 * lower-cased; a false positive only sends the release to a human.
 */
export const AUTH_PATH_SEGMENTS = [
  "auth", "authn", "authz", "authentication", "authorization", "login", "logout", "session",
  "sessions", "oauth", "sso", "jwt", "rbac", "permission", "permissions", "acl", "password",
  "passwords", "credential", "credentials", "secret", "secrets", "token", "tokens",
] as const;
export const DATA_MODEL_PATH_SEGMENTS = [
  "migrations", "migration", "schema", "schemas", "model", "models", "prisma", "drizzle",
  "db", "database", "entities", "entity", "seeds", "seed",
] as const;
export const DATA_MODEL_FILE_EXTENSIONS = [".sql", ".prisma"] as const;

export function matchesAuthDataPath(file: string): boolean {
  const lower = file.toLowerCase().replace(/\\/g, "/");
  if (DATA_MODEL_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  const parts = lower.split("/").flatMap((segment) => [segment, ...segment.split(/[.\-_]/)]);
  const set = new Set<string>([...AUTH_PATH_SEGMENTS, ...DATA_MODEL_PATH_SEGMENTS]);
  return parts.some((part) => part !== "" && set.has(part));
}
