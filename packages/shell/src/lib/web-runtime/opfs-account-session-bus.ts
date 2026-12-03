/**
 * 경량 OPFS 계정 세션 동기화·잠금 핸들러 레지스트리.
 * `web-auth.ts`가 `agent-bridge.ts`(`virtual:naia-agent-worker`)를 정적·동적 import하지 않고도
 * 로그인·새로고침 복원·로그아웃 시 활성 에이전트 워커의 암호화 OPFS 세션을 제어할 수 있게 분리한다.
 * (`naia-slides` 등 `virtual:naia-agent-worker` 미제공 단독 웹 빌드 호환성 보장)
 */

export interface OpfsAccountSessionHandler {
	sync(accountId: string, secret: string): void | Promise<void>;
	lock(accountId?: string): void | Promise<void>;
}

const handlers = new Set<OpfsAccountSessionHandler>();

/**
 * OPFS 계정 세션 동기화·잠금 핸들러를 등록하고 해제 함수를 반환한다.
 */
export function registerOpfsAccountSessionHandler(
	handler: OpfsAccountSessionHandler,
): () => void {
	handlers.add(handler);
	return () => {
		handlers.delete(handler);
	};
}

/**
 * 등록된 모든 OPFS 계정 세션 핸들러에 로그인·복원 계정 세션을 best-effort 전달한다.
 * 시크릿 원문은 스토리지나 로그에 절대 기록하지 않으며 예외를 전파하지 않는다.
 */
export function dispatchOpfsAccountSessionSync(
	accountId: string,
	secret: string,
): void {
	for (const handler of handlers) {
		try {
			const result = handler.sync(accountId, secret);
			if (result && typeof (result as Promise<void>).catch === "function") {
				void (result as Promise<void>).catch(() => undefined);
			}
		} catch {
			// best-effort: never break auth flow
		}
	}
}

/**
 * 등록된 모든 OPFS 계정 세션 핸들러에 세션 잠금을 best-effort 전달한다.
 */
export function dispatchOpfsAccountSessionLock(accountId?: string): void {
	for (const handler of handlers) {
		try {
			const result = handler.lock(accountId);
			if (result && typeof (result as Promise<void>).catch === "function") {
				void (result as Promise<void>).catch(() => undefined);
			}
		} catch {
			// best-effort: never break logout flow
		}
	}
}
