## owasp-review v1

Automated OWASP checklist for this pull request. Security checks the controls the diff can affect, suggests a fix for every confirmed failure, and Builder remediates those lines in the change. A human still types the security-compliance decision. A merge or a release stays with a human.

**Commit** `54cb6fd` (`54cb6fdecd49b41de5b3ad26adb7eeaf3b8aa1dc`) · **Status** completed · **Outcome** auto-proceed · **Risk** assessed · **Key** `RELEASEDESK_GROK_API_KEY_LEAD`

No confirmed failures. Outcome: auto-proceed. This OWASP layer has no human step on this diff.

### Mandatory blockers
_None._

### Other failures handed to Builder
_None._

### Exceptions
_None._

_Grok and this automation stay advisory. The human gates (security-compliance approval and release go/no-go) are unchanged._

> grok-4.3 · 203059 prompt / 5534 completion tokens (4556 reasoning) · 37632 cached prompt tokens · 19803 ms · billed cost $0.24 · est. cost $0.28 (estimate, not a bill)

<!-- owasp-review-json:v1
{
  "schema": "owasp-review.v1",
  "heading": "owasp-review v1",
  "advisory": true,
  "humanGateStillRequired": true,
  "noAutoApprove": true,
  "headSha": "54cb6fdecd49b41de5b3ad26adb7eeaf3b8aa1dc",
  "priorHeadSha": "63352662186489b14575e55f24c303b95fb21ee9",
  "generatedAt": "2026-11-28T18:15:42.822Z",
  "repository": "vishamathur/mvp-releasedesk",
  "pullRequest": 67,
  "title": "SEC-INTAKE-20261128: intake N11-N25 and direct intake-request",
  "keyEnvVar": "RELEASEDESK_GROK_API_KEY_LEAD",
  "docsOnly": false,
  "filesTotal": 56,
  "filesSent": 56,
  "diffTruncated": false,
  "selectedControlIds": [
    "A01",
    "A02",
    "A03",
    "A07",
    "A10",
    "X01",
    "X02",
    "X03",
    "LLM01",
    "LLM02",
    "LLM04",
    "LLM06",
    "LLM07"
  ],
  "model": "grok-4.3",
  "requestedModel": "grok-4.3",
  "telemetry": {
    "requestedModel": "grok-4.3",
    "servedModel": "grok-4.3",
    "promptTokens": 203059,
    "completionTokens": 5534,
    "reasoningTokens": 4556,
    "totalTokens": 213149,
    "cachedPromptTokens": 37632,
    "costInUsdTicks": 2395351500,
    "latencyMs": 19803,
    "estUsd": 0.279049,
    "estNote": "estimate from the public price table of 2026-11-26, not a bill",
    "billedCostUsd": 0.23953515,
    "billedNote": "billed cost from usage.cost_in_usd_ticks"
  },
  "status": "completed",
  "outcome": "auto-proceed",
  "risk": "assessed",
  "controls": [
    {
      "id": "A01",
      "name": "Broken Access Control",
      "group": "owasp-top-10-2021",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "auth"
      ],
      "paths": [
        "apps/intake-cloudflare/README.md",
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "apps/intake-cloudflare/src/worker.mjs",
        "apps/intake-cloudflare/test/delivery.test.mjs",
        "apps/intake-cloudflare/test/repo.test.mjs",
        "apps/intake-cloudflare/wrangler.toml",
        "apps/intake/tests/unit-tests.php",
        "docs/intake/lead-integration.md"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.85,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A02",
      "name": "Cryptographic Failures",
      "group": "owasp-top-10-2021",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "auth-crypto",
        "crypto"
      ],
      "paths": [
        "apps/intake-cloudflare/test/intake-inline.test.mjs",
        "apps/intake-cloudflare/test/repo.test.mjs"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.9,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A03",
      "name": "Injection",
      "group": "owasp-top-10-2021",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "injection"
      ],
      "paths": [
        "apps/intake-cloudflare/test/repo.test.mjs"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.8,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A04",
      "name": "Insecure Design",
      "group": "owasp-top-10-2021",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A05",
      "name": "Security Misconfiguration",
      "group": "owasp-top-10-2021",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A06",
      "name": "Vulnerable and Outdated Components",
      "group": "owasp-top-10-2021",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A07",
      "name": "Identification and Authentication Failures",
      "group": "owasp-top-10-2021",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "auth"
      ],
      "paths": [
        "apps/intake-cloudflare/README.md",
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "apps/intake-cloudflare/src/worker.mjs",
        "apps/intake-cloudflare/test/delivery.test.mjs",
        "apps/intake-cloudflare/test/repo.test.mjs",
        "apps/intake-cloudflare/wrangler.toml",
        "apps/intake/tests/unit-tests.php",
        "docs/intake/lead-integration.md"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.85,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A08",
      "name": "Software and Data Integrity Failures",
      "group": "owasp-top-10-2021",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A09",
      "name": "Security Logging and Monitoring Failures",
      "group": "owasp-top-10-2021",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "A10",
      "name": "Server-Side Request Forgery (SSRF)",
      "group": "owasp-top-10-2021",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "ssrf"
      ],
      "paths": [
        "apps/intake-cloudflare/src/worker.mjs"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.9,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "X01",
      "name": "Hard-coded secrets and credentials",
      "group": "asvs-api",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "secrets-floor"
      ],
      "paths": [
        "CHANGELOG.md",
        "apps/intake-cloudflare/README.md",
        "apps/intake-cloudflare/scripts/extract_intake.py",
        "apps/intake-cloudflare/scripts/test_extract_intake.py",
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "apps/intake-cloudflare/scripts/verify_intake_ref.py",
        "apps/intake-cloudflare/src/worker.mjs",
        "apps/intake-cloudflare/test/delivery.test.mjs",
        "apps/intake-cloudflare/test/fixtures/signing-vector.json",
        "apps/intake-cloudflare/test/guardrails.test.mjs",
        "apps/intake-cloudflare/test/intake-inline.test.mjs",
        "apps/intake-cloudflare/test/repo.test.mjs",
        "apps/intake-cloudflare/wrangler.toml",
        "apps/intake/private/lib/chat.php",
        "apps/intake/private/lib/status.php",
        "apps/intake/public/app.js",
        "apps/intake/public/index.html",
        "apps/intake/tests/unit-tests.php",
        "docs/intake/lead-integration.md",
        "docs/sdlc/overview.md",
        "docs/sdlc/release-desk-handover-diagram.png",
        "docs/sdlc/release-desk-handover-diagram.svg",
        "docs/spacexai-slide-2-architecture.md",
        "grok-bots/bots/builder/skills/validate-handoff.md",
        "grok-bots/bots/change-analyst/skills/validate-handoff.md",
        "grok-bots/bots/intake/PERSONA.md",
        "grok-bots/bots/intake/routines/on-public-intake.md",
        "grok-bots/bots/intake/skills/enhancement-repo-check.md",
        "grok-bots/bots/intake/skills/public-intake-relay.md",
        "grok-bots/bots/lead/CUTOVER.md",
        "grok-bots/bots/lead/PERSONA.md",
        "grok-bots/bots/lead/PERSONA.public-interface.md",
        "grok-bots/bots/lead/skills/finance-estimate.md",
        "grok-bots/bots/lead/skills/public-intake-relay.cutover.md",
        "grok-bots/bots/lead/skills/public-intake-relay.md",
        "grok-bots/bots/lead/skills/validate-handoff.md",
        "grok-bots/bots/security/skills/validate-handoff.md",
        "grok-bots/bots/standards/skills/validate-handoff.md",
        "grok-bots/personas/builder.onboarding.md",
        "grok-bots/personas/change-analyst.onboarding.md",
        "grok-bots/personas/intake.md",
        "grok-bots/personas/lead.onboarding.md",
        "grok-bots/personas/lead.persona.md",
        "grok-bots/personas/security.onboarding.md",
        "grok-bots/personas/standards.onboarding.md",
        "grok-bots/protocols/handoff.v1.json",
        "grok-bots/protocols/handoff.v1.md",
        "grok-bots/skills/validate-handoff.skill.md",
        "grok-bots/tools/build_intake_request.py",
        "grok-bots/tools/verify_intake.py",
        "packages/releasedesk-core/src/handoff/handoff.test.ts",
        "packages/releasedesk-core/src/handoff/index.ts",
        "packages/releasedesk-core/src/handoff/schema.ts",
        "packages/releasedesk-core/src/index.ts",
        "scripts/intake-inline-e2e.py",
        "scripts/render_handover_diagram.py"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.8,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "X02",
      "name": "Input validation",
      "group": "asvs-api",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "injection"
      ],
      "paths": [
        "apps/intake-cloudflare/test/repo.test.mjs"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.9,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "X03",
      "name": "Session management",
      "group": "asvs-api",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "auth"
      ],
      "paths": [
        "apps/intake-cloudflare/README.md",
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "apps/intake-cloudflare/src/worker.mjs",
        "apps/intake-cloudflare/test/delivery.test.mjs",
        "apps/intake-cloudflare/test/repo.test.mjs",
        "apps/intake-cloudflare/wrangler.toml",
        "apps/intake/tests/unit-tests.php",
        "docs/intake/lead-integration.md"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.85,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "X04",
      "name": "Error handling and information leakage",
      "group": "asvs-api",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "X05",
      "name": "File handling and path traversal",
      "group": "asvs-api",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "X06",
      "name": "API object-level authorization and mass assignment",
      "group": "asvs-api",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM01",
      "name": "Prompt Injection",
      "group": "owasp-llm-2023",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "llm-integration"
      ],
      "paths": [
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "docs/intake/lead-integration.md",
        "docs/sdlc/overview.md",
        "grok-bots/bots/builder/skills/validate-handoff.md",
        "grok-bots/bots/change-analyst/skills/validate-handoff.md",
        "grok-bots/bots/intake/PERSONA.md",
        "grok-bots/bots/intake/routines/on-public-intake.md",
        "grok-bots/bots/intake/skills/enhancement-repo-check.md",
        "grok-bots/bots/intake/skills/public-intake-relay.md",
        "grok-bots/bots/lead/CUTOVER.md",
        "grok-bots/bots/lead/PERSONA.md",
        "grok-bots/bots/lead/PERSONA.public-interface.md",
        "grok-bots/bots/lead/skills/finance-estimate.md",
        "grok-bots/bots/lead/skills/public-intake-relay.cutover.md",
        "grok-bots/bots/lead/skills/public-intake-relay.md",
        "grok-bots/bots/lead/skills/validate-handoff.md",
        "grok-bots/bots/security/skills/validate-handoff.md",
        "grok-bots/bots/standards/skills/validate-handoff.md",
        "grok-bots/personas/builder.onboarding.md",
        "grok-bots/personas/change-analyst.onboarding.md",
        "grok-bots/personas/intake.md",
        "grok-bots/personas/lead.onboarding.md",
        "grok-bots/personas/lead.persona.md",
        "grok-bots/personas/security.onboarding.md",
        "grok-bots/personas/standards.onboarding.md",
        "grok-bots/protocols/handoff.v1.json",
        "grok-bots/protocols/handoff.v1.md",
        "grok-bots/skills/validate-handoff.skill.md",
        "grok-bots/tools/build_intake_request.py",
        "grok-bots/tools/verify_intake.py"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.9,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM02",
      "name": "Insecure Output Handling",
      "group": "owasp-llm-2023",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "llm-integration"
      ],
      "paths": [
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "docs/intake/lead-integration.md",
        "docs/sdlc/overview.md",
        "grok-bots/bots/builder/skills/validate-handoff.md",
        "grok-bots/bots/change-analyst/skills/validate-handoff.md",
        "grok-bots/bots/intake/PERSONA.md",
        "grok-bots/bots/intake/routines/on-public-intake.md",
        "grok-bots/bots/intake/skills/enhancement-repo-check.md",
        "grok-bots/bots/intake/skills/public-intake-relay.md",
        "grok-bots/bots/lead/CUTOVER.md",
        "grok-bots/bots/lead/PERSONA.md",
        "grok-bots/bots/lead/PERSONA.public-interface.md",
        "grok-bots/bots/lead/skills/finance-estimate.md",
        "grok-bots/bots/lead/skills/public-intake-relay.cutover.md",
        "grok-bots/bots/lead/skills/public-intake-relay.md",
        "grok-bots/bots/lead/skills/validate-handoff.md",
        "grok-bots/bots/security/skills/validate-handoff.md",
        "grok-bots/bots/standards/skills/validate-handoff.md",
        "grok-bots/personas/builder.onboarding.md",
        "grok-bots/personas/change-analyst.onboarding.md",
        "grok-bots/personas/intake.md",
        "grok-bots/personas/lead.onboarding.md",
        "grok-bots/personas/lead.persona.md",
        "grok-bots/personas/security.onboarding.md",
        "grok-bots/personas/standards.onboarding.md",
        "grok-bots/protocols/handoff.v1.json",
        "grok-bots/protocols/handoff.v1.md",
        "grok-bots/skills/validate-handoff.skill.md",
        "grok-bots/tools/build_intake_request.py",
        "grok-bots/tools/verify_intake.py"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.85,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM03",
      "name": "Training Data Poisoning",
      "group": "owasp-llm-2023",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM04",
      "name": "Model Denial of Service",
      "group": "owasp-llm-2023",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "llm-dos"
      ],
      "paths": [
        "grok-bots/tools/verify_intake.py"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.8,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM05",
      "name": "Supply Chain Vulnerabilities",
      "group": "owasp-llm-2023",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM06",
      "name": "Sensitive Information Disclosure",
      "group": "owasp-llm-2023",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "llm-integration"
      ],
      "paths": [
        "apps/intake-cloudflare/scripts/test_verify_intake_ref.py",
        "docs/intake/lead-integration.md",
        "docs/sdlc/overview.md",
        "grok-bots/bots/builder/skills/validate-handoff.md",
        "grok-bots/bots/change-analyst/skills/validate-handoff.md",
        "grok-bots/bots/intake/PERSONA.md",
        "grok-bots/bots/intake/routines/on-public-intake.md",
        "grok-bots/bots/intake/skills/enhancement-repo-check.md",
        "grok-bots/bots/intake/skills/public-intake-relay.md",
        "grok-bots/bots/lead/CUTOVER.md",
        "grok-bots/bots/lead/PERSONA.md",
        "grok-bots/bots/lead/PERSONA.public-interface.md",
        "grok-bots/bots/lead/skills/finance-estimate.md",
        "grok-bots/bots/lead/skills/public-intake-relay.cutover.md",
        "grok-bots/bots/lead/skills/public-intake-relay.md",
        "grok-bots/bots/lead/skills/validate-handoff.md",
        "grok-bots/bots/security/skills/validate-handoff.md",
        "grok-bots/bots/standards/skills/validate-handoff.md",
        "grok-bots/personas/builder.onboarding.md",
        "grok-bots/personas/change-analyst.onboarding.md",
        "grok-bots/personas/intake.md",
        "grok-bots/personas/lead.onboarding.md",
        "grok-bots/personas/lead.persona.md",
        "grok-bots/personas/security.onboarding.md",
        "grok-bots/personas/standards.onboarding.md",
        "grok-bots/protocols/handoff.v1.json",
        "grok-bots/protocols/handoff.v1.md",
        "grok-bots/skills/validate-handoff.skill.md",
        "grok-bots/tools/build_intake_request.py",
        "grok-bots/tools/verify_intake.py"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.85,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM07",
      "name": "Insecure Plugin Design",
      "group": "owasp-llm-2023",
      "verdict": "PASS",
      "selected": true,
      "rules": [
        "llm-plugin"
      ],
      "paths": [
        "grok-bots/bots/builder/skills/validate-handoff.md",
        "grok-bots/bots/change-analyst/skills/validate-handoff.md",
        "grok-bots/bots/intake/skills/enhancement-repo-check.md",
        "grok-bots/bots/intake/skills/public-intake-relay.md",
        "grok-bots/bots/lead/skills/finance-estimate.md",
        "grok-bots/bots/lead/skills/public-intake-relay.cutover.md",
        "grok-bots/bots/lead/skills/public-intake-relay.md",
        "grok-bots/bots/lead/skills/validate-handoff.md",
        "grok-bots/bots/security/skills/validate-handoff.md",
        "grok-bots/bots/standards/skills/validate-handoff.md",
        "grok-bots/skills/validate-handoff.skill.md",
        "grok-bots/tools/build_intake_request.py",
        "grok-bots/tools/verify_intake.py"
      ],
      "reason": "",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": 0.85,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM08",
      "name": "Excessive Agency",
      "group": "owasp-llm-2023",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM09",
      "name": "Overreliance",
      "group": "owasp-llm-2023",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    },
    {
      "id": "LLM10",
      "name": "Model Theft",
      "group": "owasp-llm-2023",
      "verdict": "NOT_APPLICABLE",
      "selected": false,
      "rules": [],
      "paths": [],
      "reason": "not selected: no matching change",
      "path": null,
      "line": null,
      "evidence": "",
      "severity": null,
      "confidence": null,
      "autoFixable": null,
      "suggestedFix": null
    }
  ],
  "failures": [],
  "droppedUngrounded": [],
  "exceptions": [],
  "failureRounds": {},
  "mandatoryBlockers": 0
}
-->

