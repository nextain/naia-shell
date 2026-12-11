import type { LlmRoleConfig } from "../config";
import {
	KIOSK_DEMO_LLM_MODEL,
	KIOSK_DEMO_THINKING_LEVEL,
	resolveKioskDemoMainModel,
} from "../config-seed";
import { isKioskDemo } from "../kiosk-demo/flag";
import type { LlmModelMeta } from "./types";
import {
	LOCAL_SMALL_MODEL,
	MAX_THINKING_MODEL_ID,
	SMALL_MODEL_PREFERENCE,
	SMALL_MODEL_PREFERENCE_DEFAULT,
	SMALL_MODEL_PREFERENCE_KIOSK,
	SOLAR_MINI_MODEL_ID,
	THINKING_LEVEL_BY_MODEL,
} from "./model-defaults";
import {
	fetchNaiaModelMetadata,
	gatewayServedModelIds,
	getDefaultLlmModel,
	sortModels,
} from "./registry";

export { LOCAL_SMALL_MODEL };

export function smallModelChoices(models: readonly LlmModelMeta[]): LlmModelMeta[] {
 return models.filter(model => !/nano/i.test(model.id) && !model.comingSoon && !model.capabilities.includes("asr"));
}

export function defaultSmallModel(models: readonly LlmModelMeta[]): LlmRoleConfig {
	if (isKioskDemo()) {
		const kiosk = smallModelChoices(models).find(model => model.id.toLowerCase() === KIOSK_DEMO_LLM_MODEL);
		return kiosk ? { provider: "nextain", model: kiosk.id, thinkingLevel: KIOSK_DEMO_THINKING_LEVEL } : { inherit: "main" };
	}
	const choices = smallModelChoices(models);
	const preferred = SMALL_MODEL_PREFERENCE;
	const selected = preferred.map(id => choices.find(model => model.id.toLowerCase() === id)).find((model): model is LlmModelMeta => Boolean(model));
	return selected ? { provider: "nextain", model: selected.id, thinkingLevel: "low" } : { inherit: "main" };
}

export function defaultThinkingLevel(modelId: string): "high" | "xhigh" | "max" | undefined {
	return THINKING_LEVEL_BY_MODEL[modelId];
}

/** The registered default is the offline fallback when the gateway list is unavailable. */
export function fallbackNaiaMainModel(): LlmRoleConfig {
	const model = getDefaultLlmModel("nextain");
	return { provider: "nextain", model, thinkingLevel: defaultThinkingLevel(model) };
}

export async function fetchNaiaChatModels(gatewayUrl: string): Promise<LlmModelMeta[] | null> {
	const metadata = await fetchNaiaModelMetadata(gatewayUrl);
	if (!metadata) return null;
	const served = gatewayServedModelIds(metadata);
	return Array.from(metadata, ([id, { capabilities }]) => ({
		id,
		label: id,
		capabilities,
	})).filter((model) => served?.has(model.id) && model.capabilities.includes("llm"));
}

/** Only select a recommended server model actually reported by the catalog. */
export function defaultMainModel(models: readonly LlmModelMeta[]): LlmRoleConfig | undefined {
	const kiosk = isKioskDemo();
	const eligible = smallModelChoices(models);
	if (kiosk) {
		const target = resolveKioskDemoMainModel().toLowerCase();
		const selected = eligible.find((model) => model.id.toLowerCase() === target);
		if (selected) return { provider: "nextain", model: selected.id, thinkingLevel: KIOSK_DEMO_THINKING_LEVEL };
	}
	const choices = eligible.filter(
		(model) => model.id !== SOLAR_MINI_MODEL_ID,
	);
	const preferred = kiosk
		? SMALL_MODEL_PREFERENCE_KIOSK
		: SMALL_MODEL_PREFERENCE_DEFAULT;
	const first = preferred
		.map((id) => choices.find((model) => model.id === id))
		.find((model) => model !== undefined) ?? sortModels(choices, "recommended")[0];
	if (!first) return undefined;
	const thinkingLevel = kiosk && first.id === MAX_THINKING_MODEL_ID ? "max" : defaultThinkingLevel(first.id);
	return { provider: "nextain", model: first.id, ...(thinkingLevel ? { thinkingLevel } : {}) };
}

/** Preserve live-only models while applying fresher metadata for known IDs. */
export function mergeCatalogModels(base: readonly LlmModelMeta[], updates: readonly LlmModelMeta[]): LlmModelMeta[] {
	const byId = new Map(base.map(model => [model.id, model]));
	for (const model of updates) {
		const existing = byId.get(model.id);
		const merged: LlmModelMeta = { ...existing, ...model };
		if (existing && existing.label !== existing.id && model.label === model.id) {
			merged.label = existing.label;
		}
		if (existing?.pricing && !model.pricing) {
			merged.pricing = existing.pricing;
		}
		byId.set(model.id, merged);
	}
	return [...byId.values()];
}
