import { describe, expect, it } from "vitest";
import {
  AREA_IDS,
  MAX_LINES_READ,
  checkNextRevision,
  isMaterialChange,
  requirementsSha256,
  scopeSha256,
  validateRequirementsDocument,
  type RequirementsDocument,
} from "./document.js";

const CARD = "intake:REQ-20261129-101500@2026-11-29T06:30:00Z";
const SHA = "8e69e40aa";
const card = { kind: "intake-card" as const, ref: CARD };
const notStated = (prefix: string, kind: string, text: string) => ({ id: `${prefix}-1`, kind, text, basis: "not-stated" as const });

function erDoc(): RequirementsDocument {
  return {
    schema: "fde-requirements.v1",
    requestId: "REQ-20261129-101500",
    pid: "PID-ER",
    revision: 1,
    previousSha256: null,
    changeNote: null,
    createdAt: "2026-11-29T12:00:00+05:30",
    sources: { intakeRefs: [CARD], customerDoc: null, repo: { fullName: "acme/portal", commitSha: SHA, access: "verified" } },
    summary: "Add CSV export to the invoices page.",
    areas: {
      business: { basis: "stated", items: [{ id: "BIZ-1", kind: "objective", text: "Accountants reconcile invoices in spreadsheets.", basis: "stated", source: card }] },
      functional: {
        basis: "stated",
        items: [{ id: "FUN-1", kind: "end-user-role", text: "Signed-in customer (account owner)", basis: "stated", source: card }],
      },
      technical: {
        basis: "inferred",
        items: [{ id: "TEC-1", kind: "stack", text: "Next.js route handlers", basis: "inferred", source: { kind: "code", ref: `src/app/api/invoices/route.ts:12@${SHA}` } }],
      },
      nonFunctional: { basis: "not-stated", items: [notStated("NFR", "performance", "No export time target stated")] },
      security: {
        basis: "inferred",
        items: [{ id: "SEC-1", kind: "access", text: "Only the account's own invoices are exported", basis: "inferred", source: { kind: "code", ref: `src/app/api/invoices/route.ts@${SHA}` } }],
      },
      commercial: { basis: "stated", items: [{ id: "COM-1", kind: "deadline", text: "Before month-end close (30 Dec)", basis: "stated", source: card }] },
      acceptance: {
        basis: "stated",
        items: [{ id: "ACC-1", kind: "definition-of-done", text: "Export works for a real account and CI is green", basis: "stated", source: card }],
      },
    },
    requirements: {
      functional: [
        {
          id: "FR-1",
          statement: "A signed-in customer can download their invoices as CSV.",
          priority: "must",
          basis: "stated",
          source: card,
          acceptanceCriteria: [{ id: "AC-FR-1.1", given: "a customer with 3 invoices", when: "they click Export CSV", then: "a CSV with 3 rows downloads" }],
          verification: "e2e-test",
        },
      ],
      technical: [
        {
          id: "TR-1",
          category: "architecture",
          statement: "Add a GET handler beside the invoices route; reuse listInvoices.",
          basis: "inferred",
          source: { kind: "code", ref: `src/app/api/invoices/route.ts:12@${SHA}` },
          acceptanceCriteria: [{ id: "AC-TR-1.1", given: "an unauthenticated request", when: "GET /api/invoices/export", then: "401" }],
          verification: "integration-test",
          citations: [{ path: "src/app/api/invoices/route.ts", line: 12, symbol: "GET" }],
          tracesTo: ["FR-1"],
        },
      ],
    },
    proposal: {
      kind: "change",
      changes: [
        {
          path: "src/app/api/invoices/export/route.ts",
          changeType: "add",
          description: "New GET handler streaming CSV from listInvoices.",
          citation: { path: "src/app/api/invoices/route.ts", line: 12, symbol: "GET" },
          tracesTo: ["FR-1", "TR-1"],
        },
        {
          path: "src/components/InvoiceTable.tsx",
          symbol: "InvoiceTable",
          changeType: "modify",
          description: "Add an Export CSV button.",
          citation: { path: "src/components/InvoiceTable.tsx", line: 40, symbol: "InvoiceTable" },
          tracesTo: ["FR-1"],
        },
      ],
      willNotTouch: ["Payment flow (src/app/api/payments/**)", "Auth middleware"],
      testApproach: ["Integration test for 200/401 on the export route", "Playwright click-through"],
    },
    assumptions: ["Invoices fit in one response."],
    outOfScope: ["PDF export"],
    risks: [{ id: "RISK-1", description: "Large accounts time out", likelihood: "low", impact: "medium", mitigation: "Stream rows" }],
    openQuestions: [{ id: "Q-1", area: "functional", question: "Which columns does the accountant need?", status: "asking", blocking: false }],
    pathsRead: [
      { path: "src/app/api/invoices/route.ts", lines: "1-80" },
      { path: "src/components/InvoiceTable.tsx", lines: "1-120" },
    ],
    specialistNeeds: [],
  };
}

