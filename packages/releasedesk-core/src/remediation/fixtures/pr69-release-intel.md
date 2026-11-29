## release-intel v1

**Commit** `8e69e40` (`8e69e406287f79d3f483c531fc0ab8871ab5bc78`) · **risk** high · **score** high · **LIVE**

**Files** 2/2 files sent

**Prompt injection:** not suspected

**Grounded blockers (advisory):**
- `grok-bots/bots/lead/skills/finance-estimate.md:11` (high) — master = open('/workspace/releasedesk-secrets/intake-site-lead-hmac-secret').read().strip().encode()

**Dropped (ungrounded):**
- none

PR updates lead skills docs to use purpose-key HMAC signing for intake site calls and includes Python example that hard-codes path to secret file.

_Advisory only. Grok never approves a merge or a release. The Security gate and the human gates stay in force._

> grok-4.3 · 2666 prompt / 221 completion tokens (1020 reasoning) · 128 cached prompt tokens · 13349 ms · billed cost $0.0063 · est. cost $0.0064 (estimate, not a bill)

<!-- release-intel-json:v1
{
  "heading": "release-intel v1",
  "schema": "release-intel.v2",
  "headSha": "8e69e406287f79d3f483c531fc0ab8871ab5bc78",
  "headShaSource": "env",
  "generatedAt": "2026-11-28T09:11:43.225Z",
  "filesTotal": 2,
  "filesSent": 2,
  "diffTruncated": false,
  "diffTokenBudget": 32000,
  "diffTokensUsed": 1256,
  "apiPageCapHit": false,
  "label": "LIVE",
  "mode": "live",
  "repository": "vishamathur/mvp-releasedesk",
  "pullRequest": 69,
  "title": "Lead skills: sign lead-to-site calls with PR 64 purpose key",
  "intel": {
    "mode": "live",
    "label": "LIVE",
    "keyPresent": true,
    "model": "grok-4.3",
    "requestedModel": "grok-4.3",
    "modelReported": true,
    "telemetry": {
      "requestedModel": "grok-4.3",
      "servedModel": "grok-4.3",
      "promptTokens": 2666,
      "completionTokens": 221,
      "reasoningTokens": 1020,
      "totalTokens": 3907,
      "cachedPromptTokens": 128,
      "costInUsdTicks": 63006000,
      "latencyMs": 13349,
      "estUsd": 0.006435,
      "estNote": "estimate from the public price table of 2026-11-26, not a bill",
      "billedCostUsd": 0.0063006,
      "billedNote": "billed cost from usage.cost_in_usd_ticks"
    },
    "classify": {
      "category": "security",
      "confidence": 0.9
    },
    "extract": [
      "purpose key derivation for lead-to-site calls",
      "hard-coded secret file path in example code"
    ],
    "score": {
      "level": "high",
      "rationale": "Documentation now embeds path to production secret file used for API signing."
    },
    "summarize": "PR updates lead skills docs to use purpose-key HMAC signing for intake site calls and includes Python example that hard-codes path to secret file.",
    "riskTier": "high",
    "blockers": [
      "grok-bots/bots/lead/skills/finance-estimate.md:11"
    ],
    "groundedBlockers": [
      {
        "path": "grok-bots/bots/lead/skills/finance-estimate.md",
        "line": 11,
        "evidence": "master = open('/workspace/releasedesk-secrets/intake-site-lead-hmac-secret').read().strip().encode()",
        "severity": "high",
        "source": "model"
      }
    ],
    "droppedUngrounded": [],
    "injectionSuspected": false,
    "injectionReason": "",
    "trustCheck": {
      "schemaValid": true,
      "humanGateStillRequired": true,
      "noAutoApprove": true,
      "keyEnvVar": "RELEASEDESK_GROK_API_KEY_LEAD",
      "usedSharedFallback": false,
      "notes": [
        "LIVE Grok API via exclusive RELEASEDESK_GROK_API_KEY_LEAD",
        "Schema trust check passed",
        "Blockers that the diff does not support were dropped",
        "Human merge/release gates remain authoritative"
      ]
    },
    "mocked": false
  }
}
-->

