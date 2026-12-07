---
# Overlay of the vendored setup-pstack skill (skill-overlays/skills/setup-pstack/SKILL.md).
name: setup-pstack
description: Configure which model each pstack role uses in factory. Lists the Maximal gateway's models and rewrites the `model:` line of the role agents in agents/. Use for /setup-pstack, "configure pstack models", or changing pstack's model choices.
---

# Setup pstack

In factory, pstack's model roles are pi subagents. Each role agent in the factory package's `agents/` directory pins its model on its `model:` line. Changing a role's model means editing that one line. There is no separate rule file.

| Role (as the skills name it) | Agent |
|---|---|
| lead-mode playbook helpers | `lead-agent` (inherits the session model) |
| feature, refactoring, how explorer, why investigators, reflect tooling | `fast` |
| bug-fix, perf-issue | `gpt` |
| judgment and prose, how explainer, why synthesizer, reflect judgment, divergent, synthesizer | `opus` |
| panels: how critics, arena runners, architect runners, interrogate reviewers | `opus`, `gpt`, `gemini`, one each |
| generalPurpose with no role named | `generalPurpose` (inherits the session model) |

## Steps

1. **Detect models.** Run `curl -s "${FACTORY_GATEWAY_URL:-http://localhost:4141}/v1/models"` and collect each `data[].id`. If that fails, run `pi --list-models maximal`. If neither works, ask the user to paste the model IDs they can use. Never write an ID you have not confirmed.
2. **Load current state.** Read the `model:` line of `agents/fast.md`, `agents/gpt.md`, `agents/opus.md`, and `agents/gemini.md`. The format is `maximal/<model-id>:<thinking>`, where `<thinking>` is one of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`.
3. **Map and confirm.** Show each seat with its current model, marking any model missing from the detected set. Ask in plain text with short numbered options whether to keep the mapping or change specific seats.
4. **Validate.** Every model ID you write must be in the detected set. If one is not, stop and ask again.
5. **Write.** Replace only the `model:` line in each changed agent file. Leave the rest of the file alone. Re-running produces the same files.
6. **Confirm.** Tell the user which lines changed. New subagent calls pick them up; no restart is needed.
