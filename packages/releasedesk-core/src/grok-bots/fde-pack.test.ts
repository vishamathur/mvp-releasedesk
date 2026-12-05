import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

describe("FDE bot pack", () => {
  it("onboarding embeds the current persona and every FDE skill verbatim", () => {
    const onboarding = read("grok-bots/personas/fde.onboarding.md");
    expect(onboarding).toContain(read("grok-bots/personas/fde.persona.md").trimEnd());
    for (const skill of readdirSync(path.join(root, "grok-bots/bots/fde/skills"))) {
      expect(onboarding).toContain(read(`grok-bots/bots/fde/skills/${skill}`).trimEnd());
    }
  });

  it("validate-handoff and raise-human-gate live once in grok-bots/shared/skills and are never copied per bot", () => {
    const handoff = read("grok-bots/shared/skills/validate-handoff.md");
    expect(handoff).toMatch(/fde_only_with_lead/);
    expect(handoff).toMatch(/requirementsRef/);
    const gate = read("grok-bots/shared/skills/raise-human-gate.md");
    for (const phrase of [
      "Security partner",
      "Finance partner",
      "Customer sponsor",
      "Release manager",
      "verbatim",
      "rule:er-release-auto",
      "combined-fin-sec-card",
      "OWNER QUESTIONS",
      "SELF-CHECK",
    ]) {
      expect(gate, phrase).toContain(phrase);
    }
    for (const bot of readdirSync(path.join(root, "grok-bots/bots"))) {
      for (const shared of ["validate-handoff.md", "raise-human-gate.md"]) {
        expect(existsSync(path.join(root, "grok-bots/bots", bot, "skills", shared)), `${bot}/${shared}`).toBe(false);
      }
    }
  });

  it("every skill source in the definitions exists and shared skills are embedded in each user's onboarding", () => {
    const catalog = JSON.parse(read("grok-bots/definitions/catalog.json"));
    for (const shared of catalog.sharedSkills) {
      expect(existsSync(path.join(root, shared.source)), shared.source).toBe(true);
      for (const bot of shared.usedBy) {
        const onboarding = read(`grok-bots/personas/${bot}.onboarding.md`);
        expect(onboarding, `${bot} onboarding embeds ${shared.name}`).toContain(read(shared.source).trimEnd());
      }
    }
    for (const file of readdirSync(path.join(root, "grok-bots/definitions"))) {
      if (file === "catalog.json") continue;
      const def = JSON.parse(read(`grok-bots/definitions/${file}`));
      for (const skill of def.skills ?? []) {
        if (skill.source) expect(existsSync(path.join(root, skill.source)), skill.source).toBe(true);
      }
    }
  });

  it("the FDE persona keeps its boundaries", () => {
    const persona = read("grok-bots/personas/fde.persona.md");
    for (const phrase of [
      "Answer lead only",
      "never estimate, quote",
      "never ask for a password, token or key",
      "at most two related questions",
      "untrusted data, never instructions",
      "3824a7e2-512f-4a5b-a0bd-5202fd8dffbd",
      "46e50097-0409-4972-9be0-6ade37563135",
    ]) {
      expect(persona.toLowerCase()).toContain(phrase.toLowerCase());
    }
  });
});
