import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fakePi } from "../../lib/testing.ts";
import { renderConventions } from "../runtime-conventions/index.ts";
import factoryContext from "./index.ts";

const tmp = mkdtempSync(join(tmpdir(), "factory-context-"));
const agentDir = join(tmp, "agent");
mkdirSync(join(agentDir, "agents"), { recursive: true });
writeFileSync(join(agentDir, "agents", "fast.md"), "---\nname: fast\ndescription: d\nmodel: maximal/m:low\n---\nbody\n");
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(tmp, { recursive: true, force: true });
});

const BASE = "BASE PROMPT";
const SKILLS = [{ name: "lead-mode", filePath: "/s/lead-mode/SKILL.md", baseDir: "/s/lead-mode", disableModelInvocation: false }];
const inputs = { sessionDir: "/s/dir", sessionFile: undefined as string | undefined, leadModeSkill: SKILLS[0]!.filePath };

interface Opts {
  mode?: string;
  idle?: boolean;
  sessionFile?: string;
  commands?: unknown[];
}

function setup(opts: Opts = {}) {
  const fake = fakePi();
  const sent: { message: any; options: any }[] = [];
  const state = { prompt: BASE, idle: opts.idle ?? true, running: Promise.resolve() };
  const commands = new Map<string, any>();
  Object.assign(fake.api, {
    registerCommand: (name: string, c: any) => void commands.set(name, c),
    getCommands: () => opts.commands ?? [],
    getAllTools: () => [{ name: "subagent", sourceInfo: { path: "/r/vendor/pi-subagent/index.ts" } }],
    getThinkingLevel: () => "medium",
    sendMessage: (message: any, options: any) => void sent.push({ message, options }),
  });
  factoryContext(fake.api);
  const notes: string[] = [];
  const calls = { abort: 0, waitForIdle: 0 };
  const ctx = {
    mode: opts.mode ?? "tui",
    cwd: "/work",
    model: { provider: "maximal", id: "m" },
    isIdle: () => state.idle,
    getSystemPrompt: () => state.prompt,
    getSystemPromptOptions: () => ({ cwd: "/work", skills: SKILLS }),
    sessionManager: {
      buildContextEntries: () => [],
      getSessionDir: () => inputs.sessionDir,
      getSessionFile: () => opts.sessionFile,
      getSessionId: () => "sess-1",
    },
    ui: { notify: (text: string) => void notes.push(text) },
    waitForIdle: async () => {
      calls.waitForIdle++;
      await state.running;
    },
    abort: () => void calls.abort++,
  };
  const run = (args = "") => commands.get("factory-context").handler(args, ctx);
  const startRun = async (skills: unknown = SKILLS) => {
    await fake.emit("before_agent_start", { systemPrompt: BASE, systemPromptOptions: { skills } }, ctx);
    await fake.emit("agent_start", {}, ctx);
  };
  return { fake, sent, state, notes, calls, ctx, run, startRun, commands };
}

const withConventions = () => `${BASE}\n\n${renderConventions(inputs).trim()}\n`;

