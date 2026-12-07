import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyLease, leaseFact, parseLeaseEvent, type LeaseEvent, type LeaseEventName } from "./leases.ts";

describe("parseLeaseEvent", () => {
  it("keeps issue, epoch and lease_sha and ignores the rest", () => {
    assert.deepEqual(parseLeaseEvent("acquired", { factory_id: "f", agent_id: "a", issue: 17, epoch: 2, lease_sha: "abc" }), {
      name: "acquired",
      issue: 17,
      epoch: 2,
      lease_sha: "abc",
    });
    assert.deepEqual(parseLeaseEvent("lost", { issue: 3 }), { name: "lost", issue: 3 });
  });

  it("rejects payloads without a positive safe integer issue", () => {
    const bads = [undefined, null, "x", 4, [], {}, { issue: 0 }, { issue: -1 }, { issue: 1.5 }, { issue: "17" }, { issue: NaN }, { issue: 2 ** 60 }];
    for (const bad of bads) assert.equal(parseLeaseEvent("acquired", bad), undefined, JSON.stringify(bad));
  });

  it("drops a malformed epoch or lease_sha but keeps the event", () => {
    assert.deepEqual(parseLeaseEvent("renewed", { issue: 1, epoch: "2", lease_sha: 5 }), { name: "renewed", issue: 1 });
    assert.deepEqual(parseLeaseEvent("renewed", { issue: 1, epoch: Infinity, lease_sha: "" }), { name: "renewed", issue: 1 });
  });
});

describe("applyLease", () => {
  const ev = (name: LeaseEventName, issue: number): LeaseEvent => ({ name, issue });
  const cases: [string, number[], LeaseEvent, number[]][] = [
    ["acquired adds", [], ev("acquired", 5), [5]],
    ["renewed adds (re-adopted lease)", [], ev("renewed", 5), [5]],
    ["renewed of a held issue is a no-op", [5], ev("renewed", 5), [5]],
    ["released removes", [5, 7], ev("released", 5), [7]],
    ["lost removes", [5, 7], ev("lost", 7), [5]],
    ["releasing an unheld issue is a no-op", [5], ev("released", 9), [5]],
  ];
  for (const [name, held, e, want] of cases) {
    it(name, () => {
      const before = new Set(held);
      assert.deepEqual([...applyLease(before, e)].sort(), want);
      assert.deepEqual([...before], held, "input is not mutated");
    });
  }
});

describe("leaseFact", () => {
  it("builds the fact for acquired, released and lost", () => {
    assert.deepEqual(leaseFact({ name: "acquired", issue: 17, epoch: 1, lease_sha: "abc" }), {
      event: "lease_acquired",
      msg: "lease_acquired #17",
      fields: { lease_issue: 17, epoch: 1, lease_sha: "abc" },
      counter: { name: "factory_lease_events_total", labels: { kind: "acquired" } },
    });
    assert.deepEqual(leaseFact({ name: "released", issue: 17 }), {
      event: "lease_released",
      msg: "lease_released #17",
      fields: { lease_issue: 17 },
      counter: { name: "factory_lease_events_total", labels: { kind: "released" } },
    });
    const lost = leaseFact({ name: "lost", issue: 17, epoch: 3 })!;
    assert.equal(lost.level, "error");
    assert.deepEqual(lost.fields, { lease_issue: 17, epoch: 3 });
    assert.equal(lost.counter?.labels.kind, "lost");
  });

  it("only lost carries a level, and renewed has no fact", () => {
    assert.equal(leaseFact({ name: "acquired", issue: 1 })!.level, undefined);
    assert.equal(leaseFact({ name: "released", issue: 1 })!.level, undefined);
    assert.equal(leaseFact({ name: "renewed", issue: 1 }), undefined);
  });
});
