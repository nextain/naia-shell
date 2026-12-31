/**
 * Single source of truth for model-name defaults (alpha-shell-model-defaults-1211).
 *
 * Every model id literal used as a default, fallback, preference, mapping key,
 * retired entry, or recommendation entry lives here. Other files must only
 * reference these exported names — never repeat the id strings.
 *
 * Values are moved verbatim; nothing is renamed or repriced. The single
 * exception is MIRROR_TRANSLATE_GEMINI_MODEL (see its comment).
 */
import type { LlmModelMeta } from "./types";

// ─── Provider defaults (S1) ────────────────────────────────────────────────
export const NEXTAIN_DEFAULT_MODEL = "gpt-6-luna";
export const CLAUDE_CODE_DEFAULT_MODEL = "claude-sonnet-5";
export const CODEX_DEFAULT_MODEL = "gpt-5.6-sol";
export const GROK_DEFAULT_MODEL = "grok-4.6";

// ─── Kiosk demo main model + fallbacks (S5; re-exported by config-seed) ────
export const KIOSK_DEMO_LLM_MODEL = "gpt-5.6-luna";
export const KIOSK_DEMO_LLM_FALLBACK_MODELS = [
	"deepseek-v4-pro",
	"deepseek-v4-flash",
	"solar-pro4",
	"solar-mini",
] as const;

// ─── Provider catalogs (offline fallback lineup; live data wins) ──────────
export const NEXTAIN_CHAT_MODELS: LlmModelMeta[] = [
	{
		id: "deepseek-v4.1-flash",
		label: "DeepSeek V4.1 Flash",
		capabilities: ["llm"],
		supportsTools: true,
		pricing: [0.33, 1.32],
		cachePricing: { read: 0.0066, write: null },
	},
	{
		id: "gpt-6.1-terra",
		label: "GPT-6.1 Terra",
		capabilities: ["llm"],
	},
	{
		id: NEXTAIN_DEFAULT_MODEL,
		label: "GPT-6 Luna",
		capabilities: ["llm"],
		supportsTools: true,
		pricing: [0.11, 0.55],
	},
	{
		// Gateway routes/prices this model and advertises verified tool calling.
		// Keep the offline fallback aligned so a transient catalog outage cannot
		// silently strip Shell skills from the default model.
		id: "deepseek-v4-flash",
		label: "DeepSeek V4 Flash",
		capabilities: ["llm"],
		supportsTools: true,
		upstreamProvider: "unknown",
		lifecycle: "unknown",
	},
	{
		// Korean domestic. Tool calling verified against the Upstage
		// deployment and wired through the gateway (naia-anyllm#64).
		id: "solar-pro4",
		label: "Solar Pro 4",
		capabilities: ["llm"],
		supportsTools: true,
		upstreamProvider: "unknown",
		lifecycle: "unknown",
	},
	{
		id: "solar-mini",
		label: "Solar Mini",
		capabilities: ["llm"],
		supportsTools: true,
		upstreamProvider: "unknown",
		lifecycle: "unknown",
	},
	{
		// Motif 3 CBT. Two live probes returned structured tool_calls in 9/10
		// then 10/10 requests (requested-function matches: 8/10 then 9/10).
		id: "motif-3",
		label: "Motif 3",
		capabilities: ["llm"],
		supportsTools: true,
		upstreamProvider: "unknown",
		lifecycle: "unknown",
	},
	{
		id: KIOSK_DEMO_LLM_MODEL,
		label: "Naia Luna",
		capabilities: ["llm"],
		supportsTools: true,
		upstreamProvider: "unknown",
		lifecycle: "unknown",
	},
];

export const CLAUDE_CODE_MODELS: LlmModelMeta[] = [
	{ id: "claude-fable-5", label: "Claude Fable 5", capabilities: ["llm"] },
	{ id: "claude-opus-4-8", label: "Claude Opus 4.8", capabilities: ["llm"] },
	{
		id: CLAUDE_CODE_DEFAULT_MODEL,
		label: "Claude Sonnet 5",
		capabilities: ["llm"],
	},
	{
		id: "claude-sonnet-4-6",
		label: "Claude Sonnet 4.6",
		capabilities: ["llm"],
	},
	{
		id: "claude-haiku-4-5-20251001",
		label: "Claude Haiku 4.5",
		capabilities: ["llm"],
	},
];

export const CODEX_MODELS: LlmModelMeta[] = [
	{
		id: CODEX_DEFAULT_MODEL,
		label: "GPT-5.6 Sol (Codex)",
		capabilities: ["llm"],
	},
	{
		id: "gpt-5.6-terra",
		label: "GPT-5.6 Terra (Codex)",
		capabilities: ["llm"],
	},
	{
		id: KIOSK_DEMO_LLM_MODEL,
		label: "GPT-5.6 Luna (Codex)",
		capabilities: ["llm"],
	},
	{ id: "gpt-5.5", label: "GPT-5.5 (Codex)", capabilities: ["llm"] },
];

