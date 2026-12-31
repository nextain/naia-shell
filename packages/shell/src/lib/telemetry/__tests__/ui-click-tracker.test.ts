// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	containsPii,
	emitModelDownloadEvent,
	getOrCreateTelemetrySessionId,
	installUiClickTracker,
	resetUiClickTrackerForTests,
	resolveElementLabel,
	resolveTelemetryScreen,
	resolveTelemetrySurface,
	resolveTrackId,
	type UiClickEvent,
} from "../ui-click-tracker";
import * as webAssets from "../../web-runtime/web-assets";

async function parseBeaconPayload(call: unknown[]): Promise<{
	url: string;
	events: UiClickEvent[];
}> {
	const [url, data] = call as [string, Blob | string];
	let text: string;
	if (typeof data === "string") {
		text = data;
	} else if (data instanceof Blob) {
		text = await data.text();
	} else {
		throw new Error("Unexpected beacon payload type");
	}
	const parsed = JSON.parse(text) as { events: UiClickEvent[] };
	return { url, events: parsed.events };
}

function parseFetchPayload(call: unknown[]): {
	url: string;
	init: RequestInit;
	events: UiClickEvent[];
} {
	const [url, init] = call as [string, RequestInit];
	const parsed = JSON.parse(String(init.body ?? "{}")) as {
		events: UiClickEvent[];
	};
	return { url, init, events: parsed.events };
}

