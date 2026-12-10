import { describe, expect, it } from "vitest";
import {
	newConversationGreeting,
	PERSONA_FIELDS_KEY,
	composePersona,
	readPersonaFields,
	withPersonaFields,
} from "../persona-fields";
import {
	USER_PERSONA_KEY,
	applyCardToConfig,
	releaseCardFromConfig,
} from "../effective-persona";

const FIELDS = {
	agentName: "하늘",
	personality: "차분하고 다정한 비서",
	tone: "짧고 부드럽게",
	rules: "반말 금지\n욕설 금지",
	greeting: "안녕하세요, 하늘입니다.",
	direct: "",
};

describe("persona-fields", () => {
	it("composes labelled text from the fields, one rule per line", () => {
		const text = composePersona(FIELDS);
		expect(text).toContain("차분하고 다정한 비서");
		expect(text).toContain("짧고 부드럽게");
		expect(text).toContain("- 반말 금지");
		expect(text).toContain("- 욕설 금지");
		expect(text).toContain("하늘");
	});

	it("(ㄱ) save: config.persona gets assembled text, preserved key gets it too, fields are kept", () => {
		const out = withPersonaFields({ persona: "old" }, FIELDS);
		expect(out.persona).toBe(composePersona(FIELDS));
		expect(out.uiPreferences?.[USER_PERSONA_KEY]).toBe(composePersona(FIELDS));
		expect(readPersonaFields(out)).toMatchObject({
			personality: FIELDS.personality,
			tone: FIELDS.tone,
			rules: FIELDS.rules,
			greeting: FIELDS.greeting,
		});
		expect(out.uiPreferences?.[PERSONA_FIELDS_KEY]).toBeTruthy();
	});

	it("(ㄴ) new conversation greeting is the saved greeting verbatim", () => {
		const out = withPersonaFields({}, FIELDS);
		expect(newConversationGreeting(out as never)).toBe(FIELDS.greeting);
	});

	it("(ㄷ) card on → card role + card greeting; off → user fields + greeting restored", () => {
		const saved = withPersonaFields({}, FIELDS);
		const withCard = applyCardToConfig(
			saved as never,
			{ uiPreferences: { b2cActiveCardId: "c1" } },
			{ id: "c1", persona: "CARD ROLE" },
		) as typeof saved;
		expect(withCard.persona).toBe("CARD ROLE");
		expect(readPersonaFields(withCard)?.personality).toBe(FIELDS.personality);
		const released = releaseCardFromConfig(withCard as never) as typeof saved;
		expect(released.persona).toBe(composePersona(FIELDS));
		expect(newConversationGreeting(released as never)).toBe(FIELDS.greeting);
	});

	it("(ㄷ) active card greeting beats the user greeting", () => {
		const base = withPersonaFields({}, FIELDS);
		const cfg = {
			...base,
			uiPreferences: {
				...base.uiPreferences,
				b2cActiveCardId: "c1",
				b2cCardLibrary: [
					{
						version: 1,
						id: "c1",
						name: "Card",
						greeting: "CARD HELLO",
						sourceBase64: "x",
						rawJson: { data: { name: "Card" } },
					},
				],
			},
		};
		expect(newConversationGreeting(cfg as never)).toBe("CARD HELLO");
	});

	it("(ㄹ) legacy long-text user: direct text survives and is shown as direct", () => {
		const legacy = { persona: "옛날에 직접 쓴 아주 긴 글" };
		expect(readPersonaFields(legacy)).toBeUndefined();
		const out = withPersonaFields(legacy, {
			...FIELDS,
			direct: legacy.persona,
		});
		expect(out.persona).toContain(legacy.persona);
		expect(readPersonaFields(out)?.direct).toBe(legacy.persona);
		// all fields empty → persona is exactly the direct text
		const only = withPersonaFields(legacy, {
			agentName: "",
			personality: "",
			tone: "",
			rules: "",
			greeting: "",
			direct: legacy.persona,
		});
		expect(only.persona).toBe(legacy.persona);
	});

	it("no greeting when persona is disabled", () => {
		const out = withPersonaFields({}, FIELDS);
		expect(newConversationGreeting({ ...out, personaDisabled: true } as never)).toBe("");
	});
});
