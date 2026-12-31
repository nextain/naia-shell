import {
	decodeBase64Utf8,
	isImageWithinLimits,
	parseCharacterCardJsonText,
	readImageDimensions,
	type NormalizedCharacterBook,
	type NormalizedCharacterCard,
	type NormalizedLorebookEntry,
} from "../apps/charcard/card-parser";
import { buildRoleplayPrompt } from "../apps/charcard/prompt-builder";
import { activeCharacterCard } from "./character-greeting";
import type { AppConfig } from "./config";
import {
	type EffectivePersona,
	resolveEffectivePersona,
} from "./effective-persona";
import { JINA_CARD_KO } from "./locales/hardko-g1a-fixed-ko";
import { Logger } from "./logger";
import { KIOSK_DEMO_GREETING } from "./persona";
import {
	readWebSettingsAssetBlob,
	resolveWebBackgroundSelection,
} from "./web-runtime/web-settings-assets";
import { WEB_DEFAULT_BACKGROUND, WEB_DEFAULT_BACKGROUND_URL } from "./web-runtime/web-assets";
import {
	WEB_ADK_OPFS_DIR,
	WEB_ADK_PATH,
} from "./web-runtime/web-adk-path";
import { hasParentDirectorySegment } from "./web-runtime/web-adk-policy";

export const KIOSK_JINA_DEFAULT_BACKGROUND =
	"naia-autumn-office-live.mp4" as const;
const BUNDLED_WEB_BACKGROUND_FILENAMES: readonly string[] = [
	"naia-autumn-office-live.mp4",
	"naia-starlight-lake-live.mp4",
	"naia-rainy-studio-live.mp4",
	"naia-sky-garden-live.mp4",
	"naia-autumn-office.webp",
	"naia-starlight-lake.webp",
	"naia-rainy-studio.webp",
	"naia-sunrise-river.webp",
	"naia-sky-garden.webp",
];

export function isBundledWebBackgroundFilename(name: string): boolean {
	return BUNDLED_WEB_BACKGROUND_FILENAMES.includes(name);
}

export function encodeUtf8Base64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}

export const KIOSK_JINA_CARD_ID = "kiosk-jina-card" as const;
export const KIOSK_JINA_THEME_ID = "kiosk-jina-theme" as const;

export const KIOSK_JINA_RAW_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: JINA_CARD_KO.name,
		description: JINA_CARD_KO.description,
		personality: JINA_CARD_KO.personality,
		scenario: JINA_CARD_KO.scenario,
		first_mes: KIOSK_DEMO_GREETING,
		alternate_greetings: [JINA_CARD_KO.alternateGreeting],
		mes_example: JINA_CARD_KO.exampleDialogue,
		system_prompt: JINA_CARD_KO.systemPrompt,
		post_history_instructions: JINA_CARD_KO.postHistory,
		creator: "Nextain",
		creator_notes: JINA_CARD_KO.creatorNotes,
		tags: [JINA_CARD_KO.name, "Jina", "Nextain", "NAIA"],
		character_book: {
			name: JINA_CARD_KO.lorebookName,
			description: JINA_CARD_KO.lorebookDescription,
			entries: [
				{
					id: "jina-voice-breath",
					name: JINA_CARD_KO.loreEntryName,
					comment: JINA_CARD_KO.loreEntryComment,
					keys: [JINA_CARD_KO.name, JINA_CARD_KO.guestKeyword],
					secondary_keys: [],
					content: JINA_CARD_KO.loreEntryContent,
					enabled: true,
					constant: true,
					insertion_order: 10,
					priority: 10,
				},
			],
		},
		extensions: {
			avatarImageUrl: "/nva/jina/speech/neutral-head.png",
		},
	},
} as const;

export const KIOSK_JINA_SAVED_CARD: SavedCharacterCard = {
	version: 1,
	id: KIOSK_JINA_CARD_ID,
	name: KIOSK_JINA_RAW_CARD.data.name,
	rawJson: KIOSK_JINA_RAW_CARD as unknown as Record<string, unknown>,
	greeting: KIOSK_DEMO_GREETING,
	sourceName: "jina-card.json",
	sourceBase64: encodeUtf8Base64(JSON.stringify(KIOSK_JINA_RAW_CARD)),
	themeId: KIOSK_JINA_THEME_ID,
};