describe("ui-click-tracker", () => {
	let sendBeaconMock: ReturnType<typeof vi.fn>;
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		resetUiClickTrackerForTests();
		document.body.innerHTML = "";
		sessionStorage.clear();
		localStorage.clear();
		window.history.replaceState({}, "", "/studio?token=secret123#frag");

		sendBeaconMock = vi.fn().mockReturnValue(true);
		Object.defineProperty(navigator, "sendBeacon", {
			value: sendBeaconMock,
			configurable: true,
			writable: true,
		});

		fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		resetUiClickTrackerForTests();
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("captures clicks in capture phase even when inner handler stops propagation", async () => {
		const cleanup = installUiClickTracker({
			endpoint: "/v1/telemetry/ui-events",
			resolveSurface: () => "web_app",
			resolveIsAuthed: () => true,
			resolveLocale: () => "ko",
		});

		const btn = document.createElement("button");
		btn.setAttribute("data-track-id", "app.chat.send_message");
		const icon = document.createElement("span");
		icon.textContent = "전송";
		btn.appendChild(icon);
		btn.addEventListener("click", (e) => e.stopPropagation());
		document.body.appendChild(btn);

		icon.click();
		window.dispatchEvent(new Event("pagehide"));

		expect(sendBeaconMock).toHaveBeenCalledTimes(1);
		const { url, events } = await parseBeaconPayload(
			sendBeaconMock.mock.calls[0],
		);
		expect(url).toBe("/v1/telemetry/ui-events");
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			surface: "web_app",
			track_id: "app.chat.send_message",
			screen: "/studio",
			label: "전송",
			is_authed: true,
			locale: "ko",
		});
		expect(events[0].session_id).toMatch(/^anon_/);
		expect(typeof events[0].ts).toBe("number");

		cleanup();
	});

	it("uses fetch(keepalive, cors, credentials: omit) instead of sendBeacon for cross-origin gateway endpoints", () => {
		const cleanup = installUiClickTracker({
			endpoint: "https://api.naia.land/v1/telemetry/ui-events",
			batchSize: 1,
			resolveSurface: () => "web_app",
		});

		const btn = document.createElement("button");
		btn.setAttribute("data-track-id", "app.cross_origin.test");
		document.body.appendChild(btn);

		btn.click();

		expect(sendBeaconMock).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const { url, init, events } = parseFetchPayload(fetchMock.mock.calls[0]);
		expect(url).toBe("https://api.naia.land/v1/telemetry/ui-events");
		expect(init).toMatchObject({
			method: "POST",
			headers: { "Content-Type": "application/json" },
			keepalive: true,
			mode: "cors",
			credentials: "omit",
		});
		expect(events).toHaveLength(1);
		expect(events[0].track_id).toBe("app.cross_origin.test");

		cleanup();
	});

	it("restores existing anon_<32hex> session_id from sessionStorage across reloads", () => {
		const persisted = "anon_0123456789abcdef0123456789abcdef";
		sessionStorage.setItem("naia-telemetry-sid", persisted);
		resetUiClickTrackerForTests();

		expect(getOrCreateTelemetrySessionId()).toBe(persisted);
		expect(sessionStorage.getItem("naia-telemetry-sid")).toBe(persisted);
	});

	it("treats protocol-relative URLs as cross-origin and skips style/script child text", () => {
		const cleanup = installUiClickTracker({
			endpoint: "//api.naia.land/v1/telemetry/ui-events",
			batchSize: 1,
		});

		const btn = document.createElement("button");
		const style = document.createElement("style");
		style.textContent = ".hidden { display: none; }";
		const label = document.createElement("span");
		label.textContent = "저장";
		btn.appendChild(style);
		btn.appendChild(label);
		document.body.appendChild(btn);

		btn.click();

		expect(sendBeaconMock).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const { init, events } = parseFetchPayload(fetchMock.mock.calls[0]);
		expect(init).toMatchObject({ mode: "cors", credentials: "omit" });
		expect(events[0].label).toBe("저장");

		cleanup();
	});

	it("normalizes auto.* track_ids with priority id > aria-label > text and caps at 48 chars", () => {
		const byId = document.createElement("button");
		byId.id = "SaveThemeBtn";
		byId.setAttribute("aria-label", "Apply Theme");
		byId.textContent = "Save";
		expect(resolveTrackId(byId, "/settings")).toBe(
			"auto.settings.savethemebtn",
		);

		const byAria = document.createElement("button");
		byAria.setAttribute("aria-label", "Toggle Voice Mode");
		byAria.textContent = "Voice";
		expect(resolveTrackId(byAria, "/studio")).toBe(
			"auto.studio.toggle_voice_mode",
		);

		const byText = document.createElement("a");
		byText.textContent =
			"매우 긴 버튼 라벨 텍스트가 48자를 초과할 때 자동으로 잘려야 합니다 1234567890";
		const autoId = resolveTrackId(byText, "/workspace/projects");
		expect(autoId.startsWith("auto.workspace_projec.")).toBe(true);
		expect(autoId.length).toBeLessThanOrEqual(48);
	});

	it("blocks PII from emails, tokens, inputs, chat bodies, URL-encoded segments, contenteditable, and pii-exclude aria-labels", () => {
		expect(containsPii("alice@example.com")).toBe(true);
		expect(containsPii("Bearer sk-proj-1234567890abcdef")).toBe(true);
		expect(
			containsPii(
				"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature",
			),
		).toBe(true);
		expect(containsPii("010-1234-5678")).toBe(true);
		expect(containsPii("설정 저장")).toBe(false);

		// Query string, hash, and URL-encoded email segments are masked/stripped
		expect(resolveTelemetryScreen("/studio?email=a@b.com&token=xyz#hash")).toBe(
			"/studio",
		);
		expect(resolveTelemetryScreen("/users/a%40b.com/profile")).toBe(
			"/users/:id/profile",
		);

		// Button with email text falls back to tag name and empty label
		const emailBtn = document.createElement("button");
		emailBtn.textContent = "Contact alice@example.com";
		expect(resolveTrackId(emailBtn, "/")).toBe("auto.root.button");
		expect(resolveElementLabel(emailBtn)).toBe("");

		// Link inside chat message body never leaks chat text or aria-label
		const chatBubble = document.createElement("div");
		chatBubble.className = "chat-message user";
		const chatLink = document.createElement("a");
		chatLink.href = "#";
		chatLink.setAttribute("aria-label", "Private chat aria label");
		chatLink.textContent = "My private diary message content";
		chatBubble.appendChild(chatLink);
		document.body.appendChild(chatBubble);

		expect(resolveTrackId(chatLink, "/")).toBe("auto.root.a");
		expect(resolveElementLabel(chatLink)).toBe("");

		// contenteditable="plaintext-only" and [data-pii-exclude] block aria-label & text
		const editableBtn = document.createElement("div");
		editableBtn.setAttribute("role", "button");
		editableBtn.setAttribute("contenteditable", "plaintext-only");
		editableBtn.setAttribute("aria-label", "Draft secret note");
		editableBtn.textContent = "Draft secret body";
		expect(resolveTrackId(editableBtn, "/")).toBe("auto.root.div");
		expect(resolveElementLabel(editableBtn)).toBe("");

		const piiZone = document.createElement("div");
		piiZone.setAttribute("data-pii-exclude", "");
		const piiBtn = document.createElement("button");
		piiBtn.setAttribute("aria-label", "User private token label");
		piiBtn.textContent = "Private text";
		piiZone.appendChild(piiBtn);
		document.body.appendChild(piiZone);
		expect(resolveTrackId(piiBtn, "/")).toBe("auto.root.button");
		expect(resolveElementLabel(piiBtn)).toBe("");

		// Input value is never read even if wrapped in a role="button" container
		const wrapper = document.createElement("div");
		wrapper.setAttribute("role", "button");
		const input = document.createElement("input");
		input.value = "super-secret-password";
		wrapper.appendChild(input);
		expect(resolveTrackId(wrapper, "/")).toBe("auto.root.div");
		expect(resolveElementLabel(wrapper)).toBe("");
	});

	it("resolves surface as desktop, web_app, or mobile (< 768px web)", () => {
		const isWebSpy = vi.spyOn(webAssets, "isWebMode");

		isWebSpy.mockReturnValue(false);
		expect(resolveTelemetrySurface()).toBe("desktop");

		isWebSpy.mockReturnValue(true);
		Object.defineProperty(window, "innerWidth", {
			value: 1280,
			configurable: true,
		});
		expect(resolveTelemetrySurface()).toBe("web_app");

		Object.defineProperty(window, "innerWidth", {
			value: 390,
			configurable: true,
		});
		expect(resolveTelemetrySurface()).toBe("mobile");
	});

	it("flushes automatically at 10 events, on 5s timer, on visibilitychange(hidden), and on pagehide", async () => {
		const cleanup = installUiClickTracker({
			endpoint: "/v1/telemetry/ui-events",
			batchSize: 10,
			flushIntervalMs: 5_000,
			resolveSurface: () => "desktop",
		});

		const btn = document.createElement("button");
		btn.setAttribute("data-track-id", "app.test.click");
		document.body.appendChild(btn);

		// 9 clicks should not flush yet
		for (let i = 0; i < 9; i++) btn.click();
		expect(sendBeaconMock).not.toHaveBeenCalled();

		// 10th click flushes batch of 10
		btn.click();
		expect(sendBeaconMock).toHaveBeenCalledTimes(1);
		const batch1 = await parseBeaconPayload(sendBeaconMock.mock.calls[0]);
		expect(batch1.events).toHaveLength(10);

		// 1 click + 5s timer flushes
		btn.click();
		expect(sendBeaconMock).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(5_000);
		expect(sendBeaconMock).toHaveBeenCalledTimes(2);
		const batch2 = await parseBeaconPayload(sendBeaconMock.mock.calls[1]);
		expect(batch2.events).toHaveLength(1);

		// 1 click + visibilitychange(hidden) flushes
		btn.click();
		Object.defineProperty(document, "visibilityState", {
			value: "hidden",
			configurable: true,
		});
		document.dispatchEvent(new Event("visibilitychange"));
		expect(sendBeaconMock).toHaveBeenCalledTimes(3);

		// Cleanup removes listener so subsequent clicks are not tracked
		cleanup();
		btn.click();
		vi.advanceTimersByTime(5_000);
		expect(sendBeaconMock).toHaveBeenCalledTimes(3);
	});

	it("falls back to fetch keepalive when same-origin sendBeacon fails and stays silent on network error", () => {
		sendBeaconMock.mockReturnValue(false);
		fetchMock.mockRejectedValue(new Error("offline"));

		const cleanup = installUiClickTracker({
			endpoint: "/v1/telemetry/ui-events",
			batchSize: 1,
		});

		const btn = document.createElement("button");
		btn.setAttribute("data-track-id", "app.fallback.test");
		document.body.appendChild(btn);

		expect(() => btn.click()).not.toThrow();
		expect(sendBeaconMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			"/v1/telemetry/ui-events",
			expect.objectContaining({
				method: "POST",
				keepalive: true,
				credentials: "omit",
			}),
		);

		cleanup();
	});

	it("deduplicates emitModelDownloadEvent per category:model_id within a session", () => {
		const endpoint = "https://api.naia.land/v1/telemetry/ui-events";

		expect(
			emitModelDownloadEvent(
				{ category: "webllm", model_id: "Qwen3.5-4B-q4f16_1-MLC" },
				{ endpoint, resolveSurface: () => "web_app" },
			),
		).toBe(true);

		// Duplicate in same session is suppressed
		expect(
			emitModelDownloadEvent(
				{ category: "webllm", model_id: "Qwen3.5-4B-q4f16_1-MLC" },
				{ endpoint, resolveSurface: () => "web_app" },
			),
		).toBe(false);

		// Different category/model_id is emitted once
		expect(
			emitModelDownloadEvent(
				{ category: "local_tts", model_id: "voxcpm2-webgpu-onnx" },
				{ endpoint, resolveSurface: () => "web_app" },
			),
		).toBe(true);
		expect(
			emitModelDownloadEvent(
				{ category: "local_tts", model_id: "voxcpm2-webgpu-onnx" },
				{ endpoint, resolveSurface: () => "web_app" },
			),
		).toBe(false);

		expect(sendBeaconMock).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const first = parseFetchPayload(fetchMock.mock.calls[0]);
		expect(first.events[0]).toMatchObject({
			event_type: "model_download",
			category: "webllm",
			model_id: "Qwen3.5-4B-q4f16_1-MLC",
			version: "v1",
			source: "client_telemetry",
		});

		const second = parseFetchPayload(fetchMock.mock.calls[1]);
		expect(second.events[0]).toMatchObject({
			event_type: "model_download",
			category: "local_tts",
			model_id: "voxcpm2-webgpu-onnx",
			version: "v1",
			source: "client_telemetry",
		});
	});

	it("sends UI click telemetry for consenting users (enabled: true) even on 127.0.0.1", () => {
		localStorage.setItem(
			"naia-usage-consent-v1",
			JSON.stringify({ enabled: true, epoch: "consent-epoch-1" }),
		);
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			value: {
				...originalLocation,
				hostname: "127.0.0.1",
				origin: "http://127.0.0.1:4173",
				pathname: "/app",
			},
			configurable: true,
		});

		try {
			const cleanup = installUiClickTracker({
				batchSize: 1,
				resolveSurface: () => "web_app",
			});

			const btn = document.createElement("button");
			btn.setAttribute("data-track-id", "app.loopback.consent_allow");
			document.body.appendChild(btn);

			btn.click();

			expect(
				sendBeaconMock.mock.calls.length + fetchMock.mock.calls.length,
			).toBe(1);
			cleanup();
		} finally {
			Object.defineProperty(window, "location", {
				value: originalLocation,
				configurable: true,
			});
		}
	});

	it("does not record or send UI click telemetry or model downloads when usage consent is declined (enabled: false)", () => {
		localStorage.setItem(
			"naia-usage-consent-v1",
			JSON.stringify({ enabled: false, epoch: "consent-epoch-declined" }),
		);

		const cleanup = installUiClickTracker({
			batchSize: 1,
			resolveSurface: () => "web_app",
		});

		const btn = document.createElement("button");
		btn.setAttribute("data-track-id", "app.consent.declined_click");
		document.body.appendChild(btn);

		btn.click();
		window.dispatchEvent(new Event("pagehide"));
		vi.advanceTimersByTime(5_000);

		expect(sendBeaconMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();

		expect(
			emitModelDownloadEvent(
				{ category: "webllm", model_id: "Qwen3.5-4B-q4f16_1-MLC" },
				{ resolveSurface: () => "web_app" },
			),
		).toBe(false);
		expect(sendBeaconMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();

		cleanup();
	});
});
