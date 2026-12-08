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

`bin/factory` runs the pinned local pi with `PI_CODING_AGENT_DIR=${FACTORY_HOME:-~/.local/state/factory}/agent`,
so it never writes `.pi/` into the repo you run it in. On each start it ensures that agent dir's
`settings.json` loads this package and defaults to `maximal/claude-opus-5-5-20260301`, and that
`agent/agents` links to this repo's `agents/`, where the vendored subagent extension looks for
user-scope agents. Models are named `maximal/<gateway model id>`.

With `GH_TOKEN` set, `bin/factory` adds `GIT_CONFIG_*` entries to pi's environment so that git's only credential
helper for `https://github.com` is `gh auth git-credential`, which answers with `GH_TOKEN`. An empty entry drops
the helpers from your git config for github.com, such as the keychain or per-account helpers. No git config file
is changed, and other hosts and ssh remotes keep your setup. Without `GH_TOKEN`, git uses your own helpers and
`bin/factory doctor` warns.

Working on this repo with plain `pnpm exec pi`: `.pi/settings.json` loads this package from `..` once the
project is trusted (`/trust`, or `-a` for one run).

See `AGENTS.md` for how work is done here.
