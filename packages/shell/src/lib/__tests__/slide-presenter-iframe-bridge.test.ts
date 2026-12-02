// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	SLIDE_PRESENTER_CANCEL_EVENT,
	SLIDE_PRESENTER_SPEAK_EVENT,
	SLIDE_PRESENTER_SPEECH_RESULT_EVENT,
} from "../slide-presenter-events";
import { startSlidePresenterIframeBridge } from "../slide-presenter-iframe-bridge";

const ASSET = "http://asset.localhost";

function fireMessage(data: unknown, origin: string, source: Window | null) {
	// jsdom's MessageEvent ignores `source` in the constructor, so define it.
	const event = new MessageEvent("message", { data, origin });
	Object.defineProperty(event, "source", { value: source, configurable: true });
	window.dispatchEvent(event);
}

describe("slide-presenter iframe bridge", () => {
	let stop: (() => void) | null = null;
	afterEach(() => {
		stop?.();
		stop = null;
		document.body.innerHTML = "";
	});

	it("forwards a asset-origin speak message into the window SPEAK event", () => {
		stop = startSlidePresenterIframeBridge();
		const handler = vi.fn();
		window.addEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handler);
		const detail = { requestId: "r1", generation: 1, page: 2, text: "안녕" };
		fireMessage({ type: "naia-slides:speak", detail }, ASSET, null);
		window.removeEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handler);
		expect(handler).toHaveBeenCalledTimes(1);
		expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual(detail);
	});

	it("forwards a cancel message into the window CANCEL event", () => {
		stop = startSlidePresenterIframeBridge();
		const handler = vi.fn();
		window.addEventListener(SLIDE_PRESENTER_CANCEL_EVENT, handler);
		fireMessage(
			{ type: "naia-slides:cancel", detail: { requestId: "r1" } },
			ASSET,
			null,
		);
		window.removeEventListener(SLIDE_PRESENTER_CANCEL_EVENT, handler);
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("ignores messages from a non-asset origin", () => {
		stop = startSlidePresenterIframeBridge();
		const handler = vi.fn();
		window.addEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handler);
		fireMessage(
			{ type: "naia-slides:speak", detail: { text: "x" } },
			"https://evil.test",
			null,
		);
		window.removeEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handler);
		expect(handler).not.toHaveBeenCalled();
	});

	it("routes the speech result back to the requesting frame only", () => {
		stop = startSlidePresenterIframeBridge();
		const postMessage = vi.fn();
		const frame = { postMessage } as unknown as Window;
		// A speak first, so the bridge remembers the source frame.
		fireMessage(
			{ type: "naia-slides:speak", detail: { requestId: "r1", text: "hi" } },
			ASSET,
			frame,
		);
		const result = {
			requestId: "r1",
			generation: 1,
			page: 2,
			status: "finished" as const,
		};
		window.dispatchEvent(
			new CustomEvent(SLIDE_PRESENTER_SPEECH_RESULT_EVENT, { detail: result }),
		);
		expect(postMessage).toHaveBeenCalledWith(
			{ type: "naia-slides:speech-result", detail: result },
			ASSET,
		);
	});

	it("does not post a result when no iframe speak has been seen", () => {
		stop = startSlidePresenterIframeBridge();
		// No speak message → no remembered frame → nothing to post to.
		expect(() =>
			window.dispatchEvent(
				new CustomEvent(SLIDE_PRESENTER_SPEECH_RESULT_EVENT, {
					detail: { requestId: "x", generation: 0, page: 1, status: "finished" },
				}),
			),
		).not.toThrow();
	});

	it("forwards same-origin web iframe speak messages into the window SPEAK event", () => {
		stop = startSlidePresenterIframeBridge();
		const handler = vi.fn();
		window.addEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handler);
		const detail = { requestId: "web-1", generation: 1, page: 1, text: "발표 시작" };
		fireMessage({ type: "naia-slides:speak", detail }, window.location.origin, null);
		window.removeEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handler);
		expect(handler).toHaveBeenCalledTimes(1);
		expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual(detail);
	});

	it("forwards opaque null-origin speak/cancel from trusted hosted naia-slides iframe and replies with targetOrigin '*'", () => {
		stop = startSlidePresenterIframeBridge();
		const iframe = document.createElement("iframe");
		iframe.className = "generic-installed-app__iframe";
		iframe.setAttribute("src", "/hosted-apps/naia-slides/index.html");
		iframe.setAttribute(
			"sandbox",
			"allow-scripts allow-forms allow-downloads allow-popups",
		);
		const postMessage = vi.fn();
		const fakeWindow = { postMessage } as unknown as Window;
		Object.defineProperty(iframe, "contentWindow", {
			value: fakeWindow,
			configurable: true,
		});
		document.body.appendChild(iframe);

		const speakHandler = vi.fn();
		const cancelHandler = vi.fn();
		window.addEventListener(SLIDE_PRESENTER_SPEAK_EVENT, speakHandler);
		window.addEventListener(SLIDE_PRESENTER_CANCEL_EVENT, cancelHandler);

		const detail = {
			requestId: "opaque-1",
			generation: 1,
			page: 1,
			text: "웹 모드 발표 시작",
		};
		fireMessage({ type: "naia-slides:speak", detail }, "null", fakeWindow);
		fireMessage(
			{ type: "naia-slides:cancel", detail: { requestId: "opaque-1" } },
			"null",
			fakeWindow,
		);

		window.removeEventListener(SLIDE_PRESENTER_SPEAK_EVENT, speakHandler);
		window.removeEventListener(SLIDE_PRESENTER_CANCEL_EVENT, cancelHandler);

		expect(speakHandler).toHaveBeenCalledTimes(1);
		expect((speakHandler.mock.calls[0][0] as CustomEvent).detail).toEqual(
			detail,
		);
		expect(cancelHandler).toHaveBeenCalledTimes(1);

		const result = {
			requestId: "opaque-1",
			generation: 1,
			page: 1,
			status: "finished" as const,
		};
		window.dispatchEvent(
			new CustomEvent(SLIDE_PRESENTER_SPEECH_RESULT_EVENT, { detail: result }),
		);
		expect(postMessage).toHaveBeenCalledWith(
			{ type: "naia-slides:speech-result", detail: result },
			"*",
		);
	});

	it("blocks opaque null-origin speak/cancel from untrusted or detached iframes", () => {
		stop = startSlidePresenterIframeBridge();

		const otherIframe = document.createElement("iframe");
		otherIframe.className = "generic-installed-app__iframe";
		otherIframe.setAttribute("src", "/hosted-apps/other/index.html");
		otherIframe.setAttribute(
			"sandbox",
			"allow-scripts allow-forms allow-downloads allow-popups",
		);
		const otherWindow = { postMessage: vi.fn() } as unknown as Window;
		Object.defineProperty(otherIframe, "contentWindow", {
			value: otherWindow,
			configurable: true,
		});
		document.body.appendChild(otherIframe);

		const detachedWindow = { postMessage: vi.fn() } as unknown as Window;

		const speakHandler = vi.fn();
		const cancelHandler = vi.fn();
		window.addEventListener(SLIDE_PRESENTER_SPEAK_EVENT, speakHandler);
		window.addEventListener(SLIDE_PRESENTER_CANCEL_EVENT, cancelHandler);

		fireMessage(
			{ type: "naia-slides:speak", detail: { requestId: "bad-1", text: "nope" } },
			"null",
			otherWindow,
		);
		fireMessage(
			{ type: "naia-slides:cancel", detail: { requestId: "bad-1" } },
			"null",
			otherWindow,
		);
		fireMessage(
			{ type: "naia-slides:speak", detail: { requestId: "bad-2", text: "nope" } },
			"null",
			detachedWindow,
		);

		window.removeEventListener(SLIDE_PRESENTER_SPEAK_EVENT, speakHandler);
		window.removeEventListener(SLIDE_PRESENTER_CANCEL_EVENT, cancelHandler);

		expect(speakHandler).not.toHaveBeenCalled();
		expect(cancelHandler).not.toHaveBeenCalled();
	});
});
