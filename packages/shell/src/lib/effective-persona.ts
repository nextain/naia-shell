/**
 * 카드 역할과 사용자 페르소나 분리 (리뷰 1·2·8).
 *
 * 카드 적용이 `persona` 칸을 덮어쓰지 않는다. 카드 역할은 별도 값
 * (`uiPreferences.b2cCardPersona`)에 두고, 프롬프트를 만들 때 카드가 켜져
 * 있으면 카드 역할을 쓰되 사용자 `persona` 값은 그대로 보존한다.
 * 카드 해제·삭제 시 저장된 사용자 페르소나로 돌아간다.
 *
 * 이 파일은 순수 함수만 둔다. DOM·Tauri·스토어에 닿지 않으므로 단위 시험이
 * `node --test`로도 직접 돈다.
 */

export interface CardRoleSnapshot {
	cardId: string;
	cardName: string;
	roleplay: string;
	greeting?: string;
}

export interface EffectivePersonaInput {
	persona?: string;
	personaDisabled?: boolean;
	cardActive: boolean;
	cardPersona?: string;
	cardPersonaCardId?: string;
	activeCardId?: string;
}

export interface EffectivePersona {
	persona: string | undefined;
	personaDisabled: boolean;
	fromCard: boolean;
}

/**
 * 프롬프트에 넣을 실제 페르소나를 고른다. 카드가 켜져 있고 연결된 카드
 * 역할이 있으면 카드 역할을 쓰고, 아니면 사용자 페르소나를 쓴다.
 * `personaDisabled` 이면 성격을 전부 뺀다(카드보다 우선).
 */
export function resolveEffectivePersona(
	input: EffectivePersonaInput,
): EffectivePersona {
	if (input.personaDisabled) {
		return { persona: undefined, personaDisabled: true, fromCard: false };
	}
	const role = (input.cardPersona ?? "").trim();
	const linked =
		!input.activeCardId ||
		!input.cardPersonaCardId ||
		input.activeCardId === input.cardPersonaCardId;
	if (input.cardActive && role && linked) {
		return { persona: role, personaDisabled: false, fromCard: true };
	}
	return {
		persona: input.persona,
		personaDisabled: false,
		fromCard: false,
	};
}

/**
 * 카드 적용 페이로드에서 사용자 페르소나 칸(`persona`)만 지운다. 카드
 * 적용·편집·해제 경로는 이 함수를 거쳐 `persona`를 파일에 쓰지 않는다.
 * `agentName`·`personaDisabled`(카드 켜짐)과 `uiPreferences`(라이브러리·
 * 활성 카드·카드 역할)는 기존 계약대로 유지한다.
 */
export function withoutPersonaOverwrite<T extends object>(
	patch: T,
): Omit<T, "persona"> {
	const clone: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
	delete clone.persona;
	return clone as Omit<T, "persona">;
}

export const PERSONA_BACKUP_KEY = "b2cPersonaBackup" as const;

export interface PersonaFieldState {
	agentName?: string;
	userName?: string;
	honorific?: string;
	speechStyle?: string;
	persona?: string;
	personaDisabled?: boolean;
	uiPreferences?: Record<string, unknown>;
}

interface PersonaBackup {
	agentName?: string;
	userName?: string;
	honorific?: string;
	speechStyle?: string;
	persona?: string;
}

function readBackup(uiPreferences?: Record<string, unknown>): PersonaBackup | null {
	const raw = uiPreferences?.[PERSONA_BACKUP_KEY];
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const backup = raw as Record<string, unknown>;
	const pick = (key: string): string | undefined =>
		typeof backup[key] === "string" ? (backup[key] as string) : undefined;
	return {
		agentName: pick("agentName"),
		userName: pick("userName"),
		honorific: pick("honorific"),
		speechStyle: pick("speechStyle"),
		persona: pick("persona"),
	};
}

/**
 * "페르소나 안 씀"을 켤 때 이전 값을 백업하고 성격 칸을 비운다. 백업이
 * 이미 있으면(연속 토글) 먼저 기록된 원본을 유지한다.
 */
