#!/usr/bin/env bash
# Start N pi agents as hc terminals on factory's hc session, then list them.
#   scripts/factory-spawn.sh <role> <n> [pi args...]
# hc names allow only [a-z0-9_-]{1,32}, so `factory/<role>/<n>` is spelled
# `factory-<role>-<n>`, with labels factory=1 role=<role> n=<n> for filtering.
# Each pi loads extensions/herdr-status so `hc ls` shows its working/idle status.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
role="${1:?usage: factory-spawn.sh <role> <n> [pi args...]}"; n="${2:?usage: factory-spawn.sh <role> <n> [pi args...]}"
shift 2
for i in $(seq 1 "$n"); do
  "$ROOT/scripts/hc" run --bg --cwd "$ROOT" --name "factory-$role-$i" \
    --label factory=1 --label "role=$role" --label "n=$i" -- \
    "$ROOT/node_modules/.bin/pi" -e "$ROOT/extensions/herdr-status/index.ts" "$@" >/dev/null
done
"$ROOT/scripts/hc" ls --table