<details><summary>Selected controls</summary>

- **A01** PASS rules=auth paths=apps/intake-cloudflare/README.md,apps/intake-cloudflare/scripts/test_verify_intake_ref.py,apps/intake-cloudflare/src/worker.mjs,apps/intake-cloudflare/test/delivery.test.mjs,apps/intake-cloudflare/test/repo.test.mjs,apps/intake-cloudflare/wrangler.toml,apps/intake/tests/unit-tests.php,docs/intake/lead-integration.md
- **A02** PASS rules=auth-crypto,crypto paths=apps/intake-cloudflare/test/intake-inline.test.mjs,apps/intake-cloudflare/test/repo.test.mjs
- **A03** PASS rules=injection paths=apps/intake-cloudflare/test/repo.test.mjs
- **A07** PASS rules=auth paths=apps/intake-cloudflare/README.md,apps/intake-cloudflare/scripts/test_verify_intake_ref.py,apps/intake-cloudflare/src/worker.mjs,apps/intake-cloudflare/test/delivery.test.mjs,apps/intake-cloudflare/test/repo.test.mjs,apps/intake-cloudflare/wrangler.toml,apps/intake/tests/unit-tests.php,docs/intake/lead-integration.md
- **A10** PASS rules=ssrf paths=apps/intake-cloudflare/src/worker.mjs
- **X01** PASS rules=secrets-floor paths=CHANGELOG.md,apps/intake-cloudflare/README.md,apps/intake-cloudflare/scripts/extract_intake.py,apps/intake-cloudflare/scripts/test_extract_intake.py,apps/intake-cloudflare/scripts/test_verify_intake_ref.py,apps/intake-cloudflare/scripts/verify_intake_ref.py,apps/intake-cloudflare/src/worker.mjs,apps/intake-cloudflare/test/delivery.test.mjs,apps/intake-cloudflare/test/fixtures/signing-vector.json,apps/intake-cloudflare/test/guardrails.test.mjs,apps/intake-cloudflare/test/intake-inline.test.mjs,apps/intake-cloudflare/test/repo.test.mjs,apps/intake-cloudflare/wrangler.toml,apps/intake/private/lib/chat.php,apps/intake/private/lib/status.php,apps/intake/public/app.js,apps/intake/public/index.html,apps/intake/tests/unit-tests.php,docs/intake/lead-integration.md,docs/sdlc/overview.md,docs/sdlc/release-desk-handover-diagram.png,docs/sdlc/release-desk-handover-diagram.svg,docs/spacexai-slide-2-architecture.md,grok-bots/bots/builder/skills/validate-handoff.md,grok-bots/bots/change-analyst/skills/validate-handoff.md,grok-bots/bots/intake/PERSONA.md,grok-bots/bots/intake/routines/on-public-intake.md,grok-bots/bots/intake/skills/enhancement-repo-check.md,grok-bots/bots/intake/skills/public-intake-relay.md,grok-bots/bots/lead/CUTOVER.md,grok-bots/bots/lead/PERSONA.md,grok-bots/bots/lead/PERSONA.public-interface.md,grok-bots/bots/lead/skills/finance-estimate.md,grok-bots/bots/lead/skills/public-intake-relay.cutover.md,grok-bots/bots/lead/skills/public-intake-relay.md,grok-bots/bots/lead/skills/validate-handoff.md,grok-bots/bots/security/skills/validate-handoff.md,grok-bots/bots/standards/skills/validate-handoff.md,grok-bots/personas/builder.onboarding.md,grok-bots/personas/change-analyst.onboarding.md,grok-bots/personas/intake.md,grok-bots/personas/lead.onboarding.md,grok-bots/personas/lead.persona.md,grok-bots/personas/security.onboarding.md,grok-bots/personas/standards.onboarding.md,grok-bots/protocols/handoff.v1.json,grok-bots/protocols/handoff.v1.md,grok-bots/skills/validate-handoff.skill.md,grok-bots/tools/build_intake_request.py,grok-bots/tools/verify_intake.py,packages/releasedesk-core/src/handoff/handoff.test.ts,packages/releasedesk-core/src/handoff/index.ts,packages/releasedesk-core/src/handoff/schema.ts,packages/releasedesk-core/src/index.ts,scripts/intake-inline-e2e.py,scripts/render_handover_diagram.py
- **X02** PASS rules=injection paths=apps/intake-cloudflare/test/repo.test.mjs
- **X03** PASS rules=auth paths=apps/intake-cloudflare/README.md,apps/intake-cloudflare/scripts/test_verify_intake_ref.py,apps/intake-cloudflare/src/worker.mjs,apps/intake-cloudflare/test/delivery.test.mjs,apps/intake-cloudflare/test/repo.test.mjs,apps/intake-cloudflare/wrangler.toml,apps/intake/tests/unit-tests.php,docs/intake/lead-integration.md
- **LLM01** PASS rules=llm-integration paths=apps/intake-cloudflare/scripts/test_verify_intake_ref.py,docs/intake/lead-integration.md,docs/sdlc/overview.md,grok-bots/bots/builder/skills/validate-handoff.md,grok-bots/bots/change-analyst/skills/validate-handoff.md,grok-bots/bots/intake/PERSONA.md,grok-bots/bots/intake/routines/on-public-intake.md,grok-bots/bots/intake/skills/enhancement-repo-check.md,grok-bots/bots/intake/skills/public-intake-relay.md,grok-bots/bots/lead/CUTOVER.md,grok-bots/bots/lead/PERSONA.md,grok-bots/bots/lead/PERSONA.public-interface.md,grok-bots/bots/lead/skills/finance-estimate.md,grok-bots/bots/lead/skills/public-intake-relay.cutover.md,grok-bots/bots/lead/skills/public-intake-relay.md,grok-bots/bots/lead/skills/validate-handoff.md,grok-bots/bots/security/skills/validate-handoff.md,grok-bots/bots/standards/skills/validate-handoff.md,grok-bots/personas/builder.onboarding.md,grok-bots/personas/change-analyst.onboarding.md,grok-bots/personas/intake.md,grok-bots/personas/lead.onboarding.md,grok-bots/personas/lead.persona.md,grok-bots/personas/security.onboarding.md,grok-bots/personas/standards.onboarding.md,grok-bots/protocols/handoff.v1.json,grok-bots/protocols/handoff.v1.md,grok-bots/skills/validate-handoff.skill.md,grok-bots/tools/build_intake_request.py,grok-bots/tools/verify_intake.py
- **LLM02** PASS rules=llm-integration paths=apps/intake-cloudflare/scripts/test_verify_intake_ref.py,docs/intake/lead-integration.md,docs/sdlc/overview.md,grok-bots/bots/builder/skills/validate-handoff.md,grok-bots/bots/change-analyst/skills/validate-handoff.md,grok-bots/bots/intake/PERSONA.md,grok-bots/bots/intake/routines/on-public-intake.md,grok-bots/bots/intake/skills/enhancement-repo-check.md,grok-bots/bots/intake/skills/public-intake-relay.md,grok-bots/bots/lead/CUTOVER.md,grok-bots/bots/lead/PERSONA.md,grok-bots/bots/lead/PERSONA.public-interface.md,grok-bots/bots/lead/skills/finance-estimate.md,grok-bots/bots/lead/skills/public-intake-relay.cutover.md,grok-bots/bots/lead/skills/public-intake-relay.md,grok-bots/bots/lead/skills/validate-handoff.md,grok-bots/bots/security/skills/validate-handoff.md,grok-bots/bots/standards/skills/validate-handoff.md,grok-bots/personas/builder.onboarding.md,grok-bots/personas/change-analyst.onboarding.md,grok-bots/personas/intake.md,grok-bots/personas/lead.onboarding.md,grok-bots/personas/lead.persona.md,grok-bots/personas/security.onboarding.md,grok-bots/personas/standards.onboarding.md,grok-bots/protocols/handoff.v1.json,grok-bots/protocols/handoff.v1.md,grok-bots/skills/validate-handoff.skill.md,grok-bots/tools/build_intake_request.py,grok-bots/tools/verify_intake.py
- **LLM04** PASS rules=llm-dos paths=grok-bots/tools/verify_intake.py
- **LLM06** PASS rules=llm-integration paths=apps/intake-cloudflare/scripts/test_verify_intake_ref.py,docs/intake/lead-integration.md,docs/sdlc/overview.md,grok-bots/bots/builder/skills/validate-handoff.md,grok-bots/bots/change-analyst/skills/validate-handoff.md,grok-bots/bots/intake/PERSONA.md,grok-bots/bots/intake/routines/on-public-intake.md,grok-bots/bots/intake/skills/enhancement-repo-check.md,grok-bots/bots/intake/skills/public-intake-relay.md,grok-bots/bots/lead/CUTOVER.md,grok-bots/bots/lead/PERSONA.md,grok-bots/bots/lead/PERSONA.public-interface.md,grok-bots/bots/lead/skills/finance-estimate.md,grok-bots/bots/lead/skills/public-intake-relay.cutover.md,grok-bots/bots/lead/skills/public-intake-relay.md,grok-bots/bots/lead/skills/validate-handoff.md,grok-bots/bots/security/skills/validate-handoff.md,grok-bots/bots/standards/skills/validate-handoff.md,grok-bots/personas/builder.onboarding.md,grok-bots/personas/change-analyst.onboarding.md,grok-bots/personas/intake.md,grok-bots/personas/lead.onboarding.md,grok-bots/personas/lead.persona.md,grok-bots/personas/security.onboarding.md,grok-bots/personas/standards.onboarding.md,grok-bots/protocols/handoff.v1.json,grok-bots/protocols/handoff.v1.md,grok-bots/skills/validate-handoff.skill.md,grok-bots/tools/build_intake_request.py,grok-bots/tools/verify_intake.py
- **LLM07** PASS rules=llm-plugin paths=grok-bots/bots/builder/skills/validate-handoff.md,grok-bots/bots/change-analyst/skills/validate-handoff.md,grok-bots/bots/intake/skills/enhancement-repo-check.md,grok-bots/bots/intake/skills/public-intake-relay.md,grok-bots/bots/lead/skills/finance-estimate.md,grok-bots/bots/lead/skills/public-intake-relay.cutover.md,grok-bots/bots/lead/skills/public-intake-relay.md,grok-bots/bots/lead/skills/validate-handoff.md,grok-bots/bots/security/skills/validate-handoff.md,grok-bots/bots/standards/skills/validate-handoff.md,grok-bots/skills/validate-handoff.skill.md,grok-bots/tools/build_intake_request.py,grok-bots/tools/verify_intake.py

</details>