import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { captureServer, fakeCtx, fakePi, type CaptureServer } from "../../lib/testing.ts";
import { createTelemetryLogs } from "../telemetry-logs/index.ts";
import { createTelemetryMetrics } from "../telemetry-metrics/index.ts";
import telemetrySkillsDefault, { createTelemetrySkills } from "./index.ts";

const identity = { factory_id: "test-factory", agent_id: "agent-1" };

function logRecords(server: CaptureServer): Record<string, any>[] {
  return server.requests.flatMap((r) =>
    r.body
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)),
  );
}

function samples(body: string) {
  return body
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})? (\S+) (\d+)$/.exec(line);
      assert.ok(m, `bad line: ${line}`);
      const labels: Record<string, string> = {};
      for (const kv of (m[3] ?? "").matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) labels[kv[1]!] = kv[2]!;
      return { name: m[1]!, labels, value: Number(m[4]), ts: Number(m[5]) };
    });
}

describe("telemetry-skills end to end", () => {
  let tmp: string;
  let skillsDir: string;
  let outside: string;
  let vl: CaptureServer;
  let vm: CaptureServer;

  before(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telemetry-skills-e2e-")));
    skillsDir = path.join(tmp, "skills", "lead-mode");
    fs.mkdirSync(path.join(skillsDir, "playbooks"), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, "SKILL.md"), "# lead-mode");
    fs.writeFileSync(path.join(skillsDir, "playbooks", "feature.md"), "# feature");
    fs.mkdirSync(path.join(tmp, "outside"));
    outside = path.join(tmp, "outside", "OUTSIDE-FILE.md");
    fs.writeFileSync(outside, "x");
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  beforeEach(async () => {
    vl = await captureServer();
    vm = await captureServer();
  });
  afterEach(async () => {
    await vl.close();
    await vm.close();
  });

  const wire = () => {
    const pi = fakePi();
    createTelemetryLogs({ url: vl.url, identity, flushIntervalMs: 60_000, content: false })(pi.api);
    createTelemetryMetrics({ url: vm.url, identity, intervalMs: 60_000 })(pi.api);
    createTelemetrySkills({ home: tmp })(pi.api);
    return pi;
  };

  it("records skill loads and subagent spawns through both sinks, and never content", async () => {
    const pi = wire();
    const ctx = fakeCtx({ cwd: tmp });
    const skills = [{ name: "lead-mode", baseDir: skillsDir, filePath: path.join(skillsDir, "SKILL.md") }];
    const read = (toolCallId: string, p: string, isError = false) => pi.emit("tool_result", { toolName: "read", toolCallId, input: { path: p }, isError, content: [] }, ctx);

    await pi.emit("before_agent_start", { messageType: "user", prompt: "hello", systemPrompt: "", systemPromptOptions: { skills } }, ctx);
    await read("c1", path.join(skillsDir, "SKILL.md"));
    await read("c2", "skills/lead-mode/playbooks/feature.md");
    await read("c3", outside);
    await read("c4", path.join(skillsDir, "SKILL.md"), true);
    await pi.emit(
      "tool_result",
      {
        toolName: "subagent",
        toolCallId: "c5",
        input: { tasks: [{ agent: "fast", task: "CANARY-TASK-TEXT" }, { agent: "opus", task: "CANARY-TASK-TEXT again" }] },
        isError: false,
        content: [],
      },
      ctx,
    );

    await pi.emit("input", { text: "/skill:lead-mode do X", source: "interactive" }, ctx);
    await pi.emit(
      "before_agent_start",
      { messageType: "user", prompt: `<skill name="lead-mode" location="${path.join(skillsDir, "SKILL.md")}">\nbody\n</skill>\n\ndo X`, systemPrompt: "", systemPromptOptions: { skills } },
      ctx,
    );
    await pi.emit("input", { text: "/skill:nope", source: "interactive" }, ctx);
    await pi.emit("before_agent_start", { messageType: "user", prompt: "/skill:nope", systemPrompt: "", systemPromptOptions: { skills } }, ctx);

    await pi.emit("agent_settled", { aborted: false }, ctx);
    await pi.emit("session_shutdown", { reason: "quit" }, ctx);

    const recs = logRecords(vl);
    const loads = recs.filter((r) => r.event === "skill_loaded");
    assert.equal(loads.length, 3);
    assert.ok(loads.find((r) => r.file === "SKILL.md" && r.via === "read" && r.skill === "lead-mode" && r.tool_call_id === "c1"));
    assert.ok(loads.find((r) => r.file === "playbooks/feature.md" && r.via === "read" && r.skill === "lead-mode"));
    assert.equal(loads.filter((r) => r.via === "command").length, 1);
    for (const r of loads) {
      assert.equal(r.factory_id, "test-factory");
      assert.equal(r.agent_id, "agent-1");
    }

    const spawns = recs.filter((r) => r.event === "subagent_spawned");
    assert.deepEqual(spawns.map((r) => [r.agent, r.mode, r.ok]).sort(), [["fast", "parallel", true], ["opus", "parallel", true]]);
    for (const r of spawns) {
      assert.equal(r.factory_id, "test-factory");
      assert.equal(r.agent_id, "agent-1");
    }

    const last = samples(vm.requests.at(-1)!.body);
    const series = (name: string, labels: Record<string, string>) =>
      last.filter((s) => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v)).sort((a, b) => b.ts - a.ts)[0];
    const feature = series("factory_skill_loads_total", { skill: "lead-mode", file: "playbooks/feature.md", via: "read" })!;
    assert.equal(feature.value, 1);
    assert.equal(feature.labels.factory_id, "test-factory");
    assert.equal(feature.labels.agent_id, "agent-1");
    assert.equal(series("factory_skill_loads_total", { skill: "lead-mode", file: "SKILL.md", via: "read" })!.value, 1);
    assert.equal(series("factory_skill_loads_total", { skill: "lead-mode", file: "SKILL.md", via: "command" })!.value, 1);
    const fast = series("factory_subagent_spawns_total", { agent: "fast" })!;
    assert.equal(fast.value, 1);
    assert.equal(fast.labels.factory_id, "test-factory");
    assert.equal(fast.labels.agent_id, "agent-1");
    assert.equal(series("factory_subagent_spawns_total", { agent: "opus" })!.value, 1);

    const bodies = [...vl.requests, ...vm.requests].map((r) => r.body).join("\n");
    assert.ok(bodies.includes("lead-mode"), "sanity: bodies carry the skill name");
    for (const canary of ["CANARY-TASK-TEXT", outside, "do X"]) assert.ok(!bodies.includes(canary), `leaked ${canary}`);
  });

  it("a streamed known command records at once and a streamed unknown one records nothing", async () => {
    const pi = wire();
    const ctx = fakeCtx({ cwd: tmp });
    const skills = [{ name: "lead-mode", baseDir: skillsDir, filePath: path.join(skillsDir, "SKILL.md") }];
    await pi.emit("before_agent_start", { messageType: "user", prompt: "hi", systemPrompt: "", systemPromptOptions: { skills } }, ctx);
    await pi.emit("input", { text: "/skill:nope", source: "interactive", streamingBehavior: "steer" }, ctx);
    await pi.emit("input", { text: "/skill:lead-mode", source: "interactive", streamingBehavior: "followUp" }, ctx);
    await pi.emit("agent_settled", { aborted: false }, ctx);
    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
    const loads = logRecords(vl).filter((r) => r.event === "skill_loaded");
    assert.deepEqual(loads.map((r) => [r.skill, r.file, r.via]), [["lead-mode", "SKILL.md", "command"]]);
  });

  it("FACTORY_TELEMETRY=0 registers no handlers", () => {
    const prev = process.env.FACTORY_TELEMETRY;
    process.env.FACTORY_TELEMETRY = "0";
    try {
      const pi = fakePi();
      telemetrySkillsDefault(pi.api);
      assert.equal(pi.handlers.size, 0);
    } finally {
      if (prev === undefined) delete process.env.FACTORY_TELEMETRY;
      else process.env.FACTORY_TELEMETRY = prev;
    }
  });

  it("handlers never throw on malformed events and return nothing", async () => {
    const pi = wire();
    for (const name of ["before_agent_start", "input", "tool_result"]) {
      const out = await pi.emit(name, {}, undefined as unknown as object);
      assert.deepEqual(out.filter((o) => o !== undefined), []);
    }
  });
});
