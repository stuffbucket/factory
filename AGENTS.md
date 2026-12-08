# Working in factory

## Hard rules

1. **No pi source changes.** pi comes from the npm registry, pinned, installed with pnpm. Customize only with extensions, skills, prompts, agents, settings. If something seems impossible without patching pi, stop and write it up in `docs/pi-gaps.md`.
2. **One job per extension.** An extension directory registers handlers for one purpose. If its README needs "and", split it.
3. **Vendor without editing.** `vendor/<name>/` is an unmodified copy plus `UPSTREAM.md` (repo, commit, license). Changes go in overlays outside `vendor/`.
4. **No "poteto" in shipped names.** The role is called **lead** (`lead-mode`, `lead-agent`).
5. **Evidence with every change.** Each PR has an Evidence section: commands run and their real output (tests, smoke runs, screenshots, queries). Claims without output don't count.
6. **Small PRs.** One concern per PR. The risk policy in `docs/risk-policy.md` decides whether a human must review; everything else merges when CI is green.
7. **Draft until ready.** Open a needs-human PR as a draft. Run `gh pr ready` only when CI is green, it merges cleanly into main, it isn't stacked on another open PR, and nothing more will be pushed to it. If any of that stops being true, run `gh pr ready --undo` before working on it again.

## Worktrees: one per task

- Primary checkout stays on `main` and is not committed to directly.
- A lead creates `git worktree add .claude/worktrees/<task> -b <type>/<task> origin/main`, works there, pushes, opens the PR.
- Helpers (subagents) work in the directory they are given, never create worktrees or branches, and report the files they changed.
- One git writer per worktree.

## herdr-core: leave other terminals alone

The `factory` hc core also hosts terminals people open by hand, including whole Claude Code sessions. In it, and in any other hc core:

- Kill only terminals you started, by the address `hc run` gave you. Never kill by name pattern, by label you didn't set, or "everything".
- Never run `hc server stop`, `hc server restart`, or `hc update` against the `factory` or `default` session, and never delete `~/.local/state/herdr-core/<session>/`.
- Need a disposable core for a test? Use your own session (`HC_SESSION=<task>-$$`, as `scripts/check-hc-compat.sh` does) and remove only that.

## GitHub credentials: go through gh

Use `gh` instead of `git` for any operation that needs credentials.

- Clone, check out and talk to GitHub with `gh repo clone`, `gh pr checkout`, and `gh pr`, `gh issue` or `gh api` for PRs, issues, labels and refs.
- If you must use git transport (push, fetch), have gh supply the credentials for that one command: `git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push ...`. The empty helper clears the keychain and per-account helpers first.
- Pick the account with `GH_TOKEN`. gh may be logged in to more than one account. `scripts/factory-worker.sh` sets it from `FACTORY_GH_USER`, or from the checkout's default gh account. Don't hard-code a username.
- Never run `gh auth setup-git` or `gh auth switch`, and never change git config, global or repo.

## Commands

```sh
mise trust && mise install   # node + pnpm, pinned in mise.toml
pnpm install
pnpm check         # typecheck + tests
pnpm build:skills  # regenerate skills/ and generated agents/ from vendor/ + skill-overlays/
```

## Model gateway

Maximal at `http://localhost:4141` (override with `FACTORY_GATEWAY_URL`).

## Environment

mise and pnpm are the primary environment tools. mise pins node and pnpm (`mise.toml`, `mise.lock`); pnpm installs and runs everything. Don't use npm or npx in scripts, docs, or briefs.
All installs go through the package feed proxy in `.npmrc`. pip and uv use the matching proxy from the user's config. `.pnpmfile.cjs` keeps the proxy's tarball URLs out of `pnpm-lock.yaml`, and `pnpm check` fails if any get in.
