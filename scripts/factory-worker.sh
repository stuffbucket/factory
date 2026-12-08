#!/usr/bin/env bash
# Run one factory worker: a headless pi (via bin/factory) that claims factory:ready
# issues through swarm-claim and works them the pstack way, one PR per issue.
#   cd <checkout to work on> && /path/to/factory/scripts/factory-worker.sh <factory-id> [max-issues]
#   FACTORY_NO_HC=1 ... factory-worker.sh <factory-id>   # foreground, right here (tests, CI, debugging)
# The worker runs in the git checkout you start it from, which need not be this repo; issue work
# happens in worktrees under it. Outside a terminal of the factory core it relaunches itself there
# (scripts/worker-launch.mjs), so a bare GH_TOKEN is refused because it would show in the core's argv.
# gh identity is FACTORY_GH_USER, else the checkout's default gh account.
# FACTORY_NOTES=<file> appends that file to the prompt as notes from the user.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
id="${1:?usage: factory-worker.sh <factory-id> [max-issues]}"; max="${2:-1}"
[[ "$id" =~ ^[a-z0-9_-]{1,32}$ ]] || { echo "error: factory id must match [a-z0-9_-]{1,32}" >&2; exit 2; }
target="$(git rev-parse --show-toplevel 2>/dev/null)" \
  || { echo "error: run factory-worker.sh from a git checkout of the repo to work on" >&2; exit 2; }
if [ -n "${FACTORY_NOTES:-}" ]; then
  [ -f "$FACTORY_NOTES" ] && [ -r "$FACTORY_NOTES" ] \
    || { echo "error: FACTORY_NOTES is not a readable file: $FACTORY_NOTES" >&2; exit 2; }
  FACTORY_NOTES="$(cd "$(dirname "$FACTORY_NOTES")" && pwd)/$(basename "$FACTORY_NOTES")"; export FACTORY_NOTES
fi
cd "$target"
# Every run lives in the factory hc core, so herdr.app and `scripts/hc ls` show it (docs/herdr.md).
# Anywhere else, start this same command there and leave. FACTORY_NO_HC=1 runs here; the relaunch sets it.
if [ "${FACTORY_NO_HC:-}" != 1 ] && ! { [ -n "${HC_TERMINAL_ID:-}" ] && [ "${HC_SESSION:-}" = "${FACTORY_HC_SESSION:-factory}" ]; }; then
  exec node "$ROOT/scripts/worker-launch.mjs" "$ROOT/scripts/factory-worker.sh" "$@"
fi
export FACTORY_ID="$id" FACTORY_AGENT_ID="$id-lead-$$"
# GitHub identity for gh and lease pushes, resolved here so it never appears in argv. gh picks the
# default account from the directory, so this runs inside the target.
if [ -z "${GH_TOKEN:-}" ]; then
  user="${FACTORY_GH_USER:-}"
  [ -n "$user" ] || user="$(gh api user --jq .login 2>/dev/null)" || user=""
  [ -z "$user" ] || GH_TOKEN="$(gh auth token --user "$user")" || GH_TOKEN=""
  export GH_TOKEN
fi
[ -n "${GH_TOKEN:-}" ] || { echo "error: set GH_TOKEN or FACTORY_GH_USER, or sign in to gh for this checkout" >&2; exit 2; }
# Task worktrees must not show up in the target's git status, and the target's tracked files stay untouched.
if ! git check-ignore -q .claude/worktrees/x; then
  exclude="$(git rev-parse --git-path info/exclude)"
  mkdir -p "$(dirname "$exclude")"
  echo "/.claude/worktrees/" >>"$exclude"
fi
export GIT_TERMINAL_PROMPT=0
# A leading /skill:lead-mode makes pi inline the skill and its directory; the frontmatter is dropped.
prompt="/skill:lead-mode $(awk 'NR == 1 && /^---$/ { fm = 1; next } fm && /^---$/ { fm = 0; next } !fm' "$ROOT/prompts/factory-worker.md" \
  | sed -e "s/{{FACTORY_ID}}/$id/g" -e "s/{{MAX}}/$max/g")"
# After the substitution above, so a {{...}} in the notes stays literal.
[ -z "${FACTORY_NOTES:-}" ] || prompt+=$'\n\n## Notes from the user\n\n'"$(cat "$FACTORY_NOTES")"
# Keep the transcript: pstack's reflect / continual-learning / workflow-from-chats skills and the
# lead-mode conformance check read it. One directory per run, so a run's transcript is easy to find.
run="$(date -u +%Y%m%dT%H%M%SZ)-$$"
export FACTORY_RUN="$run"
export FACTORY_RUN_DIR="${FACTORY_HOME:-$HOME/.local/state/factory}/runs/$id/$run"
mkdir -p "$FACTORY_RUN_DIR"
echo "factory-worker: $id run $run, transcript in $FACTORY_RUN_DIR" >&2
# Print mode shows only the final answer, so follow the run here: the lead and its subagents each append
# a line per event to progress.log (extensions/progress-log).
progress="$FACTORY_RUN_DIR/progress.log"
: >>"$progress"
tail -n +1 -F "$progress" >&2 &
follower=$!
trap 'kill "$follower" 2>/dev/null || true' EXIT
rc=0
"$ROOT/bin/factory" --session-dir "$FACTORY_RUN_DIR" --name "$id/$run" -p "$prompt" </dev/null || rc=$?
sleep 1 # let the follower print the last lines
kill "$follower" 2>/dev/null || true
node "$ROOT/scripts/lead-conformance.mjs" --push "$FACTORY_RUN_DIR" >"$FACTORY_RUN_DIR/conformance.json" \
  || echo "factory-worker: lead-conformance could not grade $FACTORY_RUN_DIR" >&2
exit "$rc"
