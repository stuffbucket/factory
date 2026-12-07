// Presence records stored as git refs on the shared remote, one ref per factory.
// Each ref has a single writer (its factory), so a heartbeat is a plain force push.
// A ref points at an empty-tree commit whose message body is the JSON record.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface PeerInfo { factory_id: string; kind: string; host: string; hc_machine: string | null; capacity: number; pi_version: string }
export interface PeerRecord extends PeerInfo { expiresAt: string }

export interface PresenceStoreOptions {
  cwd: string; // local git repo used to build presence commits
  remote?: string; // default "origin"
  prefix?: string; // default "refs/heads/swarm/peer/"
  ttlMs?: number; // default 10 minutes
  graceMs?: number; // clock-skew allowance, default 30 s
  now?: () => number;
}

const ID = /^[A-Za-z0-9._-]+$/;
const LOCAL = "refs/factory/peer/";

export class PresenceStore {
  readonly cwd: string;
  readonly remote: string;
  readonly prefix: string;
  readonly ttlMs: number;
  readonly graceMs: number;
  readonly now: () => number;

  constructor(o: PresenceStoreOptions) {
    this.cwd = o.cwd;
    this.remote = o.remote ?? "origin";
    this.prefix = o.prefix ?? "refs/heads/swarm/peer/";
    this.ttlMs = o.ttlMs ?? 10 * 60_000;
    this.graceMs = o.graceMs ?? 30_000;
    this.now = o.now ?? Date.now;
  }

  /** Publish (or refresh) this factory's record, valid for one TTL. */
  async announce(info: PeerInfo): Promise<PeerRecord> {
    const rec: PeerRecord = { ...info, expiresAt: new Date(this.now() + this.ttlMs).toISOString() };
    const tree = await this.git("hash-object", "-w", "-t", "tree", "/dev/null");
    const msg = `peer ${rec.factory_id} until ${rec.expiresAt}\n\n${JSON.stringify(rec)}\n`;
    const sha = await this.git("commit-tree", tree, "-m", msg);
    await this.git("push", "--quiet", "--no-verify", "--force", this.remote, `${sha}:${this.ref(info.factory_id)}`);
    return rec;
  }

  /** Remove this factory's record. Idempotent. */
  async withdraw(factoryId: string): Promise<void> {
    const ref = this.ref(factoryId);
    const out = await this.git("ls-remote", this.remote, ref);
    if (out) await this.git("push", "--quiet", "--no-verify", this.remote, `:${ref}`);
  }

  /** Every peer whose record has not expired (expiresAt + grace), sorted by factory_id. */
  async peers(): Promise<PeerRecord[]> {
    await this.git("fetch", "--quiet", "--no-tags", "--prune", this.remote, `+${this.prefix}*:${LOCAL}*`);
    const out = await this.git("for-each-ref", "--format=%(contents:body)%00", LOCAL);
    const at = this.now();
    return out.split("\0").map((s) => s.trim()).filter(Boolean)
      .flatMap((s) => {
        try {
          return [JSON.parse(s) as PeerRecord];
        } catch {
          return []; // a malformed record is not a peer
        }
      })
      .filter((r) => at <= Date.parse(r.expiresAt) + this.graceMs)
      .sort((a, b) => a.factory_id.localeCompare(b.factory_id));
  }

  private ref(factoryId: string): string {
    if (!ID.test(factoryId)) throw new Error(`invalid factory id: ${factoryId}`);
    return this.prefix + factoryId;
  }

  private async git(...args: string[]): Promise<string> {
    const env = { ...process.env, GIT_AUTHOR_NAME: "factory", GIT_AUTHOR_EMAIL: "factory@factory.invalid", GIT_COMMITTER_NAME: "factory", GIT_COMMITTER_EMAIL: "factory@factory.invalid" };
    try {
      return (await run("git", args, { cwd: this.cwd, env })).stdout.trim();
    } catch (e) {
      throw new Error(`git ${args[0]} failed: ${String((e as { stderr?: string }).stderr ?? e).trim()}`);
    }
  }
}
