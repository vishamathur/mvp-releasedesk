/** Reviewer sources for the finding ledger. Kept free of node imports so browser bundles can use the Log schema. */
export const FINDING_SOURCES = ["security-bot", "owasp-review", "release-intel", "static", "human"] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];
