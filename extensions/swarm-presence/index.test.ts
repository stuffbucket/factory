import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeCtx, fakePi } from "../../lib/testing.ts";

const root = mkdtempSync(join(tmpdir(), "swarm-presence-index-"));
process.env.FACTORY_ID = "fa";
process.env.FACTORY_HOME = join(root, "home");
delete process.env.FACTORY_LEAD;

const { default: swarmPresence } = await import("./index.ts");
const indexUrl = pathToFileURL(join(import.meta.dirname, "index.ts")).href;

function checkout() {
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["init", "-q", work]);
  execFileSync("git", ["-C", work, "remote", "add", "origin", remote]);
  return { remote, work };
}

const peerRef = (remote: string) =>
  execFileSync("git", ["ls-remote", remote, "refs/heads/swarm/peer/fa"], { encoding: "utf8" }).trim();

const childScript = `
const { default: ext } = await import(${JSON.stringify(indexUrl)});
const handlers = new Map();
ext({ on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]), registerCommand() {} });
const ctx = { cwd: process.argv[1] };
for (const name of ["session_start", "session_shutdown"])
  for (const h of handlers.get(name) ?? []) await h({ type: name, reason: name === "session_start" ? "startup" : "quit" }, ctx);
`;

function runChild(work: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript, work], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

test("a subagent that inherits FACTORY_ID neither rewrites nor withdraws the lead's presence", async () => {
  const { remote, work } = checkout();
  const pi = fakePi();
  Object.assign(pi.api, { registerCommand() {} });
  swarmPresence(pi.api);
  const ctx = fakeCtx({ cwd: work });
  await pi.emit("session_start", { reason: "startup" }, ctx);
  try {
    for (let i = 0; i < 50 && !peerRef(remote); i++) await new Promise((r) => setTimeout(r, 100));
    const announced = peerRef(remote);
    assert.ok(announced, "the lead announces");
    const child = await runChild(work);
    assert.equal(child.code, 0, `child pi process failed: ${child.stderr}`);
    assert.equal(peerRef(remote), announced, "the child left the lead's record as it was");
  } finally {
    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
  }
  assert.equal(peerRef(remote), "", "the lead withdraws on quit");
});

test.after(() => rmSync(root, { recursive: true, force: true }));
