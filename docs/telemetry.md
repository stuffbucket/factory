# Telemetry

Two extensions report the harness's own performance in real time:

| Extension | Sends | To |
|---|---|---|
| `extensions/telemetry-logs` | one JSON record per lifecycle event | VictoriaLogs `/insert/jsonline` |
| `extensions/telemetry-metrics` | counters, histograms, heartbeat | VictoriaMetrics `/api/v1/import/prometheus` |

Start the backends with `docker-compose -f ops/victoria/docker-compose.yml up -d` (see `ops/victoria/README.md`).
Other extensions report facts through them instead of sending their own HTTP. They publish a `TelemetryFact` (`lib/telemetry.ts`) on the `factory:telemetry` channel of `pi.events`. telemetry-logs ships it as one record with the usual identity fields, and telemetry-metrics adds its optional counter increment. A fact may set its own `level`, and telemetry-logs derives one when it doesn't. `extensions/telemetry-skills` and `extensions/telemetry-swarm` are the producers.

telemetry-swarm also publishes the set of issues this agent holds, `{ issues: [17, 23] }`, on the `factory:telemetry-context` channel each time the set changes. Both sinks keep the latest set and stamp it on what they send as `issue`.

Both extensions are fire-and-forget: they never throw into pi, never block a turn on the network, and do nothing useful (but no harm) when the backends are down. Dropped records are counted in `factory_telemetry_dropped_total{signal}`.

## Configuration

| Env | Default | Effect |
|---|---|---|
| `FACTORY_TELEMETRY` | on | `0` disables both extensions |
| `FACTORY_TELEMETRY_CONTENT` | off | `1` adds prompts, tool args, tool output and assistant text (truncated to 4000 chars) to logs |
| `FACTORY_VLOGS_URL` | `http://127.0.0.1:9428` | VictoriaLogs base URL |
| `FACTORY_VM_URL` | `http://127.0.0.1:8428` | VictoriaMetrics base URL |
| `FACTORY_METRICS_INTERVAL_MS` | `10000` | metrics push interval |
| `FACTORY_ID` | `adhoc` | which factory |
| `FACTORY_AGENT_ID` | `pi-<pid>-<random>` | this agent |
| `FACTORY_PARENT_AGENT_ID` | unset | the agent that spawned this one. `extensions/agent-lineage` sets it for pi subagent children |
| `FACTORY_RUN` | set by `bin/factory` | which run. `factory-worker.sh` sets the worker's run id. Otherwise `bin/factory` sets `<cwd basename>-<UTC yyyymmddThhmmssZ>`. Subagents inherit it |

`extensions/agent-lineage` links pi subagents automatically. At load it snapshots this process's identity, sets `FACTORY_PARENT_AGENT_ID` to its `agent_id` in the environment children inherit, and removes `FACTORY_AGENT_ID` so each child generates its own id. Other spawners link a child by passing `childAgentEnv()` from `lib/identity.ts` (sets `FACTORY_PARENT_AGENT_ID`, and `FACTORY_ID` unless it is `adhoc`).

## Label schema (`lib/identity.ts`)

| Label | Source | On logs | On metrics |
|---|---|---|---|
| `factory_id` | `FACTORY_ID`, else `adhoc` | every record (stream field) | every series |
| `agent_id` | `FACTORY_AGENT_ID`, else generated once per process | every record (stream field) | every series |
| `parent_agent_id` | `FACTORY_PARENT_AGENT_ID` | when set | when set |
| `run` | `FACTORY_RUN` | every record, when set | `factory_agent_info` only |
| `issue` | issues whose lease this agent holds, via `extensions/telemetry-swarm`, e.g. `17` or `17,23` | every record while it holds one | `factory_agent_info` only |
| `level` | `info`, `warn` or `error`, from the event or the producer | every record | no |
| `herdr_terminal` | `HC_TERMINAL_ID` (set by herdr-core `hc` for every program it runs), else `HERDR_TERMINAL_ID` | when set | when set |
| `herdr_session` | `HC_SESSION`, else `HERDR_SESSION` | when set | when set |
| `session_id` | `ctx.sessionManager.getSessionId()` | every record | `factory_agent_info` only |
| `cwd`, `branch` | `ctx.cwd`, `.git/HEAD` (worktree-aware, no subprocess) | every record | `factory_agent_info` only |
| `model` | `provider/id` | every record | token/cost/LLM series, `factory_agent_info` |

