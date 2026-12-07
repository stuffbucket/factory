Closes #18

## Summary

Adds `swarm-sweeper`, build-order step 6 in docs/swarm.md. Leases whose issue was closed or merged used to stay on the remote with nothing to clean them up. Every 5 minutes (first run offset by a hash of `FACTORY_ID`), each factory's lead process now deletes issue leases whose issue closed more than one lease TTL + grace ago. Each delete is a CAS on the sha it listed. If two sweepers race, or someone re-claims the issue, the loser gets `false` and no error.

## Evidence

Unit tests run against a bare repo with a fake clock (`node --test extensions/swarm-sweeper/sweeper.test.ts`):

```
✔ a lease on an issue closed longer than TTL + grace ago is deleted (204.210042ms)
✔ open issues and recently closed issues keep their leases (389.8375ms)
✔ two sweepers over the same stale leases: no error, each lease deleted once (473.898917ms)
✔ an error on one lease does not stop the others (264.255417ms)
✔ a lease re-acquired after heads() is not deleted (435.461709ms)
✔ staggerMs is deterministic and below the period (0.430916ms)
ℹ pass 6
ℹ fail 0
```

`pnpm check` (typecheck + tarball policy + all tests), run after each commit:

```
ℹ tests 278
ℹ pass 278
ℹ fail 0
```

Live check against GitHub (`node scripts/swarm-sweeper-smoke.mjs`). It puts a lease on #13, which has been closed for hours, and runs two sweepers at once with real `gh issue view`. The remote defaults to the checkout's `origin`. Run on the final commit (it passed the same way on three earlier runs):

```
before: 8bacc0e9aa20e54cadf84fcf688700e1b58fffae	refs/heads/swarm/lease/issue-13
sweeper a: deleted nothing
sweeper b: deleted issue-13
after: none
issue-18 (open): before=present after=present
PASS: issue-13 deleted exactly once, no errors, live lease untouched
```

To confirm that both sweepers actually raced the delete, I ran the same script with `LeaseStore.release` wrapped to log each call:

```
release issue-13 by b -> true
release issue-13 by a -> false
sweeper a: deleted nothing
sweeper b: deleted issue-13
PASS: issue-13 deleted exactly once, no errors, live lease untouched
```

## Risk

low. No rule fires. The change adds an extension, a script, and docs, plus a small widening of `LeaseStore.release`'s parameter type. It adds no dependencies, no listeners, and no credential handling. Size is 170 non-test lines.

## Principles

- **Separate Before Serializing Shared State.** A live holder renews the same ref the sweeper deletes. Under the docs' literal rule ("closed or merged"), a sweeper on another factory would delete a lease the moment auto-merge closed the issue. The holder's next renew would then throw `LeaseLostError`, and swarm-fence would block its own worktree cleanup. Instead the sweeper waits one TTL after close, so the two actors never write the same ref at the same time. docs/swarm.md is updated to match.
- **Make Operations Idempotent.** Every delete is a CAS on the listed sha, and a sweep that runs twice changes nothing more. An error on one lease skips only that lease, and the next tick retries it.
- **Laziness Protocol.** The sweeper uses `ls-remote` key+sha (`LeaseStore.heads()`) and skips reading lease bodies. `release()` takes `{key, sha}`, so the CAS logic is reused instead of copied. `list()` now builds on `heads()`.
- **Boundary Discipline.** `sweep()` is pure logic over an injected `closedAt`. `gh` is called only in `ghClosedAt` at the edge, and `index.ts` just runs the timer.
- **Prove It Works.** The live smoke runs against the real GitHub remote and the real `gh`. The instrumented run proves the second sweeper attempted the delete and lost the CAS cleanly. It did not simply list the ref after it was already gone.

## Deferred

- Gauges `factory_swarm_orphan_leases` and a `swarm:lease-swept` event go to `swarm-metrics` (step 7). For now each delete logs one `swarm.lease.swept` JSON line on stderr.
- Each lease costs one `gh issue view` per sweep. That is fine while there are about as many leases as factories. Batch it through GraphQL if lease counts grow.