export const KIOSK_JINA_THEME: CharacterTheme = {
	version: 1,
	id: KIOSK_JINA_THEME_ID,
	name: JINA_CARD_KO.themeName,
	nvaModel: "jina",
	ttsProvider: "nextain",
	// config-seed KIOSK_DEMO_TTS_VOICE 와 같은 값(순환 import 를 피하려 글자로 둔다).
	ttsVoice: "naia-voice:tpl-jina",
	backgroundVideo: KIOSK_JINA_DEFAULT_BACKGROUND,
};

export type CardEditableFieldKey =
	| "name"
	| "description"
	| "personality"
	| "scenario"
	| "first_mes"
	| "mes_example"
	| "character_book"
	| "system_prompt"
	| "post_history_instructions"
	| "creator"
	| "creator_notes"
	| "tags";

export interface CardEditablePatch {
	name?: string;
	description?: string;
	personality?: string;
	scenario?: string;
	first_mes?: string;
	alternate_greetings?: string[];
	mes_example?: string;
	character_book?: NormalizedCharacterBook;
	system_prompt?: string;
	post_history_instructions?: string;
	creator?: string;
	creator_notes?: string;
	tags?: string[];
}

export function extractCardAvatarImageUrl(
	card: NormalizedCharacterCard | null | undefined,
): string | null {
	if (!card?.rawJson || typeof card.rawJson !== "object") return null;
	const data =
		typeof card.rawJson.data === "object" && card.rawJson.data !== null
			? (card.rawJson.data as Record<string, unknown>)
			: card.rawJson;
	const ext =
		typeof data.extensions === "object" && data.extensions !== null
			? (data.extensions as Record<string, unknown>)
			: null;
	const url =
		typeof ext?.avatarImageUrl === "string"
			? ext.avatarImageUrl.trim()
			: typeof data.avatar === "string" && data.avatar.startsWith("/")
				? data.avatar.trim()
				: "";
	return url || null;
}

export function characterCardPngPreview(sourceBase64: string): string | null {
	if (!sourceBase64.startsWith("iVBORw0KGgo")) return null;
	try {
		const header = Uint8Array.from(atob(sourceBase64.slice(0, 44)), (byte) => byte.charCodeAt(0));
		return isImageWithinLimits(readImageDimensions(header, "image/png"))
			? `data:image/png;base64,${sourceBase64}`
			: null;
	} catch {
		return null;
	}
}

export function restoreOriginalCard(
	sourceBase64: string,
	current: NormalizedCharacterCard,
	cardId?: string,
): NormalizedCharacterCard {
	const dataLayer =
		typeof current.rawJson?.data === "object" && current.rawJson.data !== null
			? (current.rawJson.data as Record<string, unknown>)
			: current.rawJson;
	const ext =
		typeof dataLayer?.extensions === "object" && dataLayer.extensions !== null
			? (dataLayer.extensions as Record<string, unknown>)
			: null;
	if (ext?.__naiaOriginalCard && typeof ext.__naiaOriginalCard === "object") {
		const parsedSnap = parseCharacterCardJsonText(
			JSON.stringify(ext.__naiaOriginalCard),
			current.sourceFormat,
			current.chunkKeyword,
		);
		if (parsedSnap.ok) return parsedSnap.card;
	}
	if (sourceBase64) {
		const decoded = decodeBase64Utf8(sourceBase64);
		if (decoded.ok) {
			const parsed = parseCharacterCardJsonText(
				decoded.text,
				current.sourceFormat,
				current.chunkKeyword,
			);
			if (parsed.ok) return parsed.card;
		}
	}
	if (cardId === KIOSK_JINA_CARD_ID) {
		const parsedJina = parseCharacterCardJsonText(
			JSON.stringify(KIOSK_JINA_RAW_CARD),
			"json",
		);
		if (parsedJina.ok) return parsedJina.card;
	}
	return current;
}

function serializeLorebookEntries(
	entries: readonly NormalizedLorebookEntry[],
): string {
	return JSON.stringify(
		entries.map((e) => ({
			id: e.id,
			name: e.name,
			comment: e.comment,
			keys: e.keys,
			secondary_keys: e.secondary_keys,
			content: e.content,
			enabled: e.enabled,
			constant: e.constant,
			insertion_order: e.insertion_order,
			priority: e.priority,
		})),
	);
}

