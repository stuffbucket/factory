import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LeaseStore } from "../swarm-claim/lease.ts";
import { staggerMs, sweep } from "./sweeper.ts";

const TTL = 1000;
const GRACE = 100;
const T0 = 1_000_000;

// A bare repo stands in for GitHub; each sweeper gets its own clone.
function swarm(clock: { t: number }) {
  const root = mkdtempSync(join(tmpdir(), "sweeper-"));
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  let n = 0;
  const store = () => {
    const cwd = join(root, `factory-${n++}`);
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["remote", "add", "origin", remote], { cwd });
    return new LeaseStore({ cwd, ttlMs: TTL, graceMs: GRACE, now: () => clock.t });
  };
  const refs = () => execFileSync("git", ["ls-remote", remote, "refs/heads/swarm/lease/*"], { encoding: "utf8" }).trim();
  return { store, refs };
}

const closedMap = (m: Record<number, number | null>) => async (n: number) => m[n] ?? null;
const STALE = T0 - TTL - GRACE - 1;

test("a lease on an issue closed longer than TTL + grace ago is deleted", async () => {
  const { store, refs } = swarm({ t: T0 });
  const s = store();
  const lease = await s.acquire("issue-1", "fa");
  const out = await sweep({ store: s, closedAt: closedMap({ 1: STALE }) });
  assert.deepEqual(out, [{ key: "issue-1", sha: lease!.sha }]);
  assert.equal(refs(), "");
});

test("open issues and recently closed issues keep their leases", async () => {
  const { store, refs } = swarm({ t: T0 });
  const s = store();
  await s.acquire("issue-1", "fa");
  await s.acquire("issue-2", "fa");
  await s.acquire("not-an-issue", "fa");
  const out = await sweep({ store: s, closedAt: closedMap({ 1: null, 2: T0 - TTL }) });
  assert.deepEqual(out, []);
  assert.equal(refs().split("\n").length, 3);
});

test("two sweepers over the same stale leases: no error, each lease deleted once", async () => {
  const { store, refs } = swarm({ t: T0 });
  const a = store();
  const b = store();
  for (const n of [1, 2, 3]) await a.acquire(`issue-${n}`, "fa");
  const closedAt = closedMap({ 1: STALE, 2: STALE, 3: STALE });
  const [ra, rb] = await Promise.all([sweep({ store: a, closedAt }), sweep({ store: b, closedAt })]);
  assert.deepEqual([...ra, ...rb].map((h) => h.key).sort(), ["issue-1", "issue-2", "issue-3"]);
  assert.equal(refs(), "");
});

test("an error on one lease does not stop the others", async () => {
  const { store, refs } = swarm({ t: T0 });
  const s = store();
  await s.acquire("issue-1", "fa");
  await s.acquire("issue-2", "fa");
  const closedAt = async (n: number) => {
    if (n === 1) throw new Error("gh down");
    return STALE;
  };
  assert.deepEqual((await sweep({ store: s, closedAt })).map((h) => h.key), ["issue-2"]);
  assert.match(refs(), /issue-1$/);
});

test("a lease re-acquired after heads() is not deleted", async () => {
  const clock = { t: T0 };
  const { store, refs } = swarm(clock);
  const s = store();
  const other = store();
  await s.acquire("issue-1", "fa");
  const closedAt = async () => {
    clock.t += TTL + GRACE + 1; // the lease expires and another owner takes it before the delete
    await other.acquire("issue-1", "fb");
    return STALE;
  };
  assert.deepEqual(await sweep({ store: s, closedAt }), []);
  assert.equal((await s.read("issue-1"))?.owner, "fb");
  assert.match(refs(), /issue-1$/);
});

test("staggerMs is deterministic and below the period", () => {
  assert.equal(staggerMs("factory-a", 300_000), staggerMs("factory-a", 300_000));
  assert.notEqual(staggerMs("factory-a", 300_000), staggerMs("factory-b", 300_000));
  for (const id of ["a", "b", "c", "factory-9"]) assert.ok(staggerMs(id, 300_000) < 300_000);
});
