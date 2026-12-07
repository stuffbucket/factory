import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { droppedCounts, publishContext, publishTelemetry, recordDropped, resetDropped } from "../../lib/telemetry.ts";
import { captureServer, deadUrl, driveRun, fakePi, type CaptureServer } from "../../lib/testing.ts";
import { createTelemetryMetrics } from "./index.ts";
import { Registry, renderLabels } from "./registry.ts";

const identity = { factory_id: "test-factory", agent_id: "agent-1", parent_agent_id: "lead-0", run: "run-1" };

/** Parse Prometheus text into {name, labels, value, ts} samples. */
function parse(body: string) {
  return body
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})? (\S+) (\d+)$/.exec(line);
      assert.ok(m, `bad line: ${line}`);
      const labels: Record<string, string> = {};
      for (const kv of (m[3] ?? "").matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) labels[kv[1]!] = kv[2]!;
      return { name: m[1]!, labels, value: Number(m[4] === "+Inf" ? Infinity : m[4]), ts: Number(m[5]) };
    });
}

/** Latest sample of the first series matching `name` and `labels`. */
function find(samples: ReturnType<typeof parse>, name: string, labels: Record<string, string> = {}) {
  return samples
    .filter((s) => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))
    .sort((a, b) => b.ts - a.ts)[0];
}

