/**
 * Single configuration point for model names used by naia-bridge.
 * Other bridge files must reference these names — never repeat the id strings.
 * The default voice model can be overridden with NAIA_BRIDGE_VOICE_MODEL.
 */

export const DEFAULT_VOICE_MODEL = "voxcpm2";

/** Resolve the local voice model: explicit request > env > built-in default. */
export function resolveVoiceModel(
	override?: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const fromOverride = override?.trim();
	if (fromOverride) return fromOverride;
	const fromEnv = env.NAIA_BRIDGE_VOICE_MODEL?.trim();
	if (fromEnv) return fromEnv;
	return DEFAULT_VOICE_MODEL;
}

export interface BridgeModelPreset {
	readonly id: string;
	readonly label: string;
}

/** Offline fallback catalogs for adapter model pickers (live data wins). */
export const AGY_FALLBACK_MODELS: readonly BridgeModelPreset[] = [
	{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
	{ id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
	{ id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
	{ id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
	{ id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
	{ id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
	{ id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
	{ id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
	{ id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
	{ id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
];

export const LOCAL_OPENAI_FALLBACK_MODELS: readonly BridgeModelPreset[] = [
	{ id: "Qwen4-35B-A3B-Heretic-Q4_K_M", label: "Qwen4 35B A3B" },
	{ id: "Inkling-2-Mini-Uncensored", label: "Inkling 2 Mini" },
	{ id: "llama3.3", label: "Llama 3.3" },
	{ id: "gemma3", label: "Gemma 3" },
];

export const CLAUDE_FALLBACK_MODELS: readonly BridgeModelPreset[] = [
	{ id: "claude-opus-5-5", label: "Claude Opus 5.5" },
	{ id: "claude-fable-5-2", label: "Claude Fable 5.2" },
	{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
	{ id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
];

export const CODEX_FALLBACK_MODELS: readonly BridgeModelPreset[] = [
	{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
	{ id: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
	{ id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
	{ id: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
	{ id: "gpt-6-astra", label: "GPT-6-Astra" },
	{ id: "gpt-6-sol", label: "GPT-6-Sol" },
	{ id: "gpt-6-luna", label: "GPT-6-Luna" },
];

/** Matches `muse exec --list-models` (Muse Code 1.4.28); the live list wins. */
export const MUSE_FALLBACK_MODELS: readonly BridgeModelPreset[] = [
	{ id: "muse-ember-1.1", label: "Muse Ember 1.1" },
	{ id: "muse-ember-1.0", label: "Muse Ember 1.0" },
	{ id: "muse-spark-1.3", label: "Muse Spark 1.3" },
	{ id: "muse-spark-1.2", label: "Muse Spark 1.2" },
];

/** Grok Build CLI has no verified machine-readable model list; static only. */
export const GROK_FALLBACK_MODELS: readonly BridgeModelPreset[] = [
	{ id: "grok-4.6", label: "Grok 4.6" },
];
