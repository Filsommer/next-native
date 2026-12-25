#!/bin/bash
# host.sh: the showcase as a Next Native Go session for Go's Showcase tab: `next-native go` on fixed ports and a fixed
# token, so the address baked into a Go shell (NN_GO_SHOWCASE, go/shell/build.ts) stays the same across restarts.
#   SHOWCASE_TOKEN=<16 hex> [SHOWCASE_HOST=<name or address phones reach>] scripts/host.sh
# Prints the address Go opens (http://<host>:5146/?token=…; Android: 5147). Ctrl-C stops it.
cd "$(dirname "$0")/.." || exit 1
bash scripts/media.sh || exit 1
exec node ../../bin/next-native.mjs go --port "${SHOWCASE_PORT:-5145}" --companion-port "${SHOWCASE_COMPANION_PORT:-5146}" \
  --token "${SHOWCASE_TOKEN:?set SHOWCASE_TOKEN (16 hex characters, e.g. openssl rand -hex 8)}" ${SHOWCASE_HOST:+--host "$SHOWCASE_HOST"}