describe("telemetry-metrics", () => {
  let server: CaptureServer;
  beforeEach(async () => {
    resetDropped();
    server = await captureServer();
  });
  afterEach(() => server.close());

  it("escapes label values and omits empty ones", () => {
    assert.equal(renderLabels({ b: 'x"y\\z\nw', a: "1", c: undefined, d: "" }), '{a="1",b="x\\"y\\\\z\\nw"}');
  });

  it("renders cumulative histogram buckets", () => {
    const r = new Registry();
    r.observe("h", {}, 0.2, [0.1, 1]);
    r.observe("h", {}, 5, [0.1, 1]);
    const s = parse(r.render({}, 1000));
    assert.equal(find(s, "h_bucket", { le: "0.1" })!.value, 0);
    assert.equal(find(s, "h_bucket", { le: "1" })!.value, 1);
    assert.equal(find(s, "h_bucket", { le: "+Inf" })!.value, 2);
    assert.equal(find(s, "h_sum")!.value, 5.2);
    assert.equal(find(s, "h_count")!.value, 2);
  });

  it("announces each new series with a zero sample until a push succeeds", () => {
    const r = new Registry();
    r.inc("c", { k: "v" }, 3);
    const first = r.renderWithFresh({}, Date.now() + 5);
    const lines = parse(first.body);
    assert.equal(lines.length, 2);
    assert.equal(lines[0]!.value, 0);
    assert.ok(lines[0]!.ts < lines[1]!.ts);
    assert.equal(lines[1]!.value, 3);
    // Not committed (push failed): zero sample is resent.
    assert.equal(parse(r.render({}, Date.now() + 10)).length, 2);
    r.commit(first.fresh);
    r.inc("c", { k: "v" });
    const after = parse(r.render({}, Date.now() + 20));
    assert.equal(after.length, 1);
    assert.equal(after[0]!.value, 4);
  });

  it("pushes Prometheus text with identity labels after a run", async () => {
    const pi = fakePi();
    createTelemetryMetrics({ url: server.url, identity, intervalMs: 60_000 })(pi.api);
    await driveRun(pi, { toolError: true });
    await pi.emit("session_shutdown", { reason: "quit" });

    assert.ok(server.requests.length >= 2, "expected start + settle/shutdown pushes");
    for (const r of server.requests) {
      assert.equal(r.method, "POST");
      assert.equal(r.url, "/api/v1/import/prometheus");
    }
    const last = parse(server.requests.at(-1)!.body);
    for (const s of last) {
      assert.equal(s.labels.factory_id, "test-factory");
      assert.equal(s.labels.agent_id, "agent-1");
      assert.equal(s.labels.parent_agent_id, "lead-0");
      assert.ok(Math.abs(s.ts - Date.now()) < 60_000);
      if (s.name !== "factory_agent_info") {
        assert.equal(s.labels.session_id, undefined, `${s.name} carries session_id`);
        assert.equal(s.labels.run, undefined, `${s.name} carries run`);
        assert.equal(s.labels.issue, undefined, `${s.name} carries issue`);
      }
    }
    const model = "local/claude-haiku-5-5";
    assert.equal(find(last, "factory_turns_total", { outcome: "completed" })!.value, 2);
    assert.equal(find(last, "factory_tool_calls_total", { tool: "bash", outcome: "error" })!.value, 1);
    assert.equal(find(last, "factory_tool_duration_seconds_count", { tool: "bash" })!.value, 1);
    assert.equal(find(last, "factory_tool_duration_seconds_sum", { tool: "bash" })!.value, 0.042);
    assert.equal(find(last, "factory_llm_tokens_total", { model, kind: "input" })!.value, 2400);
    assert.equal(find(last, "factory_llm_tokens_total", { model, kind: "output" })!.value, 160);
    assert.equal(find(last, "factory_llm_tokens_total", { model, kind: "cache_read" })!.value, 600);
    assert.equal(find(last, "factory_llm_tokens_total", { model, kind: "cache_write" })!.value, 100);
    assert.ok(Math.abs(find(last, "factory_llm_cost_usd_total", { model })!.value - 0.00338) < 1e-9);
    assert.equal(find(last, "factory_agent_runs_total", { outcome: "completed" })!.value, 1);
    assert.equal(find(last, "factory_agent_run_duration_seconds_count", { outcome: "completed" })!.value, 1);
    assert.equal(find(last, "factory_errors_total", { kind: "tool" })!.value, 1);
    assert.equal(find(last, "factory_telemetry_dropped_total", { signal: "logs" })!.value, 0);
    assert.equal(find(last, "factory_up")!.value, 0, "shutdown push marks the agent down");
    const info = find(last, "factory_agent_info")!;
    assert.equal(info.labels.session_id, "sess-test-1");
    assert.equal(info.labels.model, model);
    assert.equal(info.labels.run, "run-1");
    assert.equal(info.labels.issue, undefined, "no issue label while no lease is held");

    const first = parse(server.requests[0]!.body);
    assert.equal(find(first, "factory_up")!.value, 1);
  });

  it("factory_agent_info carries the held issues, and counters still do not", async () => {
    const pi = fakePi();
    createTelemetryMetrics({ url: server.url, identity, intervalMs: 60_000 })(pi.api);
    publishContext(pi.events, { issues: [23, 17] });
    publishTelemetry(pi.events, { event: "lease_acquired", msg: "lease_acquired #17", fields: {}, counter: { name: "factory_lease_events_total", labels: { kind: "acquired" } } });
    await pi.emit("session_shutdown", { reason: "quit" });
    const last = parse(server.requests.at(-1)!.body);
    const info = find(last, "factory_agent_info")!;
    assert.equal(info.labels.issue, "17,23");
    assert.equal(info.labels.run, "run-1");
    const lease = find(last, "factory_lease_events_total", { kind: "acquired" })!;
    assert.equal(lease.value, 1);
    assert.equal(lease.labels.run, undefined);
    assert.equal(lease.labels.issue, undefined);

    publishContext(pi.events, { issues: [] });
    await pi.emit("session_shutdown", { reason: "quit" });
    assert.equal(find(parse(server.requests.at(-1)!.body), "factory_agent_info")!.labels.issue, undefined);
  });

  it("counts the counter on a fact published on factory:telemetry, with identity labels", async () => {
    const pi = fakePi();
    createTelemetryMetrics({ url: server.url, identity, intervalMs: 60_000 })(pi.api);
    const fact = {
      event: "skill_loaded",
      msg: "skill_loaded s SKILL.md read",
      fields: {},
      counter: { name: "factory_skill_loads_total", labels: { skill: "s", file: "SKILL.md", via: "read", agent_id: "evil" } },
    };
    publishTelemetry(pi.events, fact);
    publishTelemetry(pi.events, fact);
    await pi.emit("session_shutdown", { reason: "quit" });

    const s = find(parse(server.requests.at(-1)!.body), "factory_skill_loads_total", { skill: "s", file: "SKILL.md", via: "read" })!;
    assert.equal(s.value, 2);
    assert.equal(s.labels.factory_id, "test-factory");
    assert.equal(s.labels.agent_id, "agent-1");
  });

  it("reports drops recorded by other telemetry extensions", async () => {
    recordDropped("logs", 7);
    const pi = fakePi();
    createTelemetryMetrics({ url: server.url, identity, intervalMs: 60_000 })(pi.api);
    await pi.emit("session_shutdown", { reason: "quit" });
    assert.equal(find(parse(server.requests.at(-1)!.body), "factory_telemetry_dropped_total", { signal: "logs" })!.value, 7);
  });

  it("pushes on the interval", async () => {
    const pi = fakePi();
    createTelemetryMetrics({ url: server.url, identity, intervalMs: 30 })(pi.api);
    await pi.emit("agent_start", {});
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(server.requests.length >= 2, `only ${server.requests.length} pushes`);
    await pi.emit("session_shutdown", { reason: "quit" });
  });

  it("endpoint down: never throws, counts failed pushes", async () => {
    const pi = fakePi();
    createTelemetryMetrics({ url: await deadUrl(), identity, intervalMs: 60_000, timeoutMs: 500 })(pi.api);
    await assert.doesNotReject(async () => {
      await driveRun(pi);
      await pi.emit("session_shutdown", { reason: "quit" });
    });
    assert.ok(droppedCounts().metrics >= 1);
  });

  it("malformed events do not throw and handlers return nothing", async () => {
    const pi = fakePi();
    createTelemetryMetrics({ url: server.url, identity, intervalMs: 60_000 })(pi.api);
    for (const name of pi.handlers.keys()) {
      const out = await pi.emit(name, {}, undefined as unknown as object);
      assert.deepEqual(out, [undefined]);
    }
  });
});