export function backupPersonaForDisable<S extends PersonaFieldState>(
	state: S,
): S {
	const prefs: Record<string, unknown> = { ...(state.uiPreferences ?? {}) };
	if (prefs[PERSONA_BACKUP_KEY] === undefined) {
		const backup: PersonaBackup = {};
		if (state.agentName !== undefined) backup.agentName = state.agentName;
		if (state.userName !== undefined) backup.userName = state.userName;
		if (state.honorific !== undefined) backup.honorific = state.honorific;
		if (state.speechStyle !== undefined) backup.speechStyle = state.speechStyle;
		if (state.persona !== undefined) backup.persona = state.persona;
		prefs[PERSONA_BACKUP_KEY] = backup;
	}
	return {
		...state,
		personaDisabled: true,
		agentName: state.agentName?.trim() || undefined,
		userName: undefined,
		honorific: undefined,
		speechStyle: undefined,
		persona: undefined,
		uiPreferences: prefs,
	};
}

/**
 * "페르소나 안 씀"을 끌 때 백업된 이전 값을 되돌린다. 백업이 없으면
 * 현재 값을 그대로 둔다.
 */
export function restorePersonaAfterEnable<S extends PersonaFieldState>(
	state: S,
): S {
	const prefs: Record<string, unknown> = { ...(state.uiPreferences ?? {}) };
	const backup = readBackup(prefs);
	delete prefs[PERSONA_BACKUP_KEY];
	if (!backup) {
		return { ...state, personaDisabled: undefined, uiPreferences: prefs };
	}
	return {
		...state,
		personaDisabled: undefined,
		agentName: backup.agentName ?? state.agentName,
		userName: backup.userName ?? state.userName,
		honorific: backup.honorific ?? state.honorific,
		speechStyle: backup.speechStyle ?? state.speechStyle,
		persona: backup.persona ?? state.persona,
		uiPreferences: prefs,
	};
}

/**
 * 이미 카드로 덮어쓴 기존 사용자 설정은 되돌릴 원본이 없으니 지우지 않고
 * "카드에서 온 글"로 표시만 한다. 현재 `persona`가 카드 역할 문구와
 * 같은 값인지 판정한다.
 */
export function personaLooksCardDerived(
	persona: string | undefined,
	candidates: readonly (string | undefined | null)[],
): boolean {
	const text = (persona ?? "").trim();
	if (!text) return false;
	return candidates.some(
		(candidate) =>
			typeof candidate === "string" &&
			candidate.trim().length > 0 &&
			candidate.trim() === text,
	);
}

// ── 저장 경로 계약 (리뷰 1·4·6) ──────────────────────────────────────
// 코어·웹 워커는 config.json `persona`/`agentName`만 읽는다. 그래서 카드가 켜져
// 있으면 그 두 칸에 "지금 쓰는 값"(카드 역할·카드 이름)을 쓰고, 사용자가 쓴
// 값은 uiPreferences 아래 보존 키에 둔다. 페르소나 탭 입력 칸은 보존 값을
// 보여 주고, 카드 해제·삭제 때 보존 값을 config.json 으로 되돌린다.

export const USER_PERSONA_KEY = "b2cUserPersona" as const;
export const USER_AGENT_NAME_KEY = "b2cUserAgentName" as const;
export const CARD_VOICE_KEY = "b2cCardVoice" as const;

/**
 * Tracks whether the currently active `ttsVoice` / `voiceRefUrl` came from an
 * imported/applied character card or was explicitly re-selected by the user.
 * Releasing or deleting the active card clears only the bound imported voice
 * reference and preserves any explicitly re-selected or unrelated voice.
 */
export interface CardVoiceBinding {
	cardId?: string;
	ttsVoice?: string;
	voiceRefUrl?: string;
	ttsVoiceUserSelected?: boolean;
	voiceRefUserSelected?: boolean;
}

export interface PersonaStoreConfig {
	persona?: string;
	agentName?: string;
	personaDisabled?: boolean;
	ttsVoice?: string;
	voiceRefUrl?: string;
	uiPreferences?: Record<string, unknown>;
}

