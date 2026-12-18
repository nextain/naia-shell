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
import { invalidatePendingVivariInstall } from "./web-chat-engine-choice";
import {
	type WebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "./web-engine-select";
import { setLocalBridgeWebFs } from "./web-fs";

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
	const baseUrl = opts.baseUrl ?? loadLocalBridgeConfig().baseUrl;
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
	setLocalBridgeWebFs(createLocalBridgeWebFs({ fetchImpl: opts.fetchImpl }));
	void refreshAdkSpaceOnFsSwitch("bridge").catch(() => {});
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
	setLocalBridgeAgent(null);
	setLocalBridgeWebFs(null);
	void refreshAdkSpaceOnFsSwitch("opfs").catch(() => {});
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
