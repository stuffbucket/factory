# Swarm: many factories, one backlog

A **swarm** is N factories of the same kind (same repo, same skills, distinct `FACTORY_ID`) working one backlog without stepping on each other. This page is the minimum design and its build order. Everything is pi extensions plus one skill, with no pi or herdr-core changes.

## Decision: GitHub is the coordination substrate

Factories already share the repo and its credentials. Humans already watch it. It already has one atomic primitive: **a ref update with an expected old value** (`git push --force-with-lease=<ref>:<sha>`). receive-pack checks the old value under the ref lock, so that push is a compare-and-swap. Issues are the queue, a lease branch is the lock, and a PR is the handoff.
- *herdr-native, rejected:* `hc` is hub-and-spoke. One local core dials others over SSH (`hc machine add`) and addresses terminals as `<machine>/<terminal>`. It has no shared store, no consensus, and no shared view between two hubs. Labels belong to a single core.
- *Tiny broker, rejected:* it adds a service to run, a single point of failure, and state humans can't see.

## The model

| Concern | Mechanism |
|---|---|
| Queue | Open issues labeled `factory:ready`, oldest first. A label filter (`factory:kind=<kind>`) keeps different kinds of factory apart. |
| Claim | Lease ref `refs/heads/swarm/lease/issue-<n>` → an empty-tree commit whose message is `{key, owner, acquiredAt, expiresAt, epoch}`. Create with expected value "absent", so only one creator wins. |
| Hold | Renew every TTL/3 (TTL 10 min, grace 30 s for clock skew). Each renewal is a new commit whose parent is the old one, pushed as a CAS on the old sha. |
| Human mirror | The winner then adds label `factory:claimed` and comments "claimed by `<FACTORY_ID>`". These are advisory only. The ref is the truth. |
| Handoff | The work branch `factory/<FACTORY_ID>/issue-<n>` becomes a PR containing `Closes #n` and evidence. Before `gh pr create` the factory renews the lease. The lease sha is the fencing token and goes in the PR body. After the PR opens: label `factory:in-review`, delete the lease (CAS on the sha). |
| Announce / discover | Presence ref `refs/heads/swarm/peer/<FACTORY_ID>` holds `{factory_id, kind, host, hc_machine, capacity, pi_version, expiresAt}`. It has one writer, so a plain force push on each heartbeat is enough. Peers are found with `git ls-remote origin 'refs/heads/swarm/peer/*'`. |
| Dead peer | Its leases stop being renewed. Once `now > expiresAt + grace`, any peer may take over with a CAS on the expired sha (epoch+1). The new owner starts a fresh work branch and never resumes the dead peer's branch. |
| Zombie peer | A peer that comes back gets `LeaseLostError` on its next renew. It must stop at once: block mutating tools and `hc kill` its labeled terminals. If it still opens a PR, the handoff check finds a newer lease sha and closes that PR. |

Within one factory, herdr-core does the work. The lead runs workers with `hc run --bg --label factory_id=<id> --label issue=<n> …`, then waits and kills them by label. Remote capacity is just `hc run --on <machine>`. The swarm layer never talks to another factory's `hc`.

## Failure modes → detection

The swarm extensions log to VictoriaLogs with `factory_id, agent_id, parent_agent_id, session_id`, plus `issue` and `lease_sha`. Gauges go to VictoriaMetrics.

| Failure | Signal | Query / alert |
|---|---|---|
| Peer died | `factory_swarm_heartbeat_ts{factory_id}` stops | `time() - max by (factory_id)(factory_swarm_heartbeat_ts) > 630` |
| Takeover happened | log `swarm.lease.takeover` (prev_owner, epoch) | `_msg:swarm.lease.takeover \| stats by (issue) count()` |
| Lease thrash (task keeps killing its holder) | ≥3 takeovers per issue per hour | the same query with `> 2` → add label `factory:stuck`, which leaves the queue for a human |
| Zombie kept working | `swarm.lease.lost` followed by `tool_execution_start` from the same factory_id and issue | LogsQL join on factory_id+issue, time after the lost event |
| Double claim (the invariant) | two open PRs say `Closes #n`, or two `swarm.lease.acquired` for one (issue, epoch) | `_msg:swarm.lease.acquired \| stats by (issue, epoch) count_uniq(factory_id) owners \| filter owners:>1`. Must always be empty. |
| Orphan lease | lease ref on a closed issue | gauge `factory_swarm_orphan_leases > 0` for 15 min |
| Starvation | `factory_swarm_ready_issues > 0` while `sum(factory_swarm_active_leases) < sum(factory_swarm_capacity)` for 10 min | alert |
| GitHub errors / rate limit | `swarm.git.error` (op, stderr class) | `rate > 0.1/s` → back off and alert |
| Clock skew | `skew_s` = observer now − lease `acquiredAt` at first sight, negative means skew | alert if `< -grace` |

## Extensions (one job each) and skill

