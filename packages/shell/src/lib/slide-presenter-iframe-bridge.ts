import { NAIA_WEB_BASE_URL } from "./config";
import { Logger } from "./logger";
import {
	SLIDE_PRESENTER_CANCEL_EVENT,
	SLIDE_PRESENTER_SPEAK_EVENT,
	SLIDE_PRESENTER_SPEECH_RESULT_EVENT,
	type SlidePresenterSpeechRequest,
	type SlidePresenterSpeechResult,
} from "./slide-presenter-events";

// Installed apps run in an asset-protocol iframe; only that origin may drive TTS.
// Linux convertFileSrc output is normalized before navigation; retain the raw
// asset origin here for legacy frames while accepting the normalized CSP origin.
const ALLOWED_ORIGINS = new Set([
	"http://asset.localhost",
	"https://asset.localhost",
	"asset://localhost",
]);
const TRUSTED_OPAQUE_SLIDES_PATH_RE =
	/(?:^|\/)(?:hosted-apps\/naia-slides|naia-slides|land\.naia\.slides)(?:\/|$)/i;

function isTrustedOpaqueSlidesFrame(
	source: MessageEventSource | null,
): boolean {
	if (!source || typeof document === "undefined") return false;
	const iframes = document.querySelectorAll<HTMLIFrameElement>(
		"iframe.generic-installed-app__iframe",
	);
	for (const iframe of iframes) {
		if (iframe.contentWindow !== source) continue;
		const sandbox = iframe.getAttribute("sandbox");
		if (sandbox === null || /\ballow-same-origin\b/i.test(sandbox)) continue;
		const rawSrc = iframe.getAttribute("src")?.trim();
		if (!rawSrc) continue;
		let parsed: URL;
		try {
			const base =
				typeof window !== "undefined" && window.location?.href
					? window.location.href
					: `${NAIA_WEB_BASE_URL.replace(/\/+$/u, "")}/`;
			parsed = new URL(rawSrc, base);
		} catch {
			continue;
		}
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
		if (parsed.pathname.includes("..")) continue;
		if (TRUSTED_OPAQUE_SLIDES_PATH_RE.test(parsed.pathname)) {
			return true;
		}
	}
	return false;
}

/**
 * Bridge slide-presenter speech between an installed Slides app (asset.localhost
 * iframe) and the Shell's TTS pipeline in ChatArea.
 *
 * The built-in Slides app dispatches `SLIDE_PRESENTER_SPEAK_EVENT` as a window
 * CustomEvent that ChatArea already handles. An installed Slides app runs in an
 * iframe, so `requestSlidePresenterSpeech` posts `naia-slides:speak` to the
 * parent instead — but nothing re-dispatched it as the window event, so
 * narration never entered TTS, no `speech-finished` came back, and presenting
 * stalled on the first slide (2026-09-01 rehearsal: installed deck stuck at
 * 1/63 in real WebView2). This forwards speak/cancel from the iframe into the
 * window events ChatArea listens for, and forwards the resulting
 * `SLIDE_PRESENTER_SPEECH_RESULT_EVENT` back to the requesting iframe as
 * `naia-slides:speech-result`, closing the loop so the deck auto-advances.
 *
 * Call once from App.tsx. Returns a cleanup function.
 */
export function startSlidePresenterIframeBridge(): () => void {
	let slidesFrame: Window | null = null;
	let slidesFrameOrigin: string | null = null;

	const onMessage = (event: MessageEvent) => {
		const sameOriginAllowed =
			typeof window !== "undefined" &&
			Boolean(window.location?.origin) &&
			window.location.origin !== "null" &&
			event.origin === window.location.origin;
		const opaqueSlidesAllowed =
			event.origin === "null" && isTrustedOpaqueSlidesFrame(event.source);
		if (
			!ALLOWED_ORIGINS.has(event.origin) &&
			!sameOriginAllowed &&
			!opaqueSlidesAllowed
		)
			return;
		const data = event.data as
			| { type?: string; detail?: unknown }
			| null
			| undefined;
		if (!data || typeof data !== "object") return;
		if (data.type === "naia-slides:speak") {
			// Remember the requesting frame so results route back to it only.
			slidesFrame = event.source as Window | null;
			slidesFrameOrigin = event.origin;
			window.dispatchEvent(
				new CustomEvent<SlidePresenterSpeechRequest>(
					SLIDE_PRESENTER_SPEAK_EVENT,
					{ detail: data.detail as SlidePresenterSpeechRequest },
				),
			);
		} else if (data.type === "naia-slides:cancel") {
			window.dispatchEvent(
				new CustomEvent(SLIDE_PRESENTER_CANCEL_EVENT, {
					detail: data.detail ?? {},
				}),
			);
		}
	};

	const onResult = (event: Event) => {
		if (!slidesFrame) return;
		const detail = (event as CustomEvent<SlidePresenterSpeechResult>).detail;
		const targetOrigin =
			slidesFrameOrigin && slidesFrameOrigin !== "null"
				? slidesFrameOrigin
				: "*";
		slidesFrame.postMessage(
			{ type: "naia-slides:speech-result", detail },
			targetOrigin,
		);
	};

	// DEV-ONLY (2026-09-11 영상 제작 임시): 로컬 프록시에서 슬라이드 제어 명령을 폴링해
	// 설치 앱 iframe 에 skill_slide_presenter 도구 호출로 전달한다. 키보드 포커스가
	// iframe 밖에 있을 때 발표를 재개·이동하기 위한 우회로. 릴리스 빌드에는 포함되지 않는다.
	let devPoll: ReturnType<typeof setInterval> | null = null;
	if (import.meta.env.DEV) {
		devPoll = setInterval(() => {
			fetch("http://127.0.0.1:8919/slides-cmd")
				.then((r) => r.json())
				.then((cmd: { action?: string; page?: number }) => {
					if (!cmd?.action) return;
					const frame =
						slidesFrame ??
						(
							document.querySelector(
								".generic-installed-app__iframe",
							) as HTMLIFrameElement | null
						)?.contentWindow ??
						null;
					if (!frame) {
						Logger.warn(
							"slides-bridge",
							"dev slides-cmd dropped — no slides frame yet",
							cmd,
						);
						return;
					}
					frame.postMessage(
						{
							type: "naia-tool-call",
							id: `dev-${Date.now()}`,
							tool: "skill_slide_presenter",
							args: cmd,
						},
						slidesFrameOrigin && slidesFrameOrigin !== "null"
							? slidesFrameOrigin
							: "*",
					);
					Logger.info("slides-bridge", "dev slides-cmd forwarded", cmd);
				})
				.catch(() => {});
		}, 2000);
	}
	window.addEventListener("message", onMessage);
	window.addEventListener(SLIDE_PRESENTER_SPEECH_RESULT_EVENT, onResult);
	return () => {
		if (devPoll) clearInterval(devPoll);
		window.removeEventListener("message", onMessage);
		window.removeEventListener(SLIDE_PRESENTER_SPEECH_RESULT_EVENT, onResult);
	};
}
