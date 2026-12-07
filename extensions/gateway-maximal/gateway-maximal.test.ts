import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { calculateCost } from "@earendil-works/pi-ai";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import register, { discover, gatewayUrl, PROVIDER } from "./index.ts";
import { buildModels, isUnpriced, registryCost } from "./models.ts";

const catalog = {
	data: [
		{ id: "claude-opus-5-5-20260301", owned_by: "Anthropic", display_name: "Claude Opus 5.5", max_input_tokens: 1_000_000, max_tokens: 128_000 },
		{ id: "gpt-6-sol", owned_by: "OpenAI", display_name: "GPT-6 Sol", max_input_tokens: 1_000_000, max_tokens: 128_000 },
		{ id: "gemini-4-neon", owned_by: "Google", max_input_tokens: 1_048_576, max_tokens: 65_536 },
		{ id: "text-embedding-3-small", owned_by: "Azure OpenAI", max_input_tokens: 0, max_tokens: 0 },
		{ nonsense: true },
	],
};
const capabilities = {
	data: [{ id: "gemini-4-neon", capabilities: { image_input: { supported: false }, thinking: { supported: true } } }],
};
const responses = { models: [{ slug: "gpt-6-sol", supported_reasoning_levels: [{ effort: "none" }, { effort: "low" }, { effort: "xhigh" }] }] };
// Served under /unpriced so only the warning test discovers it: discover() warns once per id per process.
const unpricedCatalog = { data: [{ id: "acme-1", owned_by: "Acme", max_input_tokens: 8000, max_tokens: 1000 }] };

let server: Server;
let base: string;
const seen: string[] = [];

