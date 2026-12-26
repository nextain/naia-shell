import {
	setLocalBridgeExplicitlyDeactivated,
	syncAgentWorkerBridgeConfig,
} from "./agent-bridge";
import {
	emitWebEvent,
	handleEventListen,
	registerCallback,
	unregisterCallback,
	unregisterEventListener,
} from "./event-bus";
import {
	createDefaultBridgeApprovalHandler,
	createLocalBridgeAgent,
	loadLocalBridgeConfig,
} from "./local-bridge-client";
import { createLocalBridgeWebFs } from "./local-bridge-fs";
import { refreshAdkSpaceOnFsSwitch } from "./local-bridge-fs-refresh";
import {
	isRemoteBridgeAdkActive,
	setActiveRemoteBridgeTargetHint,
} from "./remote-adk-bridge";
import { isWebMode } from "./web-assets";
import { WEB_BGM_MUSIC_CHANGED_EVENT } from "./web-bgm-music";
import { invalidatePendingVivariInstall } from "./web-chat-engine-choice";
import {
	type WebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "./web-engine-select";
import { isLocalBridgeWebFsActive, setLocalBridgeWebFs } from "./web-fs";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "./web-nva-archive";

export const REMOTE_ADK_SWITCHED_EVENT = "naia-remote-adk-switched";

export type ActiveBridgeAdkMode =
	| "web-bridge"
	| "web-opfs"
	| "desktop-remote-bridge"
	| "desktop-local-adk";

/**
 * Report which ADK storage authority is currently active so callers can
 * cleanly distinguish local Desktop ADK from remote Master Bridge ADK.
 */
export function getActiveBridgeAdkMode(): ActiveBridgeAdkMode {
	if (isWebMode()) {
		return isLocalBridgeWebFsActive() ? "web-bridge" : "web-opfs";
	}
	return isRemoteBridgeAdkActive()
		? "desktop-remote-bridge"
		: "desktop-local-adk";
}

function dispatchDesktopAdkAssetRefreshEvents(
	mode: "bridge" | "local",
	remoteAdkActive: boolean,
): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
	window.dispatchEvent(new Event(WEB_BGM_MUSIC_CHANGED_EVENT));
	window.dispatchEvent(
		new CustomEvent(REMOTE_ADK_SWITCHED_EVENT, {
			detail: { mode, remoteAdkActive },
		}),
	);
}

/**
 * Refresh ADK startup state, local workspace config cache, and asset pickers
 * cleanly when switching between local Desktop ADK and a remote Master Bridge
 * ADK so stale local character/theme/asset state never bleeds across modes.
 */
export async function refreshDesktopAdkOnBridgeSwitch(
	target: "bridge" | "local",
): Promise<number> {
	const seq = await refreshAdkSpaceOnFsSwitch(
		target === "bridge" ? "bridge" : "opfs",
	);
	if (!isWebMode()) {
		const remoteAdkActive = isRemoteBridgeAdkActive();
		if (target === "bridge" && remoteAdkActive) {
			try {
				const { applyWorkspaceConfigToLocal } = await import("../adk-store");
				await applyWorkspaceConfigToLocal();
			} catch {
				// Best-effort: bridge may still be pairing or unreachable.
			}
			dispatchDesktopAdkAssetRefreshEvents("bridge", true);
		} else if (target === "local") {
			try {
				const { applyWorkspaceConfigToLocal, getAdkPath } = await import(
					"../adk-store"
				);
				if (getAdkPath()) {
					await applyWorkspaceConfigToLocal();
				}
			} catch {
				// Best-effort: local ADK may not be initialized yet.
			}
			dispatchDesktopAdkAssetRefreshEvents("local", false);
		}
	}
	return seq;
}

export interface ActivateLocalBridgeOptions {
	baseUrl?: string;
	fetchImpl?: typeof fetch;
	onStatus?: (message: string) => void;
}

