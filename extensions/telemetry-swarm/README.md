# telemetry-swarm

Reports this factory's swarm leases to telemetry. It listens to swarm-claim's `swarm:lease-*` events on `pi.events`; telemetry-logs and telemetry-metrics ship what it publishes.

- **Facts** on `factory:telemetry`: `lease_acquired`, `lease_released` and `lease_lost` (`lease_issue`, `epoch`, `lease_sha`; `lost` is level `error`), each counted in `factory_lease_events_total{kind}`. A renewal is routine and has no fact.
- **Context** on `factory:telemetry-context`: the full set of issues this agent holds, `{ issues: [17, 23] }`, published whenever it changes. The sinks stamp it as `issue` on what the agent does while it holds them. Facts that announce a claim follow the new set; facts that announce a release or loss precede it, so each record carries the issue it is about.
- swarm-claim reports a re-adopted lease (after /reload, /new, /resume or a restart) as `renewed`, which restores the set immediately.

Env: `FACTORY_TELEMETRY=0` disables. Schema and queries: [docs/telemetry.md](../../docs/telemetry.md).
