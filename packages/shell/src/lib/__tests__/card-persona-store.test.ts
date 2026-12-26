// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: (p: string) => p,
}));
vi.mock("../secure-store", () => ({
	getSecretKey: () => Promise.resolve(null),
	deleteSecretKey: () => Promise.resolve(),
	SECRET_KEYS: ["apiKey", "naiaKey", "memoryLlmApiKey"],
}));

import { DEFAULT_PERSONA } from "../persona";
import { setAdkPath, writeNaiaConfig } from "../adk-store";
import {
	CARD_PERSONA_CARD_ID_KEY,
	CARD_PERSONA_KEY,
} from "../character-theme";
import {
	CARD_VOICE_KEY,
	USER_AGENT_NAME_KEY,
	USER_PERSONA_KEY,
	applyCardToConfig,
	backupPersonaForDisable,
	buildCardVoiceBinding,
	diffUiPreferencesDelta,
	markUserSelectedVoiceDelta,
	readUserPersona,
	releaseCardFromConfig,
	releaseCardUiPreferencesDelta,
	resolveReleaseCardVoiceClear,
	restorePersonaAfterEnable,
	syncEffectivePersona,
} from "../effective-persona";

const ADK = "/tmp/card-persona-store-adk";
const ROLE = "당신은 달빛사서입니다. 조용하고 신중하게 말합니다.";
const base = () => ({
	provider: "openai",
	model: "gpt-4o",
	persona: "내 성격: 짧고 다정하게",
	agentName: "나이아",
	uiPreferences: {} as Record<string, unknown>,
});

// 실제 저장 경로(writeNaiaConfig)가 디스크에 쓰는 JSON 을 꺼낸다.
async function persisted(cfg: object) {
	mockInvoke.mockClear();
	await writeNaiaConfig(cfg as Record<string, unknown>);
	const call = (cmd: string) =>
		mockInvoke.mock.calls.find(([c]) => c === cmd)?.[1]?.json as
			| string
			| undefined;
	const agent = JSON.parse(call("write_naia_config") ?? "{}");
	const uiRaw = call("write_naia_ui_config");
	return { agent, ui: uiRaw ? JSON.parse(uiRaw) : {} };
}

beforeEach(async () => {
	mockInvoke.mockReset();
	mockInvoke.mockImplementation(async (c: string) =>
		c === "read_naia_ui_config" ? "" : undefined,
	);
	await setAdkPath(ADK);
});