export function getModifiedCardFields(
	current: NormalizedCharacterCard,
	original: NormalizedCharacterCard,
): ReadonlySet<CardEditableFieldKey> {
	const modified = new Set<CardEditableFieldKey>();
	if (current.name !== original.name) modified.add("name");
	if (current.description !== original.description) modified.add("description");
	if (current.personality !== original.personality) modified.add("personality");
	if (current.scenario !== original.scenario) modified.add("scenario");
	if (
		current.first_mes !== original.first_mes ||
		JSON.stringify(current.alternate_greetings) !==
			JSON.stringify(original.alternate_greetings)
	) {
		modified.add("first_mes");
	}
	if (current.mes_example !== original.mes_example) modified.add("mes_example");
	if (
		serializeLorebookEntries(current.character_book.entries) !==
		serializeLorebookEntries(original.character_book.entries)
	) {
		modified.add("character_book");
	}
	if (current.system_prompt !== original.system_prompt)
		modified.add("system_prompt");
	if (current.post_history_instructions !== original.post_history_instructions)
		modified.add("post_history_instructions");
	if (current.creator !== original.creator) modified.add("creator");
	if (current.creator_notes !== original.creator_notes)
		modified.add("creator_notes");
	if (JSON.stringify(current.tags) !== JSON.stringify(original.tags))
		modified.add("tags");
	return modified;
}

export function updateNormalizedCard(
	current: NormalizedCharacterCard,
	patch: CardEditablePatch,
	original?: NormalizedCharacterCard,
): NormalizedCharacterCard {
	const nextName = (patch.name !== undefined ? patch.name : current.name).trim() || current.name;
	const nextCard: Omit<NormalizedCharacterCard, "rawJson"> = {
		specVersion: current.specVersion,
		sourceFormat: current.sourceFormat,
		...(current.chunkKeyword ? { chunkKeyword: current.chunkKeyword } : {}),
		name: nextName,
		description:
			patch.description !== undefined ? patch.description : current.description,
		personality:
			patch.personality !== undefined ? patch.personality : current.personality,
		scenario: patch.scenario !== undefined ? patch.scenario : current.scenario,
		first_mes:
			patch.first_mes !== undefined ? patch.first_mes : current.first_mes,
		alternate_greetings:
			patch.alternate_greetings !== undefined
				? patch.alternate_greetings
				: current.alternate_greetings,
		mes_example:
			patch.mes_example !== undefined ? patch.mes_example : current.mes_example,
		system_prompt:
			patch.system_prompt !== undefined
				? patch.system_prompt
				: current.system_prompt,
		post_history_instructions:
			patch.post_history_instructions !== undefined
				? patch.post_history_instructions
				: current.post_history_instructions,
		creator: patch.creator !== undefined ? patch.creator : current.creator,
		creator_notes:
			patch.creator_notes !== undefined
				? patch.creator_notes
				: current.creator_notes,
		tags: patch.tags !== undefined ? patch.tags : current.tags,
		character_book:
			patch.character_book !== undefined
				? patch.character_book
				: current.character_book,
	};

	const rawData =
		typeof current.rawJson?.data === "object" && current.rawJson.data !== null
			? { ...(current.rawJson.data as Record<string, unknown>) }
			: {};
	const rawExtensions =
		typeof rawData.extensions === "object" && rawData.extensions !== null
			? { ...(rawData.extensions as Record<string, unknown>) }
			: {};
	if (original && !rawExtensions.__naiaOriginalCard) {
		const origCopy = structuredClone(original.rawJson);
		rawExtensions.__naiaOriginalCard = origCopy;
	}
	const updatedFields = {
		name: nextCard.name,
		description: nextCard.description,
		personality: nextCard.personality,
		scenario: nextCard.scenario,
		first_mes: nextCard.first_mes,
		alternate_greetings: nextCard.alternate_greetings,
		mes_example: nextCard.mes_example,
		system_prompt: nextCard.system_prompt,
		post_history_instructions: nextCard.post_history_instructions,
		creator: nextCard.creator,
		creator_notes: nextCard.creator_notes,
		tags: nextCard.tags,
		character_book: nextCard.character_book,
		...(Object.keys(rawExtensions).length > 0
			? { extensions: rawExtensions }
			: {}),
	};
	const nextRawJson: Record<string, unknown> =
		current.specVersion === "v2" || current.specVersion === "v3"
			? {
					...current.rawJson,
					data: {
						...rawData,
						...updatedFields,
					},
				}
			: {
					...current.rawJson,
					...updatedFields,
				};

	return {
		...nextCard,
		rawJson: nextRawJson,
	};
}

