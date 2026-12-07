# Upstream: poteto/noodle skills

| Field | Value |
|---|---|
| Repository | https://github.com/poteto/noodle |
| Commit | `82d2921c52370f23f29086de81ccfb600939c037` (2026-03-19) |
| License | MIT (`LICENSE`, copied from the repository root). `skills/frontend-design/` and `skills/skill-creator/` carry their own Apache-2.0 `LICENSE.txt`. |
| Imported | 2026-12-07 |

`skills/` is an unmodified copy of upstream `.agents/skills/` (renamed from the
hidden directory so it is visible and is not picked up by pi's `.agents/skills`
discovery). `LICENSE` is the upstream root license.

Do not edit files here. `scripts/build-skills.mjs` reads this tree, applies
`skill-overlays/`, and writes `skills/`.

To update: copy `.agents/skills/` from a newer upstream commit into `skills/`,
update the commit above, run `npm run build:skills`, review the diff of `skills/`.
