/**
 * swarm-claim: claim and hold a lease on one work item (a `factory:ready` issue) for this factory.
 * Leases are git refs on the checkout's `origin` (see lease.ts, docs/swarm.md). Held leases are
 * renewed every TTL/3 while the session lives and released when pi quits.
 * Identity: FACTORY_ID (lease owner). Queue filter: FACTORY_KIND adds label `factory:kind=<kind>`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getProcessIdentity, isFactoryLead } from "../../lib/identity.ts";
import { Claimer, type ReadyIssue } from "./claimer.ts";
import { type Lease, LeaseStore } from "./lease.ts";

export const READY = "factory:ready";
export const CLAIMED = "factory:claimed";

/** Private bare repo per factory and remote, so lease bookkeeping never touches the working checkout. */
export function leaseStore(cwd: string, factoryId: string, env = process.env): LeaseStore {
  const remote = execFileSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const home = env.FACTORY_HOME || join(homedir(), ".local", "state", "factory");
  const dir = join(home, "swarm", factoryId, `${remote.replace(/\.git$/, "").replace(/[^A-Za-z0-9._-]+/g, "_")}.git`);
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init", "--quiet", "--bare");
  git("config", "remote.origin.url", remote);
  // Drop the helper earlier versions stored here; credentials now come from the launcher's env. Exits 5 if none.
  try { git("config", "--unset-all", "credential.helper"); } catch {}
  return new LeaseStore({ cwd: dir });
}

export default function (pi: ExtensionAPI) {
  // identity.ts falls back to the id `adhoc`, which every un-configured run shares (and they would
  // then adopt each other's leases), so the swarm only runs with an explicit FACTORY_ID.
  const id = getProcessIdentity();
  const owner = process.env.FACTORY_ID?.trim() ? id.factory_id : undefined;
  // Subagents inherit FACTORY_ID; only the factory's lead process may adopt, renew or release its leases (#27).
  if (owner && !isFactoryLead(owner)) return;
  let claimer: Claimer | undefined;
  let timer: NodeJS.Timeout | undefined;

  const gh = async (cwd: string, args: string[]) => {
    const r = await pi.exec("gh", args, { cwd, timeout: 30_000 });
    if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.stderr.trim()}`);
    return r.stdout;
  };
  const mirror = (cwd: string) => (name: string, l: Lease) => {
    const n = l.key.slice("issue-".length);
    const ops: string[][] = name === "acquired"
      ? [["issue", "edit", n, "--add-label", CLAIMED],
         ["issue", "comment", n, "--body", `claimed by \`${owner}\` (lease \`${l.sha}\`, epoch ${l.epoch})`]]
      : name === "released" ? [["issue", "edit", n, "--remove-label", CLAIMED]] : [];
    // Advisory only: the lease ref is the truth, so a failed label or comment never fails the claim.
    for (const op of ops) gh(cwd, op).catch(() => {});
    pi.events.emit(`swarm:lease-${name}`, { factory_id: owner, agent_id: id.agent_id, issue: Number(n), lease_sha: l.sha, epoch: l.epoch });
  };
  const listReady = (cwd: string) => async (): Promise<ReadyIssue[]> => {
    const kind = process.env.FACTORY_KIND ? ["--label", `factory:kind=${process.env.FACTORY_KIND}`] : [];
    const out = await gh(cwd, ["issue", "list", "--state", "open", "--label", READY, ...kind, "--json", "number,createdAt", "--limit", "200"]);
    return JSON.parse(out) as ReadyIssue[];
  };
  const need = () => {
    if (!owner) throw new Error("swarm-claim needs FACTORY_ID in the environment");
    if (!claimer) throw new Error("swarm-claim: no session started");
    return claimer;
  };
  const describe = (l: Lease) => `${l.key} held by ${l.owner} until ${l.expiresAt} (epoch ${l.epoch}, lease ${l.sha})`;
  const claim = async (issue?: number) => {
    const c = need();
    const before = new Set(c.held.keys());
    const l = await c.claim(issue);
    if (!l) return issue ? `issue-${issue} is held by another factory` : "no ready issue without a live lease";
    return before.has(Number(l.key.slice("issue-".length))) ? `already holding ${describe(l)}` : describe(l);
  };

  pi.on("session_start", async (_e, ctx) => {
    if (!owner) return;
    const store = leaseStore(ctx.cwd, owner);
    claimer = new Claimer({ store, owner, listReady: listReady(ctx.cwd), onEvent: mirror(ctx.cwd) });
    const c = claimer;
    timer = setInterval(() => void c.renewAll(), store.ttlMs / 3).unref();
    void c.adopt().catch(() => {}); // re-adopt leases kept across reload/new/resume
  });

  pi.on("session_shutdown", async (e) => {
    clearInterval(timer);
    // Leases survive reload/new/resume (the next session re-adopts them); quitting gives them back.
    if (e.reason === "quit") await claimer?.releaseAll();
    claimer = undefined;
  });

  pi.registerTool({
    name: "swarm_claim",
    label: "Swarm claim",
    description: `Claim the oldest open issue labeled ${READY} that no factory holds (or a given issue number). ` +
      "The lease is renewed automatically while this session lives.",
    promptSnippet: "Claim the next ready issue (or a given one) so no other factory works on it",
    parameters: Type.Object({ issue: Type.Optional(Type.Integer({ minimum: 1 })) }),
    async execute(_id, p) {
      const text = await claim(p.issue);
      return { content: [{ type: "text", text }], details: { held: [...need().held.values()] } };
    },
  });

  pi.registerTool({
    name: "swarm_release",
    label: "Swarm release",
    description: "Give back the lease on an issue this factory holds, returning it to the queue.",
    parameters: Type.Object({ issue: Type.Integer({ minimum: 1 }) }),
    async execute(_id, p) {
      const ok = await need().release(p.issue);
      return { content: [{ type: "text", text: ok ? `released issue-${p.issue}` : `issue-${p.issue} was not held` }], details: { ok } };
    },
  });

  pi.registerCommand("swarm-claim", {
    description: "Claim the next ready issue, or `/swarm-claim <n>`",
    handler: async (args, ctx) => {
      const n = args.trim() ? Number(args.trim()) : undefined;
      try {
        ctx.ui.notify(`swarm-claim: ${await claim(n)}`, "info");
      } catch (err) {
        ctx.ui.notify(`swarm-claim: ${(err as Error).message}`, "error");
      }
    },
  });
}