export interface CharacterThemeBackground {
	id: string;
	label: string;
	file: string;
	cue?: string;
}

export type CharacterThemeMode = "assistant" | "roleplay";

export interface CharacterTheme {
	/** A partial .naia bundle must leave omitted settings untouched on reapply. */
	keepVoice?: true;
	keepWallpaper?: true;
	version: 1;
	id: string;
	name: string;
	nvaModel: string;
	ttsProvider: NonNullable<AppConfig["ttsProvider"]>;
	ttsVoice: string;
	mode?: CharacterThemeMode;
	backgroundVideo?: string;
	backgrounds?: CharacterThemeBackground[];
	/** Flat root reference audio filename (e.g. "voice-ref.wav"), OPFS path, or trusted naia.land URL. */
	voiceRef?: string;
	voiceRefDurationSec?: number;
}

export function characterCardPatch(
	card: NormalizedCharacterCard,
	userName?: string,
	locale?: string,
	options?: { stripScenario?: boolean },
) {
	Logger.debug("CharacterTheme", "build card settings", {
		spec: card.specVersion,
		stripScenario: Boolean(options?.stripScenario),
	});
	const effectiveCard: NormalizedCharacterCard = options?.stripScenario
		? {
				...card,
				scenario: "",
				first_mes: "",
				alternate_greetings: [],
				character_book: { ...card.character_book, entries: [] },
			}
		: card;
	const prompt = buildRoleplayPrompt(effectiveCard, { userName, locale });
	return {
		patch: {
			persona: prompt.roleplay,
			agentName: prompt.character,
			personaDisabled: false,
		},
		greeting: options?.stripScenario ? "" : prompt.greeting,
		truncated: prompt.truncated,
	};
}

export interface ResolvedCardRole {
	cardId: string;
	cardName: string;
	roleplay: string;
	greeting: string;
}

/**
 * 켜진 카드의 역할 문구를 푼다. 사용자 `persona`는 읽지 않는다. 카드가
 * 없거나 `personaDisabled`이면 null — 호출자는 사용자 페르소나로 돌아간다.
 */
export function resolveCardRole(
	config: Partial<AppConfig> | null | undefined,
	userName?: string,
	locale?: string,
): ResolvedCardRole | null {
	const saved = activeCharacterCard(config);
	if (!saved) return null;
	let card;
	try {
		card = libraryCard(saved);
	} catch {
		return null;
	}
	if (config?.uiPreferences?.b2cIncludeScenario === false) {
		const stripped = characterCardPatch(card, userName, locale, {
			stripScenario: true,
		});
		return {
			cardId: saved.id,
			cardName: card.name,
			roleplay: stripped.patch.persona,
			greeting: stripped.greeting,
		};
	}
	const prompt = buildRoleplayPrompt(card, { userName, locale });
	return {
		cardId: saved.id,
		cardName: card.name,
		roleplay: prompt.roleplay,
		greeting: prompt.greeting,
	};
}

/** 카드 역할 별도 값 키. 사용자 `persona` 칸은 건드리지 않는다. */
export const CARD_PERSONA_KEY = "b2cCardPersona" as const;
export const CARD_PERSONA_CARD_ID_KEY = "b2cCardPersonaCardId" as const;

/**
 * 설정에서 프롬프트용 페르소나를 고른다. 카드가 켜져 있으면 별도 값의
 * 카드 역할을 쓰고, 아니면 사용자 `persona`를 쓴다.
 */
export function resolveEffectivePersonaForConfig(
	config: Partial<AppConfig> | null | undefined,
	userName?: string,
	locale?: string,
): EffectivePersona {
	const prefs = config?.uiPreferences;
	const stored =
		typeof prefs?.[CARD_PERSONA_KEY] === "string"
			? (prefs[CARD_PERSONA_KEY] as string)
			: undefined;
	const storedCardId =
		typeof prefs?.[CARD_PERSONA_CARD_ID_KEY] === "string"
			? (prefs[CARD_PERSONA_CARD_ID_KEY] as string)
			: undefined;
	const activeId =
		typeof prefs?.b2cActiveCardId === "string" ? prefs.b2cActiveCardId : undefined;
	const role = resolveCardRole(config, userName, locale);
	const includeScenario = prefs?.b2cIncludeScenario !== false;
	return resolveEffectivePersona({
		persona: config?.persona,
		personaDisabled: config?.personaDisabled,
		cardActive: !!role,
		cardPersona: includeScenario ? stored : (role?.roleplay ?? stored),
		cardPersonaCardId: storedCardId,
		activeCardId: activeId,
	});
}

