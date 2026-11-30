#!/usr/bin/env bash
# Process-scoped enablement of RELEASEDESK_RESPONSES_API for
# `npm run grok:release-evidence` only.
#
# The host injects the secret names listed in CLOUD_AGENT_INJECTED_SECRET_NAMES
# (see docs/ops/host-secrets-store.md). Feature flags are not injected, so Lead
# would not see this flag in its own environment even if it were stored.
# Do not add RELEASEDESK_RESPONSES_API to /home/box/agent-data/box-secrets.json
# or export it in the box environment. Only this child process gets the flag.
# GROK_MODEL and RELEASEDESK_RESPONSES_MODEL are left unchanged.
set -euo pipefail
export RELEASEDESK_RESPONSES_API=1
exec "$@"
