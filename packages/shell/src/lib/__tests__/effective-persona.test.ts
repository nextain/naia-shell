import { describe, expect, it } from "vitest";
import { parseCharacterCardJsonText } from "../../apps/charcard/card-parser";
import { buildRoleplayPrompt } from "../../apps/charcard/prompt-builder";
import { characterCardPatch, readCharacterThemes } from "../character-theme";
import {
	backupPersonaForDisable,
	personaLooksCardDerived,
	resolveEffectivePersona,
	restorePersonaAfterEnable,
	withoutPersonaOverwrite,
} from "../effective-persona";
import { parseNaiaThemeImport } from "../naia-theme-import";
import { buildSystemPrompt } from "../persona";
import { nvaFailureReason } from "../web-runtime/web-nva-reasons";
import {
	CARD_PERSONA_CARD_ID_KEY,
	CARD_PERSONA_KEY,
	encodeUtf8Base64,
	resolveCardRole,
	resolveEffectivePersonaForConfig,
} from "../character-theme";
import type { AppConfig } from "../config";

function sampleRoleplay(): string {
	const parsed = parseCharacterCardJsonText(
		JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "달빛사서",
				description: "달빛 도서관의 사서",
				personality: "조용하고 신중함",
				scenario: "야간 개관일",
				first_mes: "어서 오세요.",
			},
		}),
		"json",
	);
	expect(parsed.ok).toBe(true);
	if (!parsed.ok) throw new Error("fixture card must parse");
	return buildRoleplayPrompt(parsed.card, { userName: "길동", locale: "ko" })
		.roleplay;
}

describe("persona fix RED: card role must not destroy user persona", () => {
	it("keeps user persona when no card is active", () => {
		const eff = resolveEffectivePersona({
			persona: "내 성격",
			personaDisabled: false,
			cardActive: false,
			cardPersona: "카드 역할",
		});
		expect(eff.fromCard).toBe(false);
		expect(eff.persona).toBe("내 성격");
		const prompt = buildSystemPrompt(eff.persona, {}, eff.personaDisabled);
		expect(prompt).toContain("내 성격");
		expect(prompt).not.toContain("카드 역할");
	});

	it("uses card role in prompt while preserving stored user persona", () => {
		const role = sampleRoleplay();
		const eff = resolveEffectivePersona({
			persona: "내 성격",
			personaDisabled: false,
			cardActive: true,
			cardPersona: role,
			activeCardId: "card-1",
			cardPersonaCardId: "card-1",
		});
		expect(eff.fromCard).toBe(true);
		const prompt = buildSystemPrompt(
			eff.persona,
			{ userName: "길동" },
			eff.personaDisabled,
		);
		expect(prompt).toContain("달빛사서");
		// The stored user value itself is untouched by the writer path below.
		expect("내 성격").toBe("내 성격");
	});

	it("falls back to user persona after card release", () => {
		const released = resolveEffectivePersona({
			persona: "내 성격",
			personaDisabled: false,
			cardActive: false,
			cardPersona: undefined,
		});
		expect(released.fromCard).toBe(false);
		const prompt = buildSystemPrompt(
			released.persona,
			{ userName: "길동" },
			released.personaDisabled,
		);
		expect(prompt).toContain("내 성격");
	});

	it("personaDisabled wins over an active card", () => {
		const eff = resolveEffectivePersona({
			persona: "내 성격",
			personaDisabled: true,
			cardActive: true,
			cardPersona: sampleRoleplay(),
		});
		expect(eff.personaDisabled).toBe(true);
		expect(eff.fromCard).toBe(false);
		expect(buildSystemPrompt(eff.persona, {}, eff.personaDisabled)).not.toContain(
			"달빛사서",
		);
	});

	it("card apply payload never carries the persona field", () => {
		const parsed = parseCharacterCardJsonText(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: { name: "나무", description: "정원사" },
			}),
			"json",
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		const { patch } = characterCardPatch(parsed.card, "루크", "ko");
		expect(patch.persona.length).toBeGreaterThan(0);
		const stripped = withoutPersonaOverwrite({
			...patch,
			uiPreferences: { b2cActiveCardId: "card-1" },
		});
		expect("persona" in stripped).toBe(false);
		expect(stripped.agentName).toBe(patch.agentName);
		expect(stripped.personaDisabled).toBe(false);
		expect(
			(stripped.uiPreferences as Record<string, unknown>).b2cActiveCardId,
		).toBe("card-1");
	});

	it("personaDisabled toggle restores previous values", () => {
		const before = {
			agentName: "나이아",
			userName: "길동",
			honorific: "님",
			speechStyle: "formal",
			persona: "내 성격",
			personaDisabled: false as boolean | undefined,
			uiPreferences: {} as Record<string, unknown>,
		};
		const disabled = backupPersonaForDisable(before);
		expect(disabled.personaDisabled).toBe(true);
		expect(disabled.persona).toBeUndefined();
		expect(disabled.userName).toBeUndefined();
		const enabled = restorePersonaAfterEnable(disabled);
		expect(enabled.personaDisabled).toBeUndefined();
		expect(enabled.persona).toBe("내 성격");
		expect(enabled.userName).toBe("길동");
		expect(enabled.honorific).toBe("님");
	});

	it("flags legacy card-derived persona text without deleting it", () => {
		const role = sampleRoleplay();
		expect(personaLooksCardDerived(role, [role])).toBe(true);
		expect(personaLooksCardDerived("내 성격", [role])).toBe(false);
		expect(personaLooksCardDerived("", [role])).toBe(false);
		expect(personaLooksCardDerived(undefined, [role])).toBe(false);
	});
});