type Prefs = Record<string, unknown>;

const CARD_KEYS = ["b2cCardPersona", "b2cCardPersonaCardId"] as const;

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

export function readCardVoiceBinding(
	uiPreferences?: Record<string, unknown>,
): CardVoiceBinding | null {
	const raw = uiPreferences?.[CARD_VOICE_KEY];
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	const binding: CardVoiceBinding = {};
	if (typeof rec.cardId === "string" && rec.cardId.trim()) {
		binding.cardId = rec.cardId.trim();
	}
	if (typeof rec.ttsVoice === "string" && rec.ttsVoice.trim()) {
		binding.ttsVoice = rec.ttsVoice.trim();
	}
	if (typeof rec.voiceRefUrl === "string" && rec.voiceRefUrl.trim()) {
		binding.voiceRefUrl = rec.voiceRefUrl.trim();
	}
	if (rec.ttsVoiceUserSelected === true) {
		binding.ttsVoiceUserSelected = true;
	}
	if (rec.voiceRefUserSelected === true) {
		binding.voiceRefUserSelected = true;
	}
	return binding;
}

export function buildCardVoiceBinding(
	cardId: string,
	voice: { ttsVoice?: string; voiceRefUrl?: string },
): CardVoiceBinding | undefined {
	const ttsVoice = voice.ttsVoice?.trim() || undefined;
	const voiceRefUrl = voice.voiceRefUrl?.trim() || undefined;
	if (!ttsVoice && !voiceRefUrl) return undefined;
	return {
		cardId,
		...(ttsVoice ? { ttsVoice } : {}),
		...(voiceRefUrl ? { voiceRefUrl } : {}),
	};
}

/**
 * Mark the active card's voice reference as explicitly chosen by the user so
 * later card release/deletion preserves it — even if the user re-selected the
 * same voice ID as the imported card.
 */
export function markUserSelectedVoiceDelta(
	uiPreferences: Record<string, unknown> | undefined,
	kind: "ttsVoice" | "voiceRefUrl" | "both",
): Record<string, CardVoiceBinding> | null {
	const prefs = uiPreferences ?? {};
	const activeCardId = str(prefs.b2cActiveCardId)?.trim() || undefined;
	const existing = readCardVoiceBinding(prefs);
	if (!activeCardId && !existing) return null;
	const next: CardVoiceBinding = {
		...(existing ?? {}),
		...(activeCardId && !existing?.cardId ? { cardId: activeCardId } : {}),
	};
	if (kind === "ttsVoice" || kind === "both") {
		delete next.ttsVoice;
		next.ttsVoiceUserSelected = true;
	}
	if (kind === "voiceRefUrl" || kind === "both") {
		delete next.voiceRefUrl;
		next.voiceRefUserSelected = true;
	}
	return { [CARD_VOICE_KEY]: next };
}

function normalizeLegacyVoiceId(raw: string): string | undefined {
	const voice = raw.trim();
	if (!voice) return undefined;
	if (/^user-voice:/i.test(voice)) return undefined;
	if (/^naia-voice:[^\s]+$/.test(voice)) return voice;
	if (/^[a-z]{2,3}-[A-Z]{2,4}-/.test(voice)) return voice;
	if (/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(voice)) return `naia-voice:${voice}`;
	return undefined;
}

