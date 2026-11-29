import { z } from "zod";
import { REQUEST_ID, SHA256_HEX, canonicalJson, sha256Hex } from "./canonical.js";
import { findSecrets } from "./secrets.js";

/**
 * FDE requirements document (fde-requirements.v1).
 *
 * Seven discovery areas are always present (business, functional, technical,
 * nonFunctional, security, commercial, acceptance). Every area and every item
 * says whether it was stated, inferred (with a cited source), not stated, or
 * not applicable, so nothing is invented to fill a template. The buildable
 * piece is the proposal (a change for PID-ER, an architecture for PID-NC) and
 * the requirements that trace to it; until enough is stated the proposal is
 * null and the document carries blocking questions instead.
 *
 * Each revision is immutable and identified by its sha256. `scopeSha256`
 * covers only the buildable scope, so Builder can be bound to it while
 * wording, risks or commercial notes change.
 */

export const REQUIREMENTS_SCHEMA = "fde-requirements.v1" as const;
/** Scoped code reading, never a whole-repo dump. */
export const MAX_PATHS_READ = 40;
export const MAX_LINES_READ = 4000;
/** Questions for the requestor per turn (relayed by Lead). */
export const MAX_QUESTIONS_PER_TURN = 2;

export const BASIS = ["stated", "inferred", "not-stated", "n/a"] as const;
export type Basis = (typeof BASIS)[number];

/** The seven discovery areas, their item kinds and id prefixes. */
export const AREA_KINDS = {
  business: { prefix: "BIZ", kinds: ["objective", "problem", "outcome"] },
  functional: { prefix: "FUN", kinds: ["end-user-role", "workflow", "business-rule"] },
  technical: { prefix: "TEC", kinds: ["architecture", "stack", "integration"] },
  nonFunctional: { prefix: "NFR", kinds: ["performance", "scalability", "availability", "other"] },
  security: { prefix: "SEC", kinds: ["data-classification", "access", "compliance"] },
  commercial: { prefix: "COM", kinds: ["deadline", "stated-budget", "delivery-constraint"] },
  acceptance: { prefix: "ACC", kinds: ["success-criterion", "definition-of-done"] },
} as const;
export type AreaId = keyof typeof AREA_KINDS;
export const AREA_IDS = Object.keys(AREA_KINDS) as AreaId[];

/** Words that mean nothing without a number. */
const VAPOUR =
  /\b(?:scalable|scale well|fast|quick|performant|high[- ]performance|highly available|high availability|responsive|real[- ]time|robust|seamless|reliable|low latency|blazing)\b/i;
/** A security item records requirements, never a conclusion. */
const SECURITY_CONCLUSION =
  /\b(?:is|are|already|fully|now|will be)\s+(?:compliant|secure|approved|certified)\b|\bcompliance (?:is )?(?:confirmed|verified|achieved|met)\b|\b(?:approved|signed off)\b/i;

const RepoPath = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => !p.startsWith("/") && !p.includes("\\") && !p.split("/").includes(".."), {
    message: "repo-relative path without .., backslashes or a leading /",
  });
const NonEmpty = z.string().trim().min(1);
const Sha256 = z.string().regex(SHA256_HEX);
const CommitSha = z.string().regex(/^[0-9a-f]{7,40}$/);

/**
 * Where a stated or inferred fact came from.
 * intake-card: an intake ref from sources.intakeRefs; customer-doc: sources.customerDoc.sha256;
 * customer-conversation: sources.customerConversation.sha256; requestor-answer: an answered question id (Q-n);
 * code: "<path>[:<line>]@<commit>" within pathsRead.
 */
export const SourceSchema = z
  .object({
    kind: z.enum(["intake-card", "customer-doc", "customer-conversation", "requestor-answer", "code"]),
    ref: NonEmpty,
  })
  .strict();
export type Source = z.infer<typeof SourceSchema>;

export const CitationSchema = z
  .object({
    path: RepoPath,
    line: z.number().int().positive().optional(),
    symbol: NonEmpty.optional(),
  })
  .strict();

const MeasureSchema = z
  .object({
    metric: NonEmpty,
    target: z.number().finite(),
    unit: NonEmpty,
    comparator: z.enum(["<=", "<", ">=", ">", "="]),
  })
  .strict();

