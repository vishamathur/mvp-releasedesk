#!/usr/bin/env bash
# Process-scoped enablement of Collections for `npm run knowledge:search` only.
#
# The host injects the secret names listed in CLOUD_AGENT_INJECTED_SECRET_NAMES
# (see docs/ops/host-secrets-store.md). Feature flags are not injected, so Lead
# would not see these flags in its own environment even if they were stored.
# Do not add RELEASEDESK_COLLECTIONS_ENABLED or RELEASEDESK_COLLECTIONS_MAP_FILE
# to /home/box/agent-data/box-secrets.json or export them in the box environment.
# Only this child process gets the flags.
set -euo pipefail
export RELEASEDESK_COLLECTIONS_ENABLED=1
if [ -n "${RELEASEDESK_COLLECTIONS_MAP_FILE:-}" ]; then
  : # already set — keep it
elif [ -f /workspace/releasedesk-state/collections-map.json ]; then
  export RELEASEDESK_COLLECTIONS_MAP_FILE=/workspace/releasedesk-state/collections-map.json
fi
# else leave MAP_FILE unset (search stays disabled for missing map)
exec "$@"
