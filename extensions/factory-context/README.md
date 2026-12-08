# factory-context

Reports this session's effective factory context, read from pi at runtime: who this agent is, the model, whether lead-mode is in context, whether the runtime conventions reached the prompt, skill and agent counts, the extensions pi can show, and the swarm-claim gate. Names, counts, lengths and paths only; never prompt or file contents.

Command `/factory-context [--json] [--probe]`. `--json` prints the report as JSON instead of text.

| Mode | Where the output goes |
|---|---|
| `tui`, `rpc` | `ctx.ui.notify` (rpc turns it into an `extension_ui_request`). Never enters LLM context. |
| `json` | A hidden `factory-context` message with `details: { report, text }`; it appears as a `message_end` line on stdout. This is what `factory doctor --context` reads. |
| `print` | stderr; stdout is pi's answer channel and notify does nothing there. |

**Unknown, and why**
- `conventions`: the conventions are added to the prompt per run, so nothing is known before one. It is sampled at `agent_start` (the run's effective prompt; pi resets it afterwards) and again live when the command runs mid-run. The sighting is dropped on `session_start`.
- `issues`: only known when swarm-claim is this process's lead; lease events on `pi.events` are tracked from then on.
- `package`: the package root and settings scope (`user`, `project`, `temporary`) of each package that supplied a command or tool, which tells you which checkout a session runs. Top-level sources and handler-only packages are not seen.
- `lead-gate`: it registers only event handlers, and pi cannot show whether it armed.
- `extensions`: pi has no API listing extensions, so only those with commands or tools appear (`complete: false`). Handler-only ones such as runtime-conventions and telemetry-* cannot be seen.

**`--probe`** runs one agent turn and aborts it at `agent_start`, before any model request, to sample the real prompt. It needs an ephemeral session (`--no-session`), so it never writes to a transcript. `factory doctor --context` runs `pi --mode json --no-session -p "/factory-context --json --probe"` with the child marked so it is neither this factory's lead nor its presence announcer.

```sh
node --test extensions/factory-context/*.test.ts scripts/doctor.test.mjs
```