export function themePatch(theme: CharacterTheme) {
	Logger.debug("CharacterTheme", "build theme settings", {
		version: theme.version,
	});
	return {
		avatarProvider: "naia-video-avatar" as const,
		nvaModel: theme.nvaModel,
		ttsProvider: theme.ttsProvider,
		ttsVoice: theme.ttsVoice,
		backgroundVideo: theme.backgroundVideo,
		...(theme.voiceRef ? { voiceRefUrl: theme.voiceRef } : {}),
	};
}

/**
 * Normalize `/naia-adk/naia-settings/background/<leaf>` to
 * `opfs://naia-adk/naia-settings/background/<leaf>` when the path has no
 * traversal segments, so all web background helpers accept both forms uniformly.
 */
export function normalizeWebThemeBackgroundRef(value: string): string {
	const trimmed = value.trim();
	if (
		!trimmed ||
		hasParentDirectorySegment(trimmed) ||
		trimmed.includes("\\") ||
		CONTROL_CHAR_RE.test(trimmed)
	) {
		return trimmed;
	}
	const slashPrefix = `/${WEB_ADK_OPFS_DIR}/naia-settings/background/`;
	if (trimmed.startsWith(slashPrefix)) {
		const leaf = trimmed.slice(slashPrefix.length);
		if (leaf && !leaf.includes("/") && !leaf.includes("..")) {
			return `${WEB_ADK_PATH}/naia-settings/background/${leaf}`;
		}
	}
	return trimmed;
}

/**
 * Resolve a theme scene file to a `loadWebThemeBackgroundUrl` input without
 * doubling the OPFS prefix. Values that already start with `opfs://` (cached
 * remote scenes) pass through untouched; bundled filenames resolve through
 * the stock background loader.
 */
export function toSceneBackgroundLoadRef(file: string): string {
	const trimmed = normalizeWebThemeBackgroundRef(file);
	const bgPrefix = `${WEB_ADK_PATH}/naia-settings/background/`;
	if (trimmed.startsWith(bgPrefix)) {
		const rest = trimmed.slice(bgPrefix.length);
		if (rest.startsWith("opfs://")) return rest;
		return trimmed;
	}
	return trimmed;
}

export interface ThemeScenePromptEntry {
	id: string;
	label: string;
	cue?: string;
}

/**
 * Short system-context note listing the active theme backgrounds. Returns
 * `undefined` for 0–1 scenes (nothing to switch between). The model switches
 * with an inline `[scene:<id>]` tag, which the visible-chat filter hides.
 */
export function buildThemeScenePromptContext(
	scenes: readonly ThemeScenePromptEntry[],
): string | undefined {
	if (!scenes || scenes.length < 2) return undefined;
	const lines = scenes.map((scene) => {
		const cue = scene.cue?.trim() ? ` — ${scene.cue.trim()}` : "";
		return `- ${scene.id} (${scene.label})${cue}: switch with [scene:${scene.id}]`;
	});
	return [
		"Theme backgrounds available in this conversation:",
		...lines,
		"To change the background, include a single [scene:<id>] tag in the reply; keep the tag out of the visible prose.",
	].join("\n");
}

export function resolveWebThemeBackground(
	requestedBackground: string | undefined,
	extraAssetPaths: readonly string[] = [],
): { filename: string; url: string; fallbackUsed: boolean } {
	Logger.debug("CharacterTheme", "resolve web theme background", {
		requestedBackground: requestedBackground ?? null,
	});
	const trimmed =
		typeof requestedBackground === "string"
			? normalizeWebThemeBackgroundRef(requestedBackground)
			: "";
	if (trimmed && !hasParentDirectorySegment(trimmed)) {
		// basename 끝부분 일치가 아니라 정확한 식별자로 푼다. 사용자 파일은
		// 전체 OPFS 식별자로만 고르고, bare 이름은 번들 카탈로그가 이긴다.
		const exact = resolveWebBackgroundSelection(trimmed, extraAssetPaths);
		if (exact) {
			const filename = exact.split(/[/\\]/).filter(Boolean).pop() ?? exact;
			return { filename, url: exact, fallbackUsed: false };
		}
		if (BUNDLED_WEB_BACKGROUND_FILENAMES.includes(trimmed)) {
			return {
				filename: trimmed,
				url: `/backgrounds/${trimmed}`,
				fallbackUsed: false,
			};
		}
	}
	Logger.warn(
		"CharacterTheme",
		"theme background not found in web assets; falling back to default background",
		{
			requestedBackground: trimmed || null,
			fallbackBackground: WEB_DEFAULT_BACKGROUND,
		},
	);
	return {
		filename: WEB_DEFAULT_BACKGROUND,
		url: WEB_DEFAULT_BACKGROUND_URL,
		fallbackUsed: true,
	};
}

