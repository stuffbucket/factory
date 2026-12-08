import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, mock, test } from "node:test";
import { contextEnv, doctorContext, reportFromJsonLines } from "./doctor.mjs";

const tmp = mkdtempSync(join(tmpdir(), "factory-doctor-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const report = { schema: 1, mode: "json" };
const message = (customType, details) => JSON.stringify({ type: "message_end", message: { role: "custom", customType, details } });

// A stand-in pi CLI: prints JSON lines, echoing how it was launched into the report text.
const fakeCli = join(tmp, "fake-pi.mjs");
writeFileSync(
	fakeCli,
	`const [, , ...args] = process.argv;
if (process.env.FAKE_PI_SILENT) { console.error("line1\\nboom"); process.exit(3); }
console.log(JSON.stringify({ type: "session" }));
console.log("not json");
console.log(JSON.stringify({ type: "message_end", message: { customType: "other", details: { report: { schema: 1 } } } }));
const text = \`args=\${args.join("|")} lead=\${process.env.FACTORY_LEAD} presence=\${process.env.FACTORY_SWARM_PRESENCE}\`;
console.log(JSON.stringify({ type: "message_end", message: { customType: "factory-context", details: { report: ${JSON.stringify(report)}, text } } }));
`,
);

const run = async (env, opts = {}) => {
	const lines = [];
	const log = mock.method(console, "log", (...a) => void lines.push(a.join(" ")));
	try {
		const code = await doctorContext({ FACTORY_HOME: join(tmp, "home"), ...env }, { pi: { cli: fakeCli }, ...opts });
		return { code, out: lines.join("\n") };
	} finally {
		log.mock.restore();
	}
};

describe("doctor --context", () => {
	test("runs pi headless with no session and the probe command, and prints the text", async () => {
		const { code, out } = await run({});
		assert.equal(code, 0);
		assert.equal(out, "args=--mode|json|--no-session|-p|/factory-context --json --probe lead=undefined presence=undefined");
	});

	test("--json prints the report", async () => {
		const { code, out } = await run({}, { json: true });
		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(out), report);
	});

	test("a configured factory's child is marked so it is neither lead nor presence announcer", async () => {
		const { out } = await run({ FACTORY_ID: "fa", FACTORY_LEAD: "fa@1" });
		assert.match(out, /lead=fa@doctor presence=fa@doctor$/);
	});

	test("exit 1 with the stderr tail when pi prints no report", async () => {
		const { code, out } = await run({ FAKE_PI_SILENT: "1" });
		assert.equal(code, 1);
		assert.match(out, /^fail {2}context {2}no factory-context report from pi \(exit 3\)\nline1\nboom$/);
	});
});

describe("contextEnv", () => {
	test("marks lead and presence only when FACTORY_ID is set, and leaves the input alone", () => {
		const env = { FACTORY_ID: " fa ", KEEP: "1" };
		assert.deepEqual(contextEnv(env), { FACTORY_ID: " fa ", KEEP: "1", FACTORY_LEAD: "fa@doctor", FACTORY_SWARM_PRESENCE: "fa@doctor" });
		assert.equal("FACTORY_LEAD" in env, false);
		assert.deepEqual(contextEnv({ KEEP: "1" }), { KEEP: "1" });
	});
});

describe("reportFromJsonLines", () => {
	test("finds the factory-context message among other lines", () => {
		const details = { report, text: "t" };
		assert.deepEqual(reportFromJsonLines(`garbage\n${message("x", details)}\n${message("factory-context", details)}\n`), details);
	});

	test("ignores a factory-context message without a schema 1 report", () => {
		assert.equal(reportFromJsonLines(message("factory-context", { text: "t" })), undefined);
		assert.equal(reportFromJsonLines(message("factory-context", { report: { schema: 2 } })), undefined);
		assert.equal(reportFromJsonLines(""), undefined);
	});
});
