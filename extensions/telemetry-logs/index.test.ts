import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { droppedCounts, publishContext, publishTelemetry, resetDropped } from "../../lib/telemetry.ts";
import { captureServer, deadUrl, driveRun, fakePi, type CaptureServer } from "../../lib/testing.ts";
import { createTelemetryLogs, insertUrl, LogShipper } from "./index.ts";

const identity = { factory_id: "test-factory", agent_id: "agent-1", run: "run-1", herdr_terminal: "term-9" };

function records(server: CaptureServer): Record<string, any>[] {
  return server.requests.flatMap((r) =>
    r.body
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)),
  );
}

describe("telemetry-logs", () => {
  let server: CaptureServer;
  beforeEach(async () => {
    resetDropped();
    server = await captureServer();
  });
  afterEach(() => server.close());

  it("builds the jsonline insert URL with stream/msg/time params", () => {
    const u = new URL(insertUrl("http://127.0.0.1:9428"));
    assert.equal(u.pathname, "/insert/jsonline");
    assert.equal(u.searchParams.get("_stream_fields"), "factory_id,agent_id");
    assert.equal(u.searchParams.get("_msg_field"), "_msg");
    assert.equal(u.searchParams.get("_time_field"), "_time");
  });

  it("ships a run as JSON lines with identity, tool, usage and no content by default", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000, content: false })(pi.api);
    await driveRun(pi, { toolError: true });
    await pi.emit("session_shutdown", { reason: "quit" });

    assert.ok(server.requests.length >= 1);
    const req = server.requests[0]!;
    assert.equal(req.method, "POST");
    assert.ok(req.url.startsWith("/insert/jsonline?"));
    assert.equal(req.headers["content-type"], "application/stream+json");

    const recs = records(server);
    const events = recs.map((r) => r.event);
    for (const e of ["session_start", "agent_start", "turn_start", "llm_response", "tool_start", "tool_end", "turn_end", "agent_settled", "session_shutdown"]) {
      assert.ok(events.includes(e), `missing ${e}`);
    }
    for (const r of recs) {
      assert.equal(r.factory_id, "test-factory");
      assert.equal(r.agent_id, "agent-1");
      assert.equal(r.herdr_terminal, "term-9");
      assert.equal(r.run, "run-1");
      assert.equal(r.session_id, "sess-test-1");
      assert.ok(typeof r._msg === "string" && r._msg.startsWith("test-factory │ "), r._msg);
      assert.ok(["info", "warn", "error"].includes(r.level));
      assert.equal("issue" in r, false);
      assert.ok(!Number.isNaN(Date.parse(r._time)));
    }

    const tool = recs.find((r) => r.event === "tool_end")!;
    assert.equal(tool.tool, "bash");
    assert.equal(tool.level, "warn");
    assert.equal(tool._msg, "test-factory │ tool_end bash error 42ms");
    assert.equal(tool.ok, false);
    assert.equal(tool.outcome, "error");
    assert.equal(tool.duration_ms, 42);
    assert.equal(tool.turn_index, 0);
    assert.match(tool.error, /command not found/);

    const llm = recs.find((r) => r.event === "llm_response")!;
    assert.equal(llm.model, "local/claude-haiku-5-5");
    assert.equal(llm.input_tokens, 1200);
    assert.equal(llm.output_tokens, 80);
    assert.equal(llm.cache_read_tokens, 300);
    assert.equal(llm.cost_usd, 0.00169);
    assert.equal(llm.stop_reason, "toolUse");
    assert.equal(llm.level, "info");
    assert.ok(llm.latency_ms >= 750);

    const all = JSON.stringify(recs);
    assert.ok(!all.includes("secret prompt"), "prompt leaked");
    assert.ok(!all.includes("secret-arg"), "tool args leaked");
    assert.ok(!all.includes("secret answer"), "assistant text leaked");
  });

  it("includes content only when opted in", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000, content: true })(pi.api);
    await driveRun(pi);
    await pi.emit("session_shutdown", { reason: "quit" });
    const all = JSON.stringify(records(server));
    assert.ok(all.includes("secret prompt"));
    assert.ok(all.includes("secret-arg"));
  });

  it("batches: flushes at batchSize, not per event", async () => {
    const shipper = new LogShipper(insertUrl(server.url), { flushIntervalMs: 60_000, batchSize: 5, maxQueue: 100, timeoutMs: 2000, backoffMs: 0 });
    for (let i = 0; i < 4; i++) shipper.push({ i });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(server.requests.length, 0, "flushed before batch size");
    shipper.push({ i: 4 });
    await shipper.flush();
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0]!.body.trim().split("\n").length, 5);
    await shipper.close();
  });

  it("flushes on the interval timer", async () => {
    const shipper = new LogShipper(insertUrl(server.url), { flushIntervalMs: 30, batchSize: 1000, maxQueue: 100, timeoutMs: 2000, backoffMs: 0 });
    shipper.push({ a: 1 });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(server.requests.length, 1);
    await shipper.close();
  });

  it("bounded queue drops and counts overflow", async () => {
    const shipper = new LogShipper(insertUrl(server.url), { flushIntervalMs: 60_000, batchSize: 1000, maxQueue: 3, timeoutMs: 2000, backoffMs: 0 });
    for (let i = 0; i < 10; i++) shipper.push({ i });
    assert.equal(shipper.queued, 3);
    assert.equal(shipper.dropped, 7);
    assert.equal(droppedCounts().logs, 7);
    await shipper.close();
    assert.equal(server.requests.length, 1);
  });

  it("endpoint down: handlers never throw, records are dropped and counted", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: await deadUrl(), identity, flushIntervalMs: 60_000, timeoutMs: 500 })(pi.api);
    await assert.doesNotReject(async () => {
      await driveRun(pi);
      await pi.emit("session_shutdown", { reason: "quit" });
    });
    assert.ok(droppedCounts().logs > 0, "drop counter did not increase");
  });

  it("non-2xx responses count as drops; handlers never return a value", async () => {
    server.status = 500;
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000 })(pi.api);
    const results = await pi.emit("message_end", { message: { role: "assistant", usage: null, stopReason: "error", errorMessage: "x".repeat(5000) } });
    assert.deepEqual(results, [undefined]);
    await pi.emit("session_shutdown", { reason: "quit" });
    assert.equal(droppedCounts().logs, 2);
  });

  it("ships facts published on factory:telemetry with identity, and a fact cannot override identity", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000 })(pi.api);
    await pi.emit("session_start", { reason: "startup" });
    publishTelemetry(pi.events, { event: "skill_loaded", msg: "skill_loaded s SKILL.md read", fields: { skill: "s", file: "SKILL.md", agent_id: "evil", factory_id: "evil" } });
    await pi.emit("session_shutdown", { reason: "quit" });

    const rec = records(server).find((r) => r.event === "skill_loaded")!;
    assert.equal(rec._msg, "test-factory │ skill_loaded s SKILL.md read");
    assert.equal(rec.level, "info");
    assert.equal(rec.skill, "s");
    assert.equal(rec.file, "SKILL.md");
    assert.equal(rec.factory_id, "test-factory");
    assert.equal(rec.agent_id, "agent-1");
    assert.equal(rec.session_id, "sess-test-1");
  });

  it("a fact's level wins over the derived one", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000 })(pi.api);
    publishTelemetry(pi.events, { event: "lease_lost", msg: "lease_lost #17", fields: { lease_issue: 17 }, level: "error" });
    await pi.emit("session_shutdown", { reason: "quit" });
    assert.equal(records(server).find((r) => r.event === "lease_lost")!.level, "error");
  });

  it("a published context stamps issue and the _msg tag on later records, and clearing it removes them", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000 })(pi.api);
    await pi.emit("session_start", { reason: "startup" });
    publishContext(pi.events, { issues: [17] });
    await pi.emit("agent_start", {});
    publishContext(pi.events, { issues: [17, 23] });
    await pi.emit("turn_start", { turnIndex: 0 });
    publishContext(pi.events, { issues: [] });
    await pi.emit("agent_end", { messages: [] });
    await pi.emit("session_shutdown", { reason: "quit" });

    const by = (event: string) => records(server).find((r) => r.event === event)!;
    assert.equal("issue" in by("session_start"), false);
    assert.equal(by("agent_start").issue, "17");
    assert.ok(by("agent_start")._msg.startsWith("test-factory#17 │ "));
    assert.equal(by("turn_start").issue, "17,23");
    assert.ok(by("turn_start")._msg.startsWith("test-factory#17,23 │ "));
    assert.equal("issue" in by("agent_end"), false);
    assert.ok(by("agent_end")._msg.startsWith("test-factory │ "));
  });

  it("an unconfigured run is tagged with its directory", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity: { factory_id: "adhoc", agent_id: "a" }, flushIntervalMs: 60_000 })(pi.api);
    await pi.emit("agent_start", {}, { cwd: "/work/my repo" });
    await pi.emit("session_shutdown", { reason: "quit" });
    assert.equal(records(server).find((r) => r.event === "agent_start")!._msg, "adhoc:my-repo │ agent_start");
  });

  it("malformed events do not throw", async () => {
    const pi = fakePi();
    createTelemetryLogs({ url: server.url, identity, flushIntervalMs: 60_000 })(pi.api);
    for (const name of pi.handlers.keys()) {
      await assert.doesNotReject(() => pi.emit(name, {}, undefined as unknown as object));
    }
  });
});