/**
 * 테마 배경의 렌더링용 URL. 번들·원격·blob/data URL은 그대로 두고, 사용자
 * OPFS 식별자는 Blob URL로 변환한다. 브라우저 렌더러는 `opfs://` 를 src로
 * 읽지 못하므로 변환 없이 넣으면 테마 적용 직후 배경이 표시되지 않는다.
 */
export async function loadWebThemeBackgroundUrl(
	requestedBackground: string | undefined,
	extraAssetPaths: readonly string[] = [],
): Promise<string> {
	const trimmed =
		typeof requestedBackground === "string"
			? normalizeWebThemeBackgroundRef(requestedBackground)
			: "";
	// A cached OPFS scene ref is self-describing: allow it to resolve against
	// itself so a bare [scene:<id>] switch loads the real blob URL instead of
	// falling back to the default background when the caller passes no list.
	let effectivePaths = extraAssetPaths;
	if (effectivePaths.length === 0 && trimmed) {
		if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) {
			effectivePaths = [trimmed];
		} else if (
			!trimmed.includes("/") &&
			!BUNDLED_WEB_BACKGROUND_FILENAMES.includes(trimmed) &&
			SAFE_BARE_ASSET_RE.test(trimmed) &&
			!trimmed.includes("..")
		) {
			effectivePaths = [`${WEB_ADK_PATH}/naia-settings/background/${trimmed}`];
		}
	}
	const resolved = resolveWebThemeBackground(
		trimmed || requestedBackground,
		effectivePaths,
	);
	if (resolved.url.startsWith(`${WEB_ADK_PATH}/`)) {
		try {
			const blob = await readWebSettingsAssetBlob(resolved.url);
			return URL.createObjectURL(blob);
		} catch {
			// The OPFS file was deleted after the scene was cached: fall back to
			// the default background instead of rejecting the background switch.
			return WEB_DEFAULT_BACKGROUND_URL;
		}
	}
	return resolved.url;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const SAFE_BARE_ASSET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;
const SAFE_VOICE_REF_FILE_RE =
	/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,119}\.(wav|mp3|ogg|flac|m4a)$/i;
const SAFE_NVA_MODEL_RE = /^[a-zA-Z0-9_-]{1,96}(?:\.nva)?$/i;

export function isSafeThemeBackgroundRef(value: string): boolean {
	if (
		!value ||
		value.length > 300 ||
		hasParentDirectorySegment(value) ||
		value.includes("\\") ||
		CONTROL_CHAR_RE.test(value)
	) {
		return false;
	}
	const normalized = normalizeWebThemeBackgroundRef(value);
	if (!normalized.includes("/")) {
		return SAFE_BARE_ASSET_RE.test(normalized) && !normalized.includes("..");
	}
	if (!normalized.startsWith(`${WEB_ADK_PATH}/`)) return false;
	const parts = normalized.slice(WEB_ADK_PATH.length + 1).split("/");
	if (
		parts.length !== 3 ||
		parts[0] !== "naia-settings" ||
		parts[1] !== "background"
	) {
		return false;
	}
	const leaf = parts[2] ?? "";
	return SAFE_BARE_ASSET_RE.test(leaf) && !leaf.includes("..");
}

export function isSafeThemeVoiceRef(value: string): boolean {
	if (
		!value ||
		value.length > 300 ||
		hasParentDirectorySegment(value) ||
		value.includes("\\") ||
		CONTROL_CHAR_RE.test(value) ||
		/\s/.test(value)
	) {
		return false;
	}
	if (!value.includes("/")) {
		return SAFE_VOICE_REF_FILE_RE.test(value) && !value.includes("..");
	}
	if (value.startsWith(`${WEB_ADK_PATH}/`)) {
		const parts = value.slice(WEB_ADK_PATH.length + 1).split("/");
		if (
			parts.length === 3 &&
			parts[0] === "naia-settings" &&
			parts[1] === "voice-ref"
		) {
			const leaf = parts[2] ?? "";
			return SAFE_VOICE_REF_FILE_RE.test(leaf) && !leaf.includes("..");
		}
		return false;
	}
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "https:") return false;
		if (parsed.username || parsed.password) return false;
		if (
			parsed.hostname !== "naia.land" &&
			!parsed.hostname.endsWith(".naia.land")
		) {
			return false;
		}
		if (/(%2f|%5c|\.\.)/i.test(parsed.pathname)) return false;
		return true;
	} catch {
		return false;
	}
}