export const GROK_MODELS: LlmModelMeta[] = [
	{ id: GROK_DEFAULT_MODEL, label: "Grok 4.6", capabilities: ["llm"] },
	{ id: "grok-4.5", label: "Grok 4.5", capabilities: ["llm"] },
];

// ─── Migration policy data (S2/S9) ─────────────────────────────────────────
/** Pre-migration legacy id that still migrates even when served. */
export const LEGACY_TERRA_MODEL_ID = "gpt-6.1-terra";

/** Kiosk fallback order (S2 kiosk branch). */
export const KIOSK_MIGRATION_FALLBACK_ORDER: readonly string[] = [
	KIOSK_DEMO_LLM_MODEL,
	"deepseek-v4-pro",
	"deepseek-v4-flash",
];

/** Standard fallback order (S2 non-kiosk branch). */
export const NEXTAIN_MIGRATION_FALLBACK_ORDER: readonly string[] = [
	"deepseek-v4.1-flash",
	LEGACY_TERRA_MODEL_ID,
	NEXTAIN_DEFAULT_MODEL,
	KIOSK_DEMO_LLM_MODEL,
	"deepseek-v4-pro",
	"deepseek-v4-flash",
];

/**
 * Naia-account ids deliberately retired from the `nextain` provider.
 * They move to the default even when the gateway still serves them:
 * #670 trimmed the picker to four cheap models (FR-NAIA-AZURE.1), and #603
 * removed the Naia Google live path. Claude was removed from the Naia gateway
 * on 2026-12-10 (Azure marketplace billing), so users who picked one move too.
 */
export const RETIRED_NEXTAIN_MODEL_IDS: ReadonlySet<string> = new Set([
	"gemini-3.1-flash-lite",
	"grok-4.3",
	"HCX-007",
	"HCX-DASH-002",
	"gpt-5.6-sol",
	"claude-opus-5",
	"gemini-3.5-flash",
	"azure-realtime",
	"naia-0.9-omni-24g",
	"gemini-2.5-flash-live",
	"claude-haiku-5-5",
	"claude-sonnet-5-5",
	"claude-opus-5-5",
	"claude-fable-5-2",
]);

/** Tool-capable Naia fallback used when no live catalog confirms a model. */
export const OPENCODE_NAIA_FALLBACK_MODEL = "deepseek-v4-flash";

/** Retired live-voice model ids (voice domain; centralized with the chat set). */
export const RETIRED_LIVE_MODELS: ReadonlySet<string> = new Set([
	"gemini-2.5-flash-live",
	"gemini-live-2.5-flash-native-audio",
	"gemini-2.5-flash-native-audio-preview-12-2025",
	"gpt-4o-realtime",
	"gpt-4o-mini-realtime-preview",
]);

// ─── Display labels (model-label S-list row + registry map) ───────────────
export const NAIA_MODEL_DISPLAY_LABELS: Readonly<Record<string, string>> = {
	"gpt-6-luna": "GPT-6 Luna",
	"gpt-6.1-terra": "GPT-6.1 Terra",
	"gpt-6.2-sol": "GPT-6.2 Sol",
	"gpt-6.2-astra": "GPT-6.2 Astra",
	"claude-haiku-5-5": "Claude Haiku 5.5",
	"claude-sonnet-5-5": "Claude Sonnet 5.5",
	"claude-opus-5-5": "Claude Opus 5.5",
	"claude-fable-5-2": "Claude Fable 5.2",
	"deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
	"deepseek-v4-pro": "DeepSeek V4 Pro",
	"grok-4.7": "Grok 4.7",
	"solar-pro4": "Solar Pro 4",
};

// ─── Product order / recommendation tables (가 표) ─────────────────────────
// Product recommendation order for general chat, reviewed 2026-08-08.
// This is a tier-based Naia recommendation, not a fabricated cross-vendor score.
// (Evidence links live on the sortModels doc comment in registry.ts.)
// Product recommendation order; the remaining models keep catalog order.
export const NAIA_PRODUCT_ORDER: Readonly<Record<string, number>> = {
	"deepseek-v4.1-flash": 1,
	"gpt-6.1-terra": 2,
	"gpt-6-luna": 3,
	"solar-pro4": 4,
	[KIOSK_DEMO_LLM_MODEL]: 5,
	"motif-3": 6,
};

