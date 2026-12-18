#!/usr/bin/env bash
# Daseo delta 173. On the owner's Mac a dev stack's heavy start (build:server-deps and the
# watchers' first compile, dev:desktop's build:main, Metro's first bundle) takes one ticket of
# HYM's Mac-wide heavy-check line, shared with every session's type checks and test runs, and
# gives it back once the stack is up (~/ws/hym/scripts/heavy/README.md, "Long commands with a
# heavy start"). The runner's
# `--dev` mark also makes the stack count against the HYM dev memory budget and pi-local's idle
# stop. Without that checkout (any other machine) the command runs as before.
#
# Usage: exec_with_heavy_line --label <text> --cpu <slots> --gb <GB> [runner options] -- <command...>
exec_with_heavy_line() {
  local runner="$HOME/ws/hym/scripts/heavy/run.mjs"
  if [ "$(uname -s)" = "Darwin" ] && [ -f "$runner" ] && command -v node >/dev/null 2>&1; then
    exec node "$runner" --dev "$@"
  fi
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    shift
  done
  shift
  exec "$@"
}
