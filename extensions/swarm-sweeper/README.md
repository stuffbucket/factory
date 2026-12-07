# swarm-sweeper

Deletes lease refs whose issue is closed or merged, so they do not sit orphaned forever. Design: [docs/swarm.md](../../docs/swarm.md).

- **Hooks:** `session_start` starts the sweep timer. `session_shutdown` clears it. Registers nothing.
- **Sweep:** every 5 minutes, for each `refs/heads/swarm/lease/issue-<n>` on the checkout's `origin`, `gh issue view <n>` says whether the issue is closed. If it has been closed for longer than one lease TTL plus grace (10 min + 30 s), the lease is deleted. Each deletion logs a `swarm.lease.swept` JSON line on stderr.

A live holder renews its lease and releases it itself after the PR merges. Deleting under it would make its renew throw `LeaseLostError`, and `swarm-fence` would block its cleanup. One TTL after the close, any lease still there is orphaned.

Deletes are compare-and-swap on the sha the sweeper listed, so two sweepers racing on one lease are harmless: one deletes it, the other sees it gone and moves on. The same holds if the lease was re-claimed in between. An error on one lease (`gh` or `git`) skips that lease until the next sweep.

The first sweep runs after an offset derived from a hash of `FACTORY_ID`, so peers do not all sweep at the same instant. Sweeps never overlap. Only the factory's lead process sweeps; subagents that inherit the environment do nothing.

| Env | Meaning |
|---|---|
| `FACTORY_ID` | This factory. Required; without it nothing runs. |

Test: `pnpm test`. Live check: `node scripts/swarm-sweeper-smoke.mjs`.
