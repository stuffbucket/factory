import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { LeaseHead, LeaseStore } from "../swarm-claim/lease.ts";

const exec = promisify(execFile);

export interface SweepOptions {
  store: LeaseStore;
  closedAt: (issue: number) => Promise<number | null>; // epoch ms the issue closed, null if open or unknown
}

/** Delete every `issue-<n>` lease whose issue has been closed for longer than one lease TTL + grace. Returns the leases this call deleted. */
export async function sweep({ store, closedAt }: SweepOptions): Promise<LeaseHead[]> {
  const deleted: LeaseHead[] = [];
  for (const head of await store.heads()) {
    const m = /^issue-(\d+)$/.exec(head.key);
    if (!m) continue;
    try {
      const closed = await closedAt(Number(m[1]));
      // Give a live holder one TTL to release it itself; deleting under it would trip swarm-fence on its cleanup.
      if (closed === null || store.now() <= closed + store.ttlMs + store.graceMs) continue;
      if (await store.release(head)) deleted.push(head); // false: someone else deleted or re-claimed it first
    } catch {} // gh or git hiccup on one lease; retried next sweep
  }
  return deleted;
}

export function ghClosedAt(cwd: string): (issue: number) => Promise<number | null> {
  return async (issue) => {
    const { stdout } = await exec("gh", ["issue", "view", String(issue), "--json", "state,closedAt"], { cwd });
    const { state, closedAt } = JSON.parse(stdout) as { state: string; closedAt?: string | null };
    return state === "OPEN" || !closedAt ? null : Date.parse(closedAt);
  };
}

/** Offset in [0, periodMs) derived from the factory id, so peers do not all sweep at the same instant. */
export function staggerMs(factoryId: string, periodMs: number): number {
  return createHash("sha256").update(factoryId).digest().readUInt32BE(0) % periodMs;
}
