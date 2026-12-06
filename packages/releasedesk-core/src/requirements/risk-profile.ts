/**
 * Deterministic standards risk profile for a validated FDE baseline.
 *
 * The intake menu (apps/shared/customer-conversation.mjs, CC_STANDARDS_CHOICES)
 * still records the chosen family (e.g. saas-cloud). This module then scopes
 * the documents in that family to light | standard | full from typed baseline
 * fields only. Unknown fields fail safe to the heavier profile. Bank customers
 * and anything with PII or payments never drop below standard.
 *
 * The catalog below must stay in sync with CC_STANDARDS_GROUPS / CHOICES.
 * A unit test diffs the binding filenames against that file.
 */

export const STANDARDS_GROUPS = [
  {
    id: "engineering",
    binding: "RD-ENG-001_engineering-and-code-quality.txt",
    supporting: [
      "conventional-commits-1.0.0.md",
      "google-eng-practices-standard-of-code-review.md",
      "google-eng-practices-what-to-look-for-in-code-review.md",
      "scrum-guide-2020.txt",
    ],
  },
  {
    id: "architecture",
    binding: "RD-ARC-001_architecture-and-infrastructure.txt",
    supporting: ["twelve-factor-app.md"],
  },
  {
    id: "application-security",
    binding: "RD-SEC-001_application-and-api-security.txt",
    supporting: [
      "owasp-asvs-5.0.0.md",
      "owasp-top10-2025.md",
      "nist-sp-800-218-ssdf-1.1.txt",
      "nist-csf-2.0.txt",
      "owasp-authentication-cheat-sheet.md",
      "owasp-secure-code-review-cheat-sheet.md",
    ],
  },
  {
    id: "data-protection",
    binding: "RD-DATA-001_data-protection-and-retention.txt",
    supporting: ["nist-privacy-framework-1.0.txt"],
  },
  {
    id: "ai-governance",
    binding: "RD-AI-001_ai-and-agent-governance.txt",
    supporting: ["nist-ai-rmf-1.0.txt"],
  },
  {
    id: "testing",
    binding: "RD-TST-001_testing-and-acceptance.txt",
    supporting: ["owasp-wstg-v4.2.txt"],
  },
  {
    id: "release-governance",
    binding: "RD-REL-001_release-governance-and-remediation.txt",
    supporting: [
      "slsa-spec-v1.2.md",
      "keep-a-changelog-1.1.0.md",
      "semver-2.0.0.md",
      "releasedesk-previous-releases-policy.md",
    ],
  },
  {
    id: "ux-accessibility",
    binding: "RD-UX-001_user-experience-and-accessibility.txt",
    supporting: ["wcag-2.2.txt"],
  },
] as const;

export type StandardsGroupId = (typeof STANDARDS_GROUPS)[number]["id"];

/** Binding policies that always apply, even on the light profile (SDLC, change management, security baseline, test, architecture, UX). */
export const LIGHT_ALWAYS_BINDING: readonly string[] = [
  "RD-ENG-001_engineering-and-code-quality.txt",
  "RD-ARC-001_architecture-and-infrastructure.txt",
  "RD-SEC-001_application-and-api-security.txt",
  "RD-TST-001_testing-and-acceptance.txt",
  "RD-REL-001_release-governance-and-remediation.txt",
  "RD-UX-001_user-experience-and-accessibility.txt",
];

/** Light supporting docs: secure SDLC and release hygiene only. */
export const LIGHT_ALWAYS_SUPPORTING: readonly string[] = [
  "conventional-commits-1.0.0.md",
  "nist-sp-800-218-ssdf-1.1.txt",
  "owasp-top10-2025.md",
  "owasp-secure-code-review-cheat-sheet.md",
  "keep-a-changelog-1.1.0.md",
  "semver-2.0.0.md",
  "releasedesk-previous-releases-policy.md",
  "wcag-2.2.txt",
];

/** Clause ids inside RD-DATA-001 that a light, no-data change must not raise. */
export const LIGHT_EXCLUDED_CLAUSES: readonly string[] = ["DATA-01", "DATA-03"];

export type RiskProfileName = "light" | "standard" | "full";
export type TriState = true | false | "unknown";
export type ChangeType = "static-content" | "application" | "unknown";
export type DataCollected = "none" | "forms" | "pii" | "unknown";

