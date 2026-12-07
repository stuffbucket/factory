Closes #21

## Summary

Lease renewal now retries before it gives up the claim, so a slow remote no longer drops a lease that is still held.

## Evidence

`pnpm check`:

```
ℹ tests 281
ℹ pass 281
ℹ fail 0
```

## Principles

- **Laziness Protocol.** Kept the change minimal and avoided unnecessary abstractions.
- **Prove It Works.** Verified the change works against the real artifact before declaring done.
- **Boundary Discipline.** Validation stays at the system boundaries and internal code trusts its types.

Also applied: Fix Root Causes, Make Operations Idempotent.
