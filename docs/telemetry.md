# Telemetry

Telemetry extensions report the harness's own performance in real time:

| Extension | Sends | To |
|---|---|---|
| `extensions/telemetry-logs` | one JSON record per lifecycle event | VictoriaLogs `/insert/jsonline` |

Start the backends with `docker compose -f ops/victoria/docker-compose.yml up -d` (see `ops/victoria/README.md`).
They are fire-and-forget: they never throw into pi, never block a turn on the network, and do nothing useful (but no harm) when the backends are down. Dropped records are counted (`lib/telemetry.ts` `droppedCounts()`).

## Configuration

| Env | Default | Effect |
|---|---|---|
| `FACTORY_TELEMETRY` | on | `0` disables telemetry extensions |
| `FACTORY_TELEMETRY_CONTENT` | off | `1` adds prompts, tool args, tool output and assistant text (truncated to 4000 chars) to logs |
| `FACTORY_VLOGS_URL` | `http://127.0.0.1:9428` | VictoriaLogs base URL |
| `FACTORY_ID` | hostname | which factory |
| `FACTORY_AGENT_ID` | `pi-<pid>-<random>` | this agent |
| `FACTORY_PARENT_AGENT_ID` | unset | the agent that spawned this one |

A spawner links a child agent to itself by passing `childAgentEnv()` from `lib/identity.ts` (sets `FACTORY_ID` and `FACTORY_PARENT_AGENT_ID`).

## Label schema (`lib/identity.ts`)

| Label | Source | On logs | On metrics |
|---|---|---|---|
| `factory_id` | `FACTORY_ID`, else short hostname | every record (stream field) | every series |
| `agent_id` | `FACTORY_AGENT_ID`, else generated once per process | every record (stream field) | every series |
| `parent_agent_id` | `FACTORY_PARENT_AGENT_ID` | when set | when set |
| `herdr_terminal` | `HC_TERMINAL_ID` (set by herdr-core `hc` for every program it runs), else `HERDR_TERMINAL_ID` | when set | when set |
| `herdr_session` | `HC_SESSION`, else `HERDR_SESSION` | when set | when set |
| `session_id` | `ctx.sessionManager.getSessionId()` | every record | `factory_agent_info` only |
| `cwd`, `branch` | `ctx.cwd`, `.git/HEAD` (worktree-aware, no subprocess) | every record | `factory_agent_info` only |
| `model` | `provider/id` | every record | token/cost/LLM series, `factory_agent_info` |

Cardinality: process-level labels are constant per process, so they add one series set per agent, not per event. `session_id`, `cwd` and `branch` change within a process and would multiply counter series, so they live only on the `factory_agent_info` gauge (value 1); join on `agent_id` when you need them.

VictoriaLogs stream = `{factory_id, agent_id}` (one stream per agent process). Everything else is a regular field.

## Log events (`event` field)

| `event` | Fields beyond identity |
|---|---|
| `session_start` / `session_shutdown` | `reason`; shutdown adds `telemetry_dropped` |
| `model_select` | `model`, `previous_model`, `source` |
| `before_agent_start` | `message_type`, `prompt_chars` (`prompt` with content opt-in) |
| `agent_start` / `agent_end` | `messages` (end) |
| `agent_settled` | `aborted`, `duration_ms` (whole run, first `agent_start` to settle) |
| `turn_start` / `turn_end` | `turn_index`, `outcome`, `stop_reason`, `tool_results`, `duration_ms` |
| `llm_response` | `model`, `response_model`, `stop_reason`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, `total_tokens`, `cost_usd`, `latency_ms`, `error` (500 chars) |
| `provider_response` | `status`, `ok` |
| `tool_start` | `tool`, `tool_call_id`, `parent_tool_call_id` (`args` with opt-in) |
| `tool_end` | `tool`, `tool_call_id`, `ok`, `outcome`, `duration_ms`, `executed`, `error` (500 chars) |
| `compaction` | `reason`, `ok`, `will_retry`, `aborted`, `error` |

Every record during a turn carries `turn_index`. `_msg` is a short human summary (`tool_end bash ok 13ms`).

## Queries

### LogsQL (VictoriaLogs, `curl http://127.0.0.1:9428/select/logsql/query -d 'query=...'` or the UI)

Errors by tool:
```
_time:1h event:tool_end ok:false | stats by (tool) count() errors
```

Slowest tool calls:
```
_time:1h event:tool_end | sort by (duration_ms desc) | limit 10 | fields _time, tool, duration_ms, ok, agent_id, session_id
```

Tool latency per tool:
```
_time:1h event:tool_end | stats by (tool) quantile(0.95, duration_ms) p95_ms, avg(duration_ms) avg_ms, count() calls
```

One session's timeline:
```
session_id:"<id>" | sort by (_time) | fields _time, event, _msg, duration_ms
```

Every failure, newest first:
```
_time:1h ((event:tool_end ok:false) or (event:llm_response stop_reason:error) or (event:provider_response ok:false) or (event:compaction ok:false)) | sort by (_time desc) | limit 50 | fields _time, agent_id, event, tool, status, error
```

Tokens, cost and LLM latency per session:
```
_time:24h event:llm_response | stats by (session_id, model) sum(input_tokens) input, sum(output_tokens) output, sum(cache_read_tokens) cache_read, sum(cost_usd) cost_usd, avg(latency_ms) avg_latency_ms
```

Run time per agent (with its parent):
```
_time:24h event:agent_settled | stats by (agent_id, parent_agent_id) count() runs, avg(duration_ms) avg_run_ms
```