const AreaItemSchema = z
  .object({
    id: z.string().regex(/^(?:BIZ|FUN|TEC|NFR|SEC|COM|ACC)-\d+$/),
    kind: NonEmpty,
    text: NonEmpty,
    basis: z.enum(BASIS),
    source: SourceSchema.optional(),
    /** Non-functional only: the number that makes it testable. */
    measure: MeasureSchema.optional(),
  })
  .strict();
export type AreaItem = z.infer<typeof AreaItemSchema>;

const AreaSchema = z.object({ basis: z.enum(BASIS), items: z.array(AreaItemSchema) }).strict();

const AcceptanceCriterionSchema = z
  .object({
    id: z.string().regex(/^AC-(?:FR|TR)-\d+\.\d+$/),
    given: NonEmpty,
    when: NonEmpty,
    then: NonEmpty,
  })
  .strict();

const VerificationSchema = z.enum(["unit-test", "integration-test", "e2e-test", "manual-check", "review", "metric"]);
const StatedOrInferred = z.enum(["stated", "inferred"]);

const FunctionalRequirementSchema = z
  .object({
    id: z.string().regex(/^FR-\d+$/),
    statement: NonEmpty,
    priority: z.enum(["must", "should", "could"]),
    basis: StatedOrInferred,
    source: SourceSchema,
    acceptanceCriteria: z.array(AcceptanceCriterionSchema).min(1),
    verification: VerificationSchema,
  })
  .strict();

const TechnicalRequirementSchema = z
  .object({
    id: z.string().regex(/^TR-\d+$/),
    category: z.enum(["architecture", "data", "integration", "security", "performance", "operability", "constraint"]),
    statement: NonEmpty,
    basis: StatedOrInferred,
    source: SourceSchema,
    acceptanceCriteria: z.array(AcceptanceCriterionSchema).min(1),
    verification: VerificationSchema,
    citations: z.array(CitationSchema),
    tracesTo: z.array(z.string().regex(/^FR-\d+$/)),
  })
  .strict();

const Classification = z.enum(["public", "internal", "confidential", "restricted"]);

