import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PeerInfo, PresenceStore } from "./presence.ts";
import { ANNOUNCER, isAnnouncer } from "./index.ts";

// A bare repo stands in for GitHub; each factory gets its own bare clone and clock.
function swarm() {
  const root = mkdtempSync(join(tmpdir(), "presence-"));
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  let n = 0;
  return (opts: { ttlMs?: number; graceMs?: number; now?: () => number } = {}) => {
    const cwd = join(root, `f${n++}`);
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q", "--bare", cwd]);
    execFileSync("git", ["-C", cwd, "remote", "add", "origin", remote]);
    return new PresenceStore({ cwd, ...opts });
  };
}

const info = (factory_id: string): PeerInfo => ({ factory_id, kind: "default", host: "h", hc_machine: null, capacity: 1, pi_version: "1.7.0" });
const ids = async (s: PresenceStore) => (await s.peers()).map((p) => p.factory_id);

test("two factories list each other; a killed one drops out after TTL + grace", async () => {
  let clock = 1_000_000;
  const factory = swarm();
  const opts = { ttlMs: 1000, graceMs: 100, now: () => clock };
  const a = factory(opts);
  const b = factory(opts);
  await Promise.all([a.announce(info("a")), b.announce(info("b"))]);
  assert.deepEqual(await ids(a), ["a", "b"]);
  assert.deepEqual(await ids(b), ["a", "b"]);

  clock += 900;
  await b.announce(info("b")); // b keeps beating, a was killed
  clock += 200; // a: 1100 ms since its last beat, exactly TTL + grace
  assert.deepEqual(await ids(b), ["a", "b"]);
  clock += 1;
  assert.deepEqual(await ids(b), ["b"]);
});

test("withdraw removes the record at once and is idempotent", async () => {
  const factory = swarm();
  const a = factory();
  const b = factory();
  const rec = await a.announce({ ...info("a"), capacity: 3, hc_machine: "box" });
  assert.deepEqual((await b.peers())[0], rec);
  await a.withdraw("a");
  await a.withdraw("a");
  assert.deepEqual(await ids(b), []);
});

test("rejects factory ids that are not safe ref components", async () => {
  await assert.rejects(swarm()().announce(info("../main")), /invalid factory id/);
});

test("only the first process in a tree announces a given factory id", () => {
  const env: Record<string, string | undefined> = {};
  assert.equal(isAnnouncer("a", env, 10), true);
  assert.equal(env[ANNOUNCER], "a@10");
  assert.equal(isAnnouncer("a", env, 10), true, "same process again (reload)");
  assert.equal(isAnnouncer("a", { ...env }, 11), false, "subagent with the inherited id");
  assert.equal(isAnnouncer("b", { ...env }, 12), true, "a different factory spawned from a");
  assert.equal(isAnnouncer(undefined, {}, 13), false);
});
