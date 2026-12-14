import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertProposalAllowed, classifyChange, isProtected, type ChangeDirection } from "./guard.js";
import type { RuleProposalV1 } from "./schema.js";
import { assertInside } from "./store.js";
import type { LearningStats } from "./stats.js";

export type ProposalCandidate = {
  ruleId: string;
  parameter: string;
  current: unknown;
  proposed: unknown;
  requestIds?: string[];
  rationale?: string;
};

export type RefusedChange = {
  ruleId: string;
  parameter: string;
  current: unknown;
  proposed: unknown;
  direction: ChangeDirection;
  reason: "protected-loosen";
};

export type LearningObservation = {
  reason: string;
  n: number;
  ruleId?: string;
  parameter?: string;
};

export type ProposalBatch = {
  proposals: RuleProposalV1[];
  refused: RefusedChange[];
  observations: LearningObservation[];
};

const DEFAULT_MIN_N = 20;

/**
 * Deterministic proposals. Stats-derived ideas need n >= minN.
 * Explicit candidates are still judged by the guard (tests and a future reviewer).
 * The CLI does not pass candidates. Nothing here edits a rule.
 */
export function generateProposals(
  stats: LearningStats,
  opts?: { minN?: number; window?: string; createdAt?: string; candidates?: readonly ProposalCandidate[] },
): ProposalBatch {
  const minN = opts?.minN ?? DEFAULT_MIN_N;
  const window = opts?.window ?? "all";
  const createdAt = opts?.createdAt ?? "1970-01-01T00:00:00.000Z";
  const proposals: RuleProposalV1[] = [];
  const refused: RefusedChange[] = [];
  const observations: LearningObservation[] = [];

  const thin = stats.rules.filter((rule) => rule.n > 0 && rule.n < minN);
  const firstThin = thin[0];
  if (firstThin) observations.push({ reason: "insufficient evidence", n: firstThin.n, ruleId: thin.length === 1 ? firstThin.key : undefined });

  if (stats.failedInputDetail === "unavailable") {
    observations.push({ reason: "failed-input detail unavailable", n: stats.gates.reduce((sum, gate) => sum + gate.n, 0) });
  }

  for (const rule of stats.rules) {
    if (rule.n < minN) continue;
    const top = rule.topFailedInputs[0];
    if (!top || top.n / rule.n < 0.6) continue;
    observations.push({
      reason: `human-required input ${top.input} is ${top.n}/${rule.n}; no threshold was changed`,
      n: rule.n,
      ruleId: rule.key,
      parameter: top.input,
    });
  }

  const escalation = stats.escalations;
  if (escalation.n >= minN && escalation.rate !== null && escalation.rate >= 0.5) {
    judge(
      {
        ruleId: "remediation",
        parameter: "escalationVisibility",
        current: 0,
        proposed: 1,
        requestIds: stats.processes.flatMap((process) => process.requestIds),
        rationale: "Escalations are common. Propose a visibility note. The round cap and token budget stay as they are.",
      },
      { stats, window, createdAt, proposals, refused },
    );
  }

  for (const candidate of opts?.candidates ?? []) {
    judge(candidate, { stats, window, createdAt, proposals, refused });
  }

  return { proposals, refused, observations };
}

function judge(
  candidate: ProposalCandidate,
  ctx: {
    stats: LearningStats;
    window: string;
    createdAt: string;
    proposals: RuleProposalV1[];
    refused: RefusedChange[];
  },
): void {
  const direction = classifyChange(candidate.ruleId, candidate.parameter, candidate.current, candidate.proposed);
  const guarded = isProtected(candidate.ruleId, candidate.parameter);
  if (guarded && direction === "loosen") {
    ctx.refused.push({
      ruleId: candidate.ruleId,
      parameter: candidate.parameter,
      current: candidate.current,
      proposed: candidate.proposed,
      direction,
      reason: "protected-loosen",
    });
    return;
  }
  if (direction === "neutral") return;
  const rule = ctx.stats.rules.find((item) => item.key === candidate.ruleId);
  const proposal: RuleProposalV1 = {
    schema: "rule-proposal.v1",
    id: proposalId(candidate, ctx.window),
    createdAt: ctx.createdAt,
    ruleId: candidate.ruleId,
    parameter: candidate.parameter,
    current: candidate.current,
    proposed: candidate.proposed,
    direction,
    protected: guarded,
    evidence: {
      n: rule?.n ?? 0,
      window: ctx.window,
      metrics: {
        source: rule ? "outcomes" : "explicit-candidate",
        autoApprovalRate: rule?.autoApproval.rate ?? null,
        humanRequiredRate: rule?.humanRequired.rate ?? null,
      },
      requestIds: candidate.requestIds ?? rule?.requestIds ?? [],
    },
    rationale:
      candidate.rationale ??
      `${candidate.parameter} ${String(candidate.current)} -> ${String(candidate.proposed)} (${direction}). A human must type APPROVE before any rule file changes.`,
    status: "proposed",
    applies: "never-automatically",
    requiredApproval: "human-typed-APPROVE",
  };
  assertProposalAllowed(proposal);
  ctx.proposals.push(proposal);
}

export function proposalId(candidate: ProposalCandidate, window: string): string {
  return createHash("sha256")
    .update(`${candidate.ruleId}|${candidate.parameter}|${JSON.stringify(candidate.proposed)}|${window}`)
    .digest("hex");
}

/** Writes proposals/<id>.json and proposals/INDEX.md under dir. Refusals are listed in the index. */
export function writeProposals(dir: string, batch: ProposalBatch): { dir: string; files: string[] } {
  const folder = assertInside(dir, path.join(dir, "proposals"));
  mkdirSync(folder, { recursive: true });
  const files: string[] = [];
  for (const proposal of batch.proposals) {
    const file = assertInside(dir, path.join(folder, `${proposal.id}.json`));
    writeFileSync(file, `${JSON.stringify(proposal, null, 2)}\n`, "utf8");
    files.push(file);
  }
  const index = assertInside(dir, path.join(folder, "INDEX.md"));
  writeFileSync(index, renderIndex(batch), "utf8");
  files.push(index);
  return { dir: folder, files };
}

function renderIndex(batch: ProposalBatch): string {
  const lines = [
    "# Rule proposals",
    "",
    "These files do not change a rule. applies: never-automatically. A human types APPROVE in a reviewed change.",
    "",
    "## Proposals",
  ];
  if (batch.proposals.length === 0) lines.push("- none");
  for (const proposal of batch.proposals) {
    lines.push(`- \`${proposal.id}\` ${proposal.ruleId} ${proposal.parameter} ${proposal.direction} (protected: ${proposal.protected})`);
  }
  lines.push("", "## Refused", "");
  if (batch.refused.length === 0) lines.push("- none");
  for (const refused of batch.refused) {
    lines.push(`- ${refused.reason}: ${refused.ruleId} ${refused.parameter} (${refused.direction})`);
  }
  lines.push("", "## Observations", "");
  if (batch.observations.length === 0) lines.push("- none");
  for (const observation of batch.observations) {
    lines.push(`- ${observation.reason} (n=${observation.n})`);
  }
  lines.push("");
  return lines.join("\n");
}