describe("card persona store contract (real write path)", () => {
	it("(ㄱ)(ㄴ) card apply: config.json persona/agentName = card, user text preserved", async () => {
		const next = applyCardToConfig(
			base(),
			{ persona: ROLE, agentName: "달빛사서", uiPreferences: { b2cActiveCardId: "c1" } },
			{ id: "c1", persona: ROLE },
		);
		const { agent, ui } = await persisted(next);
		expect(agent.persona).toBe(ROLE);
		expect(agent.agentName).toBe("달빛사서");
		expect(ui.uiPreferences[USER_PERSONA_KEY]).toBe("내 성격: 짧고 다정하게");
		expect(ui.uiPreferences[USER_AGENT_NAME_KEY]).toBe("나이아");
		expect(ui.uiPreferences[CARD_PERSONA_KEY]).toBe(ROLE);
		expect(readUserPersona(next)).toBe("내 성격: 짧고 다정하게");
	});

	it("(ㄷ) release restores config.json persona and agentName", async () => {
		const applied = applyCardToConfig(
			base(),
			{ persona: ROLE, agentName: "달빛사서", uiPreferences: { b2cActiveCardId: "c1" } },
			{ id: "c1", persona: ROLE },
		);
		const { agent, ui } = await persisted(releaseCardFromConfig(applied));
		expect(agent.persona).toBe("내 성격: 짧고 다정하게");
		expect(agent.agentName).toBe("나이아");
		expect(ui.uiPreferences?.b2cActiveCardId).toBeUndefined();
		expect(ui.uiPreferences?.[CARD_PERSONA_KEY]).toBeUndefined();
		expect(ui.uiPreferences?.[CARD_PERSONA_CARD_ID_KEY]).toBeUndefined();
	});

	it("switching card keeps the first captured user values", () => {
		const one = applyCardToConfig(
			base(),
			{ agentName: "A", uiPreferences: { b2cActiveCardId: "c1" } },
			{ id: "c1", persona: "역할1" },
		);
		const two = applyCardToConfig(
			one,
			{ agentName: "B", uiPreferences: { b2cActiveCardId: "c2" } },
			{ id: "c2", persona: "역할2" },
		);
		expect(two.persona).toBe("역할2");
		const back = releaseCardFromConfig(two);
		expect(back.persona).toBe("내 성격: 짧고 다정하게");
		expect(back.agentName).toBe("나이아");
	});

	it("editing persona text while a card is active keeps card role on disk", async () => {
		const applied = applyCardToConfig(
			base(),
			{ agentName: "달빛사서", uiPreferences: { b2cActiveCardId: "c1" } },
			{ id: "c1", persona: ROLE },
		);
		const edited = syncEffectivePersona(
			{ ...applied, persona: "새 사용자 글" },
			{ userPersona: "새 사용자 글" },
		);
		const { agent, ui } = await persisted(edited);
		expect(agent.persona).toBe(ROLE);
		expect(ui.uiPreferences[USER_PERSONA_KEY]).toBe("새 사용자 글");
		const back = releaseCardFromConfig(edited);
		expect(back.persona).toBe("새 사용자 글");
	});

	it("persona-disabled backup stores user text, not card role", () => {
		const applied = applyCardToConfig(
			base(),
			{ agentName: "달빛사서", uiPreferences: { b2cActiveCardId: "c1" } },
			{ id: "c1", persona: ROLE },
		);
		const draft = { ...applied, persona: readUserPersona(applied) };
		const off = backupPersonaForDisable({ ...draft, personaDisabled: false });
		expect((off.uiPreferences?.b2cPersonaBackup as { persona?: string }).persona).toBe(
			"내 성격: 짧고 다정하게",
		);
		const on = restorePersonaAfterEnable({ ...off, personaDisabled: false });
		expect(syncEffectivePersona(on).persona).toBe(ROLE);
	});

	it("legacy card-derived persona (no preserved key) releases to default, not card text", () => {
		const legacy = {
			persona: ROLE,
			agentName: "달빛사서",
			uiPreferences: {
				b2cActiveCardId: "c1",
				[CARD_PERSONA_KEY]: ROLE,
				[CARD_PERSONA_CARD_ID_KEY]: "c1",
			},
		};
		expect(releaseCardFromConfig(legacy).persona).toBeUndefined();
	});

	it("reset-to-default on a legacy card-derived persona: key holds default, disk keeps card role, release gives default", () => {
		const legacy = {
			persona: ROLE,
			agentName: "달빛사서",
			uiPreferences: {
				b2cActiveCardId: "c1",
				[CARD_PERSONA_KEY]: ROLE,
				[CARD_PERSONA_CARD_ID_KEY]: "c1",
			},
		};
		// 버튼 전: 아무것도 지우지 않는다(입력 칸이 옛 카드 글을 그대로 보여 줌).
		expect(readUserPersona(legacy)).toBe(ROLE);
		// 버튼 뒤: savePersonaFields({ persona: DEFAULT_PERSONA }) 와 같은 호출.
		const reset = syncEffectivePersona(legacy, { userPersona: DEFAULT_PERSONA });
		expect(reset.persona).toBe(ROLE);
		expect(readUserPersona(reset)).toBe(DEFAULT_PERSONA.trim());
		expect(releaseCardFromConfig(reset).persona).toBe(DEFAULT_PERSONA.trim());
	});

	it("releaseCardUiPreferencesDelta explicitly deletes released card keys while preserving unrelated on-disk prefs", async () => {
		let diskUi: Record<string, unknown> = {
			uiPreferences: {
				b2cCardLibrary: [{ id: "c1", name: "TabLunaSplit" }],
				b2cNvaThemes: [{ id: "luna", ttsVoice: "naia-voice:tpl-jina" }],
				b2cActiveCardId: "c1",
				[CARD_PERSONA_KEY]: ROLE,
				[CARD_PERSONA_CARD_ID_KEY]: "c1",
				[USER_AGENT_NAME_KEY]: "나이아",
				[USER_PERSONA_KEY]: "내 성격: 짧고 다정하게",
				workspaceRailCollapsed: true,
				unknownField: { keep: 1 },
			},
		};
		mockInvoke.mockImplementation(
			async (cmd: string, args?: { json?: string }) => {
				if (cmd === "read_naia_ui_config") return JSON.stringify(diskUi);
				if (cmd === "write_naia_ui_config" && args?.json) {
					diskUi = JSON.parse(args.json) as Record<string, unknown>;
				}
				return undefined;
			},
		);

		const applied = {
			...base(),
			persona: ROLE,
			agentName: "달빛사서",
			uiPreferences: diskUi.uiPreferences as Record<string, unknown>,
		};
		const released = releaseCardFromConfig(applied);
		await writeNaiaConfig({
			...released,
			uiPreferences: releaseCardUiPreferencesDelta(),
		});

		const uiPrefs = diskUi.uiPreferences as Record<string, unknown>;
		expect(Object.prototype.hasOwnProperty.call(uiPrefs, "b2cActiveCardId")).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(uiPrefs, CARD_PERSONA_KEY)).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(uiPrefs, CARD_PERSONA_CARD_ID_KEY)).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(uiPrefs, USER_AGENT_NAME_KEY)).toBe(false);
		expect(uiPrefs.b2cUserPersona).toBe("내 성격: 짧고 다정하게");
		expect(uiPrefs.b2cCardLibrary).toEqual([{ id: "c1", name: "TabLunaSplit" }]);
		expect(uiPrefs.b2cNvaThemes).toEqual([
			{ id: "luna", ttsVoice: "naia-voice:tpl-jina" },
		]);
		expect(uiPrefs.workspaceRailCollapsed).toBe(true);
		expect(uiPrefs.unknownField).toEqual({ keep: 1 });
	});

	it("diffUiPreferencesDelta reports only changed/added/deleted keys and ignores untouched or unsafe keys", () => {
		const before = {
			keep: "same",
			removeMe: "old",
			changeMe: 1,
		};
		const after = {
			keep: "same",
			changeMe: 2,
			addMe: true,
			["__proto__" as string]: { polluted: true },
			constructor: "skip",
			prototype: "skip",
		};
		const delta = diffUiPreferencesDelta(before, after, ["explicitMissing"]);
		expect(delta).toEqual({
			removeMe: undefined,
			changeMe: 2,
			addMe: true,
			explicitMissing: undefined,
		});
		expect(Object.prototype.hasOwnProperty.call(delta, "keep")).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(delta, "constructor")).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(delta, "prototype")).toBe(false);
	});

	it("clears only the bound imported voice reference on release while preserving theme voice and unrelated prefs", async () => {
		let diskUi: Record<string, unknown> = {
			ttsVoice: "naia-voice:tpl-jina",
			ttsProvider: "nextain",
			uiPreferences: {
				b2cCardLibrary: [{ id: "c1", name: "TabLunaSplit", themeId: "luna" }],
				b2cNvaThemes: [{ id: "luna", ttsVoice: "naia-voice:tpl-jina" }],
				b2cActiveCardId: "c1",
				[CARD_PERSONA_KEY]: ROLE,
				[CARD_PERSONA_CARD_ID_KEY]: "c1",
				[USER_AGENT_NAME_KEY]: "나이아",
				[USER_PERSONA_KEY]: "내 성격: 짧고 다정하게",
				[CARD_VOICE_KEY]: buildCardVoiceBinding("c1", {
					ttsVoice: "naia-voice:tpl-jina",
					voiceRefUrl: "opfs://naia-adk/naia-settings/voice-ref/luna.wav",
				}),
				workspaceRailCollapsed: true,
				unknownField: { keep: 1 },
			},
		};
		let diskCfg: Record<string, unknown> = {};
		mockInvoke.mockImplementation(
			async (cmd: string, args?: { json?: string }) => {
				if (cmd === "read_naia_ui_config") return JSON.stringify(diskUi);
				if (cmd === "write_naia_ui_config" && args?.json) {
					diskUi = JSON.parse(args.json) as Record<string, unknown>;
				}
				if (cmd === "write_naia_config" && args?.json) {
					diskCfg = JSON.parse(args.json) as Record<string, unknown>;
				}
				return undefined;
			},
		);

		const applied = {
			...base(),
			persona: ROLE,
			agentName: "달빛사서",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:tpl-jina",
			voiceRefUrl: "opfs://naia-adk/naia-settings/voice-ref/luna.wav",
			uiPreferences: diskUi.uiPreferences as Record<string, unknown>,
		};
		const clearVoice = resolveReleaseCardVoiceClear(applied);
		expect(clearVoice).toEqual({ clearTtsVoice: true, clearVoiceRefUrl: true });
		const released = releaseCardFromConfig(applied);
		expect(released.ttsVoice).toBeUndefined();
		expect(released.voiceRefUrl).toBeUndefined();

		await writeNaiaConfig({
			...released,
			ttsVoice: undefined,
			voiceRefUrl: undefined,
			uiPreferences: releaseCardUiPreferencesDelta(),
		});

		expect(Object.prototype.hasOwnProperty.call(diskUi, "ttsVoice")).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(diskCfg, "voiceRefUrl")).toBe(false);
		const uiPrefs = diskUi.uiPreferences as Record<string, unknown>;
		expect(Object.prototype.hasOwnProperty.call(uiPrefs, CARD_VOICE_KEY)).toBe(false);
		expect(uiPrefs.b2cNvaThemes).toEqual([
			{ id: "luna", ttsVoice: "naia-voice:tpl-jina" },
		]);
		expect(uiPrefs.workspaceRailCollapsed).toBe(true);
		expect(uiPrefs.unknownField).toEqual({ keep: 1 });
	});

	it("preserves explicitly re-selected voice (both different and identical IDs) and unrelated user voice on release", () => {
		const imported = {
			...base(),
			ttsVoice: "naia-voice:tpl-jina",
			voiceRefUrl: "opfs://naia-adk/naia-settings/voice-ref/luna.wav",
			uiPreferences: {
				b2cActiveCardId: "c1",
				[CARD_VOICE_KEY]: buildCardVoiceBinding("c1", {
					ttsVoice: "naia-voice:tpl-jina",
					voiceRefUrl: "opfs://naia-adk/naia-settings/voice-ref/luna.wav",
				}),
			},
		};

		// Different voice selected
		const differentVoice = { ...imported, ttsVoice: "naia-voice:cc0-ko-male-02" };
		expect(resolveReleaseCardVoiceClear(differentVoice)).toEqual({
			clearTtsVoice: false,
			clearVoiceRefUrl: true,
		});

		// Same voice explicitly re-selected by user
		const mark = markUserSelectedVoiceDelta(imported.uiPreferences, "ttsVoice");
		expect(mark).not.toBeNull();
		const reselectedSame = {
			...imported,
			uiPreferences: { ...imported.uiPreferences, ...mark },
		};
		expect(resolveReleaseCardVoiceClear(reselectedSame)).toEqual({
			clearTtsVoice: false,
			clearVoiceRefUrl: true,
		});
		const releasedSame = releaseCardFromConfig(reselectedSame);
		expect(releasedSame.ttsVoice).toBe("naia-voice:tpl-jina");
		expect(releasedSame.voiceRefUrl).toBeUndefined();

		// Both explicitly re-selected
		const markRef = markUserSelectedVoiceDelta(reselectedSame.uiPreferences, "voiceRefUrl");
		const reselectedBoth = {
			...reselectedSame,
			uiPreferences: { ...reselectedSame.uiPreferences, ...markRef },
		};
		const releasedBoth = releaseCardFromConfig(reselectedBoth);
		expect(releasedBoth.ttsVoice).toBe("naia-voice:tpl-jina");
		expect(releasedBoth.voiceRefUrl).toBe(
			"opfs://naia-adk/naia-settings/voice-ref/luna.wav",
		);

		// Legacy card without b2cCardVoice clears matching imported voice only
		const legacyMatch = {
			...base(),
			ttsVoice: "naia-voice:tpl-jina",
			uiPreferences: {
				b2cActiveCardId: "c1",
				b2cCardLibrary: [{ id: "c1", name: "Luna", themeId: "luna" }],
				b2cNvaThemes: [{ id: "luna", ttsVoice: "naia-voice:tpl-jina" }],
			},
		};
		expect(resolveReleaseCardVoiceClear(legacyMatch)).toEqual({
			clearTtsVoice: true,
			clearVoiceRefUrl: false,
		});
		const legacyNonMatch = { ...legacyMatch, ttsVoice: "ko-KR-SunHiNeural" };
		expect(resolveReleaseCardVoiceClear(legacyNonMatch)).toEqual({
			clearTtsVoice: false,
			clearVoiceRefUrl: false,
		});
	});
});