Cardinality: process-level labels are constant per process, so they add one series set per agent, not per event. `session_id`, `cwd`, `branch` and `issue` change within a process and would multiply counter series. `run` adds nothing `agent_id` doesn't already split. All five live only on the `factory_agent_info` gauge (value 1); join on `agent_id` when you need them.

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
| `skill_loaded` | `skill`, `file` (relative to the skill dir), `via=read\|command`, `tool_call_id` (read) |
| `subagent_spawned` | `agent` (role), `mode=single\|parallel\|chain`, `ok`, `tool_call_id` |
| `lead_conformance` | `rule`, `rule_id`, `result`, `reason`, `run`, `session_id`, `pr` (one record per rule, pushed by `scripts/lead-conformance.mjs`) |
| `lease_acquired` / `lease_released` / `lease_lost` | `lease_issue`, `epoch`, `lease_sha` (`lease_lost` is level `error`) |

Every record during a turn carries `turn_index`.

`_msg` is `<tag> │ <summary>`, for example `factory-a#17 │ tool_end bash ok 13ms`. The separator is U+2502 with a space on each side. The tag is the owner, then `#` and the issues held: `factory-a`, `factory-a#17`, `factory-a#17,23`. Past three issues it shows the first three and a count, `factory-a#1,2,3+2`. The owner is `factory_id`, or `adhoc:<cwd basename>` when `factory_id` is `adhoc`, e.g. `adhoc:w`.

`level` is whatever the producer set, else the first row below that matches, else `info`:

| Event | Condition | `level` |
|---|---|---|
| `llm_response` | `stop_reason` is `error` | `error` |
| `llm_response` | `stop_reason` is `aborted` | `warn` |
| `provider_response` | `status` is 408 or 429 | `warn` |
| `provider_response` | `status` >= 400 | `error` |
| `compaction` | `ok` is false and `aborted` | `warn` |
| `compaction` | `ok` is false | `error` |
| `agent_settled` | `aborted` | `warn` |
| `session_shutdown` | `telemetry_dropped` > 0 | `warn` |
| any | `ok` is false (`tool_end`, `subagent_spawned`) | `warn` |
| `lease_lost` | set by the producer | `error` |

## Metrics

All carry `factory_id`, `agent_id` and, when set, `parent_agent_id`, `herdr_terminal`, `herdr_session`.

| Metric | Type | Labels |
|---|---|---|
| `factory_up` | gauge, 1 while running, 0 on shutdown | |
| `factory_agent_info` | gauge, always 1 | `run`, `issue`, `session_id`, `cwd`, `branch`, `model` |
| `factory_turns_total` | counter | `outcome` |
| `factory_tool_calls_total` | counter | `tool`, `outcome=ok\|error` |
| `factory_tool_duration_seconds` | histogram | `tool` |
| `factory_llm_tokens_total` | counter | `model`, `kind=input\|output\|cache_read\|cache_write` |
| `factory_llm_cost_usd_total` | counter | `model` |
| `factory_llm_requests_total` | counter | `model`, `stop_reason` |
| `factory_llm_request_duration_seconds` | histogram | `model` |
| `factory_agent_runs_total` | counter | `outcome=completed\|aborted\|error` |
| `factory_agent_run_duration_seconds` | histogram | `outcome` |
| `factory_errors_total` | counter | `kind=tool\|llm\|provider_http\|compaction` |
| `factory_telemetry_dropped_total` | counter | `signal=logs\|metrics` |
| `factory_skill_loads_total` | counter | `skill`, `file`, `via=read\|command` |
| `factory_subagent_spawns_total` | counter | `agent` |
| `factory_lead_conformance` | gauge, always 1, one series per rule per run | `rule`, `result=pass\|fail\|n/a`, `run` |
| `factory_lease_events_total` | counter | `kind=acquired\|released\|lost` |

The skill and subagent events come from `extensions/telemetry-skills`. A skill load is a successful `read` of a file inside a loaded skill's directory, or a `/skill:<name>` command that pi expanded. A subagent spawn is one role in an executed `subagent` call: one for `agent`, one per `tasks[]` or `chain[]` entry. They never carry file contents, prompts, task text, or paths outside a skill directory, and `FACTORY_TELEMETRY_CONTENT` does not change that.