export type RiskFields = {
  changeType: ChangeType;
  dataCollected: DataCollected;
  cookiesOrTracking: TriState;
  auth: TriState;
  payments: TriState;
  isBank: TriState;
  /** Optional; missing is treated as unknown (fail safe). */
  hasAi?: TriState;
};

export type RiskExclusion = {
  /** Binding or supporting filename, or a clause id such as DATA-01. */
  id: string;
  reason: string;
};

export type StandardsRefs = Record<string, string[]>;

export type RiskProfileResult = {
  profile: RiskProfileName;
  fields: Required<RiskFields>;
  floorReasons: string[];
  standardsRefs: StandardsRefs;
  exclusions: RiskExclusion[];
  /** Intake family this was scoped from, if known. */
  standardsChoice: string | null;
};

const RANK: Record<RiskProfileName, number> = { light: 0, standard: 1, full: 2 };
const BY_RANK = ["light", "standard", "full"] as const;

function atLeast(current: RiskProfileName, floor: RiskProfileName): RiskProfileName {
  return RANK[current] >= RANK[floor] ? current : floor;
}

function fieldReason(field: string, value: unknown, why: string): string {
  return `${why} because ${field}=${String(value)}`;
}

function allCatalogDocs(): string[] {
  const out: string[] = [];
  for (const g of STANDARDS_GROUPS) {
    out.push(g.binding, ...g.supporting);
  }
  return out;
}

function refsFromIds(ids: Iterable<string>): StandardsRefs {
  const want = new Set(ids);
  const refs: StandardsRefs = {};
  for (const g of STANDARDS_GROUPS) {
    const docs = [g.binding, ...g.supporting].filter((d) => want.has(d));
    if (docs.length > 0) refs[g.id] = docs;
  }
  return refs;
}

function familyDocs(choiceId: string | null): Set<string> {
  // saas-cloud and unknown/full family = every catalog doc.
  // standard-template = binding only. banking-fintech / internal-tool match intake add maps.
  const binding = STANDARDS_GROUPS.map((g) => g.binding);
  if (!choiceId || choiceId === "saas-cloud" || choiceId === "custom") {
    return new Set(allCatalogDocs());
  }
  if (choiceId === "standard-template") return new Set(binding);
  if (choiceId === "banking-fintech") {
    return new Set([
      ...binding,
      "owasp-asvs-5.0.0.md",
      "owasp-top10-2025.md",
      "nist-sp-800-218-ssdf-1.1.txt",
      "nist-csf-2.0.txt",
      "owasp-authentication-cheat-sheet.md",
      "owasp-secure-code-review-cheat-sheet.md",
      "nist-privacy-framework-1.0.txt",
      "semver-2.0.0.md",
      "keep-a-changelog-1.1.0.md",
      "google-eng-practices-standard-of-code-review.md",
      "google-eng-practices-what-to-look-for-in-code-review.md",
    ]);
  }
  if (choiceId === "internal-tool") {
    return new Set([
      ...binding,
      "owasp-top10-2025.md",
      "nist-sp-800-218-ssdf-1.1.txt",
      "twelve-factor-app.md",
      "conventional-commits-1.0.0.md",
      "scrum-guide-2020.txt",
      "semver-2.0.0.md",
    ]);
  }
  return new Set(allCatalogDocs());
}

/**
 * Pick light | standard | full and the documents in scope.
 * `choiceId` is the intake family (saas-cloud etc.); it never lowers the profile.
 */
