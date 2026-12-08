// Claims and holds issue leases for one factory. Pure logic over a LeaseStore and an issue lister,
// so it runs (and is tested) without pi or GitHub.
import { type Lease, LeaseLostError, type LeaseStore } from "./lease.ts";

export interface ReadyIssue { number: number; createdAt: string }

export interface ClaimerOptions {
  store: LeaseStore;
  owner: string; // FACTORY_ID
  listReady: () => Promise<ReadyIssue[]>; // open issues labeled factory:ready, any order
  onEvent?: (name: "acquired" | "renewed" | "released" | "lost", lease: Lease) => void;
}

export const issueKey = (n: number) => `issue-${n}`;
const ISSUE_KEY = /^issue-(\d+)$/;

export class Claimer {
  readonly held = new Map<number, Lease>();
  private queue: Promise<unknown> = Promise.resolve();

  private readonly o: ClaimerOptions;

  constructor(o: ClaimerOptions) {
    this.o = o;
  }

  /**
   * Claim `issue`, or else the oldest ready issue this factory does not already hold, or else
   * renew and return one it already holds. Null if none is free and none is held.
   */
  claim(issue?: number): Promise<Lease | null> {
    return this.serial(async () => {
      const todo = issue !== undefined
        ? [issue]
        : [...(await this.o.listReady())
            .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number)
            .map((i) => i.number)
            .filter((n) => !this.held.has(n)), ...this.held.keys()];
      for (const n of todo) {
        const lease = await this.o.store.acquire(issueKey(n), this.o.owner);
        if (!lease) continue;
        const renewed = this.held.has(n);
        this.held.set(n, lease);
        this.o.onEvent?.(renewed ? "renewed" : "acquired", lease);
        return lease;
      }
      return null;
    });
  }

  /** Re-adopt unexpired leases this owner holds on the remote (after a restart or reload). */
  adopt(): Promise<number[]> {
    return this.serial(async () => {
      for (const l of await this.o.store.list()) {
        const m = ISSUE_KEY.exec(l.key);
        if (!m || l.owner !== this.o.owner || this.held.has(Number(m[1])) || this.o.store.isExpired(l)) continue;
        const lease = await this.o.store.acquire(l.key, this.o.owner);
        if (!lease) continue;
        this.held.set(Number(m[1]), lease);
        this.o.onEvent?.(lease.epoch === l.epoch ? "renewed" : "acquired", lease);
      }
      return [...this.held.keys()];
    });
  }

  /** Renew every held lease. A lease someone else took is dropped and reported as "lost". */
  renewAll(): Promise<void> {
    return this.serial(async () => {
      for (const [n, lease] of this.held) {
        try {
          this.held.set(n, await this.o.store.renew(lease));
          this.o.onEvent?.("renewed", this.held.get(n)!);
        } catch (e) {
          if (!(e instanceof LeaseLostError)) continue; // transient (network); retry next tick
          this.held.delete(n);
          this.o.onEvent?.("lost", lease);
        }
      }
    });
  }

  /** Release one held lease. False if this factory did not hold it or it had moved on. */
  release(issue: number): Promise<boolean> {
    return this.serial(() => this.drop(issue));
  }

  releaseAll(): Promise<void> {
    return this.serial(async () => {
      for (const n of [...this.held.keys()]) {
        await this.drop(n).catch((e) => console.error(`[swarm-claim] release of issue-${n} failed: ${(e as Error).message}`));
      }
    });
  }

  private async drop(n: number): Promise<boolean> {
    const lease = this.held.get(n);
    if (!lease) return false;
    this.held.delete(n);
    const ok = await this.o.store.release(lease);
    this.o.onEvent?.(ok ? "released" : "lost", lease);
    return ok;
  }

  // One lease operation at a time, so a renew never races a release on the same sha.
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }
}
