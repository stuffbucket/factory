import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeCtx, fakePi } from "../../lib/testing.ts";

// getProcessIdentity caches, so the env must be in place before the extension factory first runs.
const root = mkdtempSync(join(tmpdir(), "swarm-claim-index-"));
const home = join(root, "home");
process.env.FACTORY_ID = "fa";
process.env.FACTORY_HOME = home;
delete process.env.FACTORY_LEAD;

const { default: swarmClaim } = await import("./index.ts");
const indexUrl = pathToFileURL(join(import.meta.dirname, "index.ts")).href;

function piStub() {
  const pi = fakePi();
  const tools = new Map<string, any>();
  Object.assign(pi.api, {
    registerTool: (t: any) => void tools.set(t.name, t),
    registerCommand() {},
    exec: async () => ({ code: 0, stdout: "[]", stderr: "" }),
    events: { emit() {} },
  });
  return { pi, tools };
}

function checkout(name: string) {
  const remote = join(root, `${name}-remote.git`);
  const work = join(root, `${name}-work`);
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["init", "-q", work]);
  execFileSync("git", ["-C", work, "remote", "add", "origin", remote]);
  return { remote, work };
}

const leaseRef = (remote: string, issue: number) =>
  execFileSync("git", ["ls-remote", remote, `refs/heads/swarm/lease/issue-${issue}`], { encoding: "utf8" }).trim();

async function startLead(work: string, issue: number) {
  const { pi, tools } = piStub();
  swarmClaim(pi.api);
  const ctx = fakeCtx({ cwd: work });
  await pi.emit("session_start", { reason: "startup" }, ctx);
  const res = await tools.get("swarm_claim").execute("id", { issue });
  const sha: string = res.details.held[0].sha;
  return {
    sha,
    reload: () => pi.emit("session_shutdown", { reason: "reload" }, ctx),
    quit: () => pi.emit("session_shutdown", { reason: "quit" }, ctx),
  };
}

// What a pi process does with the extension: load it, start a session, quit.
const childScript = `
const { default: ext } = await import(${JSON.stringify(indexUrl)});
const handlers = new Map();
ext({
  on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]),
  registerTool() {}, registerCommand() {},
  exec: async () => ({ code: 0, stdout: "[]", stderr: "" }),
  events: { emit() {} },
});
const ctx = { cwd: process.argv[1], sessionManager: { getSessionId: () => "child" }, model: undefined };
for (const [name, event] of [["session_start", { reason: "startup" }], ["session_shutdown", { reason: "quit" }]])
  for (const h of handlers.get(name) ?? []) await h({ type: name, ...event }, ctx);
`;

function runChild(work: string, env?: NodeJS.ProcessEnv): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript, work], {
      stdio: ["ignore", "ignore", "pipe"],
      ...(env ? { env } : {}),
    });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

test("a subagent that inherits FACTORY_ID leaves the lead's lease alone", async () => {
  const { remote, work } = checkout("inherit");
  const lead = await startLead(work, 1);
  try {
    const child = await runChild(work);
    assert.equal(child.code, 0, `child pi process failed: ${child.stderr}`);
    assert.equal(
      leaseRef(remote, 1),
      `${lead.sha}\trefs/heads/swarm/lease/issue-1`,
      "lead's lease must still be present at the sha its claim returned (child neither renewed nor released it)",
    );
  } finally {
    await lead.quit();
  }
  assert.equal(leaseRef(remote, 1), "", "the lead still releases its own lease on quit");
});

test("a separate process with the same FACTORY_ID (a restart, not a descendant) re-adopts", async () => {
  const { remote, work } = checkout("restart");
  const lead = await startLead(work, 2);
  try {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, FACTORY_ID: "fa", FACTORY_HOME: home };
    const child = await runChild(work, env);
    assert.equal(child.code, 0, `child pi process failed: ${child.stderr}`);
    assert.equal(leaseRef(remote, 2), "", "a restarted factory adopts its lease and gives it back on quit");
  } finally {
    await lead.quit();
  }
});

test("the lead re-adopts its own lease after /reload", async () => {
  const { remote, work } = checkout("reload");
  const first = await startLead(work, 3);
  await first.reload();
  assert.equal(leaseRef(remote, 3), `${first.sha}\trefs/heads/swarm/lease/issue-3`, "reload keeps the lease");
  const { pi } = piStub();
  swarmClaim(pi.api);
  const ctx = fakeCtx({ cwd: work });
  await pi.emit("session_start", { reason: "reload" }, ctx);
  await pi.emit("session_shutdown", { reason: "quit" }, ctx);
  assert.equal(leaseRef(remote, 3), "", "the reloaded session adopted its lease and released it on quit");
});

test.after(() => rmSync(root, { recursive: true, force: true }));
