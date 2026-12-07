# Risk policy

Every change is finished with evidence. A human reviews a PR only when it meets a defined risk, and then the review is small enough to decide in minutes. `scripts/risk-check.mjs` implements this page; `.github/workflows/pr-gate.yml` applies it to every PR.

## needs-human

A PR is **needs-human** if ANY rule fires:

| Rule | Fires when the PR |
|---|---|
| `governance` | touches `.github/**`, `.githooks/**`, `docs/risk-policy.md`, `scripts/risk-check.*`, `CODEOWNERS`, or any ruleset file |
| `credentials` | touches secret-shaped paths (`.env*`, `*secret*`, `*credential*`, `*token*`, `*auth*`, `*.pem`/`*.key`) or adds code that reads tokens, keys, passwords, or auth headers |
| `network-listener` / `outbound-endpoint` | adds a listener not bound to loopback (`.listen(port)`, `0.0.0.0`, ...) or a non-loopback URL in code |
| `runtime-dependency` / `pi-version` | changes `dependencies` (or optional/peer) in `package.json`, or the pinned `@earendil-works/pi-coding-agent` version |
| `tool-permissions` | changes how destructive tool calls are permitted: `extensions/*permission*`, `*guard*`, `*sandbox*`, `*allow*`, `*deny*`, or `.pi`/`.claude` settings |
| `vendor-modified` | modifies or deletes anything under an existing `vendor/<name>/` other than `UPSTREAM.md` (vendor stays unmodified; adding a new vendored upstream is fine) |
| `author-marked` | the PR body has a line `risk: needs-human` (outside HTML comments) |

Content rules are heuristics over added lines in code files; comments are skipped. A false positive costs a few minutes of review; when in doubt, the author marks the PR needs-human.

Everything else is **low**: it gets the `risk:low` label and auto-merges (squash) when CI is green.

## Size

Size = added + deleted lines, excluding `vendor/`, `skills/` (generated), lockfiles, and `*.test.*` files (tests are checked by CI, not read to make the decision).

- **needs-human: at most 300.** Larger needs-human changes must be split, e.g. a governance-only PR first, then the low-risk remainder. `risk-check` exits 2 and the gate fails.
- **low: soft cap 800.** Above it, the gate warns but does not block.

## PR body

Every PR body (see `.github/pull_request_template.md`) has:

- **Summary**: at most 5 lines.
- **Evidence**: commands run and their real output. Missing or empty → `risk-check` exits 3 and the gate fails.
- **Risk**: `low` or `needs-human`, and which rule fired.
- **Decision** (needs-human only): at most 5 bullets saying exactly what the human is deciding and which lines to look at.

## What the gate does

- **low**: label `risk:low`, remove `needs-human`, enable auto-merge.
- **needs-human**: label `needs-human`, disable auto-merge, keep one sticky comment with the reasons and the Decision checklist. A human merges it.

Changing this policy is itself needs-human.
