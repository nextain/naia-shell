import { describe, expect, it } from "vitest";
import {
	assertNoSecretsInMasterState,
	extractMasterBrainRouting,
	extractMasterPersonaSettings,
	MAX_RAW_FS_WRITE_BYTES,
} from "../src/index.js";

describe("Wave 2B: Master Bridge Persona Sync contract & raw FS write limit", () => {
	it("extracts nested personaSync without disturbing brain routing fields", () => {
		const settings = {
			bridgeAdapter: "codex",
			bridgeModel: "gpt-5.4",
			bridgeReasoningEffort: "high",
			personaSync: {
				agentName: "  루나  ",
				userName: "대표님",
				honorific: "대표님",
				speechStyle: "polite",
				persona: "따뜻하고 명확한 비서",
				personaDisabled: false,
				personaFields: {
					personality: "차분하고 논리적",
					tone: "정중한 해요체",
					rules: "핵심부터 답한다",
					greeting: "안녕하세요, 대표님!",
					direct: "",
				},
				userPersona: "따뜻하고 명확한 비서",
				activeCardId: null,
				personaUpdatedAt: 1796600000000,
			},
		};

		const routing = extractMasterBrainRouting(settings);
		const persona = extractMasterPersonaSettings(settings);

		expect(routing?.bridgeAdapter).toBe("codex");
		expect(routing?.bridgeModel).toBe("gpt-5.4");
		expect(persona).toEqual({
			agentName: "루나",
			userName: "대표님",
			honorific: "대표님",
			speechStyle: "polite",
			persona: "따뜻하고 명확한 비서",
			personaDisabled: false,
			personaFields: {
				personality: "차분하고 논리적",
				tone: "정중한 해요체",
				rules: "핵심부터 답한다",
				greeting: "안녕하세요, 대표님!",
				direct: "",
			},
			userPersona: "따뜻하고 명확한 비서",
			activeCardId: null,
			personaUpdatedAt: 1796600000000,
		});
		expect(() => assertNoSecretsInMasterState(settings)).not.toThrow();
	});

	it("returns null when personaUpdatedAt is missing or invalid", () => {
		expect(extractMasterPersonaSettings(null)).toBeNull();
		expect(
			extractMasterPersonaSettings({
				bridgeAdapter: "codex",
				bridgeRoutingUpdatedAt: 1796600000000,
			}),
		).toBeNull();
		expect(
			extractMasterPersonaSettings({
				personaSync: { agentName: "루나", personaUpdatedAt: 0 },
			}),
		).toBeNull();
	});

	it("rejects secret keys or credential values nested inside personaSync", () => {
		expect(() =>
			assertNoSecretsInMasterState({
				personaSync: {
					agentName: "루나",
					apiKey: "should-never-sync",
					personaUpdatedAt: 1796600000000,
				},
			}),
		).toThrow(/Secret field is forbidden/);

		expect(() =>
			assertNoSecretsInMasterState({
				personaSync: {
					agentName: "루나",
					persona: "sk-proj-1234567890abcdef1234567890",
					personaUpdatedAt: 1796600000000,
				},
			}),
		).toThrow(/Secret value is forbidden/);
	});

	it("aligns MAX_RAW_FS_WRITE_BYTES to 260 MiB (>= 256 MiB NVA max)", () => {
		expect(MAX_RAW_FS_WRITE_BYTES).toBe(260 * 1024 * 1024);
	});
});
