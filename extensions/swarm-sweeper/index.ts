/**
 * swarm-sweeper: delete lease refs whose issue is closed or merged (see sweeper.ts, docs/swarm.md).
 * Sweeps every 5 minutes, the first one offset by a hash of FACTORY_ID. Deletes are compare-and-swap,
 * so peers sweeping together are harmless.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isFactoryLead } from "../../lib/identity.ts";
import { leaseStore } from "../swarm-claim/index.ts";
import { ghClosedAt, staggerMs, sweep } from "./sweeper.ts";

export const SWEEP_MS = 5 * 60_000;

export default function (pi: ExtensionAPI) {
  const owner = process.env.FACTORY_ID?.trim();
  if (!owner || !isFactoryLead(owner)) return;
  let first: NodeJS.Timeout | undefined;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();

  pi.on("session_start", async (_e, ctx) => {
    clearTimeout(first);
    clearInterval(timer);
    const store = leaseStore(ctx.cwd, owner);
    const closedAt = ghClosedAt(ctx.cwd);
    const tick = () => {
      running = running.then(async () => {
        for (const l of await sweep({ store, closedAt })) {
          const rec = { _msg: "swarm.lease.swept", _time: new Date().toISOString(), factory_id: owner, issue: Number(l.key.slice("issue-".length)), lease_sha: l.sha };
          process.stderr.write(`${JSON.stringify(rec)}\n`);
        }
      }).catch(() => {}); // transient; the next tick retries
    };
    first = setTimeout(() => {
      tick();
      timer = setInterval(tick, SWEEP_MS).unref();
    }, staggerMs(owner, SWEEP_MS)).unref();
  });

  pi.on("session_shutdown", async () => {
    clearTimeout(first);
    clearInterval(timer);
  });
}
