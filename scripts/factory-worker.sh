#!/usr/bin/env bash
# Run one factory worker: a headless pi (via bin/factory) that claims factory:ready
# issues through swarm-claim and works them the pstack way, one PR per issue.
#   scripts/factory-worker.sh <factory-id> [max-issues]      # starts in the factory hc core, prints where, exits
#   FACTORY_NO_HC=1 scripts/factory-worker.sh <factory-id>   # foreground, right here (tests, CI, debugging)
# Outside a terminal of the factory core it relaunches itself there (scripts/worker-launch.mjs). That
# needs FACTORY_GH_USER, because a bare GH_TOKEN would show in the core's argv.
# Run it from a checkout whose origin is the shared repo; issue work happens in worktrees.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
id="${1:?usage: factory-worker.sh <factory-id> [max-issues]}"; max="${2:-1}"
[[ "$id" =~ ^[a-z0-9_-]{1,32}$ ]] || { echo "error: factory id must match [a-z0-9_-]{1,32}" >&2; exit 2; }
# Every run lives in the factory hc core, so herdr.app and `scripts/hc ls` show it (docs/herdr.md).
# Anywhere else, start this same command there and leave. FACTORY_NO_HC=1 runs here; the relaunch sets it.
if [ "${FACTORY_NO_HC:-}" != 1 ] && ! { [ -n "${HC_TERMINAL_ID:-}" ] && [ "${HC_SESSION:-}" = "${FACTORY_HC_SESSION:-factory}" ]; }; then
  exec node "$ROOT/scripts/worker-launch.mjs" "$ROOT/scripts/factory-worker.sh" "$@"
fi
export FACTORY_ID="$id" FACTORY_AGENT_ID="$id-lead-$$"
# GitHub identity for gh and lease pushes, resolved here so it never appears in argv.
if [ -z "${GH_TOKEN:-}" ] && [ -n "${FACTORY_GH_USER:-}" ]; then
  GH_TOKEN="$(gh auth token --user "$FACTORY_GH_USER")"; export GH_TOKEN
fi
[ -n "${GH_TOKEN:-}" ] || { echo "error: set GH_TOKEN or FACTORY_GH_USER" >&2; exit 2; }
export GIT_TERMINAL_PROMPT=0
# A leading /skill:lead-mode makes pi inline the skill and its directory; the frontmatter is dropped.
prompt="/skill:lead-mode $(awk 'NR == 1 && /^---$/ { fm = 1; next } fm && /^---$/ { fm = 0; next } !fm' "$ROOT/prompts/factory-worker.md" \
  | sed -e "s/{{FACTORY_ID}}/$id/g" -e "s/{{MAX}}/$max/g")"
# Keep the transcript: pstack's reflect / continual-learning / workflow-from-chats skills and the
# lead-mode conformance check read it. One directory per run, so a run's transcript is easy to find.
run="$(date -u +%Y%m%dT%H%M%SZ)-$$"
export FACTORY_RUN="$run"
export FACTORY_RUN_DIR="${FACTORY_HOME:-$HOME/.local/state/factory}/runs/$id/$run"
mkdir -p "$FACTORY_RUN_DIR"
echo "factory-worker: $id run $run, transcript in $FACTORY_RUN_DIR" >&2
rc=0
"$ROOT/bin/factory" --session-dir "$FACTORY_RUN_DIR" --name "$id/$run" -p "$prompt" </dev/null || rc=$?
node "$ROOT/scripts/lead-conformance.mjs" --push "$FACTORY_RUN_DIR" >"$FACTORY_RUN_DIR/conformance.json" \
  || echo "factory-worker: lead-conformance could not grade $FACTORY_RUN_DIR" >&2
exit "$rc"
