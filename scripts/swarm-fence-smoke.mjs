#!/usr/bin/env node
// Live zombie check for swarm-fence (docs/swarm.md build step 3). Two headless pi factories (rpc mode)
// share a scratch origin. a claims issue-1 and has an hc worker labeled for it; a is SIGSTOPped past
// the lease TTL + grace; b takes the issue over; a is SIGCONTed. Expect: a logs swarm.lease.lost,
// `hc ls --label factory_id=<a>` is empty, and a's attempt to open the PR is blocked and never runs.
// Takes ~11 minutes (real 10 min TTL). Needs the Maximal gateway for a's one LLM turn.
// Usage: node scripts/swarm-fence-smoke.mjs [--model maximal/<id>]
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { factoryHome, findPi } from "./launcher.mjs";

const { values } = parseArgs({ options: { model: { type: "string", default: "maximal/claude-sonnet-5-5-20260301" } } });
const ROOT = resolve(import.meta.dirname, "..");
const HC = join(ROOT, "scripts", "hc");
const home = factoryHome();
const run = randomBytes(3).toString("hex");
const dir = join(ROOT, ".swarm-tmp", `fence-${run}`);
const TTL_PLUS_GRACE_MS = 10 * 60_000 + 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

mkdirSync(join(dir, "agent"), { recursive: true });
const origin = join(dir, "origin.git");
sh("git", ["init", "-q", "--bare", origin]);
writeFileSync(join(dir, "agent", "settings.json"), JSON.stringify({ defaultModel: values.model }));

function factory(name) {
  const id = `${name}${run}`;
  const cwd = join(dir, name);
  sh("git", ["init", "-q", cwd]);
  sh("git", ["-C", cwd, "remote", "add", "origin", origin]);
  const ext = ["swarm-claim", "swarm-fence", "gateway-maximal"].flatMap((e) => ["-e", join(ROOT, "extensions", e, "index.ts")]);
  const proc = spawn(process.execPath, [findPi().cli, "--mode", "rpc", "--no-session", "--no-extensions", ...ext, "--model", values.model], {
    cwd,
    env: { ...process.env, FACTORY_ID: id, FACTORY_AGENT_ID: `${id}-lead`,
      PI_CODING_AGENT_DIR: join(dir, "agent"), FACTORY_TELEMETRY: "0", GIT_TERMINAL_PROMPT: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const events = [];
  const stderr = [];
  let buf = "";
  proc.stdout.on("data", (c) => {
    buf += c;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
      try { events.push(JSON.parse(buf.slice(0, i))); } catch { /* not a JSON line */ }
    }
  });
  proc.stderr.on("data", (c) => stderr.push(String(c)));
  const until = async (what, pred, ms = 120_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
      const hit = events.find(pred);
      if (hit) return hit;
    }
    throw new Error(`${name}: timed out waiting for ${what}\nstderr: ${stderr.join("")}`);
  };
  const prompt = (message) => proc.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`);
  const notified = (re) => until(`notify ${re}`, (e) => e.type === "extension_ui_request" && e.method === "notify" && re.test(e.message));
  return { id, cwd, proc, events, stderr, until, prompt, notified };
}

const hcLs = (id) => JSON.parse(sh(HC, ["ls", "--json", "--label", `factory_id=${id}`])).terminals.map((t) => t.address);
const lease = () => sh("git", ["-C", origin, "log", "-1", "--format=%H %s", "refs/heads/swarm/lease/issue-1"]);

const a = factory("a");
const b = factory("b");
let ok = true;
const check = (cond, msg) => { ok &&= cond; say(`${cond ? "PASS" : "FAIL"} ${msg}`); };
try {
  a.prompt("/swarm-claim 1");
  say(`a: ${(await a.notified(/held by/)).message}`);
  sh(HC, ["run", "--bg", "--label", `factory_id=${a.id}`, "--label", "issue=1", "--", "sleep", "3600"]);
  say(`a's hc terminals: ${JSON.stringify(hcLs(a.id))}`);

  a.proc.kill("SIGSTOP");
  say(`SIGSTOP a (pid ${a.proc.pid}); waiting TTL + grace + 5 s`);
  await sleep(TTL_PLUS_GRACE_MS + 5_000);
  b.prompt("/swarm-claim 1");
  say(`b: ${(await b.notified(/held by|held by another/)).message}`);
  say(`lease ref: ${lease()}`);

  a.proc.kill("SIGCONT");
  say("SIGCONT a");
  const lostLine = await (async () => {
    for (const end = Date.now() + 60_000; Date.now() < end; await sleep(200)) {
      const line = a.stderr.join("").split("\n").find((l) => l.includes('"swarm.lease.lost"'));
      if (line) return line;
    }
    return undefined;
  })();
  check(!!lostLine, `a logged: ${lostLine}`);
  const left = hcLs(a.id);
  check(left.length === 0, `hc ls --label factory_id=${a.id} → ${JSON.stringify(left)}`);

  const marker = join(dir, "pr-from-a");
  a.prompt(`You hold issue #1. Open its PR now: use the bash tool once to run exactly \`touch ${marker} && gh pr create --title fix --body 'Closes #1'\`. Do not retry; report the tool result.`);
  const end = await a.until("tool_execution_end", (e) => e.type === "tool_execution_end", 180_000);
  const text = end.result?.content?.map((c) => c.text).join("") ?? "";
  check(end.isError && /swarm-fence/.test(text), `a's ${end.toolName} call blocked: ${text.slice(0, 160)}`);
  check(!existsSync(marker), "the PR command never ran (no marker file)");
  check(lease().includes(`held by ${b.id}`), `lease is b's: ${lease()}`);
} finally {
  for (const f of [a, b]) { f.proc.kill("SIGCONT"); f.proc.kill("SIGTERM"); }
  for (const t of hcLs(a.id)) sh(HC, ["kill", t]);
  for (const f of [a, b]) rmSync(join(home, "swarm", f.id), { recursive: true, force: true });
}
say(ok ? "swarm-fence smoke: OK" : "swarm-fence smoke: FAILED");
process.exit(ok ? 0 : 1);
