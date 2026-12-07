# swarm-fence

Stops a factory from working on an issue whose lease it lost (a "zombie peer" in [docs/swarm.md](../../docs/swarm.md)). Typical cause: the process was suspended or partitioned past the lease TTL, another factory took the issue over, and the process came back.

- **Listens** on `pi.events` for swarm-claim's `swarm:lease-acquired`, `-renewed`, `-released` and `-lost`.
- **On lost:** runs `hc ls --label issue=<n> --label factory_id=$FACTORY_ID` and `hc kill`s each terminal it lists, then logs one JSON line to stderr: `{"_msg":"swarm.lease.lost", factory_id, agent_id, issue, lease_sha, epoch, killed}`.
- **`tool_call`:** after a loss, blocks `write`, `edit`, `bash` and `subagent` calls whose input names the issue (`issue-<n>` or `#<n>`). While the factory holds no live lease it blocks all of them, since any mutating work then belongs to the lost issue. Re-claiming the issue lifts the fence.

`hc` is `$FACTORY_HC`, else `scripts/hc` (the pinned build on the `factory` session). Without `hc` the loss is still logged and fenced. Duplicate PRs that slip through are closed by `swarm-handoff`.

Test: `pnpm test`. Live check: `scripts/swarm-fence-smoke.sh`.
