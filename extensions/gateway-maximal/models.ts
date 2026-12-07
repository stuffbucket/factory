/**
 * Maximal model catalog -> pi provider model configs. Pure functions; no I/O.
 *
 * Maximal serves one catalog in three shapes, each filling a gap:
 *   GET /v1/models                      ids, display names, context and output limits
 *   GET /v1/models + anthropic-version  per-model image_input and thinking support
 *   GET /v1/models?client_version=0     `models[]`: those served on /responses, with reasoning efforts
 *
 * Two facts appear in none of them, so rules cover them:
 *   - Wire API outside /responses: Anthropic models take /v1/messages; the rest take
 *     /chat/completions, which rejects requests carrying max_completion_tokens.
 *   - Effort levels: Claude 5+ uses adaptive effort low..max; others take reasoning_effort low..high.
 */
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
type ThinkingMap = Partial<Record<Level, string | null>>;

export interface CatalogModel {
	id: string;
	displayName?: string;
	ownedBy?: string;
	maxInputTokens?: number;
	maxTokens?: number;
}
export interface Capabilities {
	imageInput?: boolean;
	thinking?: boolean;
}

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const flag = (v: unknown) => (isRecord(v) && typeof v.supported === "boolean" ? v.supported : undefined);
const list = (body: unknown, key: string): unknown[] => {
	const value = isRecord(body) ? body[key] : undefined;
	return Array.isArray(value) ? value : [];
};

export function parseCatalog(body: unknown): CatalogModel[] {
	if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("model catalog has no data array");
	const models: CatalogModel[] = [];
	for (const e of body.data) {
		if (!isRecord(e) || typeof e.id !== "string") continue;
		models.push({
			id: e.id,
			displayName: str(e.display_name),
			ownedBy: str(e.owned_by),
			maxInputTokens: num(e.max_input_tokens),
			maxTokens: num(e.max_tokens),
		});
	}
	return models;
}

export function parseCapabilities(body: unknown): Map<string, Capabilities> {
	const caps = new Map<string, Capabilities>();
	for (const e of list(body, "data")) {
		if (!isRecord(e) || typeof e.id !== "string" || !isRecord(e.capabilities)) continue;
		caps.set(e.id, { imageInput: flag(e.capabilities.image_input), thinking: flag(e.capabilities.thinking) });
	}
	return caps;
}

export function parseResponsesEfforts(body: unknown): Map<string, string[]> {
	const efforts = new Map<string, string[]>();
	for (const e of list(body, "models")) {
		if (!isRecord(e) || typeof e.slug !== "string") continue;
		const names = list(e, "supported_reasoning_levels").map((l) => (isRecord(l) ? str(l.effort) : undefined));
		efforts.set(e.slug, names.filter((n): n is string => n !== undefined));
	}
	return efforts;
}

/** Map pi thinking levels onto a /responses model's advertised efforts; "off" is sent as "none". */
function responsesLevelMap(efforts: string[]): ThinkingMap {
	const best = (...prefs: string[]) => prefs.find((e) => efforts.includes(e)) ?? "high";
	return {
		off: efforts.includes("none") ? "none" : null,
		minimal: best("minimal", "low"),
		xhigh: best("xhigh", "high"),
		max: best("max", "xhigh", "high"),
	};
}

export function buildModels(
	baseUrl: string,
	catalog: CatalogModel[],
	caps: Map<string, Capabilities> = new Map(),
	efforts: Map<string, string[]> = new Map(),
): ProviderModelConfig[] {
	// Embedding models advertise max_tokens 0 and are not chat models.
	return catalog
		.filter((m) => (m.maxTokens ?? 0) > 0 && !m.id.includes("embedding"))
		.map((m): ProviderModelConfig => {
			const cap = caps.get(m.id);
			const reasoning = cap?.thinking ?? true;
			const input: ("text" | "image")[] = cap?.imageInput === false ? ["text"] : ["text", "image"];
			const base = {
				id: m.id,
				name: m.displayName ?? m.id,
				reasoning,
				input,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: m.maxInputTokens || 128_000,
				maxTokens: m.maxTokens || 16_384,
			};
			const responses = efforts.get(m.id);
			if (responses) {
				return {
					...base,
					api: "openai-responses",
					baseUrl: `${baseUrl}/v1`,
					...(reasoning && responses.length > 0 ? { thinkingLevelMap: responsesLevelMap(responses) } : {}),
				};
			}
			if (m.ownedBy === "Anthropic" || m.id.startsWith("claude-")) {
				return {
					...base,
					api: "anthropic-messages",
					baseUrl, // the Anthropic SDK appends /v1/messages
					...(reasoning
						? {
								thinkingLevelMap: { off: null, minimal: "low", xhigh: "xhigh", max: "max" } satisfies ThinkingMap,
								compat: { forceAdaptiveThinking: true },
							}
						: {}),
				};
			}
			return {
				...base,
				api: "openai-completions",
				baseUrl: `${baseUrl}/v1`,
				...(reasoning ? { thinkingLevelMap: { minimal: "low", xhigh: "high", max: "high" } satisfies ThinkingMap } : {}),
				compat: { maxTokensField: "max_tokens" },
			};
		});
}
