import { describe, expect, it } from "vitest";
import {
  GATE_APPROVER_ROLES,
  automaticDecisionBy,
  decidedByForGate,
  extractVerbatimReply,
  hasRequiredGateRole,
  isBotAuthoredVerbatim,
  parseDecidedBy,
} from "./gate-record.js";

describe("gate recording helpers", () => {
  it("requires the exact role for each gate", () => {
    expect(GATE_APPROVER_ROLES["finance-approval"]).toBe("Finance partner");
    expect(GATE_APPROVER_ROLES["security-compliance-approval"]).toBe("Security partner");
    expect(GATE_APPROVER_ROLES["release-gate"]).toBe("Release manager");
    expect(hasRequiredGateRole("Vishal Mathur (Finance partner)", "finance-approval")).toBe(true);
    expect(hasRequiredGateRole("Vishal Mathur (Security partner)", "finance-approval")).toBe(false);
    expect(hasRequiredGateRole("Vishal Mathur (security)", "security-compliance-approval")).toBe(false);
    expect(hasRequiredGateRole("Vishal Mathur", "release-gate")).toBe(false);
    expect(parseDecidedBy("Vishal Mathur (Finance partner)")).toEqual({ name: "Vishal Mathur", role: "Finance partner" });
  });

  it("attributes a combined-card name to each gate's role and leaves rule:<id> alone", () => {
    const fromCard = "Vishal Mathur (Security partner)";
    expect(decidedByForGate(fromCard, "finance-approval")).toBe("Vishal Mathur (Finance partner)");
    expect(decidedByForGate(fromCard, "security-compliance-approval")).toBe("Vishal Mathur (Security partner)");
    expect(decidedByForGate("rule:er-release-auto", "release-gate")).toBe("rule:er-release-auto");
    expect(automaticDecisionBy("er-release-auto")).toBe("rule:er-release-auto");
  });

  it("extracts the verbatim reply and flags bot commentary", () => {
    expect(extractVerbatimReply("2026-12-05T14:52:37+05:30 | verbatim: Approve")).toBe("Approve");
    expect(
      isBotAuthoredVerbatim(
        "Approve (card answer, Builder transcript pos 861); Builder relayed 14:59 text 'APPROVE release-gate'",
      ),
    ).toBe(true);
    expect(isBotAuthoredVerbatim("Approve")).toBe(false);
  });
});