export const NAIA_GENERAL_CHAT_RECOMMENDATION: Readonly<Record<string, number>> = {
	"gpt-5.6-sol": 1,
	"gemini-3.7-flash": 1,
	"gemini-3.1-pro-preview": 1,
	"grok-4.3": 2,
	"deepseek-v4-pro": 2,
	"deepseek-v4-flash": 2,
	"gemini-3.6-flash": 2,
	"gemini-3.5-flash": 2,
	"solar-pro4": 2,
	"motif-3": 3,
	"HCX-007": 2,
	[KIOSK_DEMO_LLM_MODEL]: 3,
	"solar-mini": 3,
	"HCX-DASH-002": 3,
	"gemini-3.5-flash-lite": 3,
	"gemini-3.1-flash-lite": 3,
	"azure-realtime": 4,
	"naia-0.9-omni-24g": 5,
	"claude-opus-5": 5,
};

// ─── Small-model preferences + thinking map (S3) ───────────────────────────
/** Local small-model install candidate tag (S10 shell side). */
export const LOCAL_SMALL_MODEL = "huihui_ai/qwen3.5-abliterated:4B";

/** Non-kiosk small-model preference (S3 defaultSmallModel). */
export const SMALL_MODEL_PREFERENCE: readonly string[] = [
	"gpt-6-luna",
	"deepseek-v4.1-flash",
	"gpt-5.6-luna",
];

/** Kiosk small-model preference (S3 defaultMainModel kiosk branch). */
export const SMALL_MODEL_PREFERENCE_KIOSK: readonly string[] = [
	"deepseek-v4.1-flash",
	"gpt-6.1-terra",
	"gpt-6-luna",
	"solar-pro4",
];

/** Default small-model preference (S3 defaultMainModel standard branch). */
export const SMALL_MODEL_PREFERENCE_DEFAULT: readonly string[] = [
	"gpt-6-luna",
	"deepseek-v4.1-flash",
	"gpt-6.1-terra",
	"solar-pro4",
];

/** Web-agent small-model pair (S3 SettingsTab web list). */
export const SMALL_MODEL_WEB_PREFERENCE: readonly string[] = [
	"deepseek-v4.1-flash",
	"gpt-6-luna",
];

/** Model excluded from the small-model picker (S3 SettingsTab filter). */
export const SOLAR_MINI_MODEL_ID = "solar-mini";

/** Models tagged as cost-saving in the model label (model-label row). */
export const COST_SAVING_MODEL_IDS: readonly string[] = [
	"gpt-5.6-luna",
	"solar-mini",
];

/** Per-model default thinking level (S3 defaultThinkingLevel + S7). */
export const THINKING_LEVEL_BY_MODEL: Readonly<
	Record<string, "high" | "xhigh">
> = {
	"gpt-6-luna": "high",
	"deepseek-v4.1-flash": "xhigh",
	"gpt-6.1-terra": "xhigh",
};

/** Reasoning effort sent for legacy Terra/Luna routes (S7 web-worker branch). */
export const LEGACY_HIGH_EFFORT_MODEL_IDS: readonly string[] = [
	"gpt-6.1-terra",
	"gpt-5.6-luna",
];

/** Kiosk model allowed the `max` thinking level (S3 defaultMainModel). */
export const MAX_THINKING_MODEL_ID = "gpt-6-luna";

/** Naia-account default for the small (memory) LLM (S3 surfacing). */
export const NAIA_SMALL_LLM_DEFAULT = {
	provider: "nextain",
	model: "gpt-5.4-nano",
} as const;

// ─── Slot defaults (S4) ────────────────────────────────────────────────────
export const SLOT_MAIN_DEFAULT = {
	provider: "nextain",
	model: "gpt-6-luna",
	thinkingLevel: "high",
} as const;

export const SLOT_SUB_DEFAULT = {
	provider: "nextain",
	model: "gpt-6-luna",
	thinkingLevel: "low",
} as const;

// ─── App-store / theme fallbacks (S8) ──────────────────────────────────────
export const APP_STORE_FALLBACK_LLM = {
	provider: "nextain",
	model: "gpt-6.1-terra",
} as const;

export const THEME_PREVIEW_FALLBACK_LLM = {
	provider: "nextain",
	model: "gpt-5.6-luna",
} as const;

// ─── Bridge adapter presets (shell UI copy; bridge owns its own copy) ─────
export const ADAPTER_MODEL_PLACEHOLDERS: Readonly<Record<string, string>> = {
	agy: "직접 입력 (예: gemini-4-neon-high)",
	claude: "직접 입력 (예: claude-opus-5-5 / claude-fable-5-2)",
	codex: "직접 입력 (예: gpt-6.2-sol / gpt-6.2-astra)",
	grok: "직접 입력 (예: grok-4.6)",
	muse: "직접 입력 (예: muse-ember-1.1 / muse-spark-1.3)",
	opencode: "직접 입력 (예: provider/model)",
	"local-openai": "직접 입력 (예: Qwen4-35B-A3B-Heretic-Q4_K_M)",
};

export interface AdapterModelPreset {
	readonly value: string;
	readonly label: string;
}

