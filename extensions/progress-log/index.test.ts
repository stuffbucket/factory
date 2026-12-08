import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { publishContext } from "../../lib/telemetry.ts";
import { driveRun, fakePi } from "../../lib/testing.ts";
import { agentLabel, createProgressLog, progressLine } from "./index.ts";

const identity = { factory_id: "test-factory", agent_id: "agent-1" };
const LINE = /^\d\d:\d\d:\d\d (\S+) +(\S+) │ (.+)$/;

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "progress-log-")), "progress.log");

describe("progress-log", () => {
  it("labels the lead and names a subagent by its role prompt and pid", () => {
    assert.equal(agentLabel(true, ["node", "pi"], 7), "lead");
    assert.equal(agentLabel(false, ["node", "pi", "--append-system-prompt", "/tmp/pi-subagent-x/prompt-fast.md", "Task: x"], 42), "fast/42");
    assert.equal(agentLabel(false, ["node", "pi", "-p"], 42), "sub/42");
  });

  it("formats time, agent and the telemetry _msg on one line", () => {
    const line = progressLine({ _time: "2026-12-08T09:41:52.123Z", _msg: "startright#17 │ turn_start 7" }, "fast/42");
    const m = LINE.exec(line.trimEnd());
    assert.ok(m, line);
    assert.equal(m[1], "fast/42");
    assert.equal(m[2], "startright#17");
    assert.equal(m[3], "turn_start 7");
    assert.ok(line.endsWith("\n") && !line.slice(0, -1).includes("\n"));
  });

  it("appends a line per event from lead and subagent into one file, without content", async () => {
    const file = tmpFile();
    const lead = fakePi();
    createProgressLog({ file, agent: "lead", identity })(lead.api);
    await driveRun(lead, { toolError: true });
    const sub = fakePi();
    createProgressLog({ file, agent: "fast/42", identity })(sub.api);
    publishContext(sub.events, { issues: [17] });
    await sub.emit("turn_start", { turnIndex: 0, timestamp: Date.now() });

    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    const parsed = lines.map((l) => LINE.exec(l));
    assert.ok(parsed.every(Boolean), lines.join("\n"));
    const msgs = parsed.map((m) => `${m![1]} ${m![2]} ${m![3]}`);
    assert.ok(msgs.includes("lead test-factory tool_end bash error 42ms"), msgs.join("\n"));
    assert.ok(msgs.includes("lead test-factory turn_start 1"));
    assert.equal(msgs.at(-1), "fast/42 test-factory#17 turn_start 0");
    assert.ok(!lines.some((l) => /echo hello|command not found/.test(l)), "no prompt or tool content");
  });

  it("never throws into pi when the file cannot be written", async () => {
    const pi = fakePi();
    createProgressLog({ file: "/nonexistent-dir/progress.log", agent: "lead", identity })(pi.api);
    await driveRun(pi);
  });
});
