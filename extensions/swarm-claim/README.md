# swarm-claim

Claims and holds a lease on one work item (an open issue labeled `factory:ready`) so that no other factory in the swarm works on it. Design: [docs/swarm.md](../../docs/swarm.md).

- **Tool `swarm_claim`** `{ issue? }`: claims the oldest ready issue without a live lease, or the given issue. With none free, it returns an issue this factory already holds ("already holding ...").
- **Tool `swarm_release`** `{ issue }`: gives a held lease back.
- **Command `/swarm-claim [n]`**: the same claim, for a human.
- **Hooks:** `session_start` re-adopts this factory's leases and starts renewing every TTL/3 (TTL 10 min). `session_shutdown` stops renewing and, on quit, releases every held lease.
- **Events** on `pi.events`: `swarm:lease-acquired`, `swarm:lease-renewed`, `swarm:lease-released`, `swarm:lease-lost` with `{ factory_id, agent_id, issue, lease_sha, epoch }`. `adopt` on session_start reports each re-adopted lease as `renewed`. It skips this factory's expired leases; `swarm_claim` acquires those fresh (epoch + 1, `acquired`).

The lease is the git ref `refs/heads/swarm/lease/issue-<n>` on the checkout's `origin`, written only with compare-and-swap pushes (`lease.ts`). `scripts/swarm-race.mjs` checks that a live remote applies them atomically. The label `factory:claimed` and a "claimed by" comment are advisory mirrors for humans.

| Env | Meaning |
|---|---|
| `FACTORY_ID` | Lease owner. Required; without it the tools refuse. |
| `FACTORY_LEAD` | Set by the lead to `<FACTORY_ID>@<pid>`. A process that inherits it with another pid (a subagent) leaves leases alone and registers no tools. |
| `FACTORY_AGENT_ID` | Recorded in events (via `lib/identity.ts`). |
| `FACTORY_KIND` | Also require label `factory:kind=<kind>`. |
| `GH_TOKEN` | Used by `gh`. `bin/factory` routes git pushes through `gh auth git-credential` when it is set (see the top-level README). |
| `FACTORY_HOME` | Lease bookkeeping lives in `$FACTORY_HOME/swarm/<FACTORY_ID>/` (default `~/.local/state/factory`). |
