# factory

A software factory built on **stock pi** (`@earendil-works/pi-coding-agent`). pi is never forked or patched; every behavior comes from pi's standard mechanisms: extensions, skills, prompt templates, agent definitions, and settings, shipped together as one pi package.

| Path | What lives there |
|---|---|
| `extensions/<name>/` | One pi extension per directory. Each does exactly one job. |
| `skills/` | Factory skills (derived from pstack, cursor-team-kit, noodle, herdr-core; "poteto" renamed to "lead"). |
| `agents/` | Subagent role definitions (model seats on the Maximal gateway). |
| `vendor/` | Unmodified upstream copies, with their licenses and source commit. |
| `ops/` | Local infrastructure (VictoriaLogs, VictoriaMetrics). |
| `docs/` | Design notes, risk policy, evidence conventions. |

## Run it

```sh
mise trust && mise install   # node + pnpm, pinned in mise.toml
pnpm install
bin/factory doctor                      # node, pi, gateway + models, VictoriaLogs/Metrics, hc, git auth
bin/factory                             # interactive pi with the factory package, in any repo
bin/factory --no-session -p "..."       # headless; all args pass through to pi
```

`bin/factory` runs the pinned local pi with `PI_CODING_AGENT_DIR=${FACTORY_HOME:-~/.local/state/factory}/checkouts/<key>`,
an agent dir that belongs to the checkout it runs from (`<key>` is the directory name plus a hash of the path). It never
writes `.pi/` into the repo you run it in. On each start it ensures that dir's `settings.json` loads this checkout's
package and defaults to `maximal/claude-opus-5-5-20260301`, and that its `agents` links to this checkout's `agents/`,
where the vendored subagent extension looks for user-scope agents. Only launches from the same checkout write it, so
factories running from other checkouts can't change which package or agents a session and its subagents load.
Models are named `maximal/<gateway model id>`.

Trust decisions, `auth.json` and sessions stay in `${FACTORY_HOME:-~/.local/state/factory}/agent` and are linked into
every checkout's dir, so `/trust`, `-c` and `-r` work across checkouts. Settings are per checkout. A checkout's first
start copies them from `agent/settings.json`.

With `GH_TOKEN` set, `bin/factory` adds `GIT_CONFIG_*` entries to pi's environment so that git's only credential
helper for `https://github.com` is `gh auth git-credential`, which answers with `GH_TOKEN`. An empty entry drops
the helpers from your git config for github.com, such as the keychain or per-account helpers. No git config file
is changed, and other hosts and ssh remotes keep your setup. Without `GH_TOKEN`, git uses your own helpers and
`bin/factory doctor` warns.

Work on this repo with `bin/factory` too. Plain `pnpm exec pi` doesn't load the package. The checkout's agent dir is
the only place that names it, so a pi process never loads two copies.

See `AGENTS.md` for how work is done here.
