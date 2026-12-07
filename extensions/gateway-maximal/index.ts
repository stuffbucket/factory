/**
 * Registers the Maximal model gateway as pi provider `maximal`.
 * Models are discovered from the gateway at startup and on /model refresh.
 * Endpoint: FACTORY_GATEWAY_URL (default http://localhost:4141).
 */
import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { buildModels, isUnpriced, parseCapabilities, parseCatalog, parseResponsesEfforts } from "./models.ts";

export const PROVIDER = "maximal";

/** Ids already reported as unpriced, so /model refresh does not repeat the warning. */
const warned = new Set<string>();

export function gatewayUrl(env: NodeJS.ProcessEnv = process.env): string {
	return (env.FACTORY_GATEWAY_URL || "http://localhost:4141").replace(/\/+$/, "");
}

async function getJson(url: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<unknown> {
	const res = await fetch(url, { signal, headers });
	if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
	return res.json();
}

/** Lookups that only refine discovery: on failure, say what is lost and carry on. */
function optional(request: Promise<unknown>, lost: string, signal?: AbortSignal): Promise<unknown> {
	return request.catch((err: unknown) => {
		if (signal?.aborted) throw err;
		console.error(`[gateway-maximal] ${lost}: ${(err as Error).message}`);
		return {};
	});
}

export async function discover(base: string, signal?: AbortSignal): Promise<ProviderModelConfig[]> {
	const [catalog, caps, responses] = await Promise.all([
		getJson(`${base}/v1/models`, signal),
		optional(
			getJson(`${base}/v1/models`, signal, { "anthropic-version": "2023-06-01" }),
			"capability lookup failed; every model gets text+image and thinking",
			signal,
		),
		optional(
			getJson(`${base}/v1/models?client_version=0`, signal),
			"responses catalog lookup failed; /responses models fall back to chat/completions",
			signal,
		),
	]);
	const models = buildModels(base, parseCatalog(catalog), parseCapabilities(caps), parseResponsesEfforts(responses));
	const unpriced = models.filter((m) => isUnpriced(m.cost) && !warned.has(m.id)).map((m) => m.id);
	for (const id of unpriced) warned.add(id);
	if (unpriced.length > 0) {
		console.error(`[gateway-maximal] no price in pi's model registry, cost reports $0 for: ${unpriced.join(", ")}`);
	}
	return models;
}

export default async function (pi: ExtensionAPI) {
	const base = gatewayUrl();
	let models: ProviderModelConfig[] = [];
	try {
		models = await discover(base, AbortSignal.timeout(5_000));
	} catch (err) {
		// Gateway down: still register so /model refresh picks it up once it is running.
		console.error(`[gateway-maximal] model discovery failed at ${base}: ${(err as Error).message}`);
	}
	pi.registerProvider(PROVIDER, {
		name: `Maximal (${base.replace(/^https?:\/\//, "")})`,
		baseUrl: `${base}/v1`,
		apiKey: "maximal", // the gateway ignores it; pi needs a value to mark models available
		api: "openai-responses",
		models,
		refreshModels: ({ signal }) => discover(base, signal),
	});
}
