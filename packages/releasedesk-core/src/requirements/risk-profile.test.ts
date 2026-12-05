import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LIGHT_EXCLUDED_CLAUSES,
  STANDARDS_GROUPS,
  countCatalogDocs,
  extractRiskFields,
  flattenRefs,
  selectRiskProfile,
  selectRiskProfileForBaseline,
  type RiskFields,
} from "./risk-profile.js";

const staticLight: RiskFields = {
  changeType: "static-content",
  dataCollected: "none",
  cookiesOrTracking: false,
  auth: false,
  payments: false,
  isBank: false,
  hasAi: false,
};

describe("selectRiskProfile", () => {
  it("puts a static page with no data, cookies, auth or payments on light, without DATA-01 or DATA-03", () => {
    const result = selectRiskProfile(staticLight, "saas-cloud");
    expect(result.profile).toBe("light");
    const docs = flattenRefs(result.standardsRefs);
    expect(docs).not.toContain("RD-DATA-001_data-protection-and-retention.txt");
    expect(docs).not.toContain("nist-privacy-framework-1.0.txt");
    const excluded = result.exclusions.map((e) => e.id);
    expect(excluded).toEqual(expect.arrayContaining([...LIGHT_EXCLUDED_CLAUSES, "RD-DATA-001_data-protection-and-retention.txt"]));
    for (const clause of LIGHT_EXCLUDED_CLAUSES) {
      const row = result.exclusions.find((e) => e.id === clause);
      expect(row?.reason).toMatch(/dataCollected=none/);
      expect(row?.reason).toMatch(/cookiesOrTracking=false/);
    }
    expect(docs).toContain("RD-ENG-001_engineering-and-code-quality.txt");
    expect(docs).toContain("RD-SEC-001_application-and-api-security.txt");
    expect(docs).toContain("RD-REL-001_release-governance-and-remediation.txt");
    expect(docs.length).toBeLessThan(countCatalogDocs());
  });

  it("puts forms with PII on full", () => {
    const result = selectRiskProfile(
      { ...staticLight, changeType: "application", dataCollected: "pii", auth: true },
      "saas-cloud",
    );
    expect(result.profile).toBe("full");
    const docs = flattenRefs(result.standardsRefs);
    expect(docs).toContain("RD-DATA-001_data-protection-and-retention.txt");
    expect(docs).toContain("nist-privacy-framework-1.0.txt");
    expect(docs).toHaveLength(countCatalogDocs());
    expect(result.exclusions.filter((e) => e.id === "DATA-01" || e.id === "DATA-03")).toHaveLength(0);
  });

  it("never drops a bank customer below standard", () => {
    const lightShapedBank = selectRiskProfile({ ...staticLight, isBank: true }, "saas-cloud");
    expect(RANKISH(lightShapedBank.profile)).toBeGreaterThanOrEqual(RANKISH("standard"));
    expect(flattenRefs(lightShapedBank.standardsRefs)).toContain("RD-DATA-001_data-protection-and-retention.txt");

    const bankUnknownOther = selectRiskProfile({ ...staticLight, isBank: true, dataCollected: "forms" }, "standard-template");
    expect(RANKISH(bankUnknownOther.profile)).toBeGreaterThanOrEqual(RANKISH("standard"));
  });

  it("escalates unknown fields to the heavier profile", () => {
    const cookiesUnknown = selectRiskProfile({ ...staticLight, cookiesOrTracking: "unknown" }, "saas-cloud");
    expect(cookiesUnknown.profile).toBe("standard");
    expect(cookiesUnknown.floorReasons.some((r) => r.includes("cookiesOrTracking=unknown"))).toBe(true);

    const dataUnknown = selectRiskProfile({ ...staticLight, dataCollected: "unknown" }, "saas-cloud");
    expect(dataUnknown.profile).toBe("full");
    expect(dataUnknown.floorReasons.some((r) => r.includes("dataCollected=unknown"))).toBe(true);

    const bankUnknown = selectRiskProfile({ ...staticLight, isBank: "unknown" }, "saas-cloud");
    expect(bankUnknown.profile).toBe("standard");

    const paymentsUnknown = selectRiskProfile({ ...staticLight, payments: "unknown" }, "saas-cloud");
    expect(paymentsUnknown.profile).toBe("standard");
  });
});

function RANKISH(p: "light" | "standard" | "full"): number {
  return { light: 0, standard: 1, full: 2 }[p];
}

describe("catalog parity with the intake menu", () => {
  it("keeps binding filenames in sync with CC_STANDARDS_GROUPS", () => {
    const catalogPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../../apps/shared/customer-conversation.mjs",
    );
    const src = readFileSync(catalogPath, "utf8");
    for (const g of STANDARDS_GROUPS) {
      expect(src).toContain(g.binding);
      for (const doc of g.supporting) expect(src).toContain(doc);
    }
    expect(src).toContain('id: "saas-cloud"');
    expect(src).toContain('add: "all"');
  });
});

describe("extractRiskFields", () => {
  it("reads static hosting, out-of-scope payments and login, and leaves unknown data or bank status unknown", () => {
    const fields = extractRiskFields({
      proposal: {
        kind: "architecture",
        components: [{ technology: { name: "Plain static website with a client-side countdown" } }],
        integrations: [],
      },
      outOfScope: ["Payment, checkout, cart, and account or login features on the microsite, confirmed out of scope."],
      areas: { security: { items: [{ id: "SEC-3", kind: "compliance", basis: "stated", text: "SaaS/cloud standards set." }] } },
    });
    expect(fields.changeType).toBe("static-content");
    expect(fields.payments).toBe(false);
    expect(fields.auth).toBe(false);
    expect(fields.dataCollected).toBe("unknown");
    expect(fields.cookiesOrTracking).toBe("unknown");
    expect(fields.isBank).toBe("unknown");
    expect(fields.hasAi).toBe("unknown");
  });

  it("treats an explicit isBank flag as a bank customer", () => {
    const fields = extractRiskFields({
      proposal: { kind: "change" },
      customer: { isBank: true },
    });
    expect(fields.isBank).toBe(true);
    expect(selectRiskProfileForBaseline({ proposal: { kind: "change" }, customer: { isBank: true } }).profile).not.toBe(
      "light",
    );
  });
});
