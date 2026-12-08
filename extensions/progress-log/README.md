# progress-log

Appends one line per agent event to `$FACTORY_RUN_DIR/progress.log` while a factory worker runs, so its terminal can show progress. Off when `FACTORY_RUN_DIR` is unset.

```
09:41:52 lead         startright#17 │ tool_end bash ok 793ms
09:41:53 fast/48211   startright#17 │ turn_start 0
```

The text after the agent label is the `_msg` telemetry-logs sends to VictoriaLogs, built by the same `observeAgentEvents`. Subagents inherit `FACTORY_RUN_DIR` and append to the same file. The lead is labeled `lead`; a subagent is `<role>/<pid>`. Never includes prompts, arguments or output.

`scripts/factory-worker.sh` follows the file on stderr while pi runs. The file stays in the run directory.

Test: `pnpm test`.
