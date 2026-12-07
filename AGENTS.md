# Working in factory

## Hard rules

1. **No pi source changes.** pi comes from npm, pinned. Customize only with extensions, skills, prompts, agents, settings. If something seems impossible without patching pi, stop and write it up in `docs/pi-gaps.md`.
2. **One job per extension.** An extension directory registers handlers for one purpose. If its README needs "and", split it.
3. **Vendor without editing.** `vendor/<name>/` is an unmodified copy plus `UPSTREAM.md` (repo, commit, license). Changes go in overlays outside `vendor/`.
4. **No "poteto" in shipped names.** The role is called **lead** (`lead-mode`, `lead-agent`).
5. **Evidence with every change.** Each PR has an Evidence section: commands run and their real output (tests, smoke runs, screenshots, queries). Claims without output don't count.
6. **Small PRs.** One concern per PR. The risk policy in `docs/risk-policy.md` decides whether a human must review; everything else merges when CI is green.

## Worktrees: one per task

- Primary checkout stays on `main` and is not committed to directly.
- A lead creates `git worktree add .claude/worktrees/<task> -b <type>/<task> origin/main`, works there, pushes, opens the PR.
- Helpers (subagents) work in the directory they are given, never create worktrees or branches, and report the files they changed.
- One git writer per worktree.

## Commands

```sh
npm install
npm run check         # typecheck + tests
npm run build:skills  # regenerate skills/ and generated agents/ from vendor/ + skill-overlays/
```

## Model gateway

Maximal at `http://localhost:4141` (override with `FACTORY_GATEWAY_URL`).
