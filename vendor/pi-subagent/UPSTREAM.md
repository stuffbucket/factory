# UPSTREAM

- Source: npm `@earendil-works/pi-coding-agent@1.7.0`, path `examples/extensions/subagent/`
  (repo https://github.com/earendil-works/pi, `packages/coding-agent/examples/extensions/subagent/`)
- Version: 1.7.0 (the exact pi version pinned in factory's `package.json`)
- License: MIT (per the package's `package.json`; no separate LICENSE file ships in the npm tarball)
- Modifications: none. `scripts/vendor.test.mjs` fails if this copy drifts from the installed package.

## How factory uses it

Loaded through `pi.extensions` in factory's `package.json`. Only `index.ts` is an entry point; the
sample `agents/` and `prompts/` here are kept for completeness but are not loaded.

The extension reads user-scope agents from `<agent dir>/agents` (`getAgentDir()`, which honours
`PI_CODING_AGENT_DIR`). `bin/factory` points `PI_CODING_AGENT_DIR` at
`${FACTORY_HOME:-~/.local/state/factory}/checkouts/<key>`, one dir per checkout, and symlinks its `agents` to that
checkout's `agents/`, so factory's agent definitions are the default (`agentScope: "user"`) set without editing this code.

Subagents run as child `pi` processes (`process.argv[1]`) that inherit the environment, so they see
the same agent dir and settings, including factory's package and the `maximal` provider.

To update: bump pi in `package.json`, `npm install`, then
`rm -rf vendor/pi-subagent/{index.ts,agents.ts,README.md,agents,prompts} && cp -R node_modules/@earendil-works/pi-coding-agent/examples/extensions/subagent/* vendor/pi-subagent/`.
