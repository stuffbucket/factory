#!/usr/bin/env node
// Live check of swarm-sweeper against GitHub: a lease on a long-closed issue (#13) is deleted
// exactly once when two sweepers run together, and a lease on an open issue (#18) is left alone.
// Usage: node scripts/swarm-sweeper-smoke.mjs [--remote URL]   (default: this checkout's origin)
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { LeaseStore } from "../extensions/swarm-claim/lease.ts";
import { ghClosedAt, sweep } from "../extensions/swarm-sweeper/sweeper.ts";

const origin = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
const { values } = parseArgs({ options: { remote: { type: "string", default: origin } } });
const root = resolve(import.meta.dirname, "..", ".swarm-tmp", `sweeper-${randomBytes(4).toString("hex")}`);

function store(name) {
  const cwd = join(root, name);
  mkdirSync(cwd, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", cwd]);
  execFileSync("git", ["-C", cwd, "remote", "add", "origin", values.remote]);
  return new LeaseStore({ cwd });
}

const a = store("a");
const b = store("b");
const ref = (key) => `refs/heads/swarm/lease/${key}`;
const lsRemote = (key) => execFileSync("git", ["-C", a.cwd, "ls-remote", "origin", ref(key)], { encoding: "utf8" }).trim();
const live = lsRemote("issue-18");
const closedAt = ghClosedAt(process.cwd());

let ok = false;
try {
  await a.acquire("issue-13", "sweeper-smoke");
  console.log(`before: ${lsRemote("issue-13") || "none"}`);
  const results = await Promise.allSettled([sweep({ store: a, closedAt }), sweep({ store: b, closedAt })]);
  const rejected = results.filter((r) => r.status === "rejected");
  const deleted = results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).filter((h) => h.key === "issue-13");
  results.forEach((r, i) =>
    console.log(`sweeper ${"ab"[i]}: ${r.status === "fulfilled" ? `deleted ${r.value.map((h) => h.key).join(",") || "nothing"}` : `rejected ${r.reason}`}`));
  const after = lsRemote("issue-13");
  const liveAfter = lsRemote("issue-18");
  console.log(`after: ${after || "none"}`);
  console.log(`issue-18 (open): before=${live ? "present" : "absent"} after=${liveAfter ? "present" : "absent"}`);
  ok = !rejected.length && deleted.length === 1 && !after && (!live || !!liveAfter);
} finally {
  if (lsRemote("issue-13")) execFileSync("git", ["-C", a.cwd, "push", "--quiet", "origin", `:${ref("issue-13")}`]);
  rmSync(root, { recursive: true, force: true });
}
console.log(ok ? "PASS: issue-13 deleted exactly once, no errors, live lease untouched" : "FAIL");
process.exit(ok ? 0 : 1);
