import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Claimer, type ReadyIssue } from "./claimer.ts";
import { LeaseStore } from "./lease.ts";
import { leaseStore } from "./index.ts";

// A bare repo stands in for GitHub; each factory gets its own clone and a stubbed issue list.
function swarm(issues: ReadyIssue[]) {
  const root = mkdtempSync(join(tmpdir(), "claim-"));
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  let n = 0;
  return (owner: string, opts: { ttlMs?: number; now?: () => number } = {}) => {
    const cwd = join(root, `f${n++}`);
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q", "--bare", cwd]);
    execFileSync("git", ["-C", cwd, "remote", "add", "origin", remote]);
    const store = new LeaseStore({ cwd, ...opts });
    const events: string[] = [];
    const claimer = new Claimer({ store, owner, listReady: async () => issues, onEvent: (e, l) => events.push(`${e} ${l.key}`) });
    return { claimer, store, events };
  };
}

const ready = (...ns: number[]) => ns.map((n, i) => ({ number: n, createdAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }));

test("claims the oldest ready issue first, then the next one", async () => {
  const { claimer } = swarm(ready(12, 7, 30).reverse())("fa"); // lister order is newest first
  assert.equal((await claimer.claim())?.key, "issue-12");
  assert.equal((await claimer.claim())?.key, "issue-7");
  assert.deepEqual([...claimer.held.keys()], [12, 7]);
});

test("two factories claiming concurrently split the queue with no double claim", async () => {
  const factory = swarm(ready(1, 2, 3, 4));
  const a = factory("fa").claimer;
  const b = factory("fb").claimer;
  const got = await Promise.all([a.claim(), b.claim(), a.claim(), b.claim()]);
  const keys = got.map((l) => l?.key).sort();
  assert.deepEqual(keys, ["issue-1", "issue-2", "issue-3", "issue-4"]);
  assert.equal(a.held.size + b.held.size, 4);
  assert.ok(a.held.has(Number((await a.claim())?.key.slice("issue-".length)))); // none free: one a already holds
});

test("an explicit issue held by another factory is refused", async () => {
  const factory = swarm(ready(5));
  const a = factory("fa").claimer;
  const b = factory("fb").claimer;
  assert.ok(await a.claim(5));
  assert.equal(await b.claim(5), null);
});

test("renewAll extends held leases and drops one taken over after expiry", async () => {
  let clock = 1_000_000;
  const factory = swarm(ready(8));
  const a = factory("fa", { ttlMs: 1000, now: () => clock });
  const b = factory("fb", { ttlMs: 1000, now: () => clock });
  const first = await a.claimer.claim();
  clock += 500;
  await a.claimer.renewAll();
  assert.notEqual(a.claimer.held.get(8)?.sha, first?.sha);
  clock += 1000 + 30_001;
  assert.equal((await b.claimer.claim(8))?.epoch, 2);
  await a.claimer.renewAll();
  assert.equal(a.claimer.held.size, 0);
  assert.deepEqual(a.events, ["acquired issue-8", "renewed issue-8", "lost issue-8"]);
});

test("a restarted factory re-adopts its own leases only; releaseAll gives them back", async () => {
  const factory = swarm(ready(1, 2, 3));
  const a = factory("fa");
  const b = factory("fb").claimer;
  await a.claimer.claim(1);
  await b.claim(2);
  await a.store.acquire("issue-test-x", "fa"); // not an issue key: ignored
  const adopted: string[] = [];
  const restarted = new Claimer({ store: a.store, owner: "fa", listReady: async () => [], onEvent: (e, l) => adopted.push(`${e} ${l.key}`) });
  assert.deepEqual(await restarted.adopt(), [1]);
  assert.deepEqual(adopted, ["renewed issue-1"]);
  await restarted.releaseAll();
  assert.equal(await a.store.read("issue-1"), null);
  assert.equal((await a.store.read("issue-2"))?.owner, "fb");
});

