# telemetry-logs

Streams pi lifecycle events (session, run, turn, LLM response, tool execution, provider status, compaction) as JSON lines to VictoriaLogs, including facts other extensions publish on `pi.events` channel `factory:telemetry`.

Each record has a `level` (`info`, `warn`, `error`) and a `_msg` that starts with an owner tag (`factory-a#17 │ ...`); the `issue` field and the tag come from the leases telemetry-swarm reports.

Batched (1s or 100 records), bounded queue (10k, overflow counted), fire-and-forget, never throws into pi. No prompts, arguments or outputs unless `FACTORY_TELEMETRY_CONTENT=1`.

Env: `FACTORY_VLOGS_URL` (default `http://127.0.0.1:9428`), `FACTORY_TELEMETRY=0` disables. Schema and queries: [docs/telemetry.md](../../docs/telemetry.md).