function resolveLegacyActiveCardVoices(prefs: Prefs, activeCardId: string): {
	ttsVoices: Set<string>;
	voiceRefs: Set<string>;
} {
	const ttsVoices = new Set<string>();
	const voiceRefs = new Set<string>();
	const library = Array.isArray(prefs.b2cCardLibrary)
		? prefs.b2cCardLibrary
		: [];
	const card = library.find(
		(item): item is Record<string, unknown> =>
			Boolean(item) &&
			typeof item === "object" &&
			!Array.isArray(item) &&
			(item as Record<string, unknown>).id === activeCardId,
	);
	if (!card) return { ttsVoices, voiceRefs };
	const themeId = str(card.themeId);
	if (themeId && Array.isArray(prefs.b2cNvaThemes)) {
		const theme = prefs.b2cNvaThemes.find(
			(item): item is Record<string, unknown> =>
				Boolean(item) &&
				typeof item === "object" &&
				!Array.isArray(item) &&
				(item as Record<string, unknown>).id === themeId,
		);
		if (theme) {
			const tv = str(theme.ttsVoice)?.trim();
			if (tv) ttsVoices.add(tv);
			const vr = str(theme.voiceRef)?.trim();
			if (vr) voiceRefs.add(vr);
		}
	}
	const rawJson =
		card.rawJson && typeof card.rawJson === "object" && !Array.isArray(card.rawJson)
			? (card.rawJson as Record<string, unknown>)
			: undefined;
	const data =
		rawJson?.data && typeof rawJson.data === "object" && !Array.isArray(rawJson.data)
			? (rawJson.data as Record<string, unknown>)
			: rawJson;
	const ext =
		data?.extensions &&
		typeof data.extensions === "object" &&
		!Array.isArray(data.extensions)
			? (data.extensions as Record<string, unknown>)
			: undefined;
	const studio =
		ext?.naia_studio &&
		typeof ext.naia_studio === "object" &&
		!Array.isArray(ext.naia_studio)
			? (ext.naia_studio as Record<string, unknown>)
			: undefined;
	if (studio) {
		for (const candidate of [
			studio.tts_voice,
			studio.ttsVoice,
			studio.voice_id,
			studio.voiceId,
			ext?.ttsVoice,
		]) {
			if (typeof candidate !== "string" || !candidate.trim()) continue;
			const norm = normalizeLegacyVoiceId(candidate);
			if (norm) ttsVoices.add(norm);
			ttsVoices.add(candidate.trim());
		}
		for (const candidate of [studio.voice_ref_url, studio.voiceRefUrl]) {
			if (typeof candidate === "string" && candidate.trim()) {
				voiceRefs.add(candidate.trim());
			}
		}
	}
	return { ttsVoices, voiceRefs };
}

/**
 * Determine whether releasing/deleting the currently active card should clear
 * `ttsVoice` and/or `voiceRefUrl`.
 *
 * - If `b2cCardVoice` is present: clear only fields that match the bound
 *   imported reference and were NOT explicitly re-selected by the user.
 * - If `b2cCardVoice` is absent (legacy pre-fix card): clear only when the
 *   current config value matches the active card's theme or `naia_studio`
 *   declared voice reference.
 */
export function resolveReleaseCardVoiceClear(cfg: PersonaStoreConfig): {
	clearTtsVoice: boolean;
	clearVoiceRefUrl: boolean;
} {
	const prefs = cfg.uiPreferences ?? {};
	const activeCardId = str(prefs.b2cActiveCardId)?.trim() || undefined;
	const currentTtsVoice = str(cfg.ttsVoice)?.trim() || undefined;
	const currentVoiceRef = str(cfg.voiceRefUrl)?.trim() || undefined;
	if (!currentTtsVoice && !currentVoiceRef) {
		return { clearTtsVoice: false, clearVoiceRefUrl: false };
	}

	const hasExplicitBinding = Object.prototype.hasOwnProperty.call(
		prefs,
		CARD_VOICE_KEY,
	);
	if (hasExplicitBinding) {
		const binding = readCardVoiceBinding(prefs);
		if (!binding) {
			return { clearTtsVoice: false, clearVoiceRefUrl: false };
		}
		if (binding.cardId && activeCardId && binding.cardId !== activeCardId) {
			return { clearTtsVoice: false, clearVoiceRefUrl: false };
		}
		return {
			clearTtsVoice: Boolean(
				!binding.ttsVoiceUserSelected &&
					binding.ttsVoice &&
					currentTtsVoice === binding.ttsVoice,
			),
			clearVoiceRefUrl: Boolean(
				!binding.voiceRefUserSelected &&
					binding.voiceRefUrl &&
					currentVoiceRef === binding.voiceRefUrl,
			),
		};
	}

	if (!activeCardId) {
		return { clearTtsVoice: false, clearVoiceRefUrl: false };
	}
	const legacy = resolveLegacyActiveCardVoices(prefs, activeCardId);
	return {
		clearTtsVoice: Boolean(currentTtsVoice && legacy.ttsVoices.has(currentTtsVoice)),
		clearVoiceRefUrl: Boolean(
			currentVoiceRef && legacy.voiceRefs.has(currentVoiceRef),
		),
	};
}