function ncDoc(): RequirementsDocument {
  const base = erDoc();
  return {
    ...base,
    pid: "PID-NC",
    summary: "Bakery ordering website.",
    sources: { ...base.sources, repo: null },
    areas: {
      ...base.areas,
      technical: { basis: "not-stated", items: [notStated("TEC", "stack", "No stack preference stated")] },
      security: {
        basis: "stated",
        items: [{ id: "SEC-1", kind: "data-classification", text: "Stores customer phone numbers (confidential)", basis: "stated", source: card }],
      },
      commercial: { basis: "stated", items: [{ id: "COM-1", kind: "stated-budget", text: "Card budget ₹50,000", basis: "stated", source: card }] },
    },
    requirements: { functional: base.requirements.functional, technical: [] },
    proposal: {
      kind: "architecture",
      components: [
        { name: "Web app", responsibility: "Menu and ordering", technology: { name: "Static site + serverless API", basis: "proposed", rationale: "Lowest running cost for the stated budget" } },
      ],
      dataStores: [{ name: "Orders", contents: "orders, phone numbers", classification: "confidential" }],
      integrations: [{ name: "Payment gateway", direction: "outbound", purpose: "Card payments" }],
      userJourneys: [{ id: "UJ-1", endUserRole: "Customer", steps: ["Browse menu", "Pay"], tracesTo: ["FR-1"] }],
    },
    pathsRead: [],
  };
}

function errorsOf(doc: unknown): string {
  const result = validateRequirementsDocument(doc);
  return result.ok ? "" : result.errors.join(" | ");
}

