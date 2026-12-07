import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Level } from "../../lib/telemetry.ts";
import { levelOf, ownerTag } from "./record.ts";

describe("levelOf", () => {
  const cases: [string, Record<string, unknown>, Level][] = [
    ["llm_response", { stop_reason: "error" }, "error"],
    ["llm_response", { stop_reason: "aborted" }, "warn"],
    ["llm_response", { stop_reason: "toolUse" }, "info"],
    ["llm_response", {}, "info"],
    ["provider_response", { status: 408, ok: false }, "warn"],
    ["provider_response", { status: 429, ok: false }, "warn"],
    ["provider_response", { status: 400, ok: false }, "error"],
    ["provider_response", { status: 503, ok: false }, "error"],
    ["provider_response", { status: 200, ok: true }, "info"],
    ["compaction", { ok: false, aborted: true }, "warn"],
    ["compaction", { ok: false, aborted: false }, "error"],
    ["compaction", { ok: false }, "error"],
    ["compaction", { ok: true }, "info"],
    ["agent_settled", { aborted: true }, "warn"],
    ["agent_settled", { aborted: false }, "info"],
    ["session_shutdown", { telemetry_dropped: 3 }, "warn"],
    ["session_shutdown", { telemetry_dropped: 0 }, "info"],
    ["tool_end", { ok: false }, "warn"],
    ["tool_end", { ok: true }, "info"],
    ["subagent_spawned", { ok: false }, "warn"],
    ["tool_start", {}, "info"],
  ];
  for (const [event, fields, want] of cases) {
    it(`${event} ${JSON.stringify(fields)} is ${want}`, () => assert.equal(levelOf(event, fields), want));
  }
});

describe("ownerTag", () => {
  const cases: [string, string | undefined, number[], string][] = [
    ["factory-a", "/w", [], "factory-a"],
    ["factory-a", "/w", [17], "factory-a#17"],
    ["factory-a", "/w", [17, 23], "factory-a#17,23"],
    ["factory-a", "/w", [1, 2, 3], "factory-a#1,2,3"],
    ["factory-a", "/w", [1, 2, 3, 4, 5], "factory-a#1,2,3+2"],
    ["adhoc", "/src/w", [], "adhoc:w"],
    ["adhoc", "/src/w", [9], "adhoc:w#9"],
    ["adhoc", undefined, [], "adhoc:?"],
    ["adhoc", "/src/my repo (2)", [], "adhoc:my-repo-2"],
    ["adhoc", `/src/${"x".repeat(40)}`, [], `adhoc:${"x".repeat(24)}`],
    ["adhoc", "/", [], "adhoc:root"],
  ];
  for (const [factoryId, cwd, issues, want] of cases) {
    it(`${factoryId} ${cwd} [${issues}] is ${want}`, () => assert.equal(ownerTag(factoryId, cwd, issues), want));
  }
});
