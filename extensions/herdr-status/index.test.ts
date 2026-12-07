import { test } from "node:test";
import assert from "node:assert/strict";
import { herdrStatus, type HerdrStatusOptions } from "./index.ts";

type Handler = (event: any, ctx: any) => unknown;

/** Fake pi: records handlers, lets the test fire events. */
function fakePi() {
	const handlers = new Map<string, Handler[]>();
	const api = {
		on(name: string, h: Handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), h]);
			return () => {};
		},
	};
	const ctx = (mode = "print", idle = true) => ({ mode, isIdle: () => idle });
	const fire = (name: string, event: any = {}, c: any = ctx()) => {
		for (const h of handlers.get(name) ?? []) h({ type: name, ...event }, c);
	};
	return { api: api as any, fire, ctx, handlers };
}

/** Fake hc: parses OSC 7501 out of the terminal byte stream the way hc's parser does. */
function fakeHc() {
	const reports: Record<string, string>[] = [];
	const write = (bytes: string) => {
		for (const m of bytes.matchAll(/\x1b\]7501;([^\x07\x1b]*)(?:\x1b\\|\x07)/g)) {
			const r: Record<string, string> = {};
			for (const f of m[1].split(":")) {
				const i = f.indexOf("=");
				const [k, v] = [f.slice(0, i), f.slice(i + 1)];
				r[k] = k === "msg" || k === "title" ? Buffer.from(v, "base64").toString("utf8") : v;
			}
			reports.push(r);
		}
	};
	return { reports, write, states: () => reports.map((r) => r.state) };
}

const inHc: HerdrStatusOptions["env"] = { HC_TERMINAL_ID: "t3" };
const assistant = (stopReason: string, errorMessage?: string) => ({
	message: { role: "assistant", stopReason, errorMessage },
});

function setup(env = inHc) {
	const pi = fakePi();
	const hc = fakeHc();
	herdrStatus(pi.api, { env, write: hc.write });
	return { pi, hc };
}

test("no-op outside hc, and with PI_PROGRAM_STATUS=0", () => {
	assert.equal(setup({}).pi.handlers.size, 0);
	assert.equal(setup({ HC_TERMINAL_ID: "t1", PI_PROGRAM_STATUS: "0" }).pi.handlers.size, 0);
});

test("TUI mode: stays silent, stock pi reports OSC 7501 itself", () => {
	const { pi, hc } = setup();
	pi.fire("session_start", { reason: "startup" }, pi.ctx("tui"));
	pi.fire("agent_start");
	pi.fire("agent_settled", { aborted: false });
	assert.deepEqual(hc.reports, []);
});

test("headless task: idle -> working -> done, app=pi, hc wire format", () => {
	const { pi, hc } = setup();
	pi.fire("session_start", { reason: "startup" });
	pi.fire("agent_start");
	pi.fire("message_end", { message: { role: "user" } });
	pi.fire("message_end", assistant("stop"));
	pi.fire("agent_settled", { aborted: false });
	assert.deepEqual(hc.states(), ["idle", "working", "done"]);
	assert.ok(hc.reports.every((r) => r.app === "pi"));
});

test("message_end alone does not end the run (retries may follow)", () => {
	const { pi, hc } = setup();
	pi.fire("session_start");
	pi.fire("agent_start");
	pi.fire("message_end", assistant("error", "429"));
	pi.fire("agent_end", { messages: [] });
	assert.deepEqual(hc.states(), ["idle", "working"]);
});

test("a run that ends in an error reports error with its first line; abort reports idle", () => {
	const { pi, hc } = setup();
	pi.fire("session_start");
	pi.fire("agent_start");
	pi.fire("message_end", assistant("error", "503 upstream\nstack..."));
	pi.fire("agent_settled", { aborted: false });
	pi.fire("agent_start");
	pi.fire("agent_settled", { aborted: true });
	assert.deepEqual(hc.states(), ["idle", "working", "error", "working", "idle"]);
	assert.equal(hc.reports[2].msg, "503 upstream");
});

test("a retried error that then succeeds ends done", () => {
	const { pi, hc } = setup();
	pi.fire("session_start");
	pi.fire("agent_start");
	pi.fire("message_end", assistant("error", "503"));
	pi.fire("message_end", assistant("stop"));
	pi.fire("agent_settled", { aborted: false });
	assert.deepEqual(hc.states(), ["idle", "working", "done"]);
});

test("reload mid-run reports working", () => {
	const { pi, hc } = setup();
	pi.fire("session_start", { reason: "reload" }, pi.ctx("rpc", false));
	assert.deepEqual(hc.states(), ["working"]);
});

test("UI prompts report blocked with kind and title, then resume", () => {
	const { pi, hc } = setup();
	pi.fire("session_start", {}, pi.ctx("rpc"));
	pi.fire("agent_start");
	pi.fire("ui_prompt_start", { kind: "confirm", title: "Allow rm -rf?" });
	pi.fire("ui_prompt_end", { kind: "confirm" });
	pi.fire("ui_prompt_start", { kind: "select", title: "Pick one" });
	pi.fire("ui_prompt_end", { kind: "select" });
	assert.deepEqual(hc.states(), ["idle", "working", "blocked", "working", "blocked", "working"]);
	assert.deepEqual([hc.reports[2].kind, hc.reports[2].msg], ["permission", "Allow rm -rf?"]);
	assert.equal(hc.reports[4].kind, "question");
});

test("identical reports are not re-sent; write failures are swallowed", () => {
	const pi = fakePi();
	let n = 0;
	herdrStatus(pi.api, {
		env: inHc,
		write: () => {
			n++;
			throw new Error("EPIPE");
		},
	});
	pi.fire("session_start");
	pi.fire("agent_start");
	pi.fire("agent_start");
	assert.equal(n, 2);
});
