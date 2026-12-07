import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { parseFact, publishTelemetry, subscribeTelemetry, TELEMETRY_CHANNEL, type TelemetryFact } from "./telemetry.ts";

const good: TelemetryFact = {
  event: "skill_loaded",
  msg: "skill_loaded a b read",
  fields: { skill: "a", n: 2, ok: true },
  counter: { name: "factory_skill_loads_total", labels: { skill: "a" } },
};

describe("parseFact", () => {
  it("accepts a well-formed fact unchanged", () => {
    assert.deepEqual(parseFact(good), good);
  });

  it("rejects malformed facts", () => {
    const bads = [
      undefined,
      null,
      "x",
      3,
      [],
      {},
      { ...good, event: "Bad-Event" },
      { ...good, event: "" },
      { ...good, event: "turn_index" },
      { ...good, msg: "" },
      { ...good, msg: 1 },
      { ...good, fields: undefined },
      { ...good, fields: [] },
    ];
    for (const bad of bads) assert.equal(parseFact(bad), undefined, JSON.stringify(bad));
  });

  it("drops reserved field keys so a fact cannot override identity", () => {
    const f = parseFact({ ...good, fields: { agent_id: "evil", factory_id: "evil", _msg: "x", event: "x", turn_index: 9, model: "m", keep: "yes" } })!;
    assert.deepEqual(f.fields, { keep: "yes" });
  });

  it("drops non-primitive and non-finite field values", () => {
    const f = parseFact({ ...good, fields: { a: { b: 1 }, b: [1], c: null, d: undefined, e: NaN, f: Infinity, g: () => 1, h: "ok", i: 0, j: false } })!;
    assert.deepEqual(f.fields, { h: "ok", i: 0, j: false });
  });

  it("drops a malformed counter and keeps the log record", () => {
    const counters = [
      { name: "skill_loads", labels: {} },
      { name: "factory_x", labels: {} },
      { name: "factory_X_total", labels: {} },
      { name: "factory_x_total" },
      "x",
      4,
    ];
    for (const counter of counters) {
      const f = parseFact({ ...good, counter })!;
      assert.equal(f.counter, undefined, JSON.stringify(counter));
      assert.equal(f.event, "skill_loaded");
    }
  });

  it("filters counter labels: reserved or odd keys, non-string and over-long values", () => {
    const f = parseFact({
      ...good,
      counter: { name: "factory_x_total", labels: { agent_id: "evil", le: "1", "Bad Key": "x", n: 1, long: "x".repeat(129), ok: "x".repeat(128), fine: "v" } },
    })!;
    assert.deepEqual(f.counter, { name: "factory_x_total", labels: { ok: "x".repeat(128), fine: "v" } });
  });
});

describe("subscribeTelemetry", () => {
  it("delivers parsed facts and skips malformed ones", () => {
    const bus = createEventBus();
    const got: TelemetryFact[] = [];
    subscribeTelemetry(bus, (f) => got.push(f));
    bus.emit(TELEMETRY_CHANNEL, { nope: true });
    publishTelemetry(bus, good);
    assert.deepEqual(got, [good]);
  });

  it("a throwing sink does not propagate into the publisher or starve other sinks", () => {
    const bus = createEventBus();
    const got: TelemetryFact[] = [];
    subscribeTelemetry(bus, () => {
      throw new Error("sink down");
    });
    subscribeTelemetry(bus, (f) => got.push(f));
    assert.doesNotThrow(() => publishTelemetry(bus, good));
    assert.equal(got.length, 1);
  });

  it("returns an unsubscribe", () => {
    const bus = createEventBus();
    let n = 0;
    const off = subscribeTelemetry(bus, () => n++);
    publishTelemetry(bus, good);
    off();
    publishTelemetry(bus, good);
    assert.equal(n, 1);
  });
});
