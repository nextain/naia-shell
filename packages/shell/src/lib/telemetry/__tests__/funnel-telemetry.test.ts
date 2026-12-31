// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	FUNNEL_EVENTS,
	classifyPublishErrorCode,
	markFirstInSession,
	resetFunnelTelemetryForTests,
	trackFunnelEvent,
} from "../funnel-telemetry";

const funnelAuthState = vi.hoisted(() => ({
	webMode: true,
	authed: false,
	gatewayToken: "",
}));

vi.mock("../../web-runtime/web-assets", async (orig) => ({
	...(await orig<typeof import("../../web-runtime/web-assets")>()),
	isWebMode: () => funnelAuthState.webMode,
}));

vi.mock("../../web-runtime/web-auth", async (orig) => ({
	...(await orig<typeof import("../../web-runtime/web-auth")>()),
	isWebAuthenticated: () => funnelAuthState.authed,
}));

vi.mock("../../config", async (orig) => ({
	...(await orig<typeof import("../../config")>()),
	loadConfig: () =>
		funnelAuthState.gatewayToken
			? { gatewayToken: funnelAuthState.gatewayToken }
			: {},
}));

interface CapturedEvent {
	track_id: string;
	surface: string;
	screen: string;
	label: string;
	session_id: string;
	is_authed: boolean;
	locale: string;
	ts: number;
}

function lastFetchEvents(): CapturedEvent[] {
	const calls = vi.mocked(fetch).mock.calls;
	expect(calls.length).toBeGreaterThan(0);
	const [, init] = calls[calls.length - 1] as [string, RequestInit];
	return JSON.parse(String(init.body ?? "{}")).events as CapturedEvent[];
}

