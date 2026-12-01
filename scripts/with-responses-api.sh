#!/usr/bin/env bash
# Process-scoped default-on for Responses API CLIs.
# Respects an explicit RELEASEDESK_RESPONSES_API=0 opt-out.
# Do not add RELEASEDESK_RESPONSES_API to /home/box/agent-data/box-secrets.json
# or export it in the box environment. GROK_MODEL and RELEASEDESK_RESPONSES_MODEL
# are left unchanged.
set -euo pipefail
if [ "${RELEASEDESK_RESPONSES_API-}" != "0" ]; then
  export RELEASEDESK_RESPONSES_API=1
fi
exec "$@"