/** Revalidate persisted shell preferences; never turn arbitrary JSON into config. */
export function readCharacterThemes(value: unknown): CharacterTheme[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is CharacterTheme => {
			if (!item || typeof item !== "object") return false;
			const t = item as CharacterTheme;
			return (
				t.version === 1 &&
				typeof t.id === "string" &&
				t.id.length <= 100 &&
				typeof t.name === "string" &&
				t.name.length > 0 &&
				t.name.length <= 80 &&
				typeof t.nvaModel === "string" &&
				SAFE_NVA_MODEL_RE.test(t.nvaModel) &&
				[
					"edge",
					"nextain",
					"naia-local-voice",
					"browser",
					"vllm",
					"pulip",
				].includes(t.ttsProvider) &&
				typeof t.ttsVoice === "string" &&
				t.ttsVoice.length <= 300 &&
				(t.mode === undefined ||
					t.mode === "assistant" ||
					t.mode === "roleplay") &&
				(t.backgroundVideo === undefined ||
					(typeof t.backgroundVideo === "string" &&
						isSafeThemeBackgroundRef(t.backgroundVideo))) &&
				(t.voiceRef === undefined ||
					(typeof t.voiceRef === "string" &&
						isSafeThemeVoiceRef(t.voiceRef))) &&
				(t.voiceRefDurationSec === undefined ||
					(typeof t.voiceRefDurationSec === "number" &&
						Number.isFinite(t.voiceRefDurationSec) &&
						t.voiceRefDurationSec > 0 &&
						t.voiceRefDurationSec <= 60)) &&
				(t.backgrounds === undefined ||
					(Array.isArray(t.backgrounds) &&
						t.backgrounds.length <= 20 &&
						t.backgrounds.every(
							(bg) =>
								bg &&
								typeof bg === "object" &&
								typeof bg.id === "string" &&
								/^[a-zA-Z0-9_-]{1,64}$/.test(bg.id) &&
								typeof bg.label === "string" &&
								bg.label.length > 0 &&
								bg.label.length <= 80 &&
								typeof bg.file === "string" &&
								bg.file.length > 0 &&
								bg.file.length <= 300 &&
								isSafeThemeBackgroundRef(bg.file) &&
								(bg.cue === undefined ||
									(typeof bg.cue === "string" && bg.cue.length <= 160)),
						)))
			);
		})
		.slice(0, 30);
}

/** Workspace-owned library; source bytes preserve PNG artwork and unknown metadata. */
export interface SavedCharacterCard {
	version: 1;
	id: string;
	name: string;
	rawJson: Record<string, unknown>;
	greeting: string;
	sourceName: string;
	sourceBase64: string;
	themeId?: string;
	assetId?: string;
	assetRevision?: string;
	nvaUrl?: string;
	showcaseId?: string;
	nvaModel?: string;
}
/** Compare exact source bytes: equivalent to content hashing without collisions
 * or a WebCrypto dependency in offline WebViews. Filenames are not identity. */
export function mergeCharacterCard(
	cards: SavedCharacterCard[],
	incoming: SavedCharacterCard,
) {
	const existing = cards.find(
		(card) => card.sourceBase64 === incoming.sourceBase64,
	);
	const card: SavedCharacterCard = {
		...incoming,
		id: existing?.id ?? incoming.id,
		...(incoming.themeId === undefined && existing?.themeId !== undefined
			? { themeId: existing.themeId }
			: {}),
		...(incoming.assetId === undefined && existing?.assetId !== undefined
			? { assetId: existing.assetId }
			: {}),
		...(incoming.assetRevision === undefined &&
		existing?.assetRevision !== undefined
			? { assetRevision: existing.assetRevision }
			: {}),
		...(incoming.nvaUrl === undefined && existing?.nvaUrl !== undefined
			? { nvaUrl: existing.nvaUrl }
			: {}),
		...(incoming.showcaseId === undefined && existing?.showcaseId !== undefined
			? { showcaseId: existing.showcaseId }
			: {}),
		...(incoming.nvaModel === undefined && existing?.nvaModel !== undefined
			? { nvaModel: existing.nvaModel }
			: {}),
	};
	Logger.debug("CharacterTheme", "merge card source", {
		duplicate: !!existing,
	});
	return {
		card,
		cards: [
			...cards.filter(
				(c) => c.id !== card.id && c.sourceBase64 !== card.sourceBase64,
			),
			card,
		],
	};
}

