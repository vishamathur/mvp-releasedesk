import { readFileSync, readdirSync } from "node:fs";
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

  it("every bot's validate-handoff copy is identical and knows the FDE and the requirements fields", () => {
    const canonical = read("grok-bots/skills/validate-handoff.skill.md");
    expect(canonical).toMatch(/fde_only_with_lead/);
    expect(canonical).toMatch(/requirementsRef/);
    for (const bot of readdirSync(path.join(root, "grok-bots/bots"))) {
      const file = path.join("grok-bots/bots", bot, "skills/validate-handoff.md");
      let copy: string;
      try {
        copy = read(file);
      } catch {
        continue;
      }
      expect(copy, file).toBe(canonical);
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