describe("Track B — funnel telemetry", () => {
	let gtagMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		funnelAuthState.webMode = true;
		funnelAuthState.authed = false;
		funnelAuthState.gatewayToken = "";
		resetFunnelTelemetryForTests();
		sessionStorage.clear();
		localStorage.clear();
		document.body.innerHTML = "";
		window.history.replaceState({}, "", "/app");
		gtagMock = vi.fn();
		(window as unknown as Record<string, unknown>).gtag = gtagMock;
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
		);
		Object.defineProperty(navigator, "sendBeacon", {
			value: undefined,
			configurable: true,
			writable: true,
		});
	});

	afterEach(() => {
		resetFunnelTelemetryForTests();
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		delete (window as unknown as Record<string, unknown>).gtag;
	});

	it("sends all 8 allowed events to gtag and ui-events with funnel track ids", () => {
		for (const name of FUNNEL_EVENTS) {
			resetFunnelTelemetryForTests();
			vi.mocked(fetch).mockClear();
			gtagMock.mockClear();
			trackFunnelEvent(name, { locale: "ko" });
			expect(gtagMock).toHaveBeenCalledTimes(1);
			expect(gtagMock.mock.calls[0]?.[0]).toBe("event");
			expect(gtagMock.mock.calls[0]?.[1]).toBe(name);
			const events = lastFetchEvents();
			expect(events).toHaveLength(1);
			expect(events[0].track_id).toBe(`funnel.${name}`);
			expect(typeof events[0].session_id).toBe("string");
			expect(typeof events[0].ts).toBe("number");
		}
		expect(FUNNEL_EVENTS).toHaveLength(8);
	});

	it("ignores unlisted events without sending anything", () => {
		trackFunnelEvent("funnel неизвестно" as never);
		trackFunnelEvent("app_open" as never);
		expect(gtagMock).not.toHaveBeenCalled();
		expect(vi.mocked(fetch)).not.toHaveBeenCalled();
	});

	it("strips PII params and never includes prompt, slug, or raw errors", () => {
		trackFunnelEvent("funnel_first_prompt_sent", {
			input_mode: "text",
			model_kind: "cloud",
			has_workspace: true,
			locale: "ko",
			prompt: "hello my email is me@example.com",
			slug: "https://p.naia.land/me/secret-page",
			error: "api_key = test-suite-placeholder-value",
			email: "me@example.com",
		} as unknown as Record<string, unknown>);
		const gtagParams = gtagMock.mock.calls[0]?.[2] as Record<string, unknown>;
		expect(gtagParams.input_mode).toBe("text");
		expect(gtagParams).not.toHaveProperty("prompt");
		expect(gtagParams).not.toHaveProperty("slug");
		expect(gtagParams).not.toHaveProperty("error");
		expect(gtagParams).not.toHaveProperty("email");
		const body = JSON.stringify(lastFetchEvents());
		expect(body).not.toContain("me@example.com");
		expect(body).not.toContain("p.naia.land/me/secret-page");
		expect(body).not.toContain("api_key");
	});

	it("dedupes with oncePerSessionKey and oncePerBrowserKey", () => {
		trackFunnelEvent(
			"funnel_credit_notice_shown",
			{ variant: "zero_credit_block" },
			{ oncePerSessionKey: "naia_funnel_credit_notice_v1:zero_credit_block" },
		);
		trackFunnelEvent(
			"funnel_credit_notice_shown",
			{ variant: "zero_credit_block" },
			{ oncePerSessionKey: "naia_funnel_credit_notice_v1:zero_credit_block" },
		);
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);

		vi.mocked(fetch).mockClear();
		trackFunnelEvent(
			"funnel_first_login",
			{ method: "unknown" },
			{ oncePerBrowserKey: "naia_funnel_first_login_v1" },
		);
		trackFunnelEvent(
			"funnel_first_login",
			{ method: "unknown" },
			{ oncePerBrowserKey: "naia_funnel_first_login_v1" },
		);
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
	});

	it("classifies publish errors into fixed codes only", () => {
		expect(classifyPublishErrorCode(new Error("no files to deploy"))).toBe(
			"empty_files",
		);
		expect(classifyPublishErrorCode(new Error("401 Unauthorized"))).toBe(
			"auth_required",
		);
		expect(classifyPublishErrorCode(new Error("quota exceeded"))).toBe(
			"quota_exceeded",
		);
		expect(classifyPublishErrorCode(new TypeError("fetch failed"))).toBe(
			"network_error",
		);
		expect(classifyPublishErrorCode(new Error("weird 500"))).toBe("deploy_failed");
		expect(classifyPublishErrorCode(null)).toBe("deploy_failed");
	});

	it("marks first-in-session only once", () => {
		expect(markFirstInSession("naia_funnel_preview_opened_v1")).toBe(true);
		expect(markFirstInSession("naia_funnel_preview_opened_v1")).toBe(false);
	});

	it("defaults is_authed to the web auth state when omitted", () => {
		funnelAuthState.webMode = true;
		funnelAuthState.authed = true;
		trackFunnelEvent("funnel_first_prompt_sent", { input_mode: "text" });
		expect(lastFetchEvents()[0]?.is_authed).toBe(true);

		resetFunnelTelemetryForTests();
		vi.mocked(fetch).mockClear();
		funnelAuthState.authed = false;
		trackFunnelEvent("funnel_first_prompt_sent", { input_mode: "text" });
		expect(lastFetchEvents()[0]?.is_authed).toBe(false);
	});

	it("defaults is_authed to the desktop gateway token when omitted", () => {
		funnelAuthState.webMode = false;
		funnelAuthState.gatewayToken = "desk-token";
		trackFunnelEvent("funnel_first_prompt_sent", { input_mode: "text" });
		expect(lastFetchEvents()[0]?.is_authed).toBe(true);

		resetFunnelTelemetryForTests();
		vi.mocked(fetch).mockClear();
		funnelAuthState.gatewayToken = "";
		trackFunnelEvent("funnel_first_prompt_sent", { input_mode: "text" });
		expect(lastFetchEvents()[0]?.is_authed).toBe(false);
	});

	it("keeps an explicit isAuthed option over the dynamic default", () => {
		funnelAuthState.webMode = true;
		funnelAuthState.authed = true;
		trackFunnelEvent(
			"funnel_first_prompt_sent",
			{ input_mode: "text" },
			{ isAuthed: false },
		);
		expect(lastFetchEvents()[0]?.is_authed).toBe(false);
	});

	it("respects declined usage telemetry consent without burning once-keys", () => {
		const sendBeaconMock = vi.fn().mockReturnValue(true);
		Object.defineProperty(navigator, "sendBeacon", {
			value: sendBeaconMock,
			configurable: true,
			writable: true,
		});
		localStorage.setItem(
			"naia-usage-consent-v1",
			JSON.stringify({ enabled: false, epoch: "declined-test" }),
		);

		trackFunnelEvent(
			"funnel_first_prompt_sent",
			{ input_mode: "text" },
			{ oncePerSessionKey: "s1", oncePerBrowserKey: "b1" },
		);

		expect(gtagMock).not.toHaveBeenCalled();
		expect(vi.mocked(fetch)).not.toHaveBeenCalled();
		expect(sendBeaconMock).not.toHaveBeenCalled();
		expect(sessionStorage.getItem("s1")).toBeNull();
		expect(localStorage.getItem("b1")).toBeNull();

		// Removing declined consent allows the same once-keys to fire
		localStorage.removeItem("naia-usage-consent-v1");
		trackFunnelEvent(
			"funnel_first_prompt_sent",
			{ input_mode: "text" },
			{ oncePerSessionKey: "s1", oncePerBrowserKey: "b1" },
		);

		expect(gtagMock).toHaveBeenCalledTimes(1);
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
		expect(sessionStorage.getItem("s1")).toBe("1");
		expect(localStorage.getItem("b1")).toBe("1");
	});

	it("never throws when storage, gtag, or fetch is broken", () => {
		gtagMock.mockImplementation(() => {
			throw new Error("gtag down");
		});
		vi.mocked(fetch).mockRejectedValue(new Error("net down"));
		expect(() =>
			trackFunnelEvent("funnel_preview_opened", { artifact_kind: "html" }),
		).not.toThrow();
		expect(() => markFirstInSession("k")).not.toThrow();
		expect(() => classifyPublishErrorCode(undefined)).not.toThrow();
	});
});
