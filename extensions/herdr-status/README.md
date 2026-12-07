# herdr-status

Reports a **headless** pi's lifecycle to [herdr-core](../../docs/herdr.md) (`hc`) through OSC 7501, the
Program Status Protocol, so `hc ls`, `hc wait` and herdr apps show it as idle / working / done / blocked / error.

Stock pi already reports OSC 7501 in interactive (TUI) mode, so this extension stays silent there.
It covers print, json and rpc modes (`hc run --bg … pi -p "task"`), using pi-tui's `formatProgramStatus`
and the same state words pi's own reporter uses:

| pi event | hc status |
|---|---|
| `session_start` | `idle` (`working` if a reload lands mid-run) |
| `agent_start` | `working` |
| `agent_settled` | `done`; `error` (first line) if the last assistant message failed; `idle` if aborted |
| `ui_prompt_start` / `_end` | `blocked` (`kind=permission` for confirm, else `question`; msg = title) / back |

`agent_end` and per-message errors do not end a run, since pi may still retry; only `agent_settled` does.

No-op unless `HC_TERMINAL_ID` is set (pi runs inside an hc terminal) and stdout is a TTY (a nested,
piped pi is not the program hc watches). `PI_PROGRAM_STATUS=0` turns it off, as it does pi's own reporter.

Test: `pnpm test` (fake pi + fake hc parser); `scripts/check-hc-compat.sh` round-trips it through a real hc.