describe("fde-requirements.v1 (seven-area skeleton)", () => {
  it("accepts a PID-ER change proposal and returns hashes and handoff fields", () => {
    const result = validateRequirementsDocument(erDoc());
    if (!result.ok) throw new Error(result.errors.join("\n"));
    expect(result.buildable).toBe(true);
    expect(result.coverage).toEqual({ filesRead: 2, linesRead: 200 });
    expect(result.handoffFields).toEqual({
      requirementsRef: "memory:pid.requirements.REQ-20261129-101500.r1",
      requirementsSha256: result.requirementsSha256,
      requirementsRevision: 1,
      scopeSha256: result.scopeSha256,
    });
  });

  it("accepts a PID-NC architecture with no code read and a proposed (not invented) technology", () => {
    expect(errorsOf(ncDoc())).toBe("");
    const silent = ncDoc();
    if (silent.proposal?.kind === "architecture") silent.proposal.components[0]!.technology = { name: "Django", basis: "proposed" };
    expect(errorsOf(silent)).toMatch(/proposed and needs a rationale/);
    const fakeStated = ncDoc();
    if (fakeStated.proposal?.kind === "architecture") fakeStated.proposal.components[0]!.technology = { name: "Django", basis: "stated" };
    expect(errorsOf(fakeStated)).toMatch(/must cite a source/);
  });

  it("requires all seven areas", () => {
    for (const area of AREA_IDS) {
      const doc = erDoc() as unknown as { areas: Record<string, unknown> };
      delete doc.areas[area];
      expect(errorsOf(doc)).toMatch(new RegExp(`areas.${area}`));
    }
  });

  it("accepts an honest not-stated area and refuses unsourced or mislabeled facts", () => {
    const doc = erDoc();
    doc.areas.business = { basis: "not-stated", items: [] };
    expect(errorsOf(doc)).toBe("");
    const unsourced = erDoc();
    delete unsourced.areas.business.items[0]!.source;
    expect(errorsOf(unsourced)).toMatch(/is stated and must cite a source/);
    const badRef = erDoc();
    badRef.areas.business.items[0]!.source = { kind: "intake-card", ref: "intake:other@2026-11-29T00:00:00Z" };
    expect(errorsOf(badRef)).toMatch(/not in sources.intakeRefs/);
    const noDoc = erDoc();
    noDoc.areas.business.items[0]!.source = { kind: "customer-doc", ref: "a".repeat(64) };
    expect(errorsOf(noDoc)).toMatch(/customer doc sha256/);
    const unanswered = erDoc();
    unanswered.areas.business.items[0]!.source = { kind: "requestor-answer", ref: "Q-1" };
    expect(errorsOf(unanswered)).toMatch(/not an answered question/);
    const wrongCommit = erDoc();
    wrongCommit.areas.technical.items[0]!.source = { kind: "code", ref: "src/app/api/invoices/route.ts@deadbeef" };
    expect(errorsOf(wrongCommit)).toMatch(/is not sources.repo.commitSha/);
    const mismatch = erDoc();
    mismatch.areas.business.basis = "not-stated";
    expect(errorsOf(mismatch)).toMatch(/business is not-stated but has stated or inferred items/);
    const wrongKind = erDoc();
    wrongKind.areas.functional.items[0]!.kind = "persona";
    expect(errorsOf(wrongKind)).toMatch(/kind persona is not one of end-user-role/);
    const wrongPrefix = erDoc();
    wrongPrefix.areas.functional.items[0]!.id = "BIZ-9";
    expect(errorsOf(wrongPrefix)).toMatch(/must start FUN-/);
  });

  it("bans unmeasurable non-functional requirements", () => {
    const doc = erDoc();
    doc.areas.nonFunctional = { basis: "stated", items: [{ id: "NFR-1", kind: "scalability", text: "Must be scalable", basis: "stated", source: card }] };
    expect(errorsOf(doc)).toMatch(/must be measurable/);
    doc.areas.nonFunctional.items[0]!.measure = { metric: "concurrent exports", comparator: ">=", target: 50, unit: "requests" };
    expect(errorsOf(doc)).toBe("");
    const tr = erDoc();
    tr.requirements.technical[0]!.category = "performance";
    tr.requirements.technical[0]!.statement = "The export must be fast.";
    expect(errorsOf(tr)).toMatch(/has no number/);
  });

  it("security records requirements, never a compliance conclusion", () => {
    const doc = erDoc();
    doc.areas.security.items[0]!.text = "The portal is already compliant with PCI DSS";
    expect(errorsOf(doc)).toMatch(/never concludes compliance/);
    const ok = erDoc();
    ok.areas.security.items.push({ id: "SEC-2", kind: "compliance", text: "Requestor states PCI DSS applies to card data", basis: "stated", source: card });
    expect(errorsOf(ok)).toBe("");
  });

  it("commercial items are only what the requestor stated, and stay out of the scope hash", () => {
    const doc = erDoc();
    doc.areas.commercial.items[0]!.basis = "inferred";
    expect(errorsOf(doc)).toMatch(/never inferred/);
    const priced = erDoc();
    priced.areas.commercial.items = [{ id: "COM-1", kind: "stated-budget", text: "Card budget ₹80,000", basis: "stated", source: card }];
    expect(scopeSha256(priced)).toBe(scopeSha256(erDoc()));
    expect(requirementsSha256(priced)).not.toBe(requirementsSha256(erDoc()));
  });

  it("returns blocking questions instead of an invented proposal", () => {
    const doc = ncDoc();
    doc.proposal = null;
    expect(errorsOf(doc)).toMatch(/ask the blocking question/);
    doc.openQuestions = [{ id: "Q-1", area: "functional", question: "Delivery or pickup only?", status: "asking", blocking: true }];
    const result = validateRequirementsDocument(doc);
    expect(result.ok && result.buildable).toBe(false);
    expect(result.ok).toBe(true);
  });

  it("rejects the wrong proposal kind for the PID", () => {
    expect(errorsOf({ ...erDoc(), pid: "PID-NC" })).toMatch(/PID-NC proposes an architecture/);
    expect(errorsOf({ ...ncDoc(), pid: "PID-ER" })).toMatch(/PID-ER proposes a change/);
  });

  it("rejects citations to code that was not read and untraced changes", () => {
    const doc = erDoc();
    doc.requirements.technical[0]!.citations = [{ path: "src/lib/billing.ts", symbol: "chargeCard" }];
    expect(errorsOf(doc)).toMatch(/cites src\/lib\/billing.ts, which is not in pathsRead/);
    const outside = erDoc();
    outside.requirements.technical[0]!.citations = [{ path: "src/app/api/invoices/route.ts", line: 500 }];
    expect(errorsOf(outside)).toMatch(/outside the lines read/);
    const modifyUnread = erDoc();
    if (modifyUnread.proposal?.kind === "change") {
      modifyUnread.proposal.changes[1]!.citation = { path: "src/app/api/invoices/route.ts", line: 3 };
      modifyUnread.proposal.changes[0]!.tracesTo = ["FR-7"];
    }
    const errs = errorsOf(modifyUnread);
    expect(errs).toMatch(/read the file you change/);
    expect(errs).toMatch(/traces to unknown FR-7/);
  });

  it("requires a code read for a PID-ER change and caps it", () => {
    expect(errorsOf({ ...erDoc(), pathsRead: [] })).toMatch(/must read the verified repo/);
    const big = erDoc();
    big.pathsRead.push({ path: "src/huge.ts", lines: `1-${MAX_LINES_READ}` });
    expect(errorsOf(big)).toMatch(/the cap is 4000/);
    const many = erDoc();
    for (let i = 0; i < 40; i += 1) many.pathsRead.push({ path: `src/f${i}.ts`, lines: "1-2" });
    expect(errorsOf(many)).toMatch(/read 42 files; the cap is 40/);
    expect(errorsOf({ ...erDoc(), pathsRead: [{ path: "../secrets", lines: "1-2" }] })).toMatch(/repo-relative path/);
  });

  it("allows at most two questions per turn", () => {
    const doc = erDoc();
    doc.openQuestions = [1, 2, 3].map((n) => ({ id: `Q-${n}`, area: "functional" as const, question: `q${n}?`, status: "asking" as const, blocking: true }));
    expect(errorsOf(doc)).toMatch(/at most 2 per turn/);
    doc.openQuestions[2]!.status = "queued";
    expect(errorsOf(doc)).toBe("");
  });

  it("refuses a document that carries a secret, without echoing it", () => {
    const doc = erDoc();
    doc.assumptions = ["Use key " + "AKIA" + "Z".repeat(16)];
    const errs = errorsOf(doc);
    expect(errs).toMatch(/secret-shaped/);
    expect(errs).not.toContain("AKIA");
  });

  it("hash is stable across key order", () => {
    const doc = erDoc();
    const reordered = Object.fromEntries(Object.entries(doc).reverse()) as RequirementsDocument;
    expect(requirementsSha256(reordered)).toBe(requirementsSha256(doc));
  });

  it("versions revisions and separates material scope changes", () => {
    const r1 = erDoc();
    const answered: RequirementsDocument = {
      ...r1,
      revision: 2,
      previousSha256: requirementsSha256(r1),
      changeNote: "Requestor answered Q-1.",
      openQuestions: [{ id: "Q-1", area: "functional", question: "Which columns?", status: "answered", blocking: false, answer: "date, amount" }],
    };
    expect(errorsOf(answered)).toBe("");
    expect(checkNextRevision(r1, answered)).toEqual([]);
    expect(isMaterialChange(r1, answered)).toBe(false);
    const widened: RequirementsDocument = {
      ...answered,
      requirements: {
        ...answered.requirements,
        functional: [{ ...r1.requirements.functional[0]!, statement: "Customers can download invoices as CSV or XLSX." }],
      },
    };
    expect(isMaterialChange(r1, widened)).toBe(true);
    expect(errorsOf({ ...r1, revision: 2 })).toMatch(/names previousSha256 and a changeNote/);
    expect(checkNextRevision(r1, { ...answered, previousSha256: "f".repeat(64) })).toContain(
      "previousSha256 must be the sha256 of the previous revision",
    );
    expect(checkNextRevision(r1, { ...answered, revision: 3 })).toContain("revision must be 2");
  });

  it("accepts a conversation-sourced document with no intake refs, and keeps intake-sourced documents valid without customerConversation", () => {
    expect(errorsOf(erDoc())).toBe("");
    expect("customerConversation" in erDoc().sources).toBe(false);
    const noSource = erDoc();
    noSource.sources.intakeRefs = [];
    expect(errorsOf(noSource)).toMatch(/at least one intake ref or a customer conversation/);
    const sha = "c".repeat(64);
    const binding = "d".repeat(64);
    const source = { kind: "customer-conversation" as const, ref: sha };
    const convDoc = ncDoc();
    convDoc.proposal = null;
    convDoc.openQuestions = [{ id: "Q-1", area: "functional", question: "Delivery or pickup only?", status: "asking", blocking: true }];
    convDoc.sources = {
      intakeRefs: [],
      customerDoc: null,
      customerConversation: { sha256: sha, bindingSha256: binding },
      repo: null,
    };
    convDoc.areas.business.items[0]!.source = source;
    convDoc.areas.functional.items[0]!.source = source;
    convDoc.areas.security.items[0]!.source = source;
    convDoc.areas.commercial.items[0]!.source = source;
    convDoc.areas.acceptance.items[0]!.source = source;
    convDoc.requirements.functional[0]!.source = source;
    expect(errorsOf(convDoc)).toBe("");
    const wrong = structuredClone(convDoc);
    wrong.areas.business.items[0]!.source = { kind: "customer-conversation", ref: "e".repeat(64) };
    expect(errorsOf(wrong)).toMatch(/customer conversation sha256/);
  });
});
