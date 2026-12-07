/**
 * swarm-fence: stop work whose lease was lost (docs/swarm.md, "Zombie peer").
 * On `swarm:lease-lost` from swarm-claim it logs `swarm.lease.lost`, kills this factory's hc
 * terminals labeled `issue=<n>,factory_id=<id>`, and from then on blocks write/edit/bash/subagent
 * calls that name the issue, or any such call while this factory holds no live lease.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface LeaseEvent { factory_id?: string; agent_id?: string; issue: number; lease_sha: string; epoch: number }

export interface SwarmFenceOptions {
  env?: NodeJS.ProcessEnv;
  /** hc executable. Default: FACTORY_HC, else the repo's scripts/hc (pinned build, factory session). */
  hc?: string;
  /** One structured log record. Default: a JSON line on stderr. */
  log?: (record: Record<string, unknown>) => void;
}

export const FENCED_TOOLS = new Set(["write", "edit", "bash", "subagent"]);

const defaultHc = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "hc");

/** True if a tool input names the issue: `issue-<n>` (worktree, branch, lease key) or `#<n>`. */
export function mentionsIssue(input: unknown, n: number): boolean {
  return new RegExp(`(?:issue-|#)${n}(?!\\d)`).test(JSON.stringify(input) ?? "");
}

export function swarmFence(pi: ExtensionAPI, opts: SwarmFenceOptions = {}): void {
  const env = opts.env ?? process.env;
  const hc = opts.hc ?? (env.FACTORY_HC || defaultHc);
  const log = opts.log ?? ((r) => void process.stderr.write(`${JSON.stringify(r)}\n`));
  const owner = env.FACTORY_ID?.trim();
  const lost = new Map<number, LeaseEvent>();
  const held = new Set<number>();

  // hc is optional (docs/swarm.md): without it there is nothing to kill, and the log says why.
  const killTerminals = async (n: number): Promise<{ killed: string[]; hc_error?: string }> => {
    if (!owner) return { killed: [], hc_error: "FACTORY_ID unset" };
    const ls = await pi.exec(hc, ["ls", "--json", "--label", `issue=${n}`, "--label", `factory_id=${owner}`], { timeout: 10_000 });
    if (ls.code !== 0) return { killed: [], hc_error: `hc ls exited ${ls.code}: ${ls.stderr.trim().slice(0, 200)}` };
    const { terminals = [] } = JSON.parse(ls.stdout) as { terminals?: { address: string }[] };
    const killed: string[] = [];
    for (const { address } of terminals) {
      const r = await pi.exec(hc, ["kill", "--json", address], { timeout: 10_000 });
      if (r.code === 0) killed.push(address);
    }
    return { killed };
  };

  // swarm-claim emits these for this factory's own leases (same process, same FACTORY_ID).
  const on = (name: string, fn: (e: LeaseEvent) => void) => pi.events.on(`swarm:lease-${name}`, (d) => fn(d as LeaseEvent));
  on("acquired", (e) => {
    held.add(e.issue);
    lost.delete(e.issue); // claimed again at a newer epoch: the work is this factory's again
  });
  on("renewed", (e) => held.add(e.issue));
  on("released", (e) => held.delete(e.issue));
  on("lost", (e) => {
    held.delete(e.issue);
    lost.set(e.issue, e);
    void killTerminals(e.issue)
      .catch((err: Error) => ({ killed: [], hc_error: err.message }))
      .then((r) => log({ _msg: "swarm.lease.lost", _time: new Date().toISOString(), ...e, ...r }));
  });

  pi.on("tool_call", (event) => {
    if (lost.size === 0 || !FENCED_TOOLS.has(event.toolName)) return;
    const hit = [...lost.keys()].find((n) => mentionsIssue(event.input, n));
    if (hit === undefined && held.size > 0) return;
    const n = hit ?? [...lost.keys()][0];
    const { lease_sha, epoch } = lost.get(n)!;
    return {
      block: true,
      reason: `swarm-fence: this factory lost the lease on issue #${n} (lease ${lease_sha}, epoch ${epoch}); ` +
        "another factory owns it now. Stop work on it: no edits, commits, pushes or PRs. Claim another issue or end.",
    };
  });
}

export default function (pi: ExtensionAPI): void {
  swarmFence(pi);
}