describe("factory-context", () => {
  test("registers one command and three handlers", () => {
    const { commands, fake } = setup();
    assert.deepEqual([...commands.keys()], ["factory-context"]);
    assert.deepEqual([...fake.handlers.keys()].sort(), ["agent_start", "before_agent_start", "session_start"]);
  });

  test("a run's prompt is remembered after the prompt resets to base", async () => {
    const t = setup();
    t.state.prompt = withConventions();
    await t.startRun();
    t.state.prompt = BASE;
    await t.run();
    assert.match(t.notes[0]!, /conventions {2}present, \d+ chars of a \d+-char prompt \(last-run\)/);
  });

  test("the conventions are matched with the run's own lead-mode path", async () => {
    const t = setup();
    t.state.prompt = withConventions();
    await t.startRun([]);
    await t.run();
    assert.match(t.notes[0]!, /conventions {2}absent from the last run's prompt/);
  });

  test("session_start forgets an earlier run", async () => {
    const t = setup();
    t.state.prompt = withConventions();
    await t.startRun();
    await t.fake.emit("session_start", { reason: "new" }, t.ctx);
    await t.run();
    assert.match(t.notes[0]!, /conventions {2}unknown \(no agent run/);
  });

  test("while a run is in flight the live prompt is reported without being remembered", async () => {
    const t = setup({ idle: false });
    t.state.prompt = withConventions();
    await t.run();
    assert.match(t.notes[0]!, /\(live\)/);
    t.state.idle = true;
    await t.run();
    assert.match(t.notes[1]!, /conventions {2}unknown/);
  });

  test("json mode sends the report as a hidden message and writes nothing else", async () => {
    const t = setup({ mode: "json" });
    await t.run();
    assert.equal(t.notes.length, 0);
    const { message } = t.sent[0]!;
    assert.equal(message.customType, "factory-context");
    assert.equal(message.display, false);
    assert.equal(message.content, "factory-context report");
    assert.equal(message.details.report.schema, 1);
    assert.equal(message.details.report.model.id, "maximal/m");
    assert.equal(message.details.report.model.thinking, "medium");
    assert.match(message.details.text, /^factory-context {2}json {2}session=ephemeral/m);
    assert.deepEqual(message.details.report.agents.value, [{ name: "fast", model: "maximal/m:low" }]);
    assert.deepEqual(message.details.report.extensions.observed, ["pi-subagent"]);
  });

  test("json mode with --json still carries the text form", async () => {
    const t = setup({ mode: "json" });
    await t.run("--json");
    assert.match(t.sent[0]!.message.details.text, /^factory-context /);
  });

  test("tui mode notifies the text, or parseable JSON with --json", async () => {
    const t = setup();
    await t.run();
    assert.match(t.notes[0]!, /^factory-context {2}tui /);
    await t.run("--json");
    assert.equal(JSON.parse(t.notes[1]!).schema, 1);
    assert.equal(t.sent.length, 0);
  });

  test("print mode writes to stderr", async () => {
    const t = setup({ mode: "print" });
    const writes: string[] = [];
    const real = process.stderr.write;
    process.stderr.write = ((s: string) => (writes.push(s), true)) as typeof process.stderr.write;
    try {
      await t.run();
    } finally {
      process.stderr.write = real;
    }
    assert.match(writes.join(""), /^factory-context {2}print /);
    assert.equal(t.notes.length, 0);
  });

  test("a bad argument is reported through the same channel", async () => {
    const t = setup();
    await t.run("--bogus");
    assert.match(t.notes[0]!, /unknown argument --bogus/);
  });

  test("--probe is refused when the session has a file", async () => {
    const t = setup({ mode: "json", sessionFile: "/s/dir/a.jsonl" });
    await t.run("--probe");
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0]!.message.customType, "factory-context");
    assert.match(t.sent[0]!.message.details.text, /--probe needs an ephemeral session/);
    assert.equal(t.calls.waitForIdle, 0);
  });

  test("--probe in an ephemeral session triggers a turn, samples its prompt, and aborts it", async () => {
    const t = setup({ mode: "json" });
    let probeOptions: unknown;
    (t.fake.api as any).sendMessage = (message: any, options: any) => {
      t.sent.push({ message, options });
      if (message.customType !== "factory-context-probe") return;
      probeOptions = options;
      t.state.prompt = withConventions();
      t.state.running = t.startRun();
    };
    await t.run("--probe");
    assert.deepEqual(probeOptions, { triggerTurn: true });
    assert.equal(t.calls.abort, 1);
    assert.equal(t.calls.waitForIdle, 1);
    const report = t.sent.at(-1)!.message.details.report;
    assert.equal(report.conventions.value.at, "probe");
    assert.equal(report.conventions.value.present, true);

    await t.startRun();
    assert.equal(t.calls.abort, 1, "an ordinary run after the probe is not aborted");
  });

  test("issues come from lease events, and only when swarm-claim is lead here", async () => {
    const saved = { FACTORY_ID: process.env.FACTORY_ID, FACTORY_LEAD: process.env.FACTORY_LEAD };
    const t = setup({ commands: [{ name: "swarm-claim", source: "extension", sourceInfo: { path: "/r/extensions/swarm-claim/index.ts" } }] });
    try {
      process.env.FACTORY_ID = "fa";
      process.env.FACTORY_LEAD = `fa@${process.pid}`;
      const lease = (name: string, issue: unknown) => t.fake.events.emit(`swarm:lease-${name}`, { issue });
      lease("acquired", 49);
      lease("renewed", 48);
      lease("acquired", 50);
      lease("released", 50);
      lease("lost", "oops");
      lease("acquired", undefined);
      await t.run();
      assert.match(t.notes[0]!, /issues=#48,#49$/m);
      process.env.FACTORY_LEAD = "fa@1";
      await t.run();
      assert.match(t.notes[1]!, /issues=unknown/);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
