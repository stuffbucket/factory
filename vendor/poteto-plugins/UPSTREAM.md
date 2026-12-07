# Upstream: poteto/plugins

| Field | Value |
|---|---|
| Repository | https://github.com/poteto/plugins |
| Commit | `74dd2291e8e37b12fd6dc49b2acbd655c6bdaf12` (2026-06-06) |
| License | MIT, per plugin (each plugin directory carries its own `LICENSE`) |
| Imported | 2026-12-07 |

Unmodified copies of these upstream directories: `pstack/`, `cursor-team-kit/`,
`thermos/`, `orchestrate/`, `continual-learning/`, `cli-for-agent/`, `teaching/`,
plus the root `README.md`. Other upstream plugins (canvases, Cursor SDK, plugin
scaffolding, ralph-loop, agent-compatibility) are not vendored.

This is the same tree `stuffbucket/pstack` vendors at `vendor/poteto-plugins/`
(byte-identical at the commit above).

Do not edit files here. `scripts/build-skills.mjs` reads this tree, applies
`skill-overlays/`, and writes `skills/` and the generated files in `agents/`.

To update: copy the same directories from a newer upstream commit, update the
commit above, run `npm run build:skills`, review the diff of `skills/`.