export const ADAPTER_MODEL_PRESETS: Readonly<
	Record<string, readonly AdapterModelPreset[]>
> = {
	agy: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
		{ value: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
		{ value: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
		{ value: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
		{ value: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
		{ value: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
		{ value: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
		{ value: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
		{ value: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
		{ value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
		{ value: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
	],
	claude: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "claude-opus-5-5", label: "Claude Opus 5.5" },
		{ value: "claude-fable-5-2", label: "Claude Fable 5.2" },
		{ value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
		{ value: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
	],
	codex: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
		{ value: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
		{ value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
		{ value: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
		{ value: "gpt-6-astra", label: "GPT-6-Astra" },
		{ value: "gpt-6-sol", label: "GPT-6-Sol" },
		{ value: "gpt-6-luna", label: "GPT-6-Luna" },
	],
	grok: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "grok-4.6", label: "Grok 4.6" },
	],
	muse: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "muse-ember-1.1", label: "Muse Ember 1.1" },
		{ value: "muse-ember-1.0", label: "Muse Ember 1.0" },
		{ value: "muse-spark-1.3", label: "Muse Spark 1.3" },
		{ value: "muse-spark-1.2", label: "Muse Spark 1.2" },
	],
	opencode: [{ value: "", label: "OpenCode 기본 설정 이용" }],
	"local-openai": [
		{ value: "", label: "서버 기본 모델 (자동)" },
		{ value: "Qwen4-35B-A3B-Heretic-Q4_K_M", label: "Qwen4 35B A3B" },
		{ value: "Inkling-2-Mini-Uncensored", label: "Inkling 2 Mini" },
		{ value: "llama3.3", label: "Llama 3.3" },
		{ value: "gemma3", label: "Gemma 3" },
	],
};

// ─── Mirror-translate script defaults (S13) ────────────────────────────────
// Read by scripts/mirror-translate.mjs (parsed from this source; the script
// must not hardcode model ids). `MIRROR_TRANSLATE_GEMINI_MODEL` replaces the
// retired `gemini-3.1-flash-lite`: that id is in RETIRED_NEXTAIN_MODEL_IDS, so
// the gemini-CLI default moves to the living `gemini-3.5-flash-lite` tier.
export const MIRROR_TRANSLATE_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const MIRROR_TRANSLATE_DEFAULT_MODEL = "haiku";

// ─── WebLLM in-browser chat ids (review finding #1) ───────────────────────
// Moved verbatim from lib/web-runtime/webllm-model.ts. Values unchanged;
// that module now re-exports these names so existing imports keep working.
export const WEB_LLM_MODEL_ID = "Qwen3.5-4B-q4f16_1-MLC";
export const WEB_LLM_FALLBACK_F32 = "Qwen3.5-4B-q4f32_1-MLC";
export const WEB_LLM_GEMMA_MODEL_ID = "gemma3-1b-it-q4f16_1-MLC";

export const WEB_LLM_MODEL_IDS = [
	WEB_LLM_MODEL_ID,
	WEB_LLM_FALLBACK_F32,
	WEB_LLM_GEMMA_MODEL_ID,
] as const;

export type WebLlmModelId = (typeof WEB_LLM_MODEL_IDS)[number];

export const LEGACY_WEB_LLM_MODEL_IDS = [
	"Qwen3-4B-q4f16_1-MLC",
	"Qwen3-4B-q4f32_1-MLC",
] as const;

export type LegacyWebLlmModelId = (typeof LEGACY_WEB_LLM_MODEL_IDS)[number];

export const WEB_LLM_MODEL_LABELS: Record<WebLlmModelId, string> = {
	[WEB_LLM_MODEL_ID]: "Qwen3.5 4B (4bit f16)",
	[WEB_LLM_FALLBACK_F32]: "Qwen3.5 4B (4bit f32)",
	[WEB_LLM_GEMMA_MODEL_ID]: "Gemma 3 1B (4bit f16)",
};

export const LEGACY_WEB_LLM_MODEL_LABELS: Record<LegacyWebLlmModelId, string> = {
	[LEGACY_WEB_LLM_MODEL_IDS[0]]: "Qwen3 4B (4bit f16)",
	[LEGACY_WEB_LLM_MODEL_IDS[1]]: "Qwen3 4B (4bit f32)",
};

// ─── Voice live/TTS defaults (review finding #1) ─────────────────────────
// Moved verbatim from voice/TTS modules. Values unchanged; importers must
// reference these names instead of repeating the id strings.
export const AZURE_REALTIME_VOICE_MODEL_ID = "azure-realtime";
export const NAIA_OMNI_VOICE_MODEL_ID = "naia-0.9-omni-24g";
export const VOXCPM2_TTS_MODEL_ID = "voxcpm2";
export const WEBGPU_VOXCPM2_MODEL_ID = "voxcpm2-webgpu-onnx";
