# VictoriaLogs + VictoriaMetrics (local)

Telemetry backends for the `telemetry-logs` and `telemetry-metrics` extensions. Both listen on 127.0.0.1 only, with no auth.

```sh
docker compose -f ops/victoria/docker-compose.yml up -d     # start (data persists in named volumes)
docker compose -f ops/victoria/docker-compose.yml ps        # both should be (healthy)
docker compose -f ops/victoria/docker-compose.yml down      # stop; add -v to delete data

curl -s http://127.0.0.1:9428/select/logsql/query -d 'query=_time:5m' | head      # logs
curl -s 'http://127.0.0.1:8428/api/v1/query?query=factory_up'                     # metrics
```

UIs: VictoriaLogs at http://127.0.0.1:9428/select/vmui, VictoriaMetrics at http://127.0.0.1:8428/vmui.
Instant queries in VictoriaMetrics ignore the most recent 30s (`-search.latencyOffset`), so a fresh push shows up after about half a minute.
Queries for harness performance are in [docs/telemetry.md](../../docs/telemetry.md).
