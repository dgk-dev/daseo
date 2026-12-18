#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
export PATH="$ROOT_DIR/node_modules/.bin:$PATH"

source "$SCRIPT_DIR/dev-home.sh"
source "$SCRIPT_DIR/heavy-line.sh"

export PASEO_LISTEN="${PASEO_LISTEN:-127.0.0.1:6768}"
configure_dev_paseo_home

EXPO_PORT="${EXPO_PORT:-8081}"
DAEMON_ENDPOINT="$(resolve_dev_daemon_endpoint)"
DEV_BUILD_LABEL="$(git -C "$ROOT_DIR" branch --show-current 2>/dev/null || true)"

echo "══════════════════════════════════════════════════════"
echo "  Paseo App Dev"
echo "══════════════════════════════════════════════════════"
echo "  Metro:   http://localhost:${EXPO_PORT}"
echo "  Daemon:  ${DAEMON_ENDPOINT}"
echo "  Home:    ${PASEO_HOME}"
echo "══════════════════════════════════════════════════════"

# Metro's first bundle is the heavy part; it starts when a client first asks for one. Measured
# 2026-12-18 on the 12-core Mac: Metro listening after 2.5 s, "Web Bundled 21249ms (5016 modules)",
# about 4.5 cores busy on average and 8.8 at the peak (its transform workers), 6.6 GB resident
# summed over the workers. The ticket goes back on the first "Bundled" line, or 30 s after Metro
# listens when no client asked for a bundle.
exec_with_heavy_line --label "daseo dev:app first bundle" --cpu 9 --gb 6.6 \
  --release-on-port "$EXPO_PORT" --release-on-line 'Bundled [0-9]+ms' --line-grace 30 --max-hold 180 -- \
  cross-env \
  BROWSER="${BROWSER:-none}" \
  APP_VARIANT=development \
  EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL="$DEV_BUILD_LABEL" \
  EXPO_PUBLIC_LOCAL_DAEMON="$DAEMON_ENDPOINT" \
  npm run start:expo --workspace=@getpaseo/app -- --port "$EXPO_PORT"
