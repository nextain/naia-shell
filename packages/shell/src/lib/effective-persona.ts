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
 * 카드 적용 페이로드에서 사용자 페르소나 칸을 지운다. 카드 적용·편집·해제
 * 경로는 이 함수를 거쳐 `persona`·`agentName`·`personaDisabled`를 파일에
 * 쓰지 않는다. `uiPreferences`(라이브러리·활성 카드·카드 역할)는 유지한다.
 */
export function withoutCardOverwrite<T extends object>(
	patch: T,
): Omit<T, "persona" | "agentName" | "personaDisabled"> {
	const clone: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
	delete clone.persona;
	delete clone.agentName;
	delete clone.personaDisabled;
	return clone as Omit<T, "persona" | "agentName" | "personaDisabled">;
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
