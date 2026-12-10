import type { AppConfig } from "./config";
import { activeCharacterCard } from "./character-greeting";
import {
	USER_PERSONA_KEY,
	syncEffectivePersona,
	type PersonaStoreConfig,
} from "./effective-persona";
import { DEFAULT_PERSONA } from "./persona";

/**
 * 페르소나 탭의 항목별 값(성격·말투 설명·금지 규칙·첫 인사말·직접 쓴 글)을
 * 두는 보존 키. 사용자 페르소나 보존 키(b2cUserPersona)와 같은 uiPreferences 아래에 둔다.
 * config.json `persona` 에는 항목들을 조립한 글을 쓴다.
 */
export const PERSONA_FIELDS_KEY = "b2cPersonaFields" as const;

export interface PersonaFields {
	personality: string;
	/** 자유 말투 설명. 존댓말·반말 선택(speechStyle)은 따로 저장된다. */
	tone: string;
	/** 하지 말 것. 한 줄에 하나. */
	rules: string;
	greeting: string;
	/** "직접 쓰기(고급)" 칸의 긴 글. 옛 사용자의 글이 여기로 들어온다. */
	direct: string;
}

export interface PersonaFieldInput extends PersonaFields {
	agentName?: string;
}

const FIELD_NAMES = ["personality", "tone", "rules", "greeting", "direct"] as const;

function text(v: unknown): string {
	return typeof v === "string" ? v : "";
}

/** 저장된 항목 값. 항목을 한 번도 저장하지 않은 옛 설정이면 undefined. */
export function readPersonaFields(
	cfg: PersonaStoreConfig,
): PersonaFields | undefined {
	const raw = cfg.uiPreferences?.[PERSONA_FIELDS_KEY];
	if (!raw || typeof raw !== "object") return undefined;
	const rec = raw as Record<string, unknown>;
	const out = {} as PersonaFields;
	for (const k of FIELD_NAMES) out[k] = text(rec[k]);
	return out;
}

/** 항목들을 프롬프트용 한 덩어리 글로 조립한다. 항목이 모두 비면 직접 쓴 글 그대로. */
export function composePersona(f: PersonaFieldInput): string {
	const name = (f.agentName ?? "").trim();
	const personality = f.personality.trim();
	const tone = f.tone.trim();
	const rules = f.rules
		.split(/\r?\n/)
		.map((l) => l.replace(/^\s*[-•*]\s*/, "").trim())
		.filter(Boolean);
	const hasStructured = Boolean(personality || tone || rules.length);
	let direct = f.direct.trim();
	// 기본 페르소나 글은 항목을 채우면 겹치므로 뺀다.
	if (hasStructured && direct === DEFAULT_PERSONA.trim()) direct = "";
	if (!hasStructured) return direct;
	const parts: string[] = [];
	if (name) parts.push(`Name: ${name}`);
	if (personality) parts.push(`Personality: ${personality}`);
	if (tone) parts.push(`Speaking style: ${tone}`);
	if (rules.length)
		parts.push(`Never do the following:\n${rules.map((r) => `- ${r}`).join("\n")}`);
	if (direct) parts.push(direct);
	return parts.join("\n");
}

/**
 * 항목 값을 저장 형태로 만든다: config.persona 는 조립 글(카드가 켜져 있으면
 * 카드 역할이 우선), 사용자 페르소나 보존 키에는 조립 글, 항목 값은 보존 키에.
 */
export function withPersonaFields<T extends PersonaStoreConfig>(
	cfg: T,
	input: PersonaFieldInput,
): T & PersonaStoreConfig & { uiPreferences: Record<string, unknown> } {
	const composed = composePersona(input);
	const synced = syncEffectivePersona(
		{ ...cfg, persona: composed || undefined },
		{ userPersona: composed },
	);
	const stored: PersonaFields = {
		personality: input.personality,
		tone: input.tone,
		rules: input.rules,
		greeting: input.greeting,
		direct: input.direct,
	};
	return {
		...synced,
		uiPreferences: {
			...(synced.uiPreferences ?? {}),
			[USER_PERSONA_KEY]: composed,
			[PERSONA_FIELDS_KEY]: stored,
		},
	};
}

/** 새 대화 첫 말: 켜진 카드의 인사말이 우선, 없으면 사용자가 저장한 첫 인사말 그대로. */
export function newConversationGreeting(
	config: Partial<AppConfig> | null | undefined,
): string {
	if (!config || config.personaDisabled) return "";
	const card = activeCharacterCard(config);
	if (card) return card.greeting;
	return readPersonaFields(config as PersonaStoreConfig)?.greeting.trim() ?? "";
}