function activeCardRole(cfg: PersonaStoreConfig): string | undefined {
	if (cfg.personaDisabled) return undefined;
	const prefs = cfg.uiPreferences ?? {};
	const activeId = str(prefs.b2cActiveCardId);
	const role = (str(prefs.b2cCardPersona) ?? "").trim();
	const linkedId = str(prefs.b2cCardPersonaCardId);
	if (!activeId || !role) return undefined;
	if (linkedId && linkedId !== activeId) return undefined;
	return role;
}

/** 입력 칸에 보여 줄 사용자 페르소나. 보존 키가 있으면 그 값, 없으면 `persona`. */
export function readUserPersona(cfg: PersonaStoreConfig): string | undefined {
	const kept = str(cfg.uiPreferences?.[USER_PERSONA_KEY]);
	if (kept !== undefined) return kept.trim() || undefined;
	return cfg.persona;
}

/**
 * config.json 에 쓸 `persona` 를 "지금 쓰는 값"으로 맞춘다. 카드 역할이 켜져
 * 있으면 `persona` 가 카드 역할이 되고, 사용자 글은 보존 키에 남는다.
 * `opts.userPersona` 는 사용자가 방금 입력한 값(빈 문자열 = 기본값).
 */
export function syncEffectivePersona<T extends PersonaStoreConfig>(
	cfg: T,
	opts?: { userPersona?: string },
): T {
	const prefs: Prefs = { ...(cfg.uiPreferences ?? {}) };
	const role = activeCardRole(cfg);
	if (opts?.userPersona !== undefined) {
		prefs[USER_PERSONA_KEY] = opts.userPersona.trim();
	} else if (str(prefs[USER_PERSONA_KEY]) === undefined) {
		const current = (cfg.persona ?? "").trim();
		if (!role || (current && current !== role)) prefs[USER_PERSONA_KEY] = current;
		else prefs[USER_PERSONA_KEY] = "";
	}
	return {
		...cfg,
		persona: role ?? cfg.persona,
		uiPreferences: prefs,
	};
}

/**
 * 카드 적용: 적용 전 사용자 이름·페르소나를 보존 키에 한 번 담고, 카드의
 * 이름과 역할을 config.json 값으로 쓴다. 이미 카드가 켜져 있으면(카드 교체)
 * 먼저 담아 둔 원본을 유지한다. `patch.persona` 는 무시한다.
 */
export function applyCardToConfig<T extends PersonaStoreConfig>(
	cfg: T,
	patch: Partial<PersonaStoreConfig>,
	cardRole: { id: string; persona: string } | null,
): T {
	const prior: Prefs = { ...(cfg.uiPreferences ?? {}) };
	const backup = readBackup(prior);
	if (str(prior[USER_AGENT_NAME_KEY]) === undefined && !str(prior.b2cActiveCardId)) {
		prior[USER_AGENT_NAME_KEY] = (cfg.agentName ?? "").trim();
	}
	if (str(prior[USER_PERSONA_KEY]) === undefined && !str(prior.b2cActiveCardId)) {
		prior[USER_PERSONA_KEY] = (cfg.persona ?? backup?.persona ?? "").trim();
	}
	const rest = withoutPersonaOverwrite(patch);
	const prefs: Prefs = { ...prior, ...(rest.uiPreferences ?? {}) };
	if (cardRole) {
		prefs[CARD_KEYS[0]] = cardRole.persona;
		prefs[CARD_KEYS[1]] = cardRole.id;
	} else {
		delete prefs[CARD_KEYS[0]];
		delete prefs[CARD_KEYS[1]];
	}
	return syncEffectivePersona({
		...cfg,
		...rest,
		personaDisabled: false,
		uiPreferences: prefs,
	} as T);
}

