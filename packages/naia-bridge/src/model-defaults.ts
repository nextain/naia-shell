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

export type LocalModelTierId = "8gb_fallback" | "12_16gb" | "24gb_plus";

export interface LocalModelArtifactRef {
	readonly source: "ollama" | "huggingface_gguf";
	readonly id: string;
	readonly quant?: string;
	readonly pullCommand?: string;
	readonly approxDownloadGb?: number;
	readonly approxVramGb?: number;
	readonly extras?: readonly string[];
	readonly notes?: readonly string[];
}

export interface RecommendedLocalModelEntry {
	readonly id: string;
	readonly label: string;
	readonly tier: LocalModelTierId;
	readonly minVramMb: number;
	readonly minSystemRamGb?: number;
	readonly architecture: string;
	readonly license?: string;
	readonly primary: boolean;
	readonly recommendedNumCtx: number;
	readonly summary: string;
	readonly caveats: readonly string[];
	readonly artifacts: readonly LocalModelArtifactRef[];
	readonly matchAliases: readonly string[];
}

export interface RecommendedModelTierSpec {
	readonly id: LocalModelTierId;
	readonly label: string;
	readonly minVramMb: number;
	readonly maxVramMb: number | null;
	readonly defaultNumCtx: number;
	readonly summary: string;
}

export const LOCAL_MODEL_TIERS: readonly RecommendedModelTierSpec[] = [
	{ id: "8gb_fallback", label: "8 GB fallback", minVramMb: 0, maxVramMb: 11263, defaultNumCtx: 8192, summary: "Small models for 8 GB GPUs or unknown hardware." },
	{ id: "12_16gb", label: "12–16 GB", minVramMb: 11264, maxVramMb: 22527, defaultNumCtx: 16384, summary: "Low-bit MoE with system memory offload." },
	{ id: "24gb_plus", label: "24 GB+", minVramMb: 22528, maxVramMb: null, defaultNumCtx: 16384, summary: "30B model with multimodal support." },
];

/** Recommendations are guidance; verify availability and memory use before pulling. */
export const LOCAL_MODEL_RECOMMENDATION_CATALOG: readonly RecommendedLocalModelEntry[] = [
	{
		id: "gemma3", label: "Gemma 3 4B", tier: "8gb_fallback", minVramMb: 0,
		architecture: "4B", primary: true, recommendedNumCtx: 8192,
		summary: "Small fallback for limited or unknown VRAM.",
		caveats: ["4B–7B Q4 models use roughly 2.5–4.5 GB VRAM; keep num_ctx at 8192 when sharing GPU with an avatar or TTS."],
		artifacts: [{ source: "ollama", id: "gemma3:4b", pullCommand: "ollama pull gemma3:4b" }],
		matchAliases: ["gemma3", "gemma3:4b"],
	},
	{
		id: "qwen3-4b", label: "Qwen3 4B", tier: "8gb_fallback", minVramMb: 0,
		architecture: "4B", primary: false, recommendedNumCtx: 8192,
		summary: "Alternative small fallback.", caveats: ["Keep num_ctx at 8192 when sharing GPU with an avatar or TTS."],
		artifacts: [{ source: "ollama", id: "qwen3:4b", pullCommand: "ollama pull qwen3:4b" }],
		matchAliases: ["qwen3-4b", "Qwen3-4B", "qwen3:4b"],
	},
	{
		id: "qwen4-35b-a3b", label: "Qwen4-35B-A3B", tier: "12_16gb", minVramMb: 11264, minSystemRamGb: 16,
		architecture: "MoE 35B total / 3B active", primary: true, recommendedNumCtx: 16384,
		summary: "Use IQ3_XXS with n-gram mmap offload and 16–32 GB system RAM.",
		caveats: ["Q4_K_M is ~34–36 GB including an ~11.5 GB n-gram table and does not fit solo in 16 GB VRAM.", "Use IQ3_XXS with n-gram table mmap offload to system RAM/SSD and 16–32 GB system RAM.", "Verify Ollama qwen4:35b-a3b tag availability and quant size before pulling; its default Q4 exceeds 16 GB VRAM.", "Verify third-party GGUF license; reduce num_ctx to 8192 if TTS shares the GPU."],
		artifacts: [
			{ source: "huggingface_gguf", id: "fstory97/Qwen4-35B-A3B-Unleashed-GGUF", quant: "IQ3_XXS", notes: ["Offload n-gram table via mmap to RAM/SSD; verify license."] },
			{ source: "ollama", id: "qwen4:35b-a3b", pullCommand: "ollama pull qwen4:35b-a3b", notes: ["Verify tag and quant size; default Q4 exceeds 16 GB VRAM."] },
		],
		matchAliases: ["qwen4-35b-a3b", "qwen4:35b-a3b", "Qwen4-35B-A3B-Heretic-Q4_K_M"],
	},
	{
		id: "muse-glimmer-1.5", label: "Meta Muse Glimmer 30B 1.5", tier: "24gb_plus", minVramMb: 22528,
		architecture: "Dense 30B Muse Spark distill", license: "Apache-2.0", primary: true, recommendedNumCtx: 16384,
		summary: "Q4_K_M ~17 GB weights plus ViT-G/14 mmproj, DFlash drafter and KV cache fits 24 GB VRAM.",
		caveats: ["Context up to 32768 when headroom allows; account for vision, drafter and KV cache."],
		artifacts: [{ source: "huggingface_gguf", id: "meta-models/Muse-Glimmer-1.5-30B-GGUF", quant: "Q4_K_M", approxVramGb: 17, extras: ["ViT-G/14 mmproj", "DFlash drafter"] }],
		matchAliases: ["muse-glimmer-1.5"],
	},
	{
		id: "muse-glimmer:30b", label: "Meta Muse Glimmer 30B", tier: "24gb_plus", minVramMb: 22528,
		architecture: "Dense 30B Muse Spark distill", license: "Apache-2.0", primary: false, recommendedNumCtx: 16384,
		summary: "Alternative Muse Glimmer 30B distribution.", caveats: ["Verify Ollama tag availability before pulling; allow VRAM for mmproj, DFlash and KV cache."],
		artifacts: [{ source: "ollama", id: "muse-glimmer:30b", pullCommand: "ollama pull muse-glimmer:30b" }, { source: "huggingface_gguf", id: "meta-models/Muse-Glimmer-30B-GGUF", quant: "Q4_K_M", extras: ["ViT-G/14 mmproj", "DFlash drafter"] }],
		matchAliases: ["muse-glimmer:30b"],
	},
];

/** Explicit request (including literal "default"), then runtime default, then fallback. */
export function resolveEffectiveLocalModel(requestModel: string | undefined, defaultModel?: string | null): string {
	return (typeof requestModel === "string" && requestModel.trim()) ||
		(typeof defaultModel === "string" && defaultModel.trim()) || "default";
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
