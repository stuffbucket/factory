#!/usr/bin/env node
// Live check that a git remote (GitHub by default) applies lease pushes as an atomic
// compare-and-swap: K claimers race for one fresh lease ref, R rounds, exactly one winner each.
// Each round also races K takeovers of the (artificially expired) winner: again exactly one.
// Usage: node scripts/swarm-race.mjs [--remote URL] [--racers K] [--rounds R]
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { LeaseStore } from "../extensions/swarm-claim/lease.ts";

const { values } = parseArgs({
  options: {
    remote: { type: "string", default: "https://github.com/stuffbucket/factory.git" },
    racers: { type: "string", default: "6" },
    rounds: { type: "string", default: "5" },
  },
});
const K = Number(values.racers);
const R = Number(values.rounds);
const run = randomBytes(4).toString("hex");
// Under the checkout (gitignored), so sandboxed runs and per-directory git credentials both apply.
const root = resolve(import.meta.dirname, "..", ".swarm-tmp", `race-${run}`);
const later = () => Date.now() + 11 * 60_000; // past the 10 min TTL + 30 s grace

function store(i, now) {
  const cwd = join(root, `f${i}`);
  mkdirSync(cwd, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", cwd]);
  execFileSync("git", ["-C", cwd, "remote", "add", "origin", values.remote]);
  return new LeaseStore({ cwd, now });
}

// Count real push attempts so a "1 winner" round is known to be a race, not losers bailing early.
let pushes = 0;
const cas = LeaseStore.prototype.cas;
LeaseStore.prototype.cas = function (...a) {
  if (a[2] !== null) pushes++;
  return cas.apply(this, a);
};

const claimers = Array.from({ length: K }, (_, i) => store(i));
const takers = Array.from({ length: K }, (_, i) => store(K + i, later));
const git = (...a) => execFileSync("git", ["-C", join(root, "f0"), ...a], { encoding: "utf8" });
const testRefs = () => git("ls-remote", "origin", `refs/heads/swarm/lease/issue-test-${run}-*`).trim();
const remoteSha = (key) => git("ls-remote", "origin", `refs/heads/swarm/lease/${key}`).split("\t")[0] || null;

let failed = 0;
try {
  for (let r = 1; r <= R; r++) {
    const key = `issue-test-${run}-${r}`;
    const t0 = Date.now();
    pushes = 0;
    const claims = await Promise.all(claimers.map((s, i) => s.acquire(key, `racer-${i}`)));
    const won = claims.filter(Boolean);
    const claimPushes = pushes;
    pushes = 0;
    const takes = await Promise.all(takers.map((s, i) => s.acquire(key, `taker-${i}`)));
    const took = takes.filter(Boolean);
    const onRemote = remoteSha(key);
    const ok = won.length === 1 && took.length === 1 && took[0].epoch === 2 && onRemote === took[0].sha;
    if (!ok) failed++;
    console.log(
      `round ${r}: ${K} claimers (${claimPushes} pushed) -> ${won.length} winner (${won.map((l) => l.owner).join(",")}); ` +
        `${K} takers (${pushes} pushed) -> ${took.length} winner (${took.map((l) => `${l.owner}@epoch${l.epoch}`).join(",")}); ` +
        `remote=${onRemote?.slice(0, 8)} ${ok ? "OK" : "FAIL"} (${Date.now() - t0} ms)`,
    );
  }
} finally {
  const refs = testRefs().split("\n").filter(Boolean).map((l) => l.split("\t")[1]);
  if (refs.length) git("push", "--quiet", "origin", ...refs.map((r) => `:${r}`));
  console.log(`cleanup: deleted ${refs.length} test refs; leftover: ${testRefs() || "none"}`);
  rmSync(root, { recursive: true, force: true });
}
console.log(failed ? `FAIL: ${failed}/${R} rounds broke the one-winner invariant` : `PASS: ${R}/${R} rounds, one winner each`);
process.exit(failed ? 1 : 0);
