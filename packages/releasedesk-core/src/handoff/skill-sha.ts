/**
 * Hybrid skill loading: a handoff may carry `skillSha`, the sha256 of the stage skill body the sender expects.
 * The receiver compares it with the hash pinned in its own grok-bots/bots/<bot>/skills.manifest.json.
 * Absent skillSha, or a stage with no manifest skill, is always accepted (backward compatible).
 */
export interface SkillManifestEntry {
  name: string;
  sha256: string;
  /** "stage:action" patterns; * matches any stage or action. */
  stages?: string[];
}

export interface SkillManifest {
  skills: SkillManifestEntry[];
}

function specificity(pattern: string, stage: string, action: string): number {
  const [s, a = "*"] = pattern.split(":");
  if ((s !== "*" && s !== stage) || (a !== "*" && a !== action)) return -1;
  return (s === "*" ? 0 : 2) + (a === "*" ? 0 : 1);
}

/** The manifest skill that owns this stage and action, most specific pattern first. */
export function skillForStage(manifest: SkillManifest, stage: string, action: string): SkillManifestEntry | undefined {
  let best: { entry: SkillManifestEntry; score: number } | undefined;
  for (const entry of manifest.skills) {
    for (const pattern of entry.stages ?? []) {
      const score = specificity(pattern, stage, action);
      if (score >= 0 && (!best || score > best.score)) best = { entry, score };
    }
  }
  return best?.entry;
}

/** Returns a REJECT error text (code skill_sha_mismatch) or null when the message may proceed. */
export function skillShaMismatch(
  message: { stage: string; action: string; skillSha?: string },
  manifest: SkillManifest,
): string | null {
  if (message.skillSha === undefined) return null;
  const entry = skillForStage(manifest, message.stage, message.action);
  if (!entry || entry.sha256 === message.skillSha) return null;
  return `skill_sha_mismatch: skillSha ${message.skillSha.slice(0, 8)} is not ${entry.name} ${entry.sha256.slice(0, 8)} for ${message.stage}:${message.action}. Reload the skill body and check its sha256.`;
}
