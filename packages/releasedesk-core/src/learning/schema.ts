import { z } from "zod";

export const OUTCOME_SCHEMA = "outcome.v1" as const;
export const PROPOSAL_SCHEMA = "rule-proposal.v1" as const;

const StringList = z.array(z.string());

export const GateOutcomeSchema = z
  .object({
    schema: z.literal(OUTCOME_SCHEMA),
    kind: z.literal("gate"),
    id: z.string().min(1),
    requestId: z.string().min(1),
    pid: z.enum(["PID-ER", "PID-NC"]),
    pidVersion: z.string().min(1),
    gate: z.string().min(1),
    decidedBy: z.string().min(1),
    decisionKind: z.enum(["rule", "human"]),
    ruleId: z.string().min(1).optional(),
    result: z.enum(["approved", "rejected", "human-required"]),
    failedInputs: StringList,
    evidence: z.record(z.string(), z.unknown()),
    askedAt: z.string().min(1).optional(),
    decidedAt: z.string().min(1),
    latencyMs: z.number().int().nonnegative().optional(),
    flowRulesVersion: z.string().min(1),
  })
  .strict();
export type GateOutcomeV1 = z.infer<typeof GateOutcomeSchema>;

export const RequestOutcomeSchema = z
  .object({
    schema: z.literal(OUTCOME_SCHEMA),
    kind: z.literal("request"),
    id: z.string().min(1),
    requestId: z.string().min(1),
    pid: z.enum(["PID-ER", "PID-NC"]),
    startedAt: z.string().min(1),
    endedAt: z.string().min(1).optional(),
    finalStatus: z.enum(["done", "open", "rejected", "stopped"]),
    stageDurationsMs: z.record(z.string(), z.number()),
    rejectCount: z.number().int().nonnegative(),
    anomalyCount: z.number().int().nonnegative(),
    remediationRounds: z.number().int().nonnegative(),
    escalations: z.number().int().nonnegative(),
    firstPassGreen: z.boolean().nullable(),
    tokens: z
      .object({
        total: z.number().int().nonnegative().nullable(),
        measurement: z.enum(["measured", "estimated", "unreported"]),
      })
      .strict(),
    costUsd: z.number().nonnegative().nullable(),
    post: z
      .object({
        deployResult: z.enum(["unknown", "ok", "failed"]),
        reverted: z.boolean().nullable(),
        incident: z.boolean().nullable(),
      })
      .strict(),
  })
  .strict();
export type RequestOutcomeV1 = z.infer<typeof RequestOutcomeSchema>;

export const OutcomeSchema = z.discriminatedUnion("kind", [GateOutcomeSchema, RequestOutcomeSchema]);
export type OutcomeV1 = z.infer<typeof OutcomeSchema>;

export const RuleProposalSchema = z
  .object({
    schema: z.literal(PROPOSAL_SCHEMA),
    id: z.string().min(1),
    createdAt: z.string().min(1),
    ruleId: z.string().min(1),
    parameter: z.string().min(1),
    current: z.unknown(),
    proposed: z.unknown(),
    direction: z.enum(["tighten", "loosen", "neutral"]),
    protected: z.boolean(),
    evidence: z
      .object({
        n: z.number().int().nonnegative(),
        window: z.string().min(1),
        metrics: z.record(z.string(), z.unknown()),
        requestIds: StringList,
      })
      .strict(),
    rationale: z.string().min(1),
    status: z.literal("proposed"),
    applies: z.literal("never-automatically"),
    requiredApproval: z.literal("human-typed-APPROVE"),
  })
  .strict();
export type RuleProposalV1 = z.infer<typeof RuleProposalSchema>;
