#!/usr/bin/env bash
# Prove factory's hc is upstream herdr-core at the pin, byte for byte where it counts:
#   1. `hc --version` is the pinned release.
#   2. schema/ in the build checkout is byte-identical to upstream's at the pinned commit
#      (git blob hashes), and the binary's own `hc schema` is that same API
#      (same OpenRPC document, version, protocol generation).
#   3. OSC 7501 round trip: extensions/herdr-status's encoder, run in a real hc terminal,
#      shows up as the terminal's status in `hc get`.
# Uses a throwaway hc session and removes it; never touches the user's default session.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UPSTREAM_MD="$ROOT/vendor/herdr-core/UPSTREAM.md"
pin() { sed -n "s/^- $1: \`\([^\`]*\)\`.*/\1/p" "$UPSTREAM_MD" | head -1; }
COMMIT="$(pin commit)"; VERSION="$(pin version)"
SRC="${XDG_CACHE_HOME:-$HOME/.cache}/factory/herdr-core"
FACTORY_HOME="${FACTORY_HOME:-$HOME/.local/state/factory}"
HC="$FACTORY_HOME/bin/hc"
[ -x "$HC" ] || { echo "SKIP: $HC not built (scripts/build-hc.sh)"; exit 0; }

fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }

# 1. version
v="$("$HC" --version)"
[ "$v" = "hc $VERSION" ] && ok "hc --version = $v (pin $VERSION @ ${COMMIT:0:12})" || bad "hc --version = '$v', pin $VERSION"

# 2. schema files byte-identical to upstream at the pin
head="$(git -C "$SRC" rev-parse HEAD)"
[ "$head" = "$COMMIT" ] && ok "build checkout HEAD = pinned commit" || bad "build checkout HEAD $head != $COMMIT"
for f in $(git -C "$SRC" ls-tree --name-only "$COMMIT" schema/); do
  want="$(git -C "$SRC" rev-parse "$COMMIT:$f")"
  got="$(git -C "$SRC" hash-object "$SRC/$f")"
  [ "$want" = "$got" ] && ok "$f byte-identical (blob ${want:0:12})" || bad "$f differs from upstream ($got != $want)"
done

export HC_SESSION="factory-compat-$$"
cleanup() {
  "$HC" kill compat >/dev/null 2>&1 || true
  "$HC" server stop >/dev/null 2>&1 || true
  rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/$HC_SESSION"
}
trap cleanup EXIT

"$HC" schema --json > "${TMPDIR:-/tmp}/hc-schema.$$.json"
node - "$SRC/schema/hc.openrpc.json" "${TMPDIR:-/tmp}/hc-schema.$$.json" "$VERSION" <<'JS' && ok "hc schema == upstream schema/hc.openrpc.json (version $VERSION, protocol generation 1)" || bad "hc schema differs from upstream"
const fs = require("node:fs");
const [want, got, version] = process.argv.slice(2);
const a = JSON.parse(fs.readFileSync(want, "utf8"));
const b = JSON.parse(fs.readFileSync(got, "utf8"));
const same = JSON.stringify(a) === JSON.stringify(b);
const gen = /Protocol generation 1\b/.test(b.info?.description ?? "");
process.exit(same && b.info?.version === version && gen ? 0 : 1);
JS
rm -f "${TMPDIR:-/tmp}/hc-schema.$$.json"

# 3. OSC 7501 round trip: the extension, driven by a minimal pi stand-in, in a real hc terminal
"$HC" run --bg --name compat node --input-type=module -e "
  const { herdrStatus } = await import('$ROOT/extensions/herdr-status/index.ts');
  const on = {};
  herdrStatus({ on: (n, h) => (on[n] = h) });
  on.session_start({}, { mode: 'print', isIdle: () => true });
  on.ui_prompt_start({ kind: 'confirm', title: 'Allow?' });
  setTimeout(() => {}, 30000);" >/dev/null
status=""
for _ in $(seq 50); do
  status="$("$HC" get compat --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const t=JSON.parse(s);process.stdout.write(t.status?JSON.stringify(t.status):"")})')"
  [ -n "$status" ] && break
  sleep 0.1
done
[ "$status" = '{"app":"pi","kind":"permission","msg":"Allow?","state":"blocked"}' ] \
  && ok "OSC 7501 from herdr-status read by hc: $status" || bad "hc saw status '$status'"

exit $fail
