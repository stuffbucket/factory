// Work-claim leases stored as git refs on a shared remote (GitHub in production).
// Every write is a compare-and-swap push (`--force-with-lease=<ref>:<expected>`),
// which receive-pack applies atomically against the ref's current value.
// A lease ref points at a commit (empty tree) whose message carries the record.
import { spawn } from "node:child_process";

// owner = FACTORY_ID of the holder; epoch is informational, the commit sha is the fencing token.
export interface LeaseRecord { key: string; owner: string; state: "held"; acquiredAt: string; expiresAt: string; epoch: number }
export interface LeaseHead { key: string; sha: string }
export interface Lease extends LeaseRecord { sha: string }
export class LeaseLostError extends Error {}

export interface LeaseStoreOptions {
  cwd: string; // local git repo used to build lease commits
  remote?: string; // default "origin"
  prefix?: string; // default "refs/heads/swarm/lease/"
  ttlMs?: number; // default 10 minutes
  graceMs?: number; // clock-skew allowance before takeover, default 30 s
  now?: () => number;
}

interface Run { code: number; stdout: string; stderr: string }

const KEY = /^[A-Za-z0-9._-]+$/;

export class LeaseStore {
  readonly cwd: string;
  readonly remote: string;
  readonly prefix: string;
  readonly ttlMs: number;
  readonly graceMs: number;
  readonly now: () => number;

  constructor(o: LeaseStoreOptions) {
    this.cwd = o.cwd;
    this.remote = o.remote ?? "origin";
    this.prefix = o.prefix ?? "refs/heads/swarm/lease/";
    this.ttlMs = o.ttlMs ?? 10 * 60_000;
    this.graceMs = o.graceMs ?? 30_000;
    this.now = o.now ?? Date.now;
  }

  isExpired(r: LeaseRecord, at = this.now()): boolean {
    return at > Date.parse(r.expiresAt) + this.graceMs;
  }

  /** Current lease for `key`, or null if none exists on the remote. */
  async read(key: string): Promise<Lease | null> {
    const local = `refs/factory/lease/${checkKey(key)}`;
    const f = await this.git(["fetch", "--no-tags", "--quiet", this.remote, `+${this.prefix}${key}:${local}`]);
    if (f.code !== 0) {
      if (/couldn't find remote ref/i.test(f.stderr)) return null;
      throw new Error(`lease read failed: ${f.stderr.trim()}`);
    }
    const sha = await this.ok(["rev-parse", local]);
    const body = await this.ok(["log", "-1", "--format=%B", sha]);
    const json = body.slice(body.indexOf("\n\n") + 2);
    return { ...(JSON.parse(json) as LeaseRecord), sha };
  }

  /**
   * Claim `key` for `owner`. An unexpired lease of the same owner is renewed (a crash restart);
   * an expired one, whoever held it, is acquired fresh with the next epoch.
   * Returns null if another owner holds an unexpired lease or wins the race.
   */
  async acquire(key: string, owner: string): Promise<Lease | null> {
    const cur = await this.read(key);
    const now = this.now();
    const live = cur !== null && !this.isExpired(cur, now);
    if (live && cur.owner === owner) {
      try {
        return await this.renew(cur);
      } catch (e) {
        if (e instanceof LeaseLostError) return null;
        throw e;
      }
    }
    if (live) return null;
    const iso = (t: number) => new Date(t).toISOString();
    const rec: LeaseRecord = {
      key, owner, state: "held", acquiredAt: iso(now), expiresAt: iso(now + this.ttlMs), epoch: (cur?.epoch ?? 0) + 1,
    };
    const sha = await this.commit(rec, cur?.sha);
    return (await this.cas(key, cur?.sha ?? null, sha)) ? { ...rec, sha } : null;
  }

  /** Extend a held lease. Throws LeaseLostError if someone else took or removed it. */
  async renew(lease: Lease): Promise<Lease> {
    const { sha: parent, ...held } = lease;
    const rec: LeaseRecord = { ...held, expiresAt: new Date(this.now() + this.ttlMs).toISOString() };
    const sha = await this.commit(rec, parent);
    if (await this.cas(lease.key, parent, sha)) return { ...rec, sha };
    throw new LeaseLostError(`lease ${lease.key} no longer held by ${lease.owner}`);
  }

  /** Delete the lease if it is still exactly the one we hold. Returns false if it had moved on. */
  async release(lease: LeaseHead): Promise<boolean> {
    return this.cas(lease.key, lease.sha, null);
  }

  /** Key and sha of every lease on the remote under the prefix, without fetching them. */
  async heads(): Promise<LeaseHead[]> {
    const out = await this.ok(["ls-remote", this.remote, `${this.prefix}*`]);
    return out.split("\n").filter(Boolean).map((l) => {
      const [sha, ref] = l.split("\t");
      return { key: ref.slice(this.prefix.length), sha };
    });
  }

  /** All leases on the remote under the prefix. */
  async list(): Promise<Lease[]> {
    const all = await Promise.all((await this.heads()).map((h) => this.read(h.key)));
    return all.filter((l): l is Lease => l !== null);
  }

  // Atomic compare-and-swap of the remote ref. `expected` null = must not exist; `next` null = delete.
  // Returns false only when the ref moved under us; any other failure throws.
  private async cas(key: string, expected: string | null, next: string | null): Promise<boolean> {
    const ref = this.prefix + key;
    const p = await this.git([
      "push", "--porcelain", "--no-verify", `--force-with-lease=${ref}:${expected ?? ""}`,
      this.remote, `${next ?? ""}:${ref}`,
    ]);
    if (p.code === 0) return true;
    const after = await this.read(key);
    if ((after?.sha ?? null) !== expected) return false;
    throw new Error(`lease push failed: ${(p.stdout + p.stderr).trim()}`);
  }

  private async commit(rec: LeaseRecord, parent?: string): Promise<string> {
    const tree = await this.ok(["hash-object", "-w", "-t", "tree", "--stdin"], "");
    const msg = `lease ${rec.key}: held by ${rec.owner} until ${rec.expiresAt}\n\n${JSON.stringify(rec)}\n`;
    return this.ok(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", msg], undefined, {
      GIT_AUTHOR_NAME: rec.owner, GIT_AUTHOR_EMAIL: `${rec.owner}@factory.invalid`,
      GIT_COMMITTER_NAME: rec.owner, GIT_COMMITTER_EMAIL: `${rec.owner}@factory.invalid`,
    });
  }

  private async ok(args: string[], input?: string, env?: Record<string, string>): Promise<string> {
    const r = await this.git(args, input, env);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
    return r.stdout.trim();
  }

  private git(args: string[], input?: string, env?: Record<string, string>): Promise<Run> {
    return new Promise((resolve, reject) => {
      const stdio: ["pipe" | "ignore", "pipe", "pipe"] = [input === undefined ? "ignore" : "pipe", "pipe", "pipe"];
      const c = spawn("git", args, { cwd: this.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env }, stdio });
      let stdout = "";
      let stderr = "";
      c.stdout!.on("data", (d) => (stdout += d));
      c.stderr!.on("data", (d) => (stderr += d));
      c.on("error", reject);
      c.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      if (c.stdin) {
        c.stdin.on("error", () => {}); // git may exit before reading; its exit code is the result
        c.stdin.end(input);
      }
    });
  }
}

function checkKey(key: string): string {
  if (!KEY.test(key)) throw new Error(`invalid lease key: ${key}`);
  return key;
}
