// vendor/<name>/ must stay an unmodified copy of its upstream.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT } from "./launcher.mjs";

const files = (dir) =>
	readdirSync(dir, { withFileTypes: true, recursive: true })
		.filter((e) => e.isFile())
		.map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
		.sort();

test("vendor/pi-subagent matches pi's examples/extensions/subagent", () => {
	const upstream = join(ROOT, "node_modules/@earendil-works/pi-coding-agent/examples/extensions/subagent");
	const vendored = join(ROOT, "vendor/pi-subagent");
	const names = files(upstream);
	assert.deepEqual(files(vendored).filter((f) => f !== "UPSTREAM.md"), names);
	for (const name of names) assert.equal(readFileSync(join(vendored, name), "utf8"), readFileSync(join(upstream, name), "utf8"), name);
});