export const CARD_LIBRARY_MAX_BYTES = 2_000_000;
export function readCharacterLibrary(value: unknown): SavedCharacterCard[] {
	Logger.debug("CharacterTheme", "read card library");
	if (
		!Array.isArray(value) ||
		value.length > 30 ||
		JSON.stringify(value).length > CARD_LIBRARY_MAX_BYTES
	)
		return [];
	const ids = new Set<string>();
	return value.filter((item): item is SavedCharacterCard => {
		if (!item || typeof item !== "object") return false;
		const c = item as SavedCharacterCard;
		if (
			c.version !== 1 ||
			typeof c.id !== "string" ||
			!/^[\w-]{1,100}$/.test(c.id) ||
			ids.has(c.id) ||
			typeof c.name !== "string" ||
			typeof c.greeting !== "string" ||
			c.greeting.length > 24_000 ||
			typeof c.sourceName !== "string" ||
			typeof c.sourceBase64 !== "string" ||
			!/^[A-Za-z0-9+/]*={0,2}$/.test(c.sourceBase64) ||
			(c.themeId !== undefined && typeof c.themeId !== "string") ||
			(c.assetId !== undefined && typeof c.assetId !== "string") ||
			(c.assetRevision !== undefined &&
				(typeof c.assetRevision !== "string" ||
					c.assetRevision.length === 0 ||
					c.assetRevision.length > 128)) ||
			(c.nvaUrl !== undefined && typeof c.nvaUrl !== "string") ||
			(c.showcaseId !== undefined &&
				(typeof c.showcaseId !== "string" ||
					c.showcaseId.length === 0 ||
					c.showcaseId.length > 100)) ||
			(c.nvaModel !== undefined &&
				(typeof c.nvaModel !== "string" ||
					c.nvaModel.length === 0 ||
					c.nvaModel.length > 300))
		)
			return false;
		const parsed = parseCharacterCardJsonText(
			JSON.stringify(c.rawJson),
			"json",
		);
		if (!parsed.ok || parsed.card.name !== c.name) return false;
		ids.add(c.id);
		return true;
	});
}
export function libraryCard(
	value: SavedCharacterCard,
): NormalizedCharacterCard {
	Logger.debug("CharacterTheme", "restore library card", { id: value.id });
	const parsed = parseCharacterCardJsonText(
		JSON.stringify(value.rawJson),
		"json",
	);
	if (!parsed.ok) throw new Error("invalid saved card");
	return parsed.card;
}
export { cardGreeting } from "./character-greeting";

/** Decode a first frame and start the browser media clock before committing a
 * theme. A manifest or loadedmetadata alone does not establish playable media. */
export async function probeThemeMedia(
	url: string,
	kind: "video" | "image",
	timeoutMs = 15_000,
): Promise<void> {
	Logger.debug("CharacterTheme", "probe theme media", { kind });
	const media = document.createElement(kind === "video" ? "video" : "img");
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => finish(new Error("media decode timeout")),
				timeoutMs,
			);
			let settled = false;
			function finish(error?: Error) {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				media.onerror = null;
				media.onload = null;
				if (media instanceof HTMLVideoElement) media.onloadeddata = null;
				error ? reject(error) : resolve();
			}
			media.onerror = () => finish(new Error("media decode failed"));
			if (media instanceof HTMLVideoElement) {
				media.muted = true;
				media.playsInline = true;
				media.preload = "auto";
				media.onloadeddata = () => {
					if (!media.videoWidth || !media.videoHeight) {
						finish(new Error("empty video"));
						return;
					}
					void media.play().then(
						() => finish(),
						() => finish(new Error("media playback failed")),
					);
				};
			} else {
				media.onload = () => {
					if (media.naturalWidth) finish();
					else finish(new Error("empty image"));
				};
			}
			media.src = url;
		});
	} finally {
		if (media instanceof HTMLVideoElement) media.pause();
		media.removeAttribute("src");
		if (media instanceof HTMLVideoElement) media.load();
	}
}