export function selectRiskProfile(fields: RiskFields, choiceId: string | null = null): RiskProfileResult {
  const normalized: Required<RiskFields> = {
    changeType: fields.changeType,
    dataCollected: fields.dataCollected,
    cookiesOrTracking: fields.cookiesOrTracking,
    auth: fields.auth,
    payments: fields.payments,
    isBank: fields.isBank,
    hasAi: fields.hasAi ?? "unknown",
  };

  const floorReasons: string[] = [];
  let profile: RiskProfileName = "light";

  const canBeLight =
    normalized.changeType === "static-content" &&
    normalized.dataCollected === "none" &&
    normalized.cookiesOrTracking === false &&
    normalized.auth === false &&
    normalized.payments === false &&
    normalized.isBank === false &&
    normalized.hasAi === false;

  if (normalized.dataCollected === "pii") {
    profile = "full";
    floorReasons.push(fieldReason("dataCollected", "pii", "forms or personal data require the full profile"));
  } else if (canBeLight) {
    profile = "light";
  } else {
    profile = "standard";
    if (normalized.changeType === "application") {
      floorReasons.push(fieldReason("changeType", "application", "application changes use at least standard"));
    }
    if (normalized.dataCollected === "forms") {
      floorReasons.push(fieldReason("dataCollected", "forms", "forms use at least standard"));
    }
  }

  // Fail safe: unknown fields use the heavier profile.
  if (normalized.changeType === "unknown") {
    profile = atLeast(profile, "standard");
    floorReasons.push(fieldReason("changeType", "unknown", "unknown change type escalates"));
  }
  if (normalized.cookiesOrTracking === "unknown") {
    profile = atLeast(profile, "standard");
    floorReasons.push(fieldReason("cookiesOrTracking", "unknown", "unknown cookies or tracking escalates"));
  }
  if (normalized.auth === "unknown") {
    profile = atLeast(profile, "standard");
    floorReasons.push(fieldReason("auth", "unknown", "unknown auth escalates"));
  }
  if (normalized.hasAi === "unknown") {
    profile = atLeast(profile, "standard");
    floorReasons.push(fieldReason("hasAi", "unknown", "unknown AI usage escalates"));
  }
  if (normalized.isBank === true || normalized.isBank === "unknown") {
    profile = atLeast(profile, "standard");
    floorReasons.push(
      fieldReason("isBank", normalized.isBank, "bank customers (or unknown bank status) never drop below standard"),
    );
  }
  if (normalized.payments === true || normalized.payments === "unknown") {
    profile = atLeast(profile, "standard");
    floorReasons.push(
      fieldReason("payments", normalized.payments, "payments (or unknown payment status) never drop below standard"),
    );
  }
  if (normalized.dataCollected === "unknown") {
    // Heavier end of none | forms | pii is pii, which is full.
    profile = atLeast(profile, "full");
    floorReasons.push(fieldReason("dataCollected", "unknown", "unknown data collection fails safe to full"));
  }

  const family = familyDocs(choiceId);
  const included = new Set<string>();
  const exclusions: RiskExclusion[] = [];

  const include = (id: string) => {
    if (family.has(id)) included.add(id);
  };
  const exclude = (id: string, reason: string) => {
    if (family.has(id) || LIGHT_EXCLUDED_CLAUSES.includes(id as (typeof LIGHT_EXCLUDED_CLAUSES)[number])) {
      exclusions.push({ id, reason });
    }
  };

  const dataTriggered =
    normalized.dataCollected !== "none" ||
    normalized.cookiesOrTracking !== false ||
    normalized.payments !== false;
  const authTriggered = normalized.auth !== false;
  const aiTriggered = normalized.hasAi !== false;
  const appTriggered = normalized.changeType !== "static-content";

  if (profile === "full") {
    for (const id of family) include(id);
  } else if (profile === "standard") {
    for (const id of family) include(id);
    // Drop only docs whose trigger is known false. Unknown keeps the heavier doc.
    if (normalized.hasAi === false) {
      included.delete("RD-AI-001_ai-and-agent-governance.txt");
      included.delete("nist-ai-rmf-1.0.txt");
      exclude("RD-AI-001_ai-and-agent-governance.txt", "not applicable because hasAi=false");
      exclude("nist-ai-rmf-1.0.txt", "not applicable because hasAi=false");
    }
    if (normalized.auth === false) {
      included.delete("owasp-authentication-cheat-sheet.md");
      exclude("owasp-authentication-cheat-sheet.md", "not applicable because auth=false");
    }
  } else {
    // light
    for (const id of LIGHT_ALWAYS_BINDING) include(id);
    for (const id of LIGHT_ALWAYS_SUPPORTING) include(id);
    if (dataTriggered) {
      include("RD-DATA-001_data-protection-and-retention.txt");
      include("nist-privacy-framework-1.0.txt");
    } else {
      exclude("RD-DATA-001_data-protection-and-retention.txt", "not applicable because dataCollected=none and cookiesOrTracking=false");
      exclude("nist-privacy-framework-1.0.txt", "not applicable because dataCollected=none and cookiesOrTracking=false");
      exclude("DATA-01", "not applicable because dataCollected=none and cookiesOrTracking=false");
      exclude("DATA-03", "not applicable because dataCollected=none and cookiesOrTracking=false");
    }
    if (aiTriggered) {
      include("RD-AI-001_ai-and-agent-governance.txt");
      include("nist-ai-rmf-1.0.txt");
    } else {
      exclude("RD-AI-001_ai-and-agent-governance.txt", "not applicable because hasAi=false");
      exclude("nist-ai-rmf-1.0.txt", "not applicable because hasAi=false");
    }
    if (authTriggered) include("owasp-authentication-cheat-sheet.md");
    else exclude("owasp-authentication-cheat-sheet.md", "not applicable because auth=false");
    if (appTriggered) {
      include("twelve-factor-app.md");
      include("owasp-asvs-5.0.0.md");
      include("owasp-wstg-v4.2.txt");
    } else {
      exclude("twelve-factor-app.md", "not applicable because changeType=static-content");
      exclude("owasp-asvs-5.0.0.md", "not applicable because changeType=static-content");
      exclude("owasp-wstg-v4.2.txt", "not applicable because changeType=static-content");
      exclude("scrum-guide-2020.txt", "not applicable because changeType=static-content");
      exclude("google-eng-practices-standard-of-code-review.md", "not applicable because changeType=static-content");
      exclude("google-eng-practices-what-to-look-for-in-code-review.md", "not applicable because changeType=static-content");
      exclude("nist-csf-2.0.txt", "not applicable because changeType=static-content");
      exclude("slsa-spec-v1.2.md", "not applicable because changeType=static-content");
    }
  }

  // De-dupe exclusions
  const seen = new Set<string>();
  const uniq: RiskExclusion[] = [];
  for (const e of exclusions) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    uniq.push(e);
  }

  return {
    profile,
    fields: normalized,
    floorReasons,
    standardsRefs: refsFromIds(included),
    exclusions: uniq,
    standardsChoice: choiceId,
  };
}