Format: Prometheus text exposition, pushed with explicit timestamps. It keeps Prometheus counter/histogram semantics, so `rate()`, `increase()` and `histogram_quantile()` work unchanged, and label sets map one-to-one (Influx line protocol would turn fields into `measurement_field` names and lose the histogram convention). Counters are cumulative per process; each new series is first pushed with a 0 sample at its creation time so `increase()` counts short-lived agents exactly.

Note: VictoriaMetrics instant queries skip the newest 30s (`-search.latencyOffset`).

## Reading logs in the UI

vmui is at http://127.0.0.1:9428/select/vmui/. Its default view shows `_time`, the level and `_msg`. The owner tag at the start of `_msg` says which factory or ad-hoc directory a line came from and which issues it held. vmui colors rows by the `level` field; records without one show as `other`.

For a table:
```
* | fields _time, level, factory_id, issue, run, event, tool, _msg
```

Group by `_stream` for one group per agent process. Filters:

- `issue:17` is a word match, so it also finds records stamped `17,23`.
- `run:"<id>"` is one run, its subagents included.
- `factory_id:adhoc` is every run started without `FACTORY_ID`.
- `level:(warn or error)` is everything that went wrong.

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

One run's problems:
```
run:"<id>" level:(warn or error) | sort by (_time) | fields _time, agent_id, issue, event, _msg
```

Every failure, newest first:
```
_time:1h ((event:tool_end ok:false) or (event:llm_response stop_reason:error) or (event:provider_response ok:false) or (event:compaction ok:false)) | sort by (_time desc) | limit 50 | fields _time, agent_id, event, tool, status, error
```

Tokens, cost and LLM latency per session:
```
_time:24h event:llm_response | stats by (session_id, model) sum(input_tokens) input, sum(output_tokens) output, sum(cache_read_tokens) cache_read, sum(cost_usd) cost_usd, avg(latency_ms) avg_latency_ms
```

LLM calls with no price (cost reported as 0):
```
_time:24h event:llm_response cost_usd:=0 total_tokens:>0 | stats by (model) count() calls, sum(total_tokens) tokens
```

Run time per agent (with its parent):
```
_time:24h event:agent_settled | stats by (agent_id, parent_agent_id) count() runs, avg(duration_ms) avg_run_ms
```

