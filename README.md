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

See `AGENTS.md` for how work is done here.
