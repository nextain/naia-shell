import { isWebMode, syncWebModeRootAttribute } from "./web-assets";

/**
 * Mac App Store (MAS) Web+Bridge 런타임 격리 헬퍼 (설계서 v3.0 §2.9).
 *
 * MAS App Sandbox 빌드(`VITE_NAIA_MAS_WEB_CORE=1`)는 Tauri 데스크톱 셸이지만
 * 내장 `naia-agent` / `bgm-sidecar` / OAuth 루프백 서버 대신
 * 인앱 Web+Bridge 런타임(`usesWebAgentCore() === true`)을 사용한다.
 */
let masWebCoreOverride: boolean | null = null;
let desktopWebCoreOverride: boolean | null = null;

/** MAS App Sandbox Web+Bridge 빌드인가 (웹 모드와 상호 배타). */
export function isMasWebCore(): boolean {
	if (masWebCoreOverride !== null) return masWebCoreOverride;
	if (isWebMode()) return false;
	return import.meta.env?.VITE_NAIA_MAS_WEB_CORE === "1";
}

/**
 * 데스크톱 Tauri 셸에서 인앱 Web+Bridge 에이전트 코어를 사용하는 빌드인가
 * (MAS App Sandbox 또는 일반 PC `VITE_NAIA_DESKTOP_WEB_CORE=1|true` 단일 코어 빌드).
 */
export function isDesktopWebCore(): boolean {
	if (desktopWebCoreOverride !== null) return desktopWebCoreOverride;
	if (isWebMode()) return false;
	if (isMasWebCore()) return true;
	const flag = import.meta.env?.VITE_NAIA_DESKTOP_WEB_CORE;
	return flag === "1" || flag === "true";
}

/**
 * 웹 워커/브릿지 에이전트 코어·TTS/STT/NVA 립싱크 정책을 공유하는가.
 * OAuth/키체인/네이티브 `{adkPath}` 가드는 `isWebMode()`를 유지하고,
 * 에이전트 코어·음성·립싱크 경로만 `usesWebAgentCore()`를 사용한다.
 */
export function usesWebAgentCore(): boolean {
	return isWebMode() || isDesktopWebCore();
}

/** 단위 시험용 MAS Web+Bridge 모드 오버라이드. `null`이면 빌드 환경으로 복귀. */
export function setMasWebCoreForTests(value: boolean | null): void {
	masWebCoreOverride = value;
	syncWebModeRootAttribute();
}

/** 단위 시험용 Desktop Web+Bridge 모드 오버라이드. `null`이면 빌드 환경으로 복귀. */
export function setDesktopWebCoreForTests(value: boolean | null): void {
	desktopWebCoreOverride = value;
	syncWebModeRootAttribute();
}

export interface DesktopOAuthLoginParamsOptions {
	state?: string | null;
	callbackUrl: string;
}

/**
 * 데스크톱 OAuth 로그인 쿼리 파라미터 생성 [R20-H1].
 *
 * 일반 데스크톱은 루프백 콜백 서버(`redirect_uri: http://127.0.0.1:18792/auth/callback`)를
 * 전달하지만, MAS App Sandbox에서는 루프백 HTTP 서버를 띄우지 않으므로 `redirect_uri`를
 * 생략해 `naia://auth?...` 딥링크로 복귀하도록 한다.
 */
export function buildDesktopOAuthLoginParams(
	opts: DesktopOAuthLoginParamsOptions,
): URLSearchParams {
	const params = new URLSearchParams({
		redirect: "desktop",
		app: "naia-os",
		source: "desktop",
	});
	if (!isMasWebCore() && opts.callbackUrl) {
		params.set("redirect_uri", opts.callbackUrl);
	}
	if (opts.state) {
		params.set("state", opts.state);
	}
	return params;
}
