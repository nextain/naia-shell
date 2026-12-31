/**
 * SP-H 웹 홈 고정 앱 모델 (UC-WEB-HOME-1219 / FR-WEB-HOME-1219.3).
 *
 * 고정 목록과 설치 목록은 분리한다: 고정은 홈에 꺼내 둔 바로가기,
 * 설치는 실제 사용 권리다. 고정은 `naia-web-home-pins` 한 곳에만 저장한다.
 */

/** 개발 전용이라 새 홈의 기본·추천에서 뺀다. 기존 경로·권리는 유지한다. */
export const WEB_HOME_EXCLUDED_DEV_APPS: ReadonlySet<string> = new Set([
	"ax-dashboard",
]);

/**
 * 출시 예정이라 새 홈의 기본·추천에서 뺀다. 목록(모든 앱)에서는
 * 등록돼 있으면 그대로 열고, 기존 설치·권리 흐름은 건드리지 않는다.
 * 짧은 별칭과 정본 역도메인 id를 모두 적는다: 카탈로그가 어느 쪽으로
 * 등록해도 추천에서 빠져야 한다.
 */
export const WEB_HOME_EXCLUDED_COMING_SOON_APPS: ReadonlySet<string> = new Set([
	"land.naia.ieumoffice",
	"ieumoffice",
	"land.naia.blackjack",
	"blackjack",
	"land.naia.nts-edu-helper",
	"nts-edu-helper",
]);

/** 홈 타일에서 쓰는 특수 동작(설치 앱이 아님). */
export const WEB_HOME_ACTION_STORE = "web-home-action:store";
export const WEB_HOME_ACTION_MUSIC = "web-home-action:music";

export const WEB_HOME_PINS_STORAGE_KEY = "naia-web-home-pins";

/** 설치 앱이 아니어도 홈에 두는 기본 고정(열기 경로가 실존하는 것만). */
export const WEB_HOME_DEFAULT_PINS: readonly string[] = [
	"schedule",
	"projects",
	"workspace",
	"local-bridge",
	"settings",
	WEB_HOME_ACTION_STORE,
	WEB_HOME_ACTION_MUSIC,
];

function getStorage(): Storage | null {
	try {
		return typeof globalThis.localStorage !== "undefined"
			? globalThis.localStorage
			: null;
	} catch {
		return null;
	}
}

function dedupeIds(ids: readonly unknown[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const id of ids) {
		if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
		seen.add(id);
		result.push(id);
	}
	return result;
}

/**
 * 저장된 고정 목록. 키가 없거나 읽기 실패·형식 오류 때는 null이다
 * (호출자가 기본값을 쓴다). 빈 배열은 사용자가 전부 해제한 뜻이라
 * 그대로 둔다.
 */
export function readStoredWebHomePins(
	storage?: Storage | null,
): string[] | null {
	const store = storage === undefined ? getStorage() : storage;
	if (!store) return null;
	try {
		const raw = store.getItem(WEB_HOME_PINS_STORAGE_KEY);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return null;
		return dedupeIds(parsed);
	} catch {
		return null;
	}
}

/** 저장된 고정 목록. 키가 없거나 깨졌을 때는 빈 배열(호출자가 기본값 사용). */
export function readWebHomePins(storage?: Storage | null): string[] {
	return readStoredWebHomePins(storage) ?? [];
}

export function writeWebHomePins(
	ids: readonly string[],
	storage?: Storage | null,
): void {
	const store = storage === undefined ? getStorage() : storage;
	if (!store) return;
	try {
		store.setItem(WEB_HOME_PINS_STORAGE_KEY, JSON.stringify(dedupeIds(ids)));
	} catch {
		// 사생활 보호 모드 등 저장 실패는 이번 세션만 유지한다.
	}
}

export function isWebHomeSuggestedApp(appId: string): boolean {
	return (
		!WEB_HOME_EXCLUDED_DEV_APPS.has(appId) &&
		!WEB_HOME_EXCLUDED_COMING_SOON_APPS.has(appId)
	);
}

/**
 * 홈에 보여줄 고정 목록을 정한다. 저장값이 null(키 없음·깨짐)이면 기본
 * 고정을 쓰고, 빈 배열은 전부 해제한 뜻이라 그대로 둔다. 목록에 실제
 * 등록되지 않은 설치 앱 id는 그 자리에서 뺀다(특수 동작은 유지).
 * 순서는 저장값(또는 기본값) 그대로 둔다.
 */
export function resolveWebHomePins(
	savedPins: readonly string[] | null,
	registeredAppIds: ReadonlySet<string> | readonly string[],
): string[] {
	const registered =
		registeredAppIds instanceof Set
			? registeredAppIds
			: new Set(registeredAppIds);
	const source = savedPins === null ? WEB_HOME_DEFAULT_PINS : savedPins;
	const result: string[] = [];
	for (const id of dedupeIds(source)) {
		if (
			id === WEB_HOME_ACTION_STORE ||
			id === WEB_HOME_ACTION_MUSIC ||
			registered.has(id)
		) {
			result.push(id);
		}
	}
	return result;
}

/** 고정 토글: 있으면 빼고 없으면 맨 뒤에 둔다. */
export function toggleWebHomePin(pins: readonly string[], appId: string): string[] {
	const next = dedupeIds(pins);
	const at = next.indexOf(appId);
	if (at >= 0) next.splice(at, 1);
	else next.push(appId);
	return next;
}

/** 고정 순서를 한 칸 앞(-1) 또는 뒤(+1)로 옮긴다. */
export function moveWebHomePin(
	pins: readonly string[],
	appId: string,
	delta: -1 | 1,
): string[] {
	const next = dedupeIds(pins);
	const index = next.indexOf(appId);
	const target = index + delta;
	if (index < 0 || target < 0 || target >= next.length) return next;
	[next[index], next[target]] = [next[target], next[index]];
	return next;
}

/** 고정 항목 `fromId`를 `toId` 위치로 옮긴다. */
export function reorderWebHomePins(
	pins: readonly string[],
	fromId: string,
	toId: string,
): string[] {
	const next = dedupeIds(pins);
	const fromIndex = next.indexOf(fromId);
	const toIndex = next.indexOf(toId);
	if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return next;
	const [moved] = next.splice(fromIndex, 1);
	next.splice(toIndex, 0, moved);
	return next;
}
