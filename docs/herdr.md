# herdr-core (`hc`) in factory

## What hc tracks

[herdr-core](https://github.com/herdrdev/herdr-core) (Apache-2.0, binary `hc`) runs programs in
terminals that outlive their viewer. One core per *session* keeps a record per terminal:
address (`t7`, `box/t7`), name, argv, cwd, labels, parent/children, `state` (`live`/`finished`, exit
reason), `turn`, and `status`. Status comes **only** from the program, via **OSC 7501, the Program
Status Protocol** (`ESC ] 7501 ; state=<idle|working|done|blocked|error|clear>[:kind=permission|question|auth][:app=…][:msg=<base64>] ST`).
hc never guesses status from the screen. `turn` increments whenever the root status leaves
`working`; `hc wait` ends a delegated task on `done`/`blocked`/`error` or a turn advance.

## Compatibility surface we must not break

| Surface | Contract (pinned v0.1.23, `vendor/herdr-core/UPSTREAM.md`) |
|---|---|
| CLI | `hc run/ls/get/send/wait/read/events/kill/rm/label/schema/server …`; `--json` output when piped; names `[a-z0-9_-]{1,32}` (no `/`) |
| API | JSON-RPC 2.0 over a Unix socket, line-delimited, or framed after `hello`; `schema/hc.openrpc.json`, **protocol generation 1**, `info.version` = release; `released.openrpc.json` only grows |
| Status | OSC 7501 as above, written by the program to its terminal; `7501;?` support query |
| Env (set in terminals) | `HC_TERMINAL_ID` (we are inside hc), `HC_SESSION`, `HC_SOCKET` (endpoint override) |
| Paths | state `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/`; config `${XDG_CONFIG_HOME:-~/.config}/herdr-core/config.toml` (+`templates/`); socket `<session>.sock` in `$XDG_RUNTIME_DIR/herdr-core/` or the state dir |

`scripts/check-hc-compat.sh` proves our build against it: version = pin, `schema/` byte-identical to
upstream at the commit (git blob hashes), `hc schema` = upstream OpenRPC (generation 1), and a real
OSC 7501 round trip through `extensions/herdr-status`.

## Prior art: pi integrations

- **Stock pi 1.7.0 already speaks OSC 7501** in interactive (TUI) mode (`ProgramStatusReporter`;
  `docs/terminal-setup.md#program-status`): idle → working → done/error, blocked for dialogs. Nothing to add there.
- herdr (the legacy multiplexer) ships `src/integration/assets/pi/herdr-agent-state.ts`. It targets
  herdr's own socket (`HERDR_ENV`/`HERDR_SOCKET_PATH`, `pane.report_agent`), not hc, so it is a no-op
  under hc and is not vendored.
- Gap: pi in **print/json/rpc** mode (how factory runs workers: `pi -p "task"`) reports nothing.
  `extensions/herdr-status` fills exactly that, with pi-tui's own `formatProgramStatus` and pi's state words.

## How factory uses it

- `scripts/build-hc.sh` builds `hc` from the pinned upstream commit into `${FACTORY_HOME:-~/.local/state/factory}/bin/hc`
  (source in `~/.cache/factory/herdr-core`, Zig 0.16 fetched there, checksum-pinned). Nothing global.
- `scripts/hc` runs that binary on **hc session `factory`**, isolated from a user's own herdr
  (`default` session): separate core, socket, terminals and state. To share the user's core instead:
  `FACTORY_HC_SESSION=default scripts/hc …` (any other name gives another isolated core).
- `scripts/factory-spawn.sh <role> <n> [pi args]` starts `factory-<role>-<i>` terminals with labels
  `factory=1 role=<role> n=<i>`; `scripts/hc ls`, `hc events --label factory=1`, `hc wait` coordinate them.
- `scripts/factory-worker.sh <id> [max]` runs the worker on the git checkout you start it from, which need not be
  this repo. Run from anywhere but a terminal of the `factory` core, it starts the same command in the core with that
  checkout as the terminal's cwd and exits, printing the address. It opens a tab in the `factory` space when herdr.app
  shows one, else runs `scripts/hc run --bg --no-parent` with labels `factory=1 factory_id=<id>`. A core terminal gets the
  core's env, not yours, so the env travels in argv (the list is `FORWARD` in `scripts/worker-launch.mjs`). `GH_TOKEN`
  never does, because argv is readable with `hc get`. Set `FACTORY_GH_USER` and the worker resolves the token inside
  the core. Without it, the worker uses the checkout's default gh account. `FACTORY_NO_HC=1` runs it in place (tests, CI).