const ArchitectureProposalSchema = z
  .object({
    kind: z.literal("architecture"),
    components: z
      .array(
        z
          .object({
            name: NonEmpty,
            responsibility: NonEmpty,
            /** A technology only when stated, inferred from a source, or proposed with a rationale. Never silently invented. */
            technology: z
              .object({
                name: NonEmpty,
                basis: z.enum(["stated", "inferred", "proposed"]),
                source: SourceSchema.optional(),
                rationale: NonEmpty.optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .min(1),
    dataStores: z.array(z.object({ name: NonEmpty, contents: NonEmpty, classification: Classification }).strict()),
    integrations: z
      .array(z.object({ name: NonEmpty, direction: z.enum(["inbound", "outbound", "both"]), purpose: NonEmpty }).strict()),
    userJourneys: z
      .array(
        z
          .object({
            id: z.string().regex(/^UJ-\d+$/),
            endUserRole: NonEmpty,
            steps: z.array(NonEmpty).min(1),
            tracesTo: z.array(z.string().regex(/^FR-\d+$/)).min(1),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const ChangeProposalSchema = z
  .object({
    kind: z.literal("change"),
    changes: z
      .array(
        z
          .object({
            path: RepoPath,
            symbol: NonEmpty.optional(),
            changeType: z.enum(["add", "modify", "delete"]),
            description: NonEmpty,
            /** The read evidence: the file itself, or for `add` the neighbour it follows. */
            citation: CitationSchema,
            /** FR/TR ids this change implements. */
            tracesTo: z.array(z.string().regex(/^(?:FR|TR)-\d+$/)).min(1),
          })
          .strict(),
      )
      .min(1),
    willNotTouch: z.array(NonEmpty).min(1),
    testApproach: z.array(NonEmpty).min(1),
  })
  .strict();

export const RequirementsDocumentSchema = z
  .object({
    schema: z.literal(REQUIREMENTS_SCHEMA),
    requestId: z.string().regex(REQUEST_ID),
    pid: z.enum(["PID-ER", "PID-NC"]),
    revision: z.number().int().min(1),
    previousSha256: Sha256.nullable(),
    changeNote: NonEmpty.nullable(),
    createdAt: z.string().datetime({ offset: true }),
    sources: z
      .object({
        intakeRefs: z.array(z.string().regex(/^intake:[^@\s]+@\S+$/)),
        customerDoc: z.object({ sha256: Sha256, bindingSha256: Sha256 }).strict().nullable(),
        /** Present when the baseline was extracted from a customer conversation (V2 front door). Optional so existing intake-sourced documents keep their hashes. */
        customerConversation: z.object({ sha256: Sha256, bindingSha256: Sha256 }).strict().nullable().optional(),
        repo: z
          .object({
            fullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
            commitSha: CommitSha,
            access: z.enum(["verified", "unverified-host"]),
          })
          .strict()
          .nullable(),
      })
      .strict(),
    summary: NonEmpty,
    areas: z
      .object({
        business: AreaSchema,
        functional: AreaSchema,
        technical: AreaSchema,
        nonFunctional: AreaSchema,
        security: AreaSchema,
        commercial: AreaSchema,
        acceptance: AreaSchema,
      })
      .strict(),
    requirements: z
      .object({
        functional: z.array(FunctionalRequirementSchema),
        technical: z.array(TechnicalRequirementSchema),
      })
      .strict(),
    /** The buildable piece. Null until enough is stated; then blocking questions are required. */
    proposal: z.discriminatedUnion("kind", [ArchitectureProposalSchema, ChangeProposalSchema]).nullable(),
    assumptions: z.array(NonEmpty),
    outOfScope: z.array(NonEmpty),
    risks: z.array(
      z
        .object({
          id: z.string().regex(/^RISK-\d+$/),
          description: NonEmpty,
          likelihood: z.enum(["low", "medium", "high"]),
          impact: z.enum(["low", "medium", "high"]),
          mitigation: NonEmpty,
        })
        .strict(),
    ),
    openQuestions: z.array(
      z
        .object({
          id: z.string().regex(/^Q-\d+$/),
          area: z.enum(AREA_IDS as [AreaId, ...AreaId[]]),
          question: NonEmpty,
          status: z.enum(["asking", "queued", "answered", "withdrawn"]),
          blocking: z.boolean(),
          answer: NonEmpty.optional(),
        })
        .strict(),
    ),
    pathsRead: z.array(
      z
        .object({
          path: RepoPath,
          lines: z.string().regex(/^\d+-\d+$/),
          blobSha: z.string().regex(/^[0-9a-f]{7,64}$/).optional(),
        })
        .strict(),
    ),
    /** Specialist input the FDE thinks is needed. Lead decides; the FDE never consults. */
    specialistNeeds: z.array(
      z.object({ teammate: z.enum(["standards", "security", "builder"]), question: NonEmpty }).strict(),
    ),
  })
  .strict();

export type RequirementsDocument = z.infer<typeof RequirementsDocumentSchema>;

export type RequirementsHandoffFields = {
  requirementsRef: string;
  requirementsSha256: string;
  requirementsRevision: number;
  scopeSha256: string;
};

export type RequirementsValidation =
  | {
      ok: true;
      document: RequirementsDocument;
      requirementsSha256: string;
      scopeSha256: string;
      /** False when the proposal is still null (blocking questions outstanding). */
      buildable: boolean;
      coverage: { filesRead: number; linesRead: number };
      handoffFields: RequirementsHandoffFields;
    }
  | { ok: false; errors: string[] };

export function requirementsRef(requestId: string, revision: number): string {
  return `memory:pid.requirements.${requestId}.r${revision}`;
}

export function requirementsSha256(doc: RequirementsDocument): string {
  return sha256Hex(canonicalJson(doc));
}

/**
 * Hash of the buildable scope only: requirement statements and acceptance
 * criteria, the proposal, and the testable constraints the build must meet
 * (non-functional, security, acceptance areas). Business context, commercial
 * notes, risks, questions and wording elsewhere are excluded.
 */
export function scopeSha256(doc: RequirementsDocument): string {
  const items = (area: AreaId) =>
    doc.areas[area].items.map((i) => ({ id: i.id, kind: i.kind, text: i.text, basis: i.basis, measure: i.measure }));
  return sha256Hex(
    canonicalJson({
      schema: "fde-scope.v1",
      requestId: doc.requestId,
      pid: doc.pid,
      functional: doc.requirements.functional.map((r) => ({ id: r.id, statement: r.statement, acceptanceCriteria: r.acceptanceCriteria })),
      technical: doc.requirements.technical.map((r) => ({ id: r.id, statement: r.statement, acceptanceCriteria: r.acceptanceCriteria })),
      proposal: doc.proposal,
      nonFunctional: items("nonFunctional"),
      security: items("security"),
      acceptance: items("acceptance"),
    }),
  );
}

/** A material change is one that changes the buildable scope. */
export function isMaterialChange(previous: RequirementsDocument, next: RequirementsDocument): boolean {
  return scopeSha256(previous) !== scopeSha256(next);
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) dup.add(v);
    seen.add(v);
  }
  return [...dup];
}

export function validateRequirementsDocument(raw: unknown): RequirementsValidation {
  const parsed = RequirementsDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "document"}: ${issue.message}`),
    };
  }
  const doc = parsed.data;
  const errors: string[] = [];

  if (doc.sources.intakeRefs.length === 0 && !doc.sources.customerConversation) {
    errors.push("a document needs at least one intake ref or a customer conversation");
  }

  if (doc.revision === 1 && (doc.previousSha256 !== null || doc.changeNote !== null)) {
    errors.push("revision 1 has previousSha256 null and changeNote null");
  }
  if (doc.revision > 1 && (doc.previousSha256 === null || doc.changeNote === null)) {
    errors.push("a revision after 1 names previousSha256 and a changeNote");
  }

  // Scoped reading: record what was read, cap it, and cite only what was read.
  const ranges = new Map<string, Array<[number, number]>>();
  let linesRead = 0;
  for (const read of doc.pathsRead) {
    const [start, end] = read.lines.split("-").map(Number) as [number, number];
    if (start < 1 || end < start) errors.push(`pathsRead ${read.path} has an invalid range ${read.lines}`);
    else linesRead += end - start + 1;
    ranges.set(read.path, [...(ranges.get(read.path) ?? []), [start, end]]);
  }
  if (ranges.size > MAX_PATHS_READ) errors.push(`read ${ranges.size} files; the cap is ${MAX_PATHS_READ}`);
  if (linesRead > MAX_LINES_READ) errors.push(`read ${linesRead} lines; the cap is ${MAX_LINES_READ}`);
  if (doc.pathsRead.length > 0 && !doc.sources.repo) errors.push("pathsRead needs sources.repo (the repo and commit read)");

  const checkRead = (where: string, p: string, line?: number) => {
    const read = ranges.get(p);
    if (!read) {
      errors.push(`${where} cites ${p}, which is not in pathsRead (cite only code that was read)`);
      return;
    }
    if (line !== undefined && !read.some(([s, e]) => line >= s && line <= e)) {
      errors.push(`${where} cites ${p}:${line}, outside the lines read`);
    }
  };

  const answered = new Set(doc.openQuestions.filter((q) => q.status === "answered").map((q) => q.id));
  const checkSource = (where: string, source: Source) => {
    switch (source.kind) {
      case "intake-card":
        if (!doc.sources.intakeRefs.includes(source.ref)) errors.push(`${where} source ${source.ref} is not in sources.intakeRefs`);
        break;
      case "customer-doc":
        if (!doc.sources.customerDoc || doc.sources.customerDoc.sha256 !== source.ref) {
          errors.push(`${where} source must be the customer doc sha256 in sources.customerDoc`);
        }
        break;
      case "customer-conversation":
        if (!doc.sources.customerConversation || doc.sources.customerConversation.sha256 !== source.ref) {
          errors.push(`${where} source must be the customer conversation sha256 in sources.customerConversation`);
        }
        break;
      case "requestor-answer":
        if (!answered.has(source.ref)) errors.push(`${where} source ${source.ref} is not an answered question`);
        break;
      case "code": {
        const m = /^([^@:]+)(?::(\d+))?@([0-9a-f]{7,40})$/.exec(source.ref);
        if (!m) {
          errors.push(`${where} code source is <path>[:<line>]@<commit>`);
          break;
        }
        if (!doc.sources.repo || doc.sources.repo.commitSha !== m[3]) {
          errors.push(`${where} code source commit ${m[3]} is not sources.repo.commitSha`);
        }
        checkRead(where, m[1]!, m[2] ? Number(m[2]) : undefined);
        break;
      }
    }
  };

  // Areas: always present, honest about what was stated.
  for (const areaId of AREA_IDS) {
    const area = doc.areas[areaId];
    const spec = AREA_KINDS[areaId];
    for (const item of area.items) {
      const where = `areas.${areaId}.${item.id}`;
      if (!item.id.startsWith(`${spec.prefix}-`)) errors.push(`${where} id must start ${spec.prefix}-`);
      if (!(spec.kinds as readonly string[]).includes(item.kind)) {
        errors.push(`${where} kind ${item.kind} is not one of ${spec.kinds.join(", ")}`);
      }
      if (item.basis === "stated" || item.basis === "inferred") {
        if (!item.source) errors.push(`${where} is ${item.basis} and must cite a source`);
        else checkSource(where, item.source);
      } else if (item.source) {
        errors.push(`${where} is ${item.basis}; it has no source`);
      }
      if (item.measure && areaId !== "nonFunctional") errors.push(`${where} measure belongs on non-functional items`);
      if (areaId === "nonFunctional" && (item.basis === "stated" || item.basis === "inferred") && !item.measure) {
        errors.push(`${where} must be measurable (metric, comparator, target, unit) or not-stated`);
      }
      if (areaId === "nonFunctional" && !item.measure && item.basis !== "not-stated" && item.basis !== "n/a" && VAPOUR.test(item.text)) {
        errors.push(`${where} "${item.text}" has no number`);
      }
      if (areaId === "security" && SECURITY_CONCLUSION.test(item.text)) {
        errors.push(`${where} records requirements only; it never concludes compliance or approval (that is Security and Standards)`);
      }
      if (areaId === "commercial" && item.basis === "inferred") {
        errors.push(`${where} commercial items are what the requestor stated, never inferred`);
      }
      if (areaId === "commercial" && item.source?.kind === "code") {
        errors.push(`${where} commercial items come from the card, the customer conversation, the customer doc or a requestor answer`);
      }
    }
    const bases = new Set(area.items.map((i) => i.basis));
    if ((area.basis === "stated" || area.basis === "inferred") && !bases.has(area.basis)) {
      errors.push(`areas.${areaId} is ${area.basis} but has no ${area.basis} item`);
    }
    if ((area.basis === "not-stated" || area.basis === "n/a") && (bases.has("stated") || bases.has("inferred"))) {
      errors.push(`areas.${areaId} is ${area.basis} but has stated or inferred items`);
    }
  }

  // Requirements: sourced, traceable, measurable where they claim performance.
  const frIds = new Set(doc.requirements.functional.map((r) => r.id));
  const reqIds = new Set([...frIds, ...doc.requirements.technical.map((r) => r.id)]);
  for (const r of doc.requirements.functional) checkSource(r.id, r.source);
  for (const tr of doc.requirements.technical) {
    checkSource(tr.id, tr.source);
    tr.citations.forEach((c) => checkRead(tr.id, c.path, c.line));
    for (const t of tr.tracesTo) if (!frIds.has(t)) errors.push(`${tr.id} traces to unknown ${t}`);
    if ((tr.category === "performance" || tr.category === "operability") && VAPOUR.test(tr.statement) && !/\d/.test(tr.statement)) {
      errors.push(`${tr.id} "${tr.statement}" has no number`);
    }
  }
  for (const r of [...doc.requirements.functional, ...doc.requirements.technical]) {
    for (const ac of r.acceptanceCriteria) {
      if (!ac.id.startsWith(`AC-${r.id}.`)) errors.push(`${ac.id} does not belong to ${r.id}`);
    }
  }

  // The buildable piece, or blocking questions instead of invention.
  const blockingAsking = doc.openQuestions.some((q) => q.blocking && q.status === "asking");
  if (doc.proposal === null) {
    if (!blockingAsking) {
      errors.push("no proposal yet: ask the blocking question(s) (status asking, blocking true) instead of guessing");
    }
  } else if (doc.pid === "PID-ER") {
    if (doc.proposal.kind !== "change") errors.push("PID-ER proposes a change to the verified repo (proposal.kind change)");
  } else if (doc.proposal.kind !== "architecture") {
    errors.push("PID-NC proposes an architecture (proposal.kind architecture)");
  }
  if (doc.proposal?.kind === "change") {
    if (!doc.sources.repo || doc.pathsRead.length === 0) errors.push("PID-ER must read the verified repo before proposing a change");
    doc.proposal.changes.forEach((ch, i) => {
      const where = `proposal.changes[${i}]`;
      checkRead(where, ch.citation.path, ch.citation.line);
      if (ch.changeType !== "add" && ch.citation.path !== ch.path) {
        errors.push(`${where} ${ch.changeType}s ${ch.path} but cites ${ch.citation.path}; read the file you change`);
      }
      for (const t of ch.tracesTo) if (!reqIds.has(t)) errors.push(`${where} traces to unknown ${t}`);
    });
  }
  if (doc.proposal?.kind === "architecture") {
    for (const j of doc.proposal.userJourneys) {
      for (const t of j.tracesTo) if (!frIds.has(t)) errors.push(`${j.id} traces to unknown ${t}`);
    }
    doc.proposal.components.forEach((c, i) => {
      const tech = c.technology;
      if (!tech) return;
      const where = `proposal.components[${i}].technology`;
      if (tech.basis === "proposed" && !tech.rationale) errors.push(`${where} is proposed and needs a rationale`);
      if (tech.basis !== "proposed") {
        if (!tech.source) errors.push(`${where} is ${tech.basis} and must cite a source`);
        else checkSource(where, tech.source);
      }
    });
  }

  const ids = [
    ...AREA_IDS.flatMap((a) => doc.areas[a].items.map((i) => i.id)),
    ...reqIds,
    ...doc.risks.map((r) => r.id),
    ...doc.openQuestions.map((q) => q.id),
    ...[...doc.requirements.functional, ...doc.requirements.technical].flatMap((r) => r.acceptanceCriteria.map((a) => a.id)),
  ];
  if (doc.proposal?.kind === "architecture") ids.push(...doc.proposal.userJourneys.map((j) => j.id));
  for (const dup of duplicates(ids)) errors.push(`duplicate id ${dup}`);

  const asking = doc.openQuestions.filter((q) => q.status === "asking").length;
  if (asking > MAX_QUESTIONS_PER_TURN) {
    errors.push(`${asking} questions are asking; at most ${MAX_QUESTIONS_PER_TURN} per turn (queue the rest)`);
  }
  for (const q of doc.openQuestions) {
    if (q.status === "answered" && !q.answer) errors.push(`${q.id} is answered but has no answer`);
  }

  const secrets = findSecrets(canonicalJson(doc));
  if (secrets.length > 0) {
    errors.push(
      `the document contains ${secrets.length} secret-shaped value(s) (${[...new Set(secrets.map((s) => s.type))].join(", ")}); redact before saving`,
    );
  }

  if (errors.length > 0) return { ok: false, errors };
  const reqSha = requirementsSha256(doc);
  const scope = scopeSha256(doc);
  return {
    ok: true,
    document: doc,
    requirementsSha256: reqSha,
    scopeSha256: scope,
    buildable: doc.proposal !== null,
    coverage: { filesRead: ranges.size, linesRead },
    handoffFields: {
      requirementsRef: requirementsRef(doc.requestId, doc.revision),
      requirementsSha256: reqSha,
      requirementsRevision: doc.revision,
      scopeSha256: scope,
    },
  };
}

/** Check that `next` is the revision after `previous` for the same request. */
export function checkNextRevision(previous: RequirementsDocument, next: RequirementsDocument): string[] {
  const errors: string[] = [];
  if (next.requestId !== previous.requestId) errors.push("a revision keeps the requestId");
  if (next.pid !== previous.pid) errors.push("a revision keeps the pid");
  if (next.revision !== previous.revision + 1) errors.push(`revision must be ${previous.revision + 1}`);
  if (next.previousSha256 !== requirementsSha256(previous)) errors.push("previousSha256 must be the sha256 of the previous revision");
  return errors;
}
