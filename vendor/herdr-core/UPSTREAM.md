# herdr-core (pinned source build, not vendored)

factory builds its own `hc` from upstream source at this pin. The source tree is
not copied here; `scripts/build-hc.sh` clones it into
`${XDG_CACHE_HOME:-~/.cache}/factory/herdr-core` and checks out the commit below.

- repo: `https://github.com/herdrdev/herdr-core.git`
- commit: `d21484342a1431b018f41e753b328ad049983649` (tag `v0.1.23`, 2026-12-01)
- version: `0.1.23`
- protocol: `generation 1` (schema/README.md: "preview (protocol generation 1, version 0.x)")
- submodule: `vendor/ghostty` @ `1e5cdb865807abc990181efb8ebfa9122955cce2`
- license: Apache-2.0 (https://github.com/herdrdev/herdr-core/blob/v0.1.23/LICENSE)
- toolchain: Rust (upstream CI pins 1.95.0), Zig 0.16.0 (fetched to the cache, sha256 pinned in the script)

To bump: change `commit` and `version` together (always a release tag), run
`scripts/build-hc.sh`, then `scripts/check-hc-compat.sh`.
