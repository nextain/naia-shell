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

export interface PersonaStoreConfig {
	persona?: string;
	agentName?: string;
	personaDisabled?: boolean;
	uiPreferences?: Record<string, unknown>;
}

type Prefs = Record<string, unknown>;

const CARD_KEYS = ["b2cCardPersona", "b2cCardPersonaCardId"] as const;

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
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
 * 카드 해제·삭제: 카드 키를 지우고 config.json `persona`/`agentName` 을
 * 보존해 둔 사용자 값으로 되돌린다. 옛 설정(보존 키 없음)에서 `persona` 가
 * 카드 역할 글 그대로면 기본 페르소나로 돌아간다(카드 글을 남기지 않는다).
 */
export function releaseCardFromConfig<T extends PersonaStoreConfig>(cfg: T): T {
	const prefs: Prefs = { ...(cfg.uiPreferences ?? {}) };
	const cardRole = (str(prefs.b2cCardPersona) ?? "").trim();
	const keptPersona = str(prefs[USER_PERSONA_KEY]);
	const keptName = str(prefs[USER_AGENT_NAME_KEY]);
	delete prefs.b2cActiveCardId;
	delete prefs[CARD_KEYS[0]];
	delete prefs[CARD_KEYS[1]];
	delete prefs[USER_AGENT_NAME_KEY];
	let persona = cfg.persona;
	if (!cfg.personaDisabled) {
		if (keptPersona !== undefined) persona = keptPersona.trim() || undefined;
		else if (cardRole && (persona ?? "").trim() === cardRole) persona = undefined;
	}
	return {
		...cfg,
		persona,
		agentName: keptName !== undefined ? keptName || undefined : cfg.agentName,
		uiPreferences: prefs,
	};
}
