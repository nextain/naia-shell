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
	USER_AGENT_NAME_KEY,
	USER_PERSONA_KEY,
	applyCardToConfig,
	backupPersonaForDisable,
	readUserPersona,
	releaseCardFromConfig,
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
});
