# swarm-presence

Announces this factory to the swarm and lists the factories that are alive. Design: [docs/swarm.md](../../docs/swarm.md).

- **Command `/swarm-peers`**: lists every peer whose record has not expired, marking this factory with `*`.
- **Hooks:** `session_start` publishes the record and refreshes it every TTL/3 (TTL 10 min). `session_shutdown` deletes it.

The record is the git ref `refs/heads/swarm/peer/<FACTORY_ID>` on the checkout's `origin`, an empty-tree commit whose message body is `{factory_id, kind, host, hc_machine, capacity, pi_version, expiresAt}`. Each ref has one writer, so a heartbeat is a plain force push (`presence.ts`). A peer killed without shutdown drops out of the list once `now > expiresAt + 30 s`. Pushes go through the private bare repo that `swarm-claim` sets up, with the same credentials.

Only the factory's lead announces. That is the first pi process in a process tree to ask for this `FACTORY_ID` (`isFactoryLead` in `lib/identity.ts`). It marks itself in `FACTORY_LEAD=<id>@<pid>`, the same mark `swarm-claim` reads, so subagents that inherit the environment neither overwrite the record nor delete it when they exit.

| Env | Meaning |
|---|---|
| `FACTORY_ID` | This factory. Required; without it nothing is announced and `/swarm-peers` refuses. |
| `FACTORY_KIND` | `kind` in the record (default `default`). |
| `FACTORY_CAPACITY` | `capacity` in the record, a positive integer (default 1). |
| `FACTORY_HC_MACHINE` | `hc_machine` in the record, the name other cores use for this host (default null). |
