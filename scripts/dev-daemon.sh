#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$SCRIPT_DIR/../node_modules/.bin:$PATH"

source "$SCRIPT_DIR/dev-home.sh"
source "$SCRIPT_DIR/heavy-line.sh"

export PASEO_LISTEN="${PASEO_LISTEN:-127.0.0.1:6768}"
configure_dev_paseo_home

if [ -z "${PASEO_LOCAL_MODELS_DIR}" ]; then
  export PASEO_LOCAL_MODELS_DIR="$HOME/.paseo/models/local-speech"
  mkdir -p "$PASEO_LOCAL_MODELS_DIR"
fi

echo "══════════════════════════════════════════════════════"
echo "  Paseo Dev Daemon"
echo "══════════════════════════════════════════════════════"
echo "  Home:    ${PASEO_HOME}"
echo "  Models:  ${PASEO_LOCAL_MODELS_DIR}"
echo "  Listen:  ${PASEO_LISTEN}"
echo "══════════════════════════════════════════════════════"

export PASEO_CORS_ORIGINS="${PASEO_CORS_ORIGINS:-*}"
export PASEO_NODE_INSPECT="${PASEO_NODE_INSPECT:---inspect=0}"

# The start is heavy until the daemon listens: build:server-deps (four tsc builds), then the
# protocol and client watchers' first compile and the server's tsx start. Measured 2026-12-18 on
# the 12-core Mac: listening after 12 s, about 2.5 cores busy on average and 5.7 at the peak,
# 2.8 GB resident at the peak.
LISTEN_PORT="${PASEO_LISTEN##*:}"
HEAVY_START=(--label "daseo dev:server start" --cpu 4 --gb 2.8 --release-on-port "$LISTEN_PORT" --max-hold 180)

if [ "${PASEO_SKIP_DEV_SERVER_BUILD:-0}" = "1" ]; then
  exec_with_heavy_line "${HEAVY_START[@]}" -- npm run dev:server:watch
fi

exec_with_heavy_line "${HEAVY_START[@]}" -- sh -c 'npm run build:server-deps && npm run dev:server:watch'