/**
 * 로컬 브릿지 두뇌·파일시스템·워커 설정을 원자적으로 활성화한다 [R6-H8].
 * Brain 탭 `#provider-select` 전환과 `LocalBridgeSettingsSection` 양쪽에서
 * 단일 경로로 호출해 승인 핸들러·WebFS·워커 동기화 누락을 방지한다.
 */
export function activateLocalBridgeEngine(
	opts: ActivateLocalBridgeOptions = {},
): void {
	invalidatePendingVivariInstall();
	const storedConfig = loadLocalBridgeConfig();
	const baseUrl = opts.baseUrl ?? storedConfig.baseUrl;
	setActiveRemoteBridgeTargetHint(
		opts.baseUrl ? { baseUrl: opts.baseUrl } : null,
	);
	setLocalBridgeAgent(
		createLocalBridgeAgent({
			emit: emitWebEvent,
			fetchImpl: opts.fetchImpl,
			onApprovalRequired: createDefaultBridgeApprovalHandler({
				baseUrl,
				fetchImpl: opts.fetchImpl,
				onStatus: opts.onStatus,
			}),
		}),
	);
	setLocalBridgeWebFs(
		createLocalBridgeWebFs({
			...(opts.baseUrl ? { baseUrl: () => baseUrl } : {}),
			fetchImpl: opts.fetchImpl,
		}),
	);
	const remoteDesktopAdkActive = !isWebMode() && isRemoteBridgeAdkActive();
	if (remoteDesktopAdkActive) {
		void refreshDesktopAdkOnBridgeSwitch("bridge").catch(() => {});
	} else {
		void refreshAdkSpaceOnFsSwitch("bridge").catch(() => {});
	}
	setWebChatEngine("local-bridge");
	setLocalBridgeExplicitlyDeactivated(false);
	syncAgentWorkerBridgeConfig();
}

/**
 * 로컬 브릿지 두뇌·파일시스템·워커 설정을 원자적으로 해제하고 지정 엔진으로 복귀한다 [R6-H8].
 * 토큰이 저장소에 남아 있는 상태에서 단순 토글 해제·프로바이더 전환을 하더라도
 * 워커 측 브릿지 도구를 즉시 비활성화하기 위해 `syncAgentWorkerBridgeConfig(null)`을 호출한다.
 */
export function deactivateLocalBridgeEngine(
	fallbackEngine: Exclude<WebChatEngine, "local-bridge"> = "direct",
): void {
	const wasRemoteDesktopAdkActive = !isWebMode() && isRemoteBridgeAdkActive();
	setActiveRemoteBridgeTargetHint(null);
	setLocalBridgeAgent(null);
	setLocalBridgeWebFs(null);
	if (wasRemoteDesktopAdkActive) {
		void refreshDesktopAdkOnBridgeSwitch("local").catch(() => {});
	} else {
		void refreshAdkSpaceOnFsSwitch("opfs").catch(() => {});
	}
	setWebChatEngine(fallbackEngine);
	setLocalBridgeExplicitlyDeactivated(true);
	syncAgentWorkerBridgeConfig(null);
}

/**
 * 인앱 웹 이벤트 버스(`event-bus.ts`) 구독 헬퍼 [R6-H7].
 * MAS / 데스크톱 로컬 브릿지처럼 Tauri 네이티브 `listen()`이 `event-bus.ts`를 거치지 않는
 * 환경에서 `emitWebEvent()`로 발송되는 이벤트를 수신하고, 언마운트 시 리스너·콜백을 정리한다.
 */
export function subscribeWebEvent<T = unknown>(
	eventName: string,
	cb: (event: { payload: T }) => void,
): () => void {
	const handlerId = registerCallback((data: unknown) => {
		const ev = data as { payload: T } | undefined;
		cb({
			payload: (ev && typeof ev === "object" && "payload" in ev
				? ev.payload
				: data) as T,
		});
	});
	const eventId = handleEventListen({
		event: eventName,
		handler: handlerId,
	});
	return () => {
		unregisterEventListener(eventName, eventId);
		unregisterCallback(handlerId);
	};
}