before(async () => {
	server = createServer((req, res) => {
		seen.push(`${req.url} ${req.headers["anthropic-version"] ?? ""}`.trim());
		const url = new URL(req.url ?? "/", "http://x");
		if (url.pathname === "/unpriced/v1/models") return void res.writeHead(200).end(JSON.stringify(unpricedCatalog));
		if (url.pathname !== "/v1/models") return void res.writeHead(404).end();
		const body = url.searchParams.has("client_version") ? responses : req.headers["anthropic-version"] ? capabilities : catalog;
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

describe("gateway-maximal", () => {
	test("gatewayUrl honours FACTORY_GATEWAY_URL and strips trailing slashes", () => {
		assert.equal(gatewayUrl({}), "http://localhost:4141");
		assert.equal(gatewayUrl({ FACTORY_GATEWAY_URL: "http://127.0.0.1:9999//" }), "http://127.0.0.1:9999");
	});

	test("discover maps the three catalogs onto wire APIs", async () => {
		const models = await discover(base);
		const byId = new Map(models.map((m) => [m.id, m as Record<string, any>]));
		assert.deepEqual([...byId.keys()], ["claude-opus-5-5-20260301", "gpt-6-sol", "gemini-4-neon"]);

		const opus = byId.get("claude-opus-5-5-20260301")!;
		assert.equal(opus.api, "anthropic-messages");
		assert.equal(opus.baseUrl, base);
		assert.equal(opus.name, "Claude Opus 5.5");
		assert.equal(opus.contextWindow, 1_000_000);
		assert.equal(opus.maxTokens, 128_000);
		assert.deepEqual(opus.compat, { forceAdaptiveThinking: true });

		const gpt = byId.get("gpt-6-sol")!;
		assert.equal(gpt.api, "openai-responses");
		assert.equal(gpt.baseUrl, `${base}/v1`);
		assert.deepEqual(gpt.thinkingLevelMap, { off: "none", minimal: "low", xhigh: "xhigh", max: "xhigh" });

		const gemini = byId.get("gemini-4-neon")!;
		assert.equal(gemini.api, "openai-completions");
		assert.equal(gemini.name, "gemini-4-neon");
		assert.deepEqual(gemini.input, ["text"]);
		assert.deepEqual(gemini.compat, { maxTokensField: "max_tokens" });
	});

	test("discover prices models from pi's built-in registry", async () => {
		const byId = new Map((await discover(base)).map((m) => [m.id, m]));
		assert.deepEqual(byId.get("claude-opus-5-5-20260301")!.cost, getBuiltinModel("anthropic", "claude-opus-5-5")!.cost);
		assert.deepEqual(byId.get("gpt-6-sol")!.cost, getBuiltinModel("openai", "gpt-6-sol")!.cost);
		assert.deepEqual(byId.get("gemini-4-neon")!.cost, getBuiltinModel("google", "gemini-4-neon")!.cost);
	});

	test("a priced model charges input, output, cache read and cache write", async () => {
		const opus = (await discover(base)).find((m) => m.id === "claude-opus-5-5-20260301")!;
		const million = { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6, totalTokens: 4e6 };
		const cost = calculateCost(opus as Parameters<typeof calculateCost>[0], { ...million, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
		assert.deepEqual(cost, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, total: 29.2, totalFromProvider: false });
	});

	test("registryCost strips a date suffix, falls back to github-copilot and copies the price", () => {
		assert.deepEqual(registryCost("claude-sonnet-5-5-20260301"), getBuiltinModel("anthropic", "claude-sonnet-5-5")!.cost);
		assert.deepEqual(registryCost("mai-code-2"), getBuiltinModel("github-copilot", "mai-code-2")!.cost);

		const registry = getBuiltinModel("openai", "gpt-6-sol")!.cost;
		const gpt = registryCost("gpt-6-sol")!;
		assert.deepEqual(gpt.tiers, registry.tiers);
		assert.notEqual(gpt, registry);
		gpt.tiers![0]!.input = 999;
		assert.notEqual(registry.tiers![0]!.input, 999);

		assert.equal(registryCost("no-such-model"), undefined);
		assert.equal(registryCost("gpt-5.6-sol-fast"), undefined); // only a reseller lists it
	});

	test("a model missing from the registry costs $0", () => {
		const [acme] = buildModels(base, [{ id: "acme-1", ownedBy: "Acme", maxInputTokens: 8000, maxTokens: 1000 }]);
		assert.deepEqual(acme!.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
		assert.ok(isUnpriced(acme!.cost));
	});

	test("discover names unpriced models on stderr once", async (t) => {
		const error = t.mock.method(console, "error", () => {});
		await discover(`${base}/unpriced`);
		assert.deepEqual(
			error.mock.calls.map((c) => c.arguments),
			[["[gateway-maximal] no price in pi's model registry, cost reports $0 for: acme-1"]],
		);
		await discover(`${base}/unpriced`);
		assert.equal(error.mock.callCount(), 1);
	});

	test("extension registers provider `maximal` with discovered models", async () => {
		const prev = process.env.FACTORY_GATEWAY_URL;
		process.env.FACTORY_GATEWAY_URL = base;
		try {
			const calls: [string, Record<string, any>][] = [];
			await register({ registerProvider: (name: string, config: Record<string, any>) => calls.push([name, config]) } as any);
			assert.equal(calls.length, 1);
			const [name, config] = calls[0]!;
			assert.equal(name, PROVIDER);
			assert.equal(config.baseUrl, `${base}/v1`);
			assert.equal(config.models.length, 3);
			assert.equal(typeof config.refreshModels, "function");
		} finally {
			if (prev === undefined) delete process.env.FACTORY_GATEWAY_URL;
			else process.env.FACTORY_GATEWAY_URL = prev;
		}
	});

	test("live gateway lists the default model", async (t) => {
		const live = gatewayUrl();
		const up = await fetch(`${live}/v1/models`, { signal: AbortSignal.timeout(1_000) }).then((r) => r.ok, () => false);
		if (!up) return t.skip(`gateway unreachable at ${live}`);
		const models = await discover(live, AbortSignal.timeout(5_000));
		assert.ok(models.some((m) => m.id === "claude-opus-5-5-20260301"), "default model missing from gateway");
	});
});