/**
 * Explicit deletion delta matching the `uiPreferences` keys removed by
 * `releaseCardFromConfig`. Under-lock delta merging treats omitted keys as
 * unchanged, so persistence callers pass these explicit `undefined` entries
 * to clear a released card without overwriting concurrent preference edits.
 */
export function releaseCardUiPreferencesDelta(): Record<string, undefined> {
	return {
		b2cActiveCardId: undefined,
		[CARD_KEYS[0]]: undefined,
		[CARD_KEYS[1]]: undefined,
		[USER_AGENT_NAME_KEY]: undefined,
		[CARD_VOICE_KEY]: undefined,
	};
}

/**
 * Compute a delta-only `uiPreferences` patch from a before/after transform:
 * added or changed keys carry their new values, deleted keys carry explicit
 * `undefined`, and untouched keys are omitted so concurrent edits survive.
 */
export function diffUiPreferencesDelta(
	before: Record<string, unknown> | undefined,
	after: Record<string, unknown> | undefined,
	explicitKeys?: ReadonlySet<string> | readonly string[],
): Record<string, unknown> {
	const prev = before ?? {};
	const next = after ?? {};
	const explicit =
		explicitKeys instanceof Set
			? explicitKeys
			: explicitKeys
				? new Set(explicitKeys)
				: null;
	const delta: Record<string, unknown> = {};
	const keys = new Set<string>([
		...Object.keys(prev),
		...Object.keys(next),
		...(explicit ?? []),
	]);
	for (const key of keys) {
		if (key === "__proto__" || key === "constructor" || key === "prototype") {
			continue;
		}
		const hadPrev = Object.prototype.hasOwnProperty.call(prev, key);
		const hasNext = Object.prototype.hasOwnProperty.call(next, key);
		const explicitlyRequested = explicit?.has(key) ?? false;
		if (!hasNext) {
			if (hadPrev || explicitlyRequested) delta[key] = undefined;
			continue;
		}
		if (explicitlyRequested || !hadPrev || !Object.is(prev[key], next[key])) {
			delta[key] = next[key];
		}
	}
	return delta;
}

/**
 * 카드 해제·삭제: 카드 키를 지우고 config.json `persona`/`agentName` 을
 * 보존해 둔 사용자 값으로 되돌린다. 옛 설정(보존 키 없음)에서 `persona` 가
 * 카드 역할 글 그대로면 기본 페르소나로 돌아간다(카드 글을 남기지 않는다).
 */
export function releaseCardFromConfig<T extends PersonaStoreConfig>(cfg: T): T {
	const voiceClear = resolveReleaseCardVoiceClear(cfg);
	const prefs: Prefs = { ...(cfg.uiPreferences ?? {}) };
	const cardRole = (str(prefs.b2cCardPersona) ?? "").trim();
	const keptPersona = str(prefs[USER_PERSONA_KEY]);
	const keptName = str(prefs[USER_AGENT_NAME_KEY]);
	delete prefs.b2cActiveCardId;
	delete prefs[CARD_KEYS[0]];
	delete prefs[CARD_KEYS[1]];
	delete prefs[USER_AGENT_NAME_KEY];
	delete prefs[CARD_VOICE_KEY];
	let persona = cfg.persona;
	if (!cfg.personaDisabled) {
		if (keptPersona !== undefined) persona = keptPersona.trim() || undefined;
		else if (cardRole && (persona ?? "").trim() === cardRole) persona = undefined;
	}
	const next: Record<string, unknown> = {
		...(cfg as Record<string, unknown>),
		persona,
		agentName: keptName !== undefined ? keptName || undefined : cfg.agentName,
		uiPreferences: prefs,
	};
	if (voiceClear.clearTtsVoice) {
		delete next.ttsVoice;
	}
	if (voiceClear.clearVoiceRefUrl) {
		delete next.voiceRefUrl;
	}
	return next as T;
}
