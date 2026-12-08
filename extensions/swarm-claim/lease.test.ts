import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LeaseLostError, LeaseStore } from "./lease.ts";

// A bare repo stands in for GitHub; each "factory" gets its own clone.
function swarm() {
  const root = mkdtempSync(join(tmpdir(), "lease-"));
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  let n = 0;
  return (opts: { ttlMs?: number; now?: () => number } = {}) => {
    const cwd = join(root, `factory-${n++}`);
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["remote", "add", "origin", remote], { cwd });
    return new LeaseStore({ cwd, ...opts });
  };
}

test("first claim wins; a live lease blocks other owners", async () => {
  const factory = swarm();
  const a = factory();
  const b = factory();
  const lease = await a.acquire("issue-1", "fa");
  assert.equal(lease?.owner, "fa");
  assert.equal(lease?.epoch, 1);
  assert.equal(await b.acquire("issue-1", "fb"), null);
  assert.equal((await b.read("issue-1"))?.sha, lease?.sha);
});

test("concurrent claims on one key produce exactly one winner", async () => {
  const factory = swarm();
  const stores = Array.from({ length: 6 }, () => factory());
  const results = await Promise.all(stores.map((s, i) => s.acquire("issue-7", `f${i}`)));
  const winners = results.filter((r) => r !== null);
  assert.equal(winners.length, 1);
  assert.equal((await stores[0].read("issue-7"))?.sha, winners[0]?.sha);
});

test("expired lease is taken over; the old holder's renew is rejected", async () => {
  const factory = swarm();
  let clock = 1_000_000;
  const now = () => clock;
  const a = factory({ ttlMs: 1000, now });
  const b = factory({ ttlMs: 1000, now });
  const held = await a.acquire("issue-2", "fa");
  assert.ok(held);
  clock += 1000 + 30_000; // ttl + grace: not yet expired
  assert.equal(await b.acquire("issue-2", "fb"), null);
  clock += 1;
  const taken = await b.acquire("issue-2", "fb");
  assert.equal(taken?.owner, "fb");
  assert.equal(taken?.epoch, 2);
  await assert.rejects(a.renew(held), LeaseLostError);
  assert.equal(await a.release(held), false);
});

test("an expired lease is acquired fresh even by its own owner", async () => {
  const factory = swarm();
  let clock = 1_000_000;
  const a = factory({ ttlMs: 1000, now: () => clock });
  const old = await a.acquire("issue-4", "fa");
  assert.ok(old);
  clock += 1000 + 30_001;
  const fresh = await a.acquire("issue-4", "fa");
  assert.equal(fresh?.epoch, 2);
  assert.equal(fresh?.acquiredAt, new Date(clock).toISOString());
  await assert.rejects(a.renew(old), LeaseLostError);
});

test("renew extends, re-acquire re-adopts, release deletes", async () => {
  const factory = swarm();
  let clock = 0;
  const a = factory({ ttlMs: 1000, now: () => clock });
  const first = await a.acquire("issue-3", "fa");
  assert.ok(first);
  clock = 500;
  const renewed = await a.renew(first);
  assert.equal(renewed.expiresAt, new Date(1500).toISOString());
  const adopted = await a.acquire("issue-3", "fa");
  assert.equal(adopted?.epoch, 1);
  assert.ok(adopted);
  assert.deepEqual((await a.list()).map((l) => l.key), ["issue-3"]);
  assert.equal(await a.release(adopted), true);
  assert.equal(await a.read("issue-3"), null);
  assert.deepEqual(await a.list(), []);
});

test("never prompts for credentials, even when the parent env allows it", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' });
    res.end();
  });
  const original = Object.fromEntries([
    "GIT_TERMINAL_PROMPT", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_COUNT", "GIT_ASKPASS", "SSH_ASKPASS", "GCM_INTERACTIVE",
  ].map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, { GIT_TERMINAL_PROMPT: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
    delete process.env.GIT_CONFIG_COUNT;
    delete process.env.GIT_ASKPASS;
    delete process.env.SSH_ASKPASS;
    delete process.env.GCM_INTERACTIVE;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const cwd = mkdtempSync(join(tmpdir(), "lease-auth-"));
    const recorded = join(cwd, "credentials-env");
    execFileSync("git", ["init", "-q", cwd]);
    execFileSync("git", ["remote", "add", "origin", `http://127.0.0.1:${address.port}/repo.git`], { cwd });
    execFileSync("git", ["config", "--local", "credential.helper",
      `!f() { echo "GIT_TERMINAL_PROMPT=$GIT_TERMINAL_PROMPT GCM_INTERACTIVE=$GCM_INTERACTIVE" >> '${recorded}'; }; f`,
    ], { cwd });
    const store = new LeaseStore({ cwd });
    await assert.rejects(store.heads(), /terminal prompts disabled/);
    assert.match(readFileSync(recorded, "utf8"), /GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never/);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("rejects keys that are not safe ref components", async () => {
  const a = swarm()();
  await assert.rejects(a.read("../main"), /invalid lease key/);
});
