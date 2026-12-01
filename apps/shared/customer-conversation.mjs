// Shared customer-conversation schema for the intake site (Pages worker, browser) and the FDE relay.
// One place for ids, the clarify cap, the standards menu, the chat-turn input shape and the
// customer-conversation.v1 body FDE's webhook accepts. Optional fields are omitted, never sent as "".
// No secrets and no customer data in this file. Plain ES module: no imports.

export const CC_REQUEST_ID_RE = /^REQ-[A-Za-z0-9-]+$/;
export const CC_CUSTOMER_ID_RE = /^cust_[a-z0-9][a-z0-9_-]*$/;
export const CC_KINDS = ["er", "nc"];
export const CC_CLARIFY_CAP = 3;
export const CC_TEXT_MAX = 4000;
export const CC_STATES = ["clarifying", "frozen", "handed_off"];
export const CC_AREAS = ["business", "functional", "technical", "non-functional", "security", "commercial", "acceptance"];
export const CC_FROZEN_MARKER = "FROZEN-BY-RELAY v1";
export const CC_SUBMIT_CHOICE = "submit";

// Standards menu: same documents and groups as FDE's customer-conversation skill. Binding RD-*-001 first.
export const CC_STANDARDS_GROUPS = [
  { id: "engineering", label: "Engineering", binding: "RD-ENG-001_engineering-and-code-quality.txt", supporting: ["conventional-commits-1.0.0.md", "google-eng-practices-standard-of-code-review.md", "google-eng-practices-what-to-look-for-in-code-review.md", "scrum-guide-2020.txt"] },
  { id: "architecture", label: "Architecture", binding: "RD-ARC-001_architecture-and-infrastructure.txt", supporting: ["twelve-factor-app.md"] },
  { id: "application-security", label: "Application security", binding: "RD-SEC-001_application-and-api-security.txt", supporting: ["owasp-asvs-5.0.0.md", "owasp-top10-2025.md", "nist-sp-800-218-ssdf-1.1.txt", "nist-csf-2.0.txt", "owasp-authentication-cheat-sheet.md", "owasp-secure-code-review-cheat-sheet.md"] },
  { id: "data-protection", label: "Data protection", binding: "RD-DATA-001_data-protection-and-retention.txt", supporting: ["nist-privacy-framework-1.0.txt"] },
  { id: "ai-governance", label: "AI governance", binding: "RD-AI-001_ai-and-agent-governance.txt", supporting: ["nist-ai-rmf-1.0.txt"] },
  { id: "testing", label: "Testing", binding: "RD-TST-001_testing-and-acceptance.txt", supporting: ["owasp-wstg-v4.2.txt"] },
  { id: "release-governance", label: "Release governance", binding: "RD-REL-001_release-governance-and-remediation.txt", supporting: ["slsa-spec-v1.2.md", "keep-a-changelog-1.1.0.md", "semver-2.0.0.md", "releasedesk-previous-releases-policy.md"] },
  { id: "ux-accessibility", label: "UX and accessibility", binding: "RD-UX-001_user-experience-and-accessibility.txt", supporting: ["wcag-2.2.txt"] },
];

const pick = (groupId, docs) => ({ [groupId]: docs });
// Choice id -> environment and the supporting documents added on top of all eight binding documents.
export const CC_STANDARDS_CHOICES = [
  { id: "standard-template", label: "Standard template", note: "All eight binding Release Desk standards", add: {} },
  { id: "banking-fintech", label: "Banking / fintech", environment: "banking-fintech", note: "Binding standards plus OWASP, NIST and privacy references",
    add: { ...pick("application-security", ["owasp-asvs-5.0.0.md", "owasp-top10-2025.md", "nist-sp-800-218-ssdf-1.1.txt", "nist-csf-2.0.txt", "owasp-authentication-cheat-sheet.md", "owasp-secure-code-review-cheat-sheet.md"]),
      ...pick("data-protection", ["nist-privacy-framework-1.0.txt"]), ...pick("release-governance", ["semver-2.0.0.md", "keep-a-changelog-1.1.0.md"]),
      ...pick("engineering", ["google-eng-practices-standard-of-code-review.md", "google-eng-practices-what-to-look-for-in-code-review.md"]) } },
  { id: "saas-cloud", label: "SaaS / cloud", environment: "saas-cloud", note: "Binding standards plus every supporting reference", add: "all" },
  { id: "internal-tool", label: "Internal tool", environment: "internal-tool", note: "Binding standards plus a light set of references",
    add: { ...pick("application-security", ["owasp-top10-2025.md", "nist-sp-800-218-ssdf-1.1.txt"]), ...pick("architecture", ["twelve-factor-app.md"]),
      ...pick("engineering", ["conventional-commits-1.0.0.md", "scrum-guide-2020.txt"]), ...pick("release-governance", ["semver-2.0.0.md"]) } },
  { id: "custom", label: "I'll share our own documents", note: "A person reviews them before they are used", add: {} },
];

/** standards.json-shaped record for a choice id, or null. */
export function ccStandardsFor(choiceId) {
  const c = CC_STANDARDS_CHOICES.find((x) => x.id === choiceId);
  if (!c) return null;
  const refs = {};
  for (const g of CC_STANDARDS_GROUPS) {
    const extra = c.add === "all" ? g.supporting : (c.add[g.id] ?? []);
    refs[g.id] = [g.binding, ...extra];
  }
  return ccCompact({ choice: c.id, label: c.label, standards: c.id === "custom" ? "custom-pending" : "selected", environment: c.environment, standardsRefs: refs });
}