<details><summary>Full report</summary>

```json
{
  "heading": "release-intel v1",
  "schema": "release-intel.v2",
  "headSha": "8e69e406287f79d3f483c531fc0ab8871ab5bc78",
  "headShaSource": "env",
  "generatedAt": "2026-11-28T09:11:43.225Z",
  "filesTotal": 2,
  "filesSent": 2,
  "diffTruncated": false,
  "diffTokenBudget": 32000,
  "diffTokensUsed": 1256,
  "apiPageCapHit": false,
  "label": "LIVE",
  "mode": "live",
  "repository": "vishamathur/mvp-releasedesk",
  "pullRequest": 69,
  "title": "Lead skills: sign lead-to-site calls with PR 64 purpose key",
  "changedPaths": [
    "grok-bots/bots/lead/skills/finance-estimate.md",
    "grok-bots/bots/lead/skills/public-status-update.md"
  ],
  "intel": {
    "mode": "live",
    "label": "LIVE",
    "keyPresent": true,
    "model": "grok-4.3",
    "requestedModel": "grok-4.3",
    "modelReported": true,
    "telemetry": {
      "requestedModel": "grok-4.3",
      "servedModel": "grok-4.3",
      "promptTokens": 2666,
      "completionTokens": 221,
      "reasoningTokens": 1020,
      "totalTokens": 3907,
      "cachedPromptTokens": 128,
      "costInUsdTicks": 63006000,
      "latencyMs": 13349,
      "estUsd": 0.006435,
      "estNote": "estimate from the public price table of 2026-11-26, not a bill",
      "billedCostUsd": 0.0063006,
      "billedNote": "billed cost from usage.cost_in_usd_ticks"
    },
    "classify": {
      "category": "security",
      "confidence": 0.9
    },
    "extract": [
      "purpose key derivation for lead-to-site calls",
      "hard-coded secret file path in example code"
    ],
    "score": {
      "level": "high",
      "rationale": "Documentation now embeds path to production secret file used for API signing."
    },
    "summarize": "PR updates lead skills docs to use purpose-key HMAC signing for intake site calls and includes Python example that hard-codes path to secret file.",
    "riskTier": "high",
    "blockers": [
      "grok-bots/bots/lead/skills/finance-estimate.md:11"
    ],
    "groundedBlockers": [
      {
        "path": "grok-bots/bots/lead/skills/finance-estimate.md",
        "line": 11,
        "evidence": "master = open('/workspace/releasedesk-secrets/intake-site-lead-hmac-secret').read().strip().encode()",
        "severity": "high",
        "source": "model"
      }
    ],
    "droppedUngrounded": [],
    "injectionSuspected": false,
    "injectionReason": "",
    "trustCheck": {
      "schemaValid": true,
      "humanGateStillRequired": true,
      "noAutoApprove": true,
      "keyEnvVar": "RELEASEDESK_GROK_API_KEY_LEAD",
      "usedSharedFallback": false,
      "notes": [
        "LIVE Grok API via exclusive RELEASEDESK_GROK_API_KEY_LEAD",
        "Schema trust check passed",
        "Blockers that the diff does not support were dropped",
        "Human merge/release gates remain authoritative"
      ]
    },
    "mocked": false,
    "rawPreview": "{\n  \"classify\": {\n    \"category\": \"security\",\n    \"confidence\": 0.9\n  },\n  \"summarize\": \"PR updates lead skills docs to use purpose-key HMAC signing for intake site calls and includes Python example that hard-codes path to secret file.\",\n  \"riskTier\": \"high\",\n  \"blockers\": [\n    {\n      \"path\": \"grok-bots/bots/lead/skills/finance-estimate.md\",\n      \"line\": 11,\n      \"evidence\": \"  master = open('"
  }
}
```

</details>