const PAYMENT_RE = /\b(payment|payments|checkout|cart|billing)\b/i;
const AUTH_RE = /\b(login|sign-?in|sso|authentication|account)\b/i;
const COOKIE_RE = /\b(cookies?|trackers?|tracking|analytics identifiers)\b/i;
const PII_RE = /\b(pii|personal data|personal-data)\b/i;
const NOT_PII_RE = /\b(is|are|classified as) not pii\b/i;
const FORM_RE = /\bforms?\b/i;
const STATIC_RE = /\bstatic\b/i;
const AI_RE = /\b(ai |generative ai|llm|language model|agent governance)\b/i;
const BANK_RE = /\b(banking-fintech|banking \/ fintech|bank customer|isbank)\b/i;
const CHOICE_RE = /\b(saas-cloud|saas\/cloud|standard-template|banking-fintech|internal-tool)\b/i;

function outOfScopeNegates(outOfScope: string[], re: RegExp): boolean {
  return outOfScope.some((line) => re.test(line) && /out of scope|not in scope|confirmed out/i.test(line));
}

function anyMatch(texts: string[], re: RegExp): boolean {
  return texts.some((t) => re.test(t));
}

/** Typed-field extractors. Free text is only scanned for closed keyword sets; unknown if not explicit. */
export type RiskFieldSource = {
  proposal?: {
    kind?: string;
    components?: Array<{ technology?: { name?: string } | null }>;
    integrations?: unknown[];
  } | null;
  outOfScope?: string[];
  areas?: {
    security?: { items?: Array<{ id?: string; kind?: string; text?: string; basis?: string }> };
  };
  /** Optional typed flag if a later schema adds it. */
  customer?: { isBank?: boolean; industry?: string; segment?: string } | null;
  environment?: string | null;
  standardsChoice?: string | null;
};

export function extractStandardsChoice(source: RiskFieldSource): string | null {
  if (source.standardsChoice) return source.standardsChoice;
  const env = source.environment ?? "";
  if (/\bbanking-fintech\b/i.test(env)) return "banking-fintech";
  if (/\bsaas-cloud\b/i.test(env) || /\bsaas\/cloud\b/i.test(env)) return "saas-cloud";
  if (/\binternal-tool\b/i.test(env)) return "internal-tool";
  if (/\bstandard-template\b/i.test(env)) return "standard-template";
  const sec3 = source.areas?.security?.items?.find((i) => i.id === "SEC-3" || i.kind === "compliance");
  const m = sec3?.text?.toLowerCase().match(CHOICE_RE);
  if (!m) return null;
  const token = m[1];
  if (token === "saas/cloud" || token === "saas-cloud") return "saas-cloud";
  return token ?? null;
}

export function extractRiskFields(source: RiskFieldSource): RiskFields {
  const texts: string[] = [];
  const out = source.outOfScope ?? [];
  for (const c of source.proposal?.components ?? []) {
    if (c.technology?.name) texts.push(c.technology.name);
  }
  const secItems = source.areas?.security?.items ?? [];
  for (const it of secItems) if (it.text) texts.push(it.text);
  texts.push(...out);

  let changeType: ChangeType = "unknown";
  if (source.proposal?.kind === "change") changeType = "application";
  else if (anyMatch(source.proposal?.components?.map((c) => c.technology?.name ?? "") ?? [], STATIC_RE)) {
    changeType = "static-content";
  } else if (source.proposal?.kind === "architecture") {
    changeType = "application";
  }

  // Confirmed out of scope is false. Do not treat a policy-name hit in SEC-3 as "feature present".
  const paymentsFinal: TriState = outOfScopeNegates(out, PAYMENT_RE) ? false : "unknown";
  const authFinal: TriState = outOfScopeNegates(out, AUTH_RE) ? false : "unknown";

  const cookieOut = outOfScopeNegates(out, COOKIE_RE) || out.some((l) => /\bno cookies?\b/i.test(l));
  const cookiesOrTracking: TriState = cookieOut ? false : "unknown";

  // dataCollected: pii only if a stated item says personal data is collected (not "is not PII").
  // forms only if forms are in scope, not merely mentioned as dropped/out of scope.
  const formsOut = outOfScopeNegates(out, FORM_RE) || out.some((l) => /\bno forms?\b/i.test(l));
  const piiCollected = secItems.some((it) => {
    if (it.basis === "not-stated" || it.basis === "n/a") return false;
    const t = it.text ?? "";
    if (NOT_PII_RE.test(t) && !/\bcollect(?:s|ed|ing)?\b[^.]*\bppii\b/i.test(t)) return false;
    return /\b(collect(?:s|ed|ing)?|stores?|process(?:es|ed|ing)?)\b[^.]*\b(pii|personal data)\b/i.test(t);
  });
  let dataCollected: DataCollected = "unknown";
  if (piiCollected) dataCollected = "pii";
  else if (formsOut && cookieOut && !piiCollected && paymentsFinal === false) {
    // Still unknown unless we also know no other personal data is collected. Q-style unanswered stays unknown.
    // Only 'none' when a security item explicitly says no personal data is collected, or contents are public with no collection.
    const noneStated = secItems.some((it) =>
      /\bno (personal data|pii|forms?|cookies?)\b/i.test(it.text ?? "") && it.basis === "stated",
    );
    dataCollected = noneStated ? "none" : "unknown";
  }

  let isBank: TriState = "unknown";
  const cust = source.customer;
  if (cust && typeof cust.isBank === "boolean") isBank = cust.isBank;
  else if (cust?.industry && /bank|fintech/i.test(cust.industry)) isBank = true;
  else if (cust?.segment && /bank|fintech/i.test(cust.segment)) isBank = true;
  else if (source.environment && /banking-fintech/i.test(source.environment)) isBank = true;
  else if (source.standardsChoice === "banking-fintech") isBank = true;

  let hasAi: TriState = "unknown";
  const aiOut = outOfScopeNegates(out, AI_RE);
  if (aiOut) hasAi = false;
  else if (anyMatch(source.proposal?.components?.map((c) => c.technology?.name ?? "") ?? [], AI_RE)) hasAi = true;

  return {
    changeType,
    dataCollected,
    cookiesOrTracking,
    auth: authFinal,
    payments: paymentsFinal,
    isBank,
    hasAi,
  };
}

export function selectRiskProfileForBaseline(
  source: RiskFieldSource,
  choiceId?: string | null,
): RiskProfileResult {
  const choice = choiceId === undefined ? extractStandardsChoice(source) : choiceId;
  return selectRiskProfile(extractRiskFields(source), choice);
}

export function countCatalogDocs(): number {
  return allCatalogDocs().length;
}

export function flattenRefs(refs: StandardsRefs): string[] {
  return Object.values(refs).flat();
}

export { BY_RANK };
