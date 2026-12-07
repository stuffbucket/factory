#!/usr/bin/env bash
# Run one factory worker: a headless pi (via bin/factory) that claims factory:ready
# issues through swarm-claim and works them the pstack way, one PR per issue.
#   scripts/factory-worker.sh <factory-id> [max-issues]      # foreground
#   scripts/hc run --bg --name <factory-id> --label factory=1 -- scripts/factory-worker.sh <factory-id>
# Run it from a checkout whose origin is the shared repo; issue work happens in worktrees.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
id="${1:?usage: factory-worker.sh <factory-id> [max-issues]}"; max="${2:-1}"
[[ "$id" =~ ^[a-z0-9_-]{1,32}$ ]] || { echo "error: factory id must match [a-z0-9_-]{1,32}" >&2; exit 2; }
export FACTORY_ID="$id" FACTORY_AGENT_ID="$id-lead-$$"
# GitHub identity for gh and lease pushes, resolved here so it never appears in argv.
if [ -z "${GH_TOKEN:-}" ] && [ -n "${FACTORY_GH_USER:-}" ]; then
  GH_TOKEN="$(gh auth token --user "$FACTORY_GH_USER")"; export GH_TOKEN
fi
[ -n "${GH_TOKEN:-}" ] || { echo "error: set GH_TOKEN or FACTORY_GH_USER" >&2; exit 2; }
export GIT_TERMINAL_PROMPT=0
prompt="$(sed -e "s/{{FACTORY_ID}}/$id/g" -e "s/{{MAX}}/$max/g" "$ROOT/prompts/factory-worker.md")"
exec "$ROOT/bin/factory" --no-session -p "$prompt"