| Extension | Job | Hooks | Registers |
|---|---|---|---|
| `swarm-claim` | Hold leases on work items (`lease.ts`). | `session_start` re-adopts own leases. Timer renews them. `session_shutdown` releases leases whose work is not in a PR. | tools `swarm_claim` (next ready issue, or a given one) and `swarm_release`. Emits `swarm:lease-lost` on `pi.events`. |
| `swarm-fence` | Stop work whose lease was lost. | `pi.events` `swarm:lease-*`. `tool_call` blocks write/edit/bash/subagent calls that name that issue, or all of them while no lease is held. | Nothing. Runs `hc kill` by label `issue=<n>,factory_id=<id>` and logs `swarm.lease.lost`. |
| `swarm-handoff` | Turn a held lease into a PR record. | none | tool `swarm_handoff(issue, pr_url)`: renews the lease (fence), checks for a duplicate PR, labels `factory:in-review`, releases the lease. |
| `swarm-presence` | Announce this factory and list peers. | `session_start` starts the heartbeat. `session_shutdown` deletes the presence ref. | command `/swarm-peers` |
| `swarm-sweeper` | Delete leases whose issue has been closed or merged for longer than one lease TTL. | Timer, staggered by a hash of FACTORY_ID. | Nothing. Deletes use CAS, so peers running it together is harmless. |
| `swarm-metrics` | Export swarm gauges and events. | `pi.events` `swarm:*` | Nothing. Goes through the factory telemetry pipeline. |

**Skill `swarm-worker`** is the noodle loop with a shared queue in place of `.noodle/orders.json`: claim → brief a worker in an `hc` terminal (its own worktree) → wait → collect evidence → open PR → `swarm_handoff` → repeat until no work is left or capacity is full. Noodle runs one scheduler per project, so the swarm runs many such loops and arbitrates through leases instead of a central scheduler.

## Build order (each a PR of 300 lines or fewer)

1. **Lease library** `extensions/swarm-claim/lease.ts` + tests against a bare repo. *Evidence:* 6 concurrent claimants → exactly 1 winner; expired lease is taken over at epoch 2; the old holder's renew throws `LeaseLostError`; a release with a stale sha is refused. **(This PR.)**
2. **`swarm-claim` extension** (index.ts, tools, renew timer, `gh issue list` picker). *Evidence:* live GitHub CAS smoke (4 racers, 1 winner, ref deleted after). Then two `pi --mode rpc` factories on one machine (`FACTORY_ID=a`, `b`) against a scratch repo split 4 `factory:ready` issues: `ls-remote` + logs show every issue claimed by exactly one factory per epoch, zero double claims, both factories busy.
3. **`swarm-fence`.** *Evidence:* SIGSTOP factory a past TTL, b takes over, SIGCONT a. a logs `swarm.lease.lost`, its `hc ls --label factory_id=a` is empty, and no PR comes from a.
4. **`swarm-handoff`.** *Evidence:* issue → PR with `Closes #n` and lease sha, label `factory:in-review`, lease ref gone. Forcing a stale handoff closes the duplicate PR.
5. **`swarm-presence` + `/swarm-peers`.** *Evidence:* both factories list each other. After one is killed, it drops out after TTL+grace.
6. **`swarm-sweeper`.** *Evidence:* a lease on a closed issue is deleted within one sweep, and two sweepers running together leave no error.
7. **`swarm-metrics` + alert rules in `ops/`.** *Evidence:* VictoriaMetrics/Logs query output for heartbeat, a forced takeover, and an empty double-claim query.
8. **`swarm-worker` skill + cross-machine run.** *Evidence:* factory b on a second machine (`hc machine add`, `hc run --on box pi …`) and two factories split 6 issues into 6 PRs, with zero double claims.

## herdr-core compatibility constraints

- Use only the public `hc` CLI and its OpenRPC schema (`schema/hc.openrpc.json`): `run --label`, `ls --label`, `events --label`, `wait`, `send`, `kill`, `machine`. Add no new message types, no hidden environment contract, and no patches.
- Swarm state never lives in `hc`. Labels (`factory_id`, `issue`, `agent_id`) only mirror it, for lookup and cleanup, and each core is authoritative only for its own terminals.
- Address terminals only through addresses that `hc` returns (`box/t3`). Never construct them. A factory never sends to another factory's terminals, because cross-factory traffic goes through GitHub.
- Respect `hc` lifecycle semantics: children end with their parent unless `--outlive-parent`, and kept terminals never rerun a task. The swarm therefore treats an `hc` restart as "worker may be gone" and relies on lease expiry, never on `hc` recovery.
- Tolerate `hc` absence. Claim, renew and handoff work without it; only worker spawning and fencing require it.

## Constraints on the repo

Lease and peer branches live under `swarm/` and must stay outside branch protection and rulesets. CI runs only on `pull_request` and pushes to `main`, so these refs trigger nothing.
