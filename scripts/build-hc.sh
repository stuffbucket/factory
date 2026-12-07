#!/usr/bin/env bash
# Build factory's own hc (herdr-core) from a pinned upstream commit and install it
# to $FACTORY_HOME/bin/hc. Idempotent: if the binary is already built at the pin,
# it only re-prints version + commit (FORCE=1 rebuilds).
#
# Pin: vendor/herdr-core/UPSTREAM.md. Needs git, cargo, curl, tar.
# Zig 0.16.0 (upstream's libghostty-vt build needs it) is fetched into the cache,
# sha256-verified, unless $ZIG or PATH already has a 0.16.0 zig.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UPSTREAM_MD="$ROOT/vendor/herdr-core/UPSTREAM.md"
pin() { sed -n "s/^- $1: \`\([^\`]*\)\`.*/\1/p" "$UPSTREAM_MD" | head -1; }
REPO="$(pin repo)"; COMMIT="$(pin commit)"; VERSION="$(pin version)"
[ -n "$REPO" ] && [ -n "$COMMIT" ] && [ -n "$VERSION" ] || { echo "error: cannot read pin from $UPSTREAM_MD" >&2; exit 1; }

CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/factory"
SRC="$CACHE/herdr-core"
FACTORY_HOME="${FACTORY_HOME:-$HOME/.local/state/factory}"
BIN="$FACTORY_HOME/bin/hc"
STAMP="$FACTORY_HOME/bin/.hc-commit"
ZIG_VERSION=0.16.0

log() { printf '[build-hc] %s\n' "$*" >&2; }

if [ -x "$BIN" ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$COMMIT" ] && [ "${FORCE:-0}" != 1 ]; then
  log "already built at pinned commit (FORCE=1 to rebuild)"
else
  # Source at the pinned commit, with submodules.
  mkdir -p "$CACHE"
  if [ ! -d "$SRC/.git" ]; then
    log "cloning $REPO"
    git clone --quiet --filter=blob:none "$REPO" "$SRC"
  fi
  if ! git -C "$SRC" cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
    git -C "$SRC" fetch --quiet --tags origin
  fi
  git -C "$SRC" -c advice.detachedHead=false checkout --quiet --force "$COMMIT"
  git -C "$SRC" submodule update --init --depth 1 --quiet

  # cargo: PATH first; a mise shim with no default falls back to the newest installed rust.
  CARGO=(cargo)
  if ! cargo --version >/dev/null 2>&1 && command -v mise >/dev/null 2>&1; then
    v="$(mise ls --installed rust 2>/dev/null | awk '{print $2}' | sort -V | tail -1)"
    [ -n "$v" ] && CARGO=(mise exec "rust@$v" -- cargo)
  fi
  "${CARGO[@]}" --version >/dev/null 2>&1 || { echo "error: no working cargo (upstream CI pins Rust 1.95.0)" >&2; exit 1; }

  # zig 0.16.0, cache-local and checksum-verified.
  if [ -z "${ZIG:-}" ] || [ "$("$ZIG" version 2>/dev/null)" != "$ZIG_VERSION" ]; then
    if [ "$(zig version 2>/dev/null)" = "$ZIG_VERSION" ]; then
      ZIG="$(command -v zig)"
    else
      case "$(uname -s)-$(uname -m)" in
        Darwin-arm64) zt=aarch64-macos; zsum=b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489 ;;
        Darwin-x86_64) zt=x86_64-macos; zsum=0387557ed1877bc6a2e1802c8391953baddba76081876301c522f52977b52ba7 ;;
        Linux-x86_64) zt=x86_64-linux; zsum=70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00 ;;
        Linux-aarch64) zt=aarch64-linux; zsum=ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17 ;;
        *) echo "error: no pinned zig for $(uname -s)-$(uname -m); set ZIG to a zig $ZIG_VERSION" >&2; exit 1 ;;
      esac
      zdir="$CACHE/zig-$zt-$ZIG_VERSION"
      if [ ! -x "$zdir/zig" ]; then
        log "fetching zig $ZIG_VERSION ($zt)"
        tmp="$(mktemp -d)"
        curl -fsSL "https://ziglang.org/download/$ZIG_VERSION/zig-$zt-$ZIG_VERSION.tar.xz" -o "$tmp/zig.tar.xz"
        got="$(shasum -a 256 "$tmp/zig.tar.xz" | awk '{print $1}')"
        [ "$got" = "$zsum" ] || { echo "error: zig checksum mismatch ($got)" >&2; exit 1; }
        tar -xJf "$tmp/zig.tar.xz" -C "$CACHE"
        rm -rf "$tmp"
      fi
      ZIG="$zdir/zig"
    fi
  fi
  export ZIG

  log "building herdr-core $VERSION @ $COMMIT (zig $("$ZIG" version), $("${CARGO[@]}" --version))"
  (cd "$SRC" && "${CARGO[@]}" build --locked --release -p herdr-core)

  # Upstream's binary is `herdr-core`; `hc` is a symlink to it (as scripts/install-local.sh does).
  # Unlike install-local.sh this never restarts a core and never writes ~/.local/bin.
  mkdir -p "$FACTORY_HOME/bin"
  install -m 0755 "$SRC/target/release/herdr-core" "$FACTORY_HOME/bin/herdr-core.new"
  mv -f "$FACTORY_HOME/bin/herdr-core.new" "$FACTORY_HOME/bin/herdr-core"
  ln -sfn herdr-core "$BIN"
  printf '%s\n' "$COMMIT" > "$STAMP"
fi

got_version="$("$BIN" --version)"
echo "hc: $BIN"
echo "version: $got_version"
echo "commit: $COMMIT"
case "$got_version" in
  *"$VERSION"*) ;;
  *) echo "error: built hc reports '$got_version', pin says $VERSION" >&2; exit 1 ;;
esac
