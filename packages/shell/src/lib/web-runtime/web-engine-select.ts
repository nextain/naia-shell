import { loadConfig } from "../config";
import type { AgentBridge } from "./agent-bridge";
import { getWebAuthKey, WEB_REMOTE_KEY_STORAGE_KEY } from "./web-auth";

export type WebChatEngine = "direct" | "vivari-codex" | "local-bridge";

export const WEB_CHAT_ENGINE_STORAGE_KEY = "naia-web-chat-engine";

/**
 * 모바일 브라우저 런타임 여부 판별.
 * - `data-naia-mobile="true"` 속성, 모바일 UA, 또는 coarse 포인터 + 600px 이하 화면일 때 true.
 */
export function isMobileBrowserRuntime(): boolean {
	try {
		if (
			typeof document !== "undefined" &&
			document.documentElement?.getAttribute("data-naia-mobile") === "true"
		) {
			return true;
		}
	} catch {
		// ignore
	}
	try {
		if (
			typeof navigator !== "undefined" &&
			typeof navigator.userAgent === "string" &&
			/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
		) {
			return true;
		}
	} catch {
		// ignore
	}
	try {
		if (
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(pointer: coarse)").matches &&
			typeof screen !== "undefined" &&
			screen.width > 0 &&
			screen.height > 0 &&
			Math.min(screen.width, screen.height) <= 600
		) {
			return true;
		}
	} catch {
		// ignore
	}
	return false;
}

/**
 * Web 모드 기본 대화 엔진을 자동 결정한다.
 * - 모바일 브라우저에서는 Vivari WASM 자동 기동을 차단하고 `"direct"`를 반환한다.
 * - 데스크톱 로그인 + 클라우드(`nextain` 또는 미지정) + 교차 출처 격리(`crossOriginIsolated`)일 때
 *   단일 엔진 통합 경로인 `"vivari-codex"`를 반환한다.
 * - 비로그인, 로컬(WebLLM)/외부 프로바이더, 또는 비격리 브라우저에서는 `"direct"`를 반환한다.
 */
export function resolveAutoWebChatEngine(deps?: {
	isAuthenticated?: () => boolean;
	getProvider?: () => string | undefined;
	isIsolated?: () => boolean;
	isMobile?: () => boolean;
}): WebChatEngine {
	const isMobile = deps?.isMobile ?? isMobileBrowserRuntime;
	if (isMobile()) return "direct";

	const isAuthenticated =
		deps?.isAuthenticated ??
		(() => {
			if (getWebAuthKey()) return true;
			try {
				return Boolean(
					typeof localStorage !== "undefined" &&
						localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim(),
				);
			} catch {
				return false;
			}
		});
	const getProvider = deps?.getProvider ?? (() => loadConfig()?.provider);
	const isIsolated =
		deps?.isIsolated ??
		(() => typeof crossOriginIsolated !== "undefined" && crossOriginIsolated);

	if (!isAuthenticated()) return "direct";
	const provider = getProvider();
	if (provider && provider !== "nextain") return "direct";
	if (!isIsolated()) return "direct";
	return "vivari-codex";
}

export function getWebChatEngine(): WebChatEngine {
	try {
		const value = localStorage.getItem(WEB_CHAT_ENGINE_STORAGE_KEY);
		if (value === "vivari-codex") return "vivari-codex";
		if (value === "local-bridge") return "local-bridge";
		return "direct";
	} catch {
		return "direct";
	}
}

export function setWebChatEngine(engine: WebChatEngine): void {
	try {
		const normalized: WebChatEngine =
			engine === "vivari-codex"
				? "vivari-codex"
				: engine === "local-bridge"
					? "local-bridge"
					: "direct";
		localStorage.setItem(WEB_CHAT_ENGINE_STORAGE_KEY, normalized);
		if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
			window.dispatchEvent(
				new CustomEvent("naia-web-chat-engine-changed", {
					detail: { engine: normalized },
				}),
			);
		}
	} catch {
		// ignore storage errors
	}
}

let vivariBridge: AgentBridge | null = null;
let localBridge: AgentBridge | null = null;

export function setVivariCodexBridge(bridge: AgentBridge | null): void {
	vivariBridge = bridge;
}

export function getVivariCodexBridge(): AgentBridge | null {
	return vivariBridge;
}

export function setLocalBridgeAgent(bridge: AgentBridge | null): void {
	localBridge = bridge;
}

export function getLocalBridgeAgent(): AgentBridge | null {
	return localBridge;
}

export function createWebChatEngineRouter(deps: {
	direct: AgentBridge;
	getVivari: () => AgentBridge | null;
	getLocalBridge?: () => AgentBridge | null;
	getEngine: () => WebChatEngine;
	emit: (event: string, payload: string) => void;
}): AgentBridge {
	const owners = new Map<string, AgentBridge>();
	const rememberOwner = (requestId: string | null, owner: AgentBridge) => {
		if (!requestId) return;
		owners.set(requestId, owner);
		if (owners.size > 256) {
			const oldest = owners.keys().next().value;
			if (oldest !== undefined) owners.delete(oldest);
		}
	};
	return {
		sendLine(line: string): void {
			let parsed: { type?: unknown; requestId?: unknown } | null = null;
			try {
				parsed = JSON.parse(line) as { type?: unknown; requestId?: unknown };
			} catch {
				parsed = null;
			}
			const type = parsed?.type;
			const requestId =
				typeof parsed?.requestId === "string" ? parsed.requestId : null;
			if (type === "chat_request") {
				const engine = deps.getEngine();
				if (engine === "local-bridge") {
					const local = deps.getLocalBridge?.() ?? null;
					if (!local) {
						deps.emit(
							"agent_response",
							JSON.stringify({
								type: "error",
								requestId: requestId ?? "",
								code: "local_bridge_unavailable",
								message: "Local bridge engine is not available",
							}),
						);
						return;
					}
					rememberOwner(requestId, local);
					local.sendLine(line);
					return;
				}
				if (engine !== "vivari-codex") {
					rememberOwner(requestId, deps.direct);
					deps.direct.sendLine(line);
					return;
				}
				const vivari = deps.getVivari();
				if (!vivari) {
					deps.emit(
						"agent_response",
						JSON.stringify({
							type: "error",
							requestId: requestId ?? "",
							code: "vivari_codex_unavailable",
							message: "Vivari Codex engine is not available",
						}),
					);
					return;
				}
				rememberOwner(requestId, vivari);
				vivari.sendLine(line);
				return;
			}
			if (
				(type === "cancel_stream" || type === "approval_response") &&
				requestId
			) {
				const owner = owners.get(requestId) ?? deps.direct;
				if (type === "cancel_stream") owners.delete(requestId);
				owner.sendLine(line);
				return;
			}
			deps.direct.sendLine(line);
		},
	};
}
