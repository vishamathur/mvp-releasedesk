import { describe, expect, it } from "vitest";
import {
  decideEvidenceReuse,
  formatMetricsNote,
  type EvidenceLookup,
  type EvidenceRow,
} from "./evidence.js";

const AT = "2026-12-01T12:30:00+05:30";
const base: EvidenceLookup = {
  requestId: "REQ-2026-0094",
  artifactType: "standards-assessment",
  sha256: "aa".repeat(32),
  producingActor: "standards",
  policyVersion: "kyc-baseline-2026-11",
  commitSha: "abc1234",
};
const row: EvidenceRow = { ...base, at: AT };

describe("decideEvidenceReuse", () => {
  it("reuses a row when requestId, artifactType, sha256, producingActor, and policyVersion/commitSha match", () => {
    const d = decideEvidenceReuse({ rows: [row], current: { ...base } });
    expect(d).toEqual({ action: "reuse", row });
  });

  it("invalidates when the requirement hash, policy version, or commit changes", () => {
    expect(decideEvidenceReuse({ rows: [row], current: { ...base, sha256: "bb".repeat(32) } }).action).toBe(
      "reassess",
    );
    expect(
      (decideEvidenceReuse({ rows: [row], current: { ...base, sha256: "bb".repeat(32) } }) as { reason: string })
        .reason,
    ).toBe("requirement_hash");
    expect(
      (decideEvidenceReuse({ rows: [row], current: { ...base, policyVersion: "kyc-baseline-2026-12" } }) as {
        reason: string;
      }).reason,
    ).toBe("policy_version");
    expect(
      (decideEvidenceReuse({ rows: [row], current: { ...base, commitSha: "def5678" } }) as { reason: string })
        .reason,
    ).toBe("commit");
  });

  it("never reuses in place of Security's independent review of a new head SHA, or a human gate", () => {
    const securityHead: EvidenceLookup = {
      requestId: "REQ-2026-0094",
      artifactType: "security-review",
      sha256: "aa".repeat(32),
      producingActor: "security",
      commitSha: "abc1234",
    };
    const prior: EvidenceRow = { ...securityHead, at: AT };
    const same = decideEvidenceReuse({
      rows: [prior],
      current: securityHead,
      mandatoryIndependent: true,
    });
    expect(same).toEqual({ action: "reassess", reason: "mandatory_verification" });

    const newHead = decideEvidenceReuse({
      rows: [prior],
      current: { ...securityHead, commitSha: "fff9999" },
      mandatoryIndependent: true,
    });
    expect(newHead).toEqual({ action: "reassess", reason: "mandatory_verification" });

    const gate = decideEvidenceReuse({
      rows: [row],
      current: {
        requestId: "REQ-2026-0094",
        artifactType: "finance-approval-gate",
        sha256: row.sha256,
        producingActor: "change-analyst",
      },
      mandatoryIndependent: true,
    });
    expect(gate).toEqual({ action: "reassess", reason: "mandatory_verification" });
  });
});

describe("formatMetricsNote", () => {
  it("labels every field measured, estimated, or unavailable and invents no figures", () => {
    expect(
      formatMetricsNote({
        requestId: "REQ-2026-0094",
        consults: { value: 3, source: "measured" },
        elapsed: { value: "25m", source: "measured" },
        tokens: { value: null, source: "unavailable" },
        cost: { value: 0.04, source: "measured" },
      }),
    ).toBe(
      "REQ-2026-0094 metrics: consults=3 (measured); elapsed=25m (measured); tokens=unavailable (unavailable); cost=0.04 (measured)",
    );
    expect(formatMetricsNote({ requestId: "REQ-2026-0094" })).toBe(
      "REQ-2026-0094 metrics: consults=unavailable (unavailable); elapsed=unavailable (unavailable); tokens=unavailable (unavailable); cost=unavailable (unavailable)",
    );
  });
});