Skills loaded per run (one session's skills and how often each file was read):
```
_time:24h event:skill_loaded | stats by (session_id, skill, via) count() loads, count_uniq(file) files
```

Playbook files read, most first:
```
_time:7d event:skill_loaded file:~"^playbooks/" | stats by (skill, file) count() reads | sort by (reads desc)
```

Subagent roles requested, by parent agent:
```
_time:24h event:subagent_spawned | stats by (agent_id, agent) count() spawns
```

### MetricsQL (VictoriaMetrics, `curl 'http://127.0.0.1:8428/api/v1/query' --data-urlencode 'query=...'` or VMUI)

Tool p95 latency:
```
histogram_quantile(0.95, sum by (tool, le) (increase(factory_tool_duration_seconds_bucket[1h])))
```

Tokens per minute by model and kind:
```
sum by (model, kind) (increase(factory_llm_tokens_total[5m])) / 5
```

Cost per agent run:
```
sum(increase(factory_llm_cost_usd_total[1h])) / sum(increase(factory_agent_runs_total[1h]))
```

Models with tokens but no cost:
```
sum by (model) (factory_llm_tokens_total) unless on (model) (sum by (model) (factory_llm_cost_usd_total) > 0)
```

Tool error rate:
```
sum(increase(factory_tool_calls_total{outcome="error"}[1h])) / sum(increase(factory_tool_calls_total[1h]))
```

Errors by kind:
```
sum by (kind) (increase(factory_errors_total[1h]))
```

Active agents (by parent):
```
count by (parent_agent_id) (last_over_time(factory_up[1m]) == 1)
```

Agent run duration p50 and LLM request p95:
```
histogram_quantile(0.5, sum by (le) (increase(factory_agent_run_duration_seconds_bucket[1h])))
histogram_quantile(0.95, sum by (model, le) (increase(factory_llm_request_duration_seconds_bucket[1h])))
```

Skill files read per hour, and subagent roles spawned:
```
sum by (skill, file) (increase(factory_skill_loads_total[1h]))
sum by (agent) (increase(factory_subagent_spawns_total[1h]))
```

Is telemetry losing data?
```
sum by (agent_id, signal) (factory_telemetry_dropped_total) > 0
```

## Lead conformance

`scripts/lead-conformance.mjs` grades one lead transcript against the non-negotiables in `skills/lead-mode/SKILL.md`. `scripts/factory-worker.sh` runs it after pi exits and writes the report to `$FACTORY_RUN_DIR/conformance.json`. A grading failure is logged and never changes the worker's exit code.

```
node scripts/lead-conformance.mjs [--pr <n>] [--push] <transcript.jsonl | run-dir>
```

The argument is a transcript or a run dir holding exactly one `*.jsonl`. `--pr` names the PR to read the body from, else the last `/pull/<n>` in a `gh pr create` result is used. `--push` sends the results to VictoriaMetrics and VictoriaLogs and adds `pushed: {metrics, logs}` to the report. Push is a no-op when `FACTORY_TELEMETRY=0` and never changes the exit code. The exit code is 0 with a report, also when rules fail, and 2 on a usage, read or parse error.

The report is `{transcript, factory_id, run, session_id, ended_at, pr, summary:{pass,fail,"n/a"}, results:[{id, name, result, source, reason}], pushed?}`. `source` is `skills/lead-mode/SKILL.md:<line>`, resolved at load time from a quote in the rule table, so it follows the file when it is edited. A test fails when a quote stops matching.

### Rules

The grader reads the active path of the transcript (the parent chain from the last entry, so an abandoned branch does not count). A `/skill:<name>` expansion or a read of `skills/<name>/SKILL.md` counts as loading a skill. Reading it with `cat`, `head`, `sed -n`, `bat` or `less` counts too. Paths are normalized first, so `skills/lead-mode/../how/SKILL.md` loads `how`. The system prompt's `<available_skills>` list does not.

| Id | Name | Pass when | n/a when | Source |
|---|---|---|---|---|
| R1 | `lead-first` | lead-mode is loaded before the first mutating step | nothing mutated | 12 |
| R2 | `playbook-copied` | every numbered step of the matched playbook is in the checklist | no playbook was read | 106 |
| R3 | `how-architect` | `how` is loaded before shipping, and `architect` too when the change crosses a function boundary | the lead committed and edited nothing, the change is below the nontrivial threshold, or the size is unknown | 19 |
| R4 | `deslop-before-commit` | `deslop` is loaded before the first commit | the lead made no commit | 23 |
| R5 | `unslop-on-prose` | `unslop` is loaded before `gh pr create` | no PR was opened | 22 |
| R6 | `loop-on-ci` | `gh pr checks` (or a `ci-watcher` subagent) runs after the PR is opened and after the last push | no PR was opened | 25 |
| R7 | `subagent-roles` | every subagent call names an agent from `agents/*.md`, and at least one ran | no commit, file edit or PR | 81 |
| R8 | `principles-cited` | the PR body names at least one principle and ties each to a decision | the PR body could not be had | 12 |

The line numbers are a snapshot. The report is the source of truth.

### Mechanical definitions

These are heuristics. They are cheap, deterministic and explainable, and they will miss and over-match at the edges.

- **Mutating step.** A `write` or `edit`, a commit, a push, a PR create, or a bash segment such as `rm`, `mv`, `git add`, `git worktree`, `pnpm install` or a redirect to a file. `swarm_claim` and `swarm_release` are not mutations. A failed call still counts. Only a skill or playbook read has to succeed to count as a load.
- **Bash segments.** Heredoc bodies are dropped and quoted text is blanked before the command is split on `&&`, `||`, `;`, `|` and newlines. `git commit -m "then gh pr create"` is one commit. `2>&1`, `&>` and redirects to `/dev/null` are not mutations.
- **Nontrivial.** 20 or more changed lines, or 2 or more files. When the PR is known, files are its `changedFiles` and lines are its `additions + deletions` from GitHub. That is the shipped diff, tests included. Otherwise files are the larger of the biggest `N files changed` in any commit output and the distinct paths the lead wrote or edited, and lines are the larger of the summed commit insertions and deletions and the lines the lead wrote or edited. `git diff --stat` and `--shortstat` outputs in the transcript are not used. They are partial views. In the run that opened #39, factory-c printed `git diff --shortstat origin/main -- . ':!*.test.*'` as 6 files and 169 lines, while the PR was 7 files and 268 lines. A commit with no stat line and no PR is size unknown and grades n/a.
- **Crosses a function boundary.** 50 or more changed lines, or 2 or more files. It needs `architect` loaded, or `architect skipped: <reason>` in the lead's text.
- **R2 matching.** The graded playbook is the first one read that is not `opening-a-pr.md`. Its steps come from the text the agent saw. For each step the anchors are the code and bold spans in the first sentence, minus spans in parentheses. A checklist item covers the step when it contains every anchor and at least half of the first sentence's words (4 or more characters, cut to 5 as a crude stem). An item numbered like the step with `skip: <reason>`, `skipped: <reason>` or `n/a: <reason>` also covers it. Checklist items are numbered or `[ ]` lines in the lead's text after the playbook read, with their indented lines, plus the arguments of any todo tool.
- **R8 tie.** A block (one line plus its indented continuation, such as one list item) cites a principle when it contains the principle's name or slug, with or without `principle-`. New stems are the block's stems that are not in the principle's own line in `SKILL.md` and not in any principle's name or slug. The principle is tied when a block that cites it has 6 or more new stems, or 2 or more and a concrete token (a code span, a path, a file extension or a digit). Every cited principle must be tied. This is a lexical heuristic. It catches citations that restate the principle or only list names. Generic filler of six or more new words still passes.
- **PR body.** `gh pr view <n> --json body,additions,deletions,changedFiles` with a 10 second timeout. When that fails, the inline `--body` of the `gh pr create` command.

### Schema

Metric, one series per rule, valued 1 and stamped with the transcript's end time, so a re-run overwrites the same sample.

```
factory_lead_conformance{factory_id="f1",result="pass",rule="lead-first",run="20261207T000000Z-1"} 1 <ms>
```

Log event, one record per rule, sent to the same `/insert/jsonline` endpoint as the lifecycle events.

```
{"_time":"<end of transcript>","_msg":"R2 playbook-copied fail: feature.md step 2 (architect) not in the checklist","event":"lead_conformance","factory_id":"f1","agent_id":"f1-lead-4242","run":"20261207T000000Z-1","session_id":"<id>","rule":"playbook-copied","rule_id":"R2","result":"fail","reason":"...","pr":42}
```

`factory_id` and `run` come from the transcript's session name (`<factory-id>/<run>`). `run` is a label, so each run adds one series per rule and result. Drop it from dashboards that do not need it.

### Queries

The grader pushes the metric once per run, stamped with the transcript's end time. An instant query looks back only 5 minutes, so a bare selector returns nothing a few minutes after the run. Every query below wraps the selector in `last_over_time(...[<range>])`.

One run's results (MetricsQL), selected here by `factory_id`. `{run="<run>"}` works too.
```
last_over_time(factory_lead_conformance{factory_id="factory-c"}[1d])
```

Conformance rate per rule. The `or ... * 0` term keeps a rule with no passes at 0 instead of dropping it.
```
(sum by (rule) (last_over_time(factory_lead_conformance{result="pass"}[7d])) or sum by (rule) (last_over_time(factory_lead_conformance{result="fail"}[7d])) * 0) / sum by (rule) (last_over_time(factory_lead_conformance{result=~"pass|fail"}[7d]))
```

Per factory:
```
(sum by (factory_id, rule) (last_over_time(factory_lead_conformance{result="pass"}[7d])) or sum by (factory_id, rule) (last_over_time(factory_lead_conformance{result="fail"}[7d])) * 0) / sum by (factory_id, rule) (last_over_time(factory_lead_conformance{result=~"pass|fail"}[7d]))
```

Results per rule (LogsQL):
```
_time:7d event:lead_conformance | stats by (rule, result) count()
```

Failures with reasons:
```
_time:7d event:lead_conformance result:fail | sort by (_time desc) | limit 50 | fields _time, factory_id, run, rule, reason, pr
```