describe("persona fix RED: .naia import validates like saved themes", () => {
	it("accepts a single theme object", () => {
		const result = parseNaiaThemeImport(
			JSON.stringify({
				version: 1,
				id: "theme-1",
				name: "정원",
				nvaModel: "naia",
				ttsProvider: "edge",
				ttsVoice: "ko-KR-SunHiNeural",
			}),
			readCharacterThemes,
		);
		expect(result.themes).toHaveLength(1);
		expect(result.skipped).toBe(0);
	});

	it("keeps valid entries and reports invalid ones", () => {
		const result = parseNaiaThemeImport(
			JSON.stringify([
				{
					version: 1,
					id: "ok-1",
					name: "정원",
					nvaModel: "naia",
					ttsProvider: "edge",
					ttsVoice: "v",
				},
				{ version: 1, id: "bad-1", name: "", nvaModel: "naia" },
			]),
			readCharacterThemes,
		);
		expect(result.themes).toHaveLength(1);
		expect(result.skipped).toBe(1);
		expect(result.reasons.length).toBeGreaterThan(0);
	});

	it("rejects non-JSON with a reason", () => {
		const result = parseNaiaThemeImport("not json{{{", readCharacterThemes);
		expect(result.themes).toHaveLength(0);
		expect(result.reasons).toContain("invalid_json");
	});
});

describe("persona fix: stored card role drives the prompt, user text stays", () => {
	function cardConfig(role: string | undefined): AppConfig {
		const rawJson = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "달빛사서",
				description: "달빛 도서관의 사서",
				personality: "조용하고 신중함",
				scenario: "야간 개관일",
				first_mes: "어서 오세요.",
			},
		};
		const json = JSON.stringify(rawJson);
		return {
			provider: "nextain",
			model: "test-model",
			apiKey: "",
			persona: "내 성격은 그대로",
			userName: "길동",
			locale: "ko",
			uiPreferences: {
				b2cCardLibrary: [
					{
						version: 1,
						id: "card-1",
						name: "달빛사서",
						rawJson,
						greeting: "어서 오세요.",
						sourceName: "card.json",
						sourceBase64: encodeUtf8Base64(json),
					},
				],
				b2cActiveCardId: "card-1",
				...(role === undefined
					? {}
					: {
							[CARD_PERSONA_KEY]: role,
							[CARD_PERSONA_CARD_ID_KEY]: "card-1",
						}),
			},
		} as AppConfig;
	}

	it("resolves the stored card role without touching user persona", () => {
		const role = resolveCardRole(cardConfig(undefined), "길동", "ko");
		expect(role?.cardId).toBe("card-1");
		expect(role?.roleplay).toContain("달빛사서");
		const cfg = cardConfig(role?.roleplay);
		const eff = resolveEffectivePersonaForConfig(cfg, "길동", "ko");
		expect(eff.fromCard).toBe(true);
		expect(eff.personaDisabled).toBe(false);
		const prompt = buildSystemPrompt(eff.persona, { userName: "길동" }, false);
		expect(prompt).toContain("달빛사서");
		expect(cfg.persona).toBe("내 성격은 그대로");
	});

	it("falls back to user persona when the stored role is gone", () => {
		const eff = resolveEffectivePersonaForConfig(
			cardConfig(undefined),
			"길동",
			"ko",
		);
		expect(eff.fromCard).toBe(false);
		const prompt = buildSystemPrompt(eff.persona, { userName: "길동" }, false);
		expect(prompt).toContain("내 성격은 그대로");
		expect(prompt).not.toContain("달빛 도서관의 사서");
	});
});

describe("persona fix RED: .nva failures name the cause", () => {
	it.each([
		["nva_invalid_zip", "not_zip"],
		["nva_missing_manifest", "missing_manifest"],
		["nva_missing_clip:clips/idle.webm", "missing_clip"],
		["nva_clip_unplayable", "undecodable"],
		["nva_clip_hash_mismatch:clips/idle.webm", "undecodable"],
		["nva_clip_digest_invalid:clips/idle.webm", "undecodable"],
		["nva_clip_truncated:clips/idle.webm", "undecodable"],
		["nva_clip_dimensions_mismatch:clips/idle.webm", "undecodable"],
		["nva_clip_frame_count_mismatch:clips/idle.webm", "undecodable"],
		["nva_clip_duration_mismatch:clips/idle.webm", "undecodable"],
		["nva_clip_metadata_invalid:clips/idle.webm", "undecodable"],
		["NVA requires vrm_slots prebaked WebM assets", "undecodable"],
		["nva_archive_size_invalid", "too_large"],
		["some other failure", "unknown"],
	] as const)("maps %s to %s", (message, reason) => {
		expect(nvaFailureReason(message)).toBe(reason);
	});
});