// Run A claims and dies without releasing; run B starts with the same FACTORY_ID.
function restart(issue: number, ttlMs: number, clock: { t: number }) {
  const a = swarm(ready(issue))("fa", { ttlMs, now: () => clock.t });
  const events: string[] = [];
  const b = new Claimer({ store: a.store, owner: "fa", listReady: async () => ready(issue), onEvent: (e, l) => events.push(`${e} ${l.key}`) });
  return { a: a.claimer, b, events };
}

test("a new run does not adopt its owner's expired lease; claim acquires it fresh", async () => {
  const clock = { t: 1_000_000 };
  const { a, b, events } = restart(4, 1000, clock);
  const old = await a.claim();
  assert.ok(old);
  clock.t += 1000 + 30_001;
  assert.deepEqual(await b.adopt(), []);
  const lease = await b.claim();
  assert.equal(lease?.key, "issue-4");
  assert.equal(lease?.epoch, old.epoch + 1);
  assert.equal(lease?.acquiredAt, new Date(clock.t).toISOString());
  assert.deepEqual(events, ["acquired issue-4"]);
});

test("a new run adopts its owner's live lease; claim hands back the held issue", async () => {
  const clock = { t: 1_000_000 };
  const { a, b, events } = restart(4, 1000, clock);
  const old = await a.claim();
  assert.ok(old);
  clock.t += 500;
  assert.deepEqual(await b.adopt(), [4]);
  const lease = await b.claim();
  assert.equal(lease?.key, "issue-4");
  assert.equal(lease?.epoch, old.epoch);
  assert.equal(lease?.acquiredAt, old.acquiredAt);
  assert.deepEqual(events, ["renewed issue-4", "renewed issue-4"]);
});

test("leaseStore keeps a private bare repo pointing at the checkout's origin", () => {
  const root = mkdtempSync(join(tmpdir(), "claim-home-"));
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", work]);
  execFileSync("git", ["-C", work, "remote", "add", "origin", "https://example.invalid/o/r.git"]);
  const env = { FACTORY_HOME: root };
  const store = leaseStore(work, "fa", env);
  assert.match(store.cwd, /swarm\/fa\/https_example.invalid_o_r.git$/);
  const config = () => readFileSync(join(store.cwd, "config"), "utf8");
  assert.match(config(), /url = https:\/\/example.invalid\/o\/r.git/);
  execFileSync("git", ["-C", store.cwd, "config", "--add", "credential.helper",
    '!f() { printf "password=%s\\n" "$GH_TOKEN"; }; f']);
  leaseStore(work, "fa", env);
  assert.doesNotMatch(config(), /credential/);
});

// Live GitHub: claim and release a throwaway issue number on stuffbucket/factory. Skipped without auth (CI).
test("live GitHub claim/release round trip", { skip: !process.env.GH_TOKEN && "GH_TOKEN not set" }, async () => {
  const tmp = join(import.meta.dirname, "..", "..", ".swarm-tmp"); // under the checkout: sandbox + per-dir git creds
  mkdirSync(tmp, { recursive: true });
  const cwd = mkdtempSync(join(tmp, "live-"));
  execFileSync("git", ["init", "-q", "--bare", cwd]);
  execFileSync("git", ["-C", cwd, "remote", "add", "origin", "https://github.com/stuffbucket/factory.git"]);
  const store = new LeaseStore({ cwd });
  const n = 900_000_000 + Math.floor(Math.random() * 1e6);
  const c = new Claimer({ store, owner: "live-test", listReady: async () => ready(n) });
  try {
    assert.equal((await c.claim())?.key, `issue-${n}`);
    assert.equal(await new Claimer({ store, owner: "other", listReady: async () => ready(n) }).claim(), null);
    await c.releaseAll();
    assert.equal(await store.read(`issue-${n}`), null);
  } finally {
    await c.releaseAll();
    rmSync(cwd, { recursive: true, force: true });
  }
});
