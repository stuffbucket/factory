/**
 * swarm-presence: announce this factory on the shared remote and list its live peers.
 * The record lives at refs/heads/swarm/peer/<FACTORY_ID> (see presence.ts, docs/swarm.md),
 * refreshed every TTL/3 while the session lives and deleted at session shutdown.
 */
import { hostname } from "node:os";
import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { leaseStore } from "../swarm-claim/index.ts";
import { type PeerInfo, PresenceStore } from "./presence.ts";

// `<factory_id>@<pid>` of the process that announces. Subagents inherit the environment, so
// without it every child pi with the same FACTORY_ID would overwrite the record and delete it on exit.
export const ANNOUNCER = "FACTORY_SWARM_PRESENCE";

export function isAnnouncer(id: string | undefined, env = process.env, pid = process.pid): boolean {
  if (!id) return false;
  const cur = env[ANNOUNCER];
  if (cur && cur !== `${id}@${pid}` && cur.slice(0, cur.lastIndexOf("@")) === id) return false;
  env[ANNOUNCER] = `${id}@${pid}`;
  return true;
}

export function peerInfo(env = process.env): PeerInfo {
  const capacity = Number(env.FACTORY_CAPACITY);
  return {
    factory_id: env.FACTORY_ID!.trim(),
    kind: env.FACTORY_KIND?.trim() || "default",
    host: hostname(),
    hc_machine: env.FACTORY_HC_MACHINE?.trim() || null,
    capacity: Number.isInteger(capacity) && capacity > 0 ? capacity : 1,
    pi_version: VERSION,
  };
}

export function formatPeers(peers: { factory_id: string; kind: string; host: string; capacity: number; expiresAt: string }[], self: string): string {
  if (!peers.length) return "no live peers";
  return peers.map((p) => `${p.factory_id === self ? "*" : " "} ${p.factory_id} kind=${p.kind} host=${p.host} capacity=${p.capacity} until ${p.expiresAt}`).join("\n");
}

export default function (pi: ExtensionAPI) {
  const id = process.env.FACTORY_ID?.trim();
  const announcer = isAnnouncer(id);
  let store: PresenceStore | undefined;
  let timer: NodeJS.Timeout | undefined;
  let beat: Promise<unknown> = Promise.resolve();

  const heartbeat = (s: PresenceStore) => {
    beat = beat.then(() => s.announce(peerInfo())).catch(() => {}); // transient; retried next tick
  };

  pi.on("session_start", async (_e, ctx) => {
    if (!id) return;
    store = new PresenceStore({ cwd: leaseStore(ctx.cwd, id).cwd }); // the swarm's private bare repo
    if (!announcer) return;
    const s = store;
    heartbeat(s);
    timer = setInterval(() => heartbeat(s), s.ttlMs / 3).unref();
  });

  pi.on("session_shutdown", async () => {
    clearInterval(timer);
    const s = store;
    store = undefined;
    if (!announcer || !s || !id) return;
    await beat;
    await s.withdraw(id).catch(() => {});
  });

  pi.registerCommand("swarm-peers", {
    description: "List live factories in the swarm (presence refs on origin)",
    handler: async (_args, ctx) => {
      try {
        if (!id || !store) throw new Error("needs FACTORY_ID in the environment");
        ctx.ui.notify(`swarm-peers:\n${formatPeers(await store.peers(), id)}`, "info");
      } catch (err) {
        ctx.ui.notify(`swarm-peers: ${(err as Error).message}`, "error");
      }
    },
  });
}