/** Drop undefined, null, "" and empty arrays (shallow). Never emits an empty string. */
export function ccCompact(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (v === undefined || v === null) continue;
    if (typeof v === "string" && v.trim() === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

const str = (v, max = CC_TEXT_MAX) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * Browser -> site -> relay chat input. Returns {ok, value} or {ok:false, fields}.
 *   start: {action:"start", customerId, kind, text, consent:true}
 *   turn:  {action:"turn", requestId, token, text?, choice?}  (text or choice required; choice is a standards id or "submit")
 */
export function ccValidateChatInput(body) {
  const fields = [];
  if (!body || typeof body !== "object") return { ok: false, fields: ["action"] };
  const action = body.action;
  if (action === "start") {
    const customerId = str(body.customerId, 80);
    const kind = str(body.kind, 8);
    const text = str(body.text);
    if (!CC_CUSTOMER_ID_RE.test(customerId)) fields.push("customerId");
    if (!CC_KINDS.includes(kind)) fields.push("kind");
    if (text.length < 10) fields.push("text");
    if (body.consent !== true) fields.push("consent");
    return fields.length ? { ok: false, fields } : { ok: true, value: { action, customerId, kind, text } };
  }
  if (action === "turn") {
    const requestId = str(body.requestId, 80);
    const token = str(body.token, 128);
    const text = str(body.text);
    const choice = str(body.choice, 40);
    if (!CC_REQUEST_ID_RE.test(requestId)) fields.push("requestId");
    if (token.length < 32) fields.push("token");
    if (choice && choice !== CC_SUBMIT_CHOICE && !CC_STANDARDS_CHOICES.some((c) => c.id === choice)) fields.push("choice");
    if (!text && !choice) fields.push("text");
    return fields.length ? { ok: false, fields } : { ok: true, value: ccCompact({ action, requestId, token, text, choice }) };
  }
  return { ok: false, fields: ["action"] };
}

const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SPEC_ID_RE = /^(FUN|FR|TEC|TR)-[A-Za-z0-9-]+$/;
const BODY_KEYS = ["requestId", "customerId", "kind", "messages", "functional", "technical"];

/** customer-conversation.v1 body, exactly the shape FDE's webhook validates. */
export function ccValidateConversationBody(body) {
  const errors = [];
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, errors: ["body"] };
  for (const k of Object.keys(body)) if (!BODY_KEYS.includes(k)) errors.push("unknown_key:" + k);
  if (typeof body.requestId !== "string" || !CC_REQUEST_ID_RE.test(body.requestId)) errors.push("requestId");
  if ("customerId" in body && (typeof body.customerId !== "string" || !CC_CUSTOMER_ID_RE.test(body.customerId) || body.customerId.length < 6)) errors.push("customerId");
  if ("kind" in body && !CC_KINDS.includes(body.kind)) errors.push("kind");
  const msgs = body.messages;
  if (!Array.isArray(msgs) || msgs.length === 0) errors.push("messages");
  else {
    if (!msgs.some((m) => m && m.role === "customer")) errors.push("messages.customer");
    msgs.forEach((m, i) => {
      if (!m || !["customer", "fde"].includes(m.role) || typeof m.text !== "string" || !m.text.trim() || typeof m.at !== "string" || !ISO_OFFSET_RE.test(m.at)) errors.push("messages[" + i + "]");
    });
  }
  for (const k of ["functional", "technical"]) {
    if (!(k in body)) continue;
    if (!Array.isArray(body[k]) || body[k].some((s) => !s || !SPEC_ID_RE.test(String(s.id ?? "")) || typeof s.text !== "string" || !s.text.trim())) errors.push(k);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** Frozen body for FDE from a relay conversation record. Optional fields omitted; never "". */
export function ccBuildFrozenBody(rec) {
  const messages = (rec.turns ?? [])
    .filter((t) => t && (t.role === "customer" || t.role === "fde") && typeof t.text === "string" && t.text.trim())
    .map((t) => ({ role: t.role, text: t.text.trim().slice(0, CC_TEXT_MAX), at: t.at }));
  const std = rec.standards ? ccStandardsFor(rec.standards.choice) : null;
  const lines = [CC_FROZEN_MARKER, `clarifyingTurns: ${rec.clarifyTurns ?? 0}`, `standards: ${std ? std.standards : "unset"}`];
  if (std?.environment) lines.push(`environment: ${std.environment}`);
  if (std) lines.push(`standardsChoice: ${std.choice}`);
  lines.push(`readyToFreeze: ${rec.readyToFreeze === true}`);
  lines.push(`missing: ${(rec.missing ?? []).filter((m) => CC_AREAS.includes(m)).join(",") || "none"}`);
  messages.push({ role: "fde", text: lines.join("\n"), at: rec.frozenAt });
  return ccCompact({
    requestId: rec.requestId,
    customerId: CC_CUSTOMER_ID_RE.test(String(rec.customerId ?? "")) ? rec.customerId : undefined,
    kind: CC_KINDS.includes(rec.kind) ? rec.kind : undefined,
    messages,
  });
}
