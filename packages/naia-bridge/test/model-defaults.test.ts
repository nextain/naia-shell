import { describe, expect, it } from "vitest";
import {
	AGY_FALLBACK_MODELS,
	CLAUDE_FALLBACK_MODELS,
	CODEX_FALLBACK_MODELS,
	DEFAULT_VOICE_MODEL,
	LOCAL_OPENAI_FALLBACK_MODELS,
	resolveVoiceModel,
} from "../src/model-defaults.js";

describe("bridge model-defaults (single config point)", () => {
	it("keeps the built-in voice default", () => {
		expect(DEFAULT_VOICE_MODEL).toBe("voxcpm2");
	});

	it("resolves explicit > env > default", () => {
		expect(resolveVoiceModel("custom-voice", {})).toBe("custom-voice");
		expect(resolveVoiceModel("  custom-voice  ", {})).toBe("custom-voice");
		expect(
			resolveVoiceModel(undefined, { NAIA_BRIDGE_VOICE_MODEL: "env-voice" }),
		).toBe("env-voice");
		expect(
			resolveVoiceModel("", { NAIA_BRIDGE_VOICE_MODEL: "  env-voice  " }),
		).toBe("env-voice");
		expect(resolveVoiceModel(undefined, {})).toBe("voxcpm2");
		expect(resolveVoiceModel("explicit", { NAIA_BRIDGE_VOICE_MODEL: "env" })).toBe(
			"explicit",
		);
	});

	it("keeps adapter fallback catalogs intact", () => {
		expect(AGY_FALLBACK_MODELS).toHaveLength(10);
		expect(AGY_FALLBACK_MODELS[0]).toEqual({
			id: "gemini-4-neon-high",
			label: "Gemini 4 Neon (High)",
		});
		expect(CLAUDE_FALLBACK_MODELS.map((m) => m.id)).toEqual([
			"claude-opus-5-5",
			"claude-fable-5-2",
			"claude-sonnet-5-5",
			"claude-haiku-5-5",
		]);
		expect(CODEX_FALLBACK_MODELS.map((m) => m.id)).toEqual([
			"gpt-6.2-sol",
			"gpt-6.2-astra",
			"gpt-6.1-terra",
			"gpt-6.1-sol",
			"gpt-6-astra",
			"gpt-6-sol",
			"gpt-6-luna",
		]);
		expect(LOCAL_OPENAI_FALLBACK_MODELS.map((m) => m.id)).toEqual([
			"Qwen4-35B-A3B-Heretic-Q4_K_M",
			"Inkling-2-Mini-Uncensored",
			"llama3.3",
			"gemma3",
		]);
	});
});
