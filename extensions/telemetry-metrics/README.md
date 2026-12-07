# telemetry-metrics

Pushes harness performance metrics (turns, tool calls and latency, tokens, cost, runs, errors, heartbeat) to VictoriaMetrics as Prometheus text, including counters carried by facts other extensions publish on `pi.events` channel `factory:telemetry`.

`factory_agent_info` also carries `run` and `issue` (the leases held, from telemetry-swarm); counters do not.

Pushes every 10s (`FACTORY_METRICS_INTERVAL_MS`), after each settled run, and on shutdown. Never throws into pi; failed pushes are counted.

Env: `FACTORY_VM_URL` (default `http://127.0.0.1:8428`), `FACTORY_TELEMETRY=0` disables. Schema and queries: [docs/telemetry.md](../../docs/telemetry.md).
