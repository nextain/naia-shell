import {
	installVivariCodexEngineFromBuild,
} from "./vivari-codex-assets";
import {
	getVivariCodexBridge,
	getWebChatEngine,
	resolveAutoWebChatEngine,
	setWebChatEngine,
	type WebChatEngine,
} from "./web-engine-select";

export type WebChatEngineSelectStatus = "ready" | "unavailable";

export interface InstalledChatEngine {
	dispose: () => void;
}

export type InstallChatEngine = () => Promise<InstalledChatEngine>;

let installedDispose: (() => void) | null = null;

/** 단위 시험이 설치 손잡이를 버릴 때만 쓴다. */
export function forgetInstalledChatEngineForTests(): void {
	installedDispose = null;
}

const ENGINE_UNAVAILABLE_CODES = [
	"vivari_codex_assets_missing",
	"vivari_codex_isolation_required",
	"vivari_codex_responses_unconfigured",
];

function isEngineUnavailable(error: unknown): boolean {
	return (
		error instanceof Error &&
		ENGINE_UNAVAILABLE_CODES.some((code) => error.message.includes(code))
	);
}

/**
 * 학생 대화 진입점의 엔진 선택을 반영한다.
 * vivari-codex 를 고르면 빌드 번들로 설치를 시도하고, 자산이 없으면
 * 대역으로 잇지 않고 직접 대화로 되돌린 뒤 `unavailable` 을 알린다.
 * 직접 대화를 고르면 설치된 엔진을 내려놓는다.
 */
export async function selectWebChatEngine(
	engine: WebChatEngine,
	deps?: {
		install?: InstallChatEngine;
		readStored?: () => WebChatEngine;
		store?: (next: WebChatEngine) => void;
	},
): Promise<WebChatEngineSelectStatus> {
	const readStored = deps?.readStored ?? getWebChatEngine;
	const store = deps?.store ?? setWebChatEngine;
	if (engine !== "vivari-codex") {
		installedDispose?.();
		installedDispose = null;
		store("direct");
		return "ready";
	}
	const previous = installedDispose;
	installedDispose = null;
	previous?.();
	store("vivari-codex");
	try {
		const installed = await (deps?.install ??
			installVivariCodexEngineFromBuild)();
		installedDispose = installed.dispose;
		return "ready";
	} catch (error) {
		if (!isEngineUnavailable(error)) throw error;
		if (readStored() === "vivari-codex") store("direct");
		return "unavailable";
	}
}

export type WebChatEngineSyncStatus = "direct" | "ready" | "unavailable";

/**
 * 저장된 선택을 실제 브리지와 맞춘다. vivari-codex 가 저장돼 있는데
 * 브리지가 없으면(부팅·로그인·재시작 직후) 설치를 시도한다.
 */
export async function syncWebChatEngineWithStoredChoice(deps?: {
	install?: InstallChatEngine;
	readStored?: () => WebChatEngine;
	store?: (next: WebChatEngine) => void;
	readBridge?: () => unknown;
}): Promise<WebChatEngineSyncStatus> {
	const readStored = deps?.readStored ?? getWebChatEngine;
	const readBridge = deps?.readBridge ?? getVivariCodexBridge;
	if (readStored() !== "vivari-codex") return "direct";
	if (readBridge()) return "ready";
	const previous = installedDispose;
	installedDispose = null;
	previous?.();
	try {
		const installed = await (deps?.install ??
			installVivariCodexEngineFromBuild)();
		installedDispose = installed.dispose;
		return "ready";
	} catch (error) {
		if (!isEngineUnavailable(error)) throw error;
		const store = deps?.store ?? setWebChatEngine;
		if (readStored() === "vivari-codex") store("direct");
		return "unavailable";
	}
}

/**
 * 인증·프로바이더·격리 상태에 따라 Vivari Codex 브리지를 자동으로 설치·해제한다.
 * - 로그인 + 클라우드(`nextain`) + 교차 출처 격리 시 수동 선택 없이 `vivari-codex` 브리지를 설치한다.
 * - 자산 누락·비격리 환경에서는 오류 알림 없이 조용히 `direct` 로 폴백한다.
 * - 로그아웃 또는 로컬/비클라우드 전환 시 설치된 Vivari 브리지를 정리하고 `direct` 로 되돌린다.
 */
export async function syncWebChatEngineWithAuth(deps?: {
	install?: InstallChatEngine;
	resolveEngine?: () => WebChatEngine;
	store?: (next: WebChatEngine) => void;
	readBridge?: () => unknown;
}): Promise<WebChatEngineSyncStatus> {
	const desired = (deps?.resolveEngine ?? resolveAutoWebChatEngine)();
	const store = deps?.store ?? setWebChatEngine;
	const readBridge = deps?.readBridge ?? getVivariCodexBridge;
	if (desired !== "vivari-codex") {
		installedDispose?.();
		installedDispose = null;
		store("direct");
		return "direct";
	}
	store("vivari-codex");
	if (readBridge()) return "ready";
	const previous = installedDispose;
	installedDispose = null;
	previous?.();
	try {
		const installed = await (deps?.install ??
			installVivariCodexEngineFromBuild)();
		installedDispose = installed.dispose;
		return "ready";
	} catch (error) {
		if (!isEngineUnavailable(error)) throw error;
		store("direct");
		return "unavailable";
	}
}

export interface ChatEngineSyncTarget {
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
}

/**
 * 대화 진입점에서 한 번 걸어 두는 수명주기 동기화: 처음 한 번 맞추고,
 * 로그인·설정 변경 때마다 다시 맞춘다. 그만둘 때 구독을 끊는다.
 */
export function startWebChatEngineSync(deps?: {
	target?: ChatEngineSyncTarget | undefined;
	sync?: () => unknown;
}): () => void {
	const run = deps?.sync ?? (() => void syncWebChatEngineWithAuth());
	run();
	const target =
		deps?.target ??
		(typeof window !== "undefined" ? window : undefined);
	if (!target) return () => {};
	const listener = () => run();
	target.addEventListener("naia-web-auth-changed", listener);
	target.addEventListener("naia-config-changed", listener);
	return () => {
		target.removeEventListener("naia-web-auth-changed", listener);
		target.removeEventListener("naia-config-changed", listener);
	};
}
