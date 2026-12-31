import { fireEvent, render, screen } from "@testing-library/react";
// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebLoginScreen } from "../../../components/WebLoginScreen";
import {
	getNaiaKey,
	getNaiaKeySecure,
	hasNaiaKey,
	loadConfig,
} from "../../config";
import { DEFAULT_PULIP_VOICE } from "../../tts/pulip-voice-constants";
import { bootWebRuntimeAndModel } from "../auto-install";
import { WEB_ADK_PATH, webAdkOpfsPath } from "../web-adk-path";
import { setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import {
	WEB_OAUTH_STATE_STORAGE_KEY,
	buildWebLoginRedirectUrl,
	completeWebNaiaLogin,
	consumeWebAuthCallbackFromLocation,
	generateWebOAuthState,
	getWebAuthenticatedUserId,
	getWebLoginBaseUrl,
	isWebAuthenticated,
	isWebLoginRequired,
	logoutWebSession,
	setWebLoginRequiredForTests,
	startWebLoginRedirect,
} from "../web-auth";

describe("web-auth (item 5)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		localStorage.clear();
		sessionStorage.clear();
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
		setWebLoginRequiredForTests(null);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		setWebLoginRequiredForTests(null);
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	it("defaults login base URL to https://naia.land and honors VITE_NAIA_WEB_LOGIN_BASE / VITE_NAIA_WEB_BASE_URL / explicit overrides", () => {
		expect(getWebLoginBaseUrl()).toBe("https://naia.land");
		expect(getWebLoginBaseUrl("https://dev.naia.land/")).toBe(
			"https://dev.naia.land",
		);

		vi.stubEnv("VITE_NAIA_WEB_BASE_URL", "https://www.naia.land/");
		expect(getWebLoginBaseUrl()).toBe("https://www.naia.land");

		vi.stubEnv("VITE_NAIA_WEB_LOGIN_BASE", "https://dev.naia.land/");
		expect(getWebLoginBaseUrl()).toBe("https://dev.naia.land");
		vi.unstubAllEnvs();
	});

	it("defaults to non-login lightweight free start (pl-04) and allows enabling mandatory gate via VITE_NAIA_WEB_LOGIN_REQUIRED=1", () => {
		expect(isWebLoginRequired()).toBe(false);
		expect(isWebLoginRequired("0")).toBe(false);
		expect(isWebLoginRequired("false")).toBe(false);
		expect(isWebLoginRequired("1")).toBe(true);
		expect(isWebLoginRequired("true")).toBe(true);
		setWebLoginRequiredForTests(true);
		expect(isWebLoginRequired()).toBe(true);
		setWebLoginRequiredForTests(false);
		expect(isWebLoginRequired()).toBe(false);
	});

	it("never requires login inside Capacitor native mobile runtime even when gate is enabled", () => {
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
		};
		try {
			expect(isWebLoginRequired("1")).toBe(false);
		} finally {
			delete (window as unknown as { Capacitor?: unknown }).Capacitor;
		}
	});

	it("skips fetchNaiaChatModels while offline when consuming a valid auth callback", async () => {
		const fetchMock = vi.mocked(globalThis.fetch);
		fetchMock.mockClear();
		const onLineDescriptor = Object.getOwnPropertyDescriptor(
			navigator,
			"onLine",
		);
		Object.defineProperty(navigator, "onLine", {
			configurable: true,
			value: false,
		});
		try {
			startWebLoginRedirect({
				origin: "https://web.naia.land",
				lang: "ko",
				state: "offline-callback-state",
				navigate: () => {},
			});
			const res = await consumeWebAuthCallbackFromLocation(
				{
					pathname: "/auth/callback",
					search:
						"?key=naia_live_offline_key_123&user_id=usr_offline_1&state=offline-callback-state",
					hash: "",
				},
				() => {},
			);
			expect(res.ok).toBe(true);
			expect(fetchMock).not.toHaveBeenCalled();
			expect(isWebAuthenticated()).toBe(true);
		} finally {
			if (onLineDescriptor)
				Object.defineProperty(navigator, "onLine", onLineDescriptor);
			else Reflect.deleteProperty(navigator, "onLine");
		}
	});

	it("builds same-tab login redirect URL with desktop-compatible query parameters and stores state", () => {
		const nav = vi.fn();
		const built = startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "fixed-state-123",
			navigate: nav,
		});
		const parsed = new URL(built.url);
		expect(parsed.origin).toBe("https://naia.land");
		expect(parsed.pathname).toBe("/ko/login");
		expect(parsed.searchParams.get("redirect")).toBe("desktop");
		expect(parsed.searchParams.get("app")).toBe("naia-os");
		expect(parsed.searchParams.get("source")).toBe("web");
		expect(parsed.searchParams.get("redirect_uri")).toBe(
			"https://web.naia.land/auth/callback",
		);
		expect(parsed.searchParams.get("state")).toBe("fixed-state-123");
		expect(localStorage.getItem(WEB_OAUTH_STATE_STORAGE_KEY)).toBe(
			"fixed-state-123",
		);
		expect(nav).toHaveBeenCalledWith(built.url);
	});

	it("keeps on-device selection after a recovery sign-in until the user can confirm the cloud switch", async () => {
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "webllm",
			model: "Qwen3-4B-q4f32_1-MLC",
			webAutoDefaultModel: true,
		}));
		const { state } = startWebLoginRedirect({
			keepLocalModel: true,
			state: "fixture-recovery-state",
			navigate: () => {},
		});
		const res = await consumeWebAuthCallbackFromLocation({
			pathname: "/auth/callback",
			search: "",
			hash: `#key=fixture-account-key&state=${state}`,
		});
		expect(res.ok).toBe(true);
		expect(isWebAuthenticated()).toBe(true);
		expect(loadConfig()).toMatchObject({
			provider: "webllm",
			model: "Qwen3-4B-q4f32_1-MLC",
		});
		expect(sessionStorage.getItem(WEB_OAUTH_STATE_STORAGE_KEY)).toBeNull();
		expect(localStorage.getItem(WEB_OAUTH_STATE_STORAGE_KEY)).toBeNull();
	});

	it("verifies state on /auth/callback, persists key & user_id, and cleans up URL", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "expected-state-abc",
			navigate: () => {},
		});
		const replaceUrl = vi.fn();

		const res = await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/auth/callback",
				search:
					"?key=naia_live_test_key_999&user_id=usr_42&state=expected-state-abc",
				hash: "",
			},
			replaceUrl,
		);

		expect(res).toEqual({
			handled: true,
			ok: true,
			naiaKey: "naia_live_test_key_999",
			naiaUserId: "usr_42",
		});
		expect(isWebAuthenticated()).toBe(true);
		expect(getWebAuthenticatedUserId()).toBe("usr_42");
		expect(await hasNaiaKey()).toBe(true);
		expect(await getNaiaKey()).toBe("naia_live_test_key_999");
		expect(loadConfig()?.naiaUserId).toBe("usr_42");
		expect(replaceUrl).toHaveBeenCalledWith("/");
	});

	it.each([true, false])("only restores a validated pending app through a matching sign-in: %s", async (matches) => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			pathname: "/app/",
			search: "?installApp=naia-slides",
			state: "state-for-install",
			navigate: () => {},
		});
		const replaceUrl = vi.fn();
		const result = await consumeWebAuthCallbackFromLocation({
			pathname: "/visual-agent/example/auth/callback",
			search: "",
			hash: `#key=gw-test-install-auth&state=${matches ? "state-for-install" : "wrong-state"}`,
		}, replaceUrl);
		expect(result.ok).toBe(matches);
		expect(replaceUrl).toHaveBeenCalledExactlyOnceWith(
			matches ? "/visual-agent/example?installApp=land.naia.slides" : "/visual-agent/example",
		);
	});

	it("rejects /auth/callback when state does not match pending state", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "expected-state-abc",
			navigate: () => {},
		});
		const replaceUrl = vi.fn();

		const res = await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/auth/callback",
				search:
					"?key=naia_live_test_key_999&user_id=usr_42&state=tampered-state",
				hash: "",
			},
			replaceUrl,
		);

		expect(res).toEqual({
			handled: true,
			ok: false,
			error: "state_mismatch",
		});
		expect(isWebAuthenticated()).toBe(false);
		expect(replaceUrl).toHaveBeenCalledWith("/");
	});

	it("clears stored login state only when logoutWebSession is called", async () => {
		const built = buildWebLoginRedirectUrl({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "state-1",
		});
		localStorage.setItem(WEB_OAUTH_STATE_STORAGE_KEY, built.state);

		await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/auth/callback",
				search: "?key=naia_live_persist_key&user_id=usr_1&state=state-1",
			},
			() => {},
		);
		expect(isWebAuthenticated()).toBe(true);

		logoutWebSession();
		expect(isWebAuthenticated()).toBe(false);
		expect(getWebAuthenticatedUserId()).toBeUndefined();
		expect(loadConfig()?.naiaUserId).toBeUndefined();
	});

	function serveModels(models: readonly string[]) {
		vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify(
			models.map((model) => ({
				model_key: `azure:${model}`,
				capabilities: ["llm"],
				operational_status: "live",
			})),
		)));
	}

	it("uses Luna high and Luna low on first login and persists the roles for workspace hydration", async () => {
		serveModels(["deepseek-v4.1-flash", "gpt-6-luna"]);
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		const { installWebRuntime } = await import("../install");
		installWebRuntime();
		await completeWebNaiaLogin("naia_test_key_for_login_123", "test-user");
		const expected = {
			provider: "nextain",
			model: "gpt-6-luna",
			llmRoles: {
				main: { provider: "nextain", model: "gpt-6-luna", thinkingLevel: "high" },
				sub: { provider: "nextain", model: "gpt-6-luna", thinkingLevel: "low" },
			},
		};
		expect(loadConfig()).toMatchObject(expected);
		const saved = JSON.parse((await fs.readText(webAdkOpfsPath("naia-settings/config.json"))) ?? "{}");
		expect(saved).toMatchObject({ ...expected, agentName: "Naia" });
		expect(saved).not.toHaveProperty("naiaKey");
		expect(await getNaiaKeySecure()).toBe("naia_test_key_for_login_123");
	});

	it.each(["webllm", "nextain"] as const)("uses the available fallback for an automatic %s seed when Luna is absent", async (provider) => {
		serveModels(["gpt-6.1-terra", "solar-pro4"]);
		localStorage.setItem("naia-config", JSON.stringify({
			provider,
			model: provider === "webllm" ? "Qwen3-4B-q4f32_1-MLC" : "deepseek-v4.1-flash",
			webAutoDefaultModel: true,
		}));
		await completeWebNaiaLogin("naia_test_key_for_login_123", "test-user");
		expect(loadConfig()).toMatchObject({
			provider: "nextain",
			model: "gpt-6.1-terra",
			llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra", thinkingLevel: "xhigh" } },
		});
	});

	it("keeps the existing cloud fallback when the catalog is unavailable", async () => {
		await completeWebNaiaLogin("naia_test_key_for_login_123", "test-user");
		expect(loadConfig()).toMatchObject({
			model: "gpt-6-luna",
			llmRoles: { main: { model: "gpt-6-luna", thinkingLevel: "high" } },
		});
	});

	it("preserves explicit workspace choices after a cache loss on login", async () => {
		serveModels(["deepseek-v4.1-flash", "gpt-6-luna"]);
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		localStorage.setItem("naia-adk-path", WEB_ADK_PATH);
		const selected = {
			provider: "nextain",
			model: "gpt-6-luna",
			llmRoles: {
				main: { provider: "nextain", model: "gpt-6-luna", thinkingLevel: "max" },
				sub: { provider: "nextain", model: "gpt-5.6-luna", thinkingLevel: "low" },
			},
		};
		await fs.writeBytes(webAdkOpfsPath("naia-settings/config.json"), JSON.stringify(selected));
		const { installWebRuntime } = await import("../install");
		installWebRuntime();
		await completeWebNaiaLogin("naia_test_key_for_login_123", "test-user");
		expect(loadConfig()).toMatchObject(selected);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("defers startWebModel until login completes when login gate is enabled, and starts immediately by default (pl-04)", async () => {
		const startModel = vi.fn(async () => {});

		// 1. Login required (explicit gate) and not authenticated -> does not start model at boot
		setWebLoginRequiredForTests(true);
		const bootRes = await bootWebRuntimeAndModel({
			installRuntime: () => {},
			consumeAuthCallback: async () => ({ handled: false, ok: false }),
			checkAdkStartup: async () => {},
			startModel,
		});
		expect(bootRes.startedImmediately).toBe(false);
		expect(startModel).not.toHaveBeenCalled();

		// 2. Completing login dispatches naia-web-auth-changed and starts model once
		await completeWebNaiaLogin("naia_live_after_login_key_123", "usr_boot");
		expect(startModel).toHaveBeenCalledTimes(1);

		// 3. Default Stage-1 non-login mode (pl-04) starts WebGPU model immediately even when logged out
		logoutWebSession();
		setWebLoginRequiredForTests(null);
		const startModelNoGate = vi.fn(async () => {});
		const noGateRes = await bootWebRuntimeAndModel({
			installRuntime: () => {},
			consumeAuthCallback: async () => ({ handled: false, ok: false }),
			checkAdkStartup: async () => {},
			startModel: startModelNoGate,
		});
		expect(noGateRes.startedImmediately).toBe(true);
		expect(startModelNoGate).toHaveBeenCalledTimes(1);
	});

	it("supports /app/auth/callback, /visual-agent/<slug>/auth/callback, and portal #key=gw-... handoff while rejecting /u/ callback generation", async () => {
		// 0) /u/<slug> must not generate /u/<slug>/auth/callback
		const legacyURedirect = buildWebLoginRedirectUrl({
			origin: "https://dev.naia.land",
			pathname: "/u/alpha-yang",
			lang: "ko",
			state: "legacy-u-state",
		});
		expect(legacyURedirect.redirectUri).not.toContain("/u/");
		expect(legacyURedirect.redirectUri).toBe("https://dev.naia.land/auth/callback");

		// 1) /visual-agent/demo-user builds callback under /visual-agent/demo-user/auth/callback and cleans back to /visual-agent/demo-user
		const slugRedirect = startWebLoginRedirect({
			origin: "https://dev.naia.land",
			pathname: "/visual-agent/demo-user",
			lang: "ko",
			state: "slug-callback-state",
			navigate: () => {},
		});
		const parsedSlugUrl = new URL(slugRedirect.url);
		expect(parsedSlugUrl.searchParams.get("redirect_uri")).toBe(
			"https://dev.naia.land/visual-agent/demo-user/auth/callback",
		);

		// Simulate prior unauthenticated WebGPU starter with an active character card
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: "Qwen3-4B-q4f16_1-MLC",
				locale: "ko",
				webAutoDefaultModel: true,
				ttsEnabled: true,
				ttsProvider: "browser",
				onboardingComplete: true,
				uiPreferences: { b2cActiveCardId: "studio-lua-1" },
			}),
		);

		const replaceSlug = vi.fn();
		const slugRes = await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/visual-agent/demo-user/auth/callback",
				search: "",
				hash: "#key=gw-slug-owner-token-777&user_id=usr_demo&state=slug-callback-state",
			},
			replaceSlug,
		);
		expect(slugRes.ok).toBe(true);
		expect(replaceSlug).toHaveBeenCalledWith("/visual-agent/demo-user");
		expect(loadConfig()).toMatchObject({
			provider: "nextain",
			ttsProvider: "browser",
			onboardingComplete: true,
		});

		// 2) Direct portal handoff `/app#key=gw-...` without prior OAuth state (same-origin portal button)
		logoutWebSession();
		const replaceApp = vi.fn();
		const handoffRes = await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/app",
				search: "",
				hash: "#key=gw-portal-direct-handoff-888&user_id=usr_portal_8&onboarding_complete=1",
			},
			replaceApp,
		);
		expect(handoffRes).toEqual({
			handled: true,
			ok: true,
			naiaKey: "gw-portal-direct-handoff-888",
			naiaUserId: "usr_portal_8",
		});
		expect(replaceApp).toHaveBeenCalledWith("/app");
	});

	it("keeps brand-new web logins on free PulipTTS (seori) instead of silently upgrading to paid nextain TTS", async () => {
		localStorage.clear();
		startWebLoginRedirect({
			origin: "https://dev.naia.land",
			pathname: "/app",
			lang: "ko",
			state: "fresh-pulip-login-state",
			navigate: () => {},
		});
		const replaceFresh = vi.fn();
		const res = await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/app/auth/callback",
				search: "",
				hash: "#key=gw-fresh-pulip-user-123&user_id=usr_fresh_pulip&state=fresh-pulip-login-state",
			},
			replaceFresh,
		);
		expect(res.ok).toBe(true);
		expect(loadConfig()).toMatchObject({
			provider: "nextain",
			ttsEnabled: true,
			ttsProvider: "pulip",
			ttsVoice: DEFAULT_PULIP_VOICE,
		});
		expect(loadConfig()?.ttsProvider).not.toBe("nextain");
	});

	it("consumes key, state, and user_id from URL hash (#) on /auth/callback and cleans URL to '/'", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "hash-state-ok",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback#key=naia_live_hash_key_777&user_id=usr_hash_7&state=hash-state-ok",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: true,
			naiaKey: "naia_live_hash_key_777",
			naiaUserId: "usr_hash_7",
		});
		expect(isWebAuthenticated()).toBe(true);
		expect(getWebAuthenticatedUserId()).toBe("usr_hash_7");
		expect(await getNaiaKey()).toBe("naia_live_hash_key_777");
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("returns state_mismatch when URL hash (#) state does not match pending state and cleans URL to '/'", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "expected-hash-state",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback#key=naia_live_hash_key_777&user_id=usr_hash_7&state=wrong-hash-state",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: false,
			error: "state_mismatch",
		});
		expect(isWebAuthenticated()).toBe(false);
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("prefers URL hash (#) over query (?) when both contain callback parameters and cleans URL to '/'", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "hash-priority-state",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback?key=naia_live_query_key_111&code=gw-query-code-111&user_id=usr_query_1&state=query-wrong-state#key=naia_live_hash_key_222&code=gw-hash-code-222&user_id=usr_hash_2&state=hash-priority-state",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: true,
			naiaKey: "naia_live_hash_key_222",
			naiaUserId: "usr_hash_2",
		});
		expect(await getNaiaKey()).toBe("naia_live_hash_key_222");
		expect(getWebAuthenticatedUserId()).toBe("usr_hash_2");
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("returns invalid_key and does not fall back to query key when hash (#) has valid state and empty key=", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "hash-empty-key-state",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback?key=naia_live_query_valid_key_888#state=hash-empty-key-state&key=",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: false,
			error: "invalid_key",
		});
		expect(isWebAuthenticated()).toBe(false);
		expect(await getNaiaKey()).toBeUndefined();
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("returns invalid_key and does not read query key when hash (#) contains only state", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "hash-only-state",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback?key=naia_live_query_valid_key_999&user_id=usr_query_9#state=hash-only-state",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: false,
			error: "invalid_key",
		});
		expect(isWebAuthenticated()).toBe(false);
		expect(await getNaiaKey()).toBeUndefined();
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("succeeds when hash (#) contains code=gw-... without key and cleans URL to '/'", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "hash-code-only-state",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback#code=gw-live-hash-token-55555&user_id=usr_code_5&state=hash-code-only-state",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: true,
			naiaKey: "gw-live-hash-token-55555",
			naiaUserId: "usr_code_5",
		});
		expect(isWebAuthenticated()).toBe(true);
		expect(await getNaiaKey()).toBe("gw-live-hash-token-55555");
		expect(getWebAuthenticatedUserId()).toBe("usr_code_5");
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("cleans URL to '/' even when callback key format is invalid", async () => {
		startWebLoginRedirect({
			origin: "https://web.naia.land",
			lang: "ko",
			state: "invalid-key-state",
			navigate: () => {},
		});
		window.history.replaceState(
			{},
			"",
			"/auth/callback#key=bad!&state=invalid-key-state",
		);

		const res = await consumeWebAuthCallbackFromLocation();

		expect(res).toEqual({
			handled: true,
			ok: false,
			error: "invalid_key",
		});
		expect(isWebAuthenticated()).toBe(false);
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("");
	});

	it("generateWebOAuthState returns a 64-char lowercase hex string, differs across calls, and throws without getRandomValues (surfacing error on WebLoginScreen)", () => {
		const s1 = generateWebOAuthState();
		const s2 = generateWebOAuthState();
		expect(s1).toMatch(/^[0-9a-f]{64}$/);
		expect(s2).toMatch(/^[0-9a-f]{64}$/);
		expect(s1).not.toBe(s2);

		const origCrypto = globalThis.crypto;
		Object.defineProperty(globalThis, "crypto", {
			value: {},
			configurable: true,
		});
		try {
			expect(() => generateWebOAuthState()).toThrow(/crypto\.getRandomValues/);

			render(createElement(WebLoginScreen));
			fireEvent.click(screen.getByTestId("web-login-submit"));
			const errAlert = screen.getByTestId("web-login-error");
			expect(errAlert.textContent).toMatch(/crypto\.getRandomValues/);
		} finally {
			Object.defineProperty(globalThis, "crypto", {
				value: origCrypto,
				configurable: true,
			});
		}
	});
	it.each([
		["key", "#key=naia_live_hash_only_key_111"],
		["user_id", "#user_id=usr_hash_only"],
		["code", "#code=gw-hash-only-code"],
	])(
		"reads only the hash when hash (#) has just %s, ignoring a valid query callback",
		async (_name, hash) => {
			startWebLoginRedirect({
				origin: "https://web.naia.land",
				lang: "ko",
				state: "query-valid-state",
				navigate: () => {},
			});
			window.history.replaceState(
				{},
				"",
				`/auth/callback?state=query-valid-state&key=naia_live_query_valid_key_777&user_id=usr_query${hash}`,
			);

			const res = await consumeWebAuthCallbackFromLocation();

			expect(res).toEqual({
				handled: true,
				ok: false,
				error: "state_mismatch",
			});
			expect(isWebAuthenticated()).toBe(false);
			expect(await getNaiaKey()).toBeUndefined();
			expect(window.location.pathname).toBe("/");
			expect(window.location.search).toBe("");
			expect(window.location.hash).toBe("");
		},
	);

	it("generateWebOAuthState asks getRandomValues for exactly 32 bytes", () => {
		const spy = vi.spyOn(globalThis.crypto, "getRandomValues");
		try {
			const s = generateWebOAuthState();
			expect(s).toMatch(/^[0-9a-f]{64}$/);
			expect(spy).toHaveBeenCalledTimes(1);
			const arg = spy.mock.calls[0][0] as Uint8Array;
			expect(arg).toBeInstanceOf(Uint8Array);
			expect(arg.length).toBe(32);
		} finally {
			spy.mockRestore();
		}
	});

	it("keeps onboardingComplete=false for brand-new Official Web SaaS logins (including over unauthenticated OPFS auto-seeds), preserves returning users, and keeps Kiosk Demo at true", async () => {
		// 1) Fresh official web login with no prior config -> onboardingComplete: false
		await completeWebNaiaLogin("naia_fresh_saas_key_12345", "usr_new_1");
		expect(loadConfig()?.onboardingComplete).toBe(false);
		expect(loadConfig()?.naiaUserId).toBe("usr_new_1");

		// 2) Even if OPFS INITIAL_WEB_WORKSPACE_CONFIG seeded an unauthenticated placeholder before login,
		// first real user login still enters Official Web Onboarding (onboardingComplete: false)
		logoutWebSession();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-6.1-terra",
				webAutoDefaultModel: true,
				onboardingComplete: true,
			}),
		);
		await completeWebNaiaLogin("naia_fresh_saas_key_67890", "usr_new_2");
		expect(loadConfig()?.onboardingComplete).toBe(false);

		// 3) Once usr_new_2 completes onboarding, re-logging in as usr_new_2 preserves onboardingComplete: true
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				...loadConfig(),
				naiaUserId: "usr_new_2",
				userName: "루크",
				onboardingComplete: true,
			}),
		);
		await completeWebNaiaLogin("naia_returning_saas_key_222", "usr_new_2");
		expect(loadConfig()?.onboardingComplete).toBe(true);

		// 4) Switching directly to a different account without server onboarding_complete=true enters onboarding
		await completeWebNaiaLogin("naia_switched_user_key_333", "usr_new_3");
		expect(loadConfig()?.onboardingComplete).toBe(false);

		// 5) Server OAuth callback onboarding_complete=1 marks returning user complete on a fresh browser
		localStorage.clear();
		startWebLoginRedirect({
			origin: "https://app.naia.land",
			lang: "ko",
			state: "returning-callback-state",
			navigate: () => {},
		});
		await consumeWebAuthCallbackFromLocation(
			{
				pathname: "/auth/callback",
				search: "",
				hash: "#key=gw-returning-server-flag-999&user_id=usr_returning&onboarding_complete=1&state=returning-callback-state",
			},
			() => {},
		);
		expect(loadConfig()?.onboardingComplete).toBe(true);

		// 6) Kiosk Demo mode always preserves onboardingComplete: true
		localStorage.clear();
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		try {
			await completeWebNaiaLogin("gw-kiosk-demo-key-123456", undefined);
			expect(loadConfig()?.onboardingComplete).toBe(true);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("web boot workspace selection", () => {
	it("reads the persisted local provider and model even if the cache is absent", async () => {
		const { readWebBootSelection } = await import("../auto-install");
		const readText = vi.fn(async () =>
			JSON.stringify({
				provider: "nextain",
				model: "server",
				llmRoles: {
					main: { provider: "webllm", model: "Qwen3-4B-q4f32_1-MLC" },
				},
			}),
		);
		expect(await readWebBootSelection({ readText })).toEqual({
			provider: "webllm",
			model: "Qwen3-4B-q4f32_1-MLC",
		});
		expect(readText).toHaveBeenCalledWith("naia-adk/naia-settings/config.json");
	});
});

describe("web workspace selection recovery", () => {
	it("retains the authenticated server selection after a cache mismatch", async () => {
		setWebAssetsModeForTests(true);
		const { createMemoryWebFs } = await import("../web-fs");
		const { handleWebWorkspaceCommand } = await import(
			"../web-workspace-commands"
		);
		const { readWebBootSelection } = await import("../auto-install");
		const fs = createMemoryWebFs();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: "Qwen3-4B-q4f16_1-MLC" }),
		);
		localStorage.setItem("naia-remote-key", "test-login-key-1234");
		await handleWebWorkspaceCommand(
			"write_naia_config",
			{
				adkPath: "opfs://naia-adk",
				json: JSON.stringify({
					provider: "nextain",
					model: "deepseek-v4-flash",
					llmRoles: {
						main: { provider: "nextain", model: "deepseek-v4-flash" },
					},
				}),
			},
			fs,
		);
		expect(await readWebBootSelection(fs)).toEqual({
			provider: "nextain",
			model: "deepseek-v4-flash",
		});
		expect(isWebAuthenticated()).toBe(true);
		expect(await getNaiaKeySecure()).toBe("test-login-key-1234");
		localStorage.clear();
		setWebAssetsModeForTests(null);
	});
	it("rejects unreadable or malformed workspace config rather than trusting a stale cache", async () => {
		const { readWebBootSelection } = await import("../auto-install");
		await expect(
			readWebBootSelection({
				readText: async () => {
					throw new Error("storage failure");
				},
			}),
		).rejects.toThrow("storage failure");
		await expect(
			readWebBootSelection({ readText: async () => "{" }),
		).rejects.toThrow();
		await expect(
			readWebBootSelection({ readText: async () => "{}" }),
		).rejects.toThrow("provider missing");
		expect(
			await readWebBootSelection({ readText: async () => null }),
		).toBeNull();
	});
});

describe("portal session auto-sync & 401 recovery (P0-1)", () => {
	it("syncs portal session on 200, persists key/userId, emits auth events, and respects 1-per-load + single-flight dedupe", async () => {
		localStorage.clear();
		const mod = await import("../web-auth");
		expect(typeof mod.syncWebAuthFromPortalSession).toBe("function");
		expect(typeof mod.resetPortalSyncGuardForTests).toBe("function");
		mod.resetPortalSyncGuardForTests();

		let resolveFetch!: (res: Response) => void;
		const fetchImpl = vi.fn<typeof fetch>(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		);
		const authChanged = vi.fn();
		const authReady = vi.fn();
		window.addEventListener("naia-web-auth-changed", authChanged);
		window.addEventListener("naia_auth_ready", authReady);
		try {
			const p1 = mod.syncWebAuthFromPortalSession({ fetchImpl });
			const p2 = mod.syncWebAuthFromPortalSession({ fetchImpl });
			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(fetchImpl).toHaveBeenCalledWith("/api/gateway/web-key", {
				method: "POST",
				credentials: "same-origin",
			});

			resolveFetch(
				new Response(
					JSON.stringify({
						key: "gw-portal-sync-token-1234",
						userId: "usr-portal-1",
						slug: "demo",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
			);
			const [r1, r2] = await Promise.all([p1, p2]);
			expect(r1).toEqual({ ok: true, status: "synced" });
			expect(r2).toEqual({ ok: true, status: "synced" });
			expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
				"gw-portal-sync-token-1234",
			);
			expect(localStorage.getItem("naia-remote-user-id")).toBe("usr-portal-1");
			expect(loadConfig()?.onboardingComplete).toBe(true);
			expect(loadConfig()?.provider).toBe("nextain");
			expect(authChanged).toHaveBeenCalledTimes(1);
			expect(authReady).toHaveBeenCalledTimes(1);

			// Already authenticated -> skips fetch without force
			const r3 = await mod.syncWebAuthFromPortalSession({ fetchImpl });
			expect(r3).toEqual({ ok: true, status: "already_authenticated" });
			expect(fetchImpl).toHaveBeenCalledTimes(1);
		} finally {
			window.removeEventListener("naia-web-auth-changed", authChanged);
			window.removeEventListener("naia_auth_ready", authReady);
			mod.resetPortalSyncGuardForTests();
			localStorage.clear();
		}
	});

	it("handles 401/429/error quietly and enforces 1-per-page-load guard unless reset or forced", async () => {
		localStorage.clear();
		const mod = await import("../web-auth");
		mod.resetPortalSyncGuardForTests();

		const fetch401 = vi.fn<typeof fetch>(async () =>
			new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
		);
		expect(await mod.syncWebAuthFromPortalSession({ fetchImpl: fetch401 })).toEqual({
			ok: false,
			status: "unauthenticated",
		});
		// Second non-forced call must not re-fetch
		expect(await mod.syncWebAuthFromPortalSession({ fetchImpl: fetch401 })).toEqual({
			ok: false,
			status: "unauthenticated",
		});
		expect(fetch401).toHaveBeenCalledTimes(1);

		mod.resetPortalSyncGuardForTests();
		const fetch429 = vi.fn<typeof fetch>(async () =>
			new Response("Too Many Requests", { status: 429 }),
		);
		expect(await mod.syncWebAuthFromPortalSession({ fetchImpl: fetch429 })).toEqual({
			ok: false,
			status: "rate_limited",
		});

		mod.resetPortalSyncGuardForTests();
		const fetchErr = vi.fn<typeof fetch>(async () => {
			throw new TypeError("network down");
		});
		expect(await mod.syncWebAuthFromPortalSession({ fetchImpl: fetchErr })).toEqual({
			ok: false,
			status: "error",
		});
		mod.resetPortalSyncGuardForTests();
	});

	it("recoverWebAuthOn401 enforces strict 1-shot guard per page session and clears cached credits on success", async () => {
		localStorage.clear();
		const mod = await import("../web-auth");
		const labBalance = await import("../../lab-balance");
		expect(typeof mod.recoverWebAuthOn401).toBe("function");
		mod.resetPortalSyncGuardForTests();

		localStorage.setItem(mod.WEB_REMOTE_KEY_STORAGE_KEY, "gw-stale-token-0000");
		labBalance.primeLabCredits(99);
		const authReady = vi.fn();
		window.addEventListener("naia_auth_ready", authReady);
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			new Response(
				JSON.stringify({
					key: "gw-refreshed-token-5678",
					userId: "usr-refreshed-1",
					slug: null,
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			),
		);
		try {
			expect(await mod.recoverWebAuthOn401({ fetchImpl })).toBe(true);
			expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
				"gw-refreshed-token-5678",
			);
			expect(labBalance.readCachedLabCredits(60_000)).toBeNull();
			expect(authReady).toHaveBeenCalled();

			// Second 401 in same page session MUST NOT retry (strict 1-shot guard)
			expect(await mod.recoverWebAuthOn401({ fetchImpl })).toBe(false);
			expect(fetchImpl).toHaveBeenCalledTimes(1);
		} finally {
			window.removeEventListener("naia_auth_ready", authReady);
			mod.resetPortalSyncGuardForTests();
			localStorage.clear();
		}
	});
});

describe("portal logout reconciliation (Wave 4.16)", () => {
	it("logs out and clears remote key, config.naiaKey, and cached credits when /api/auth/session returns 200 null, 200 {}, or 401", async () => {
		const mod = await import("../web-auth");
		const labBalance = await import("../../lab-balance");
		expect(
			(mod as Record<string, unknown>).PORTAL_AUTH_SESSION_ENDPOINT,
		).toBe("/api/auth/session");
		const reconcile = (
			mod as unknown as {
				reconcileWebAuthWithPortalSession?: (opts?: {
					fetchImpl?: typeof fetch;
					force?: boolean;
				}) => Promise<string>;
			}
		).reconcileWebAuthWithPortalSession;
		expect(typeof reconcile).toBe("function");

		for (const makeResponse of [
			() =>
				new Response("null", {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			() =>
				new Response(JSON.stringify({}), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			() =>
				new Response(JSON.stringify({ error: "Unauthorized" }), {
					status: 401,
					headers: { "content-type": "application/json" },
				}),
		]) {
			localStorage.clear();
			mod.resetPortalSyncGuardForTests();
			localStorage.setItem(
				mod.WEB_REMOTE_KEY_STORAGE_KEY,
				"gw-active-session-key-1234",
			);
			localStorage.setItem(mod.WEB_REMOTE_USER_ID_STORAGE_KEY, "u-same");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider: "nextain",
					naiaKey: "gw-active-session-key-1234",
					naiaUserId: "u-same",
				}),
			);
			labBalance.primeLabCredits(42);

			const authChanged = vi.fn();
			window.addEventListener("naia-web-auth-changed", authChanged);
			const fetchImpl = vi.fn<typeof fetch>(async () => makeResponse());
			try {
				const result = await reconcile!({ fetchImpl });
				expect(result).toBe("logged_out");
				expect(fetchImpl).toHaveBeenCalledWith("/api/auth/session", {
					method: "GET",
					credentials: "same-origin",
					cache: "no-store",
				});
				expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBeNull();
				expect(
					localStorage.getItem(mod.WEB_REMOTE_USER_ID_STORAGE_KEY),
				).toBeNull();
				expect(loadConfig()?.naiaKey).toBeUndefined();
				expect(mod.isWebAuthenticated()).toBe(false);
				expect(labBalance.readCachedLabCredits(60_000)).toBeNull();
				expect(authChanged).toHaveBeenCalledTimes(1);
			} finally {
				window.removeEventListener("naia-web-auth-changed", authChanged);
				mod.resetPortalSyncGuardForTests();
				localStorage.clear();
			}
		}
	});

	it("preserves key and returns valid when /api/auth/session matches current user and deduplicates in-flight calls", async () => {
		localStorage.clear();
		const mod = await import("../web-auth");
		mod.resetPortalSyncGuardForTests();
		const reconcile = (
			mod as unknown as {
				reconcileWebAuthWithPortalSession?: (opts?: {
					fetchImpl?: typeof fetch;
					force?: boolean;
				}) => Promise<string>;
			}
		).reconcileWebAuthWithPortalSession;
		expect(typeof reconcile).toBe("function");

		localStorage.setItem(
			mod.WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-active-session-key-1234",
		);
		localStorage.setItem(mod.WEB_REMOTE_USER_ID_STORAGE_KEY, "u-same");

		let resolveFetch!: (res: Response) => void;
		const fetchImpl = vi.fn<typeof fetch>(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		);
		try {
			const p1 = reconcile!({ fetchImpl });
			const p2 = reconcile!({ fetchImpl });
			expect(fetchImpl).toHaveBeenCalledTimes(1);

			resolveFetch(
				new Response(JSON.stringify({ user: { id: "u-same" } }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);
			const [r1, r2] = await Promise.all([p1, p2]);
			expect(r1).toBe("valid");
			expect(r2).toBe("valid");
			expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
				"gw-active-session-key-1234",
			);
			expect(mod.isWebAuthenticated()).toBe(true);
		} finally {
			mod.resetPortalSyncGuardForTests();
			localStorage.clear();
		}
	});

	it("switches credentials via syncWebAuthFromPortalSession({ force: true }) when /api/auth/session returns a different user id", async () => {
		localStorage.clear();
		const mod = await import("../web-auth");
		mod.resetPortalSyncGuardForTests();
		const reconcile = (
			mod as unknown as {
				reconcileWebAuthWithPortalSession?: (opts?: {
					fetchImpl?: typeof fetch;
					force?: boolean;
				}) => Promise<string>;
			}
		).reconcileWebAuthWithPortalSession;
		expect(typeof reconcile).toBe("function");

		localStorage.setItem(
			mod.WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-old-user-key-1234",
		);
		localStorage.setItem(mod.WEB_REMOTE_USER_ID_STORAGE_KEY, "u-old");

		const fetchImpl = vi.fn<typeof fetch>(async (input) => {
			if (input === "/api/auth/session") {
				return new Response(JSON.stringify({ user: { id: "u-new" } }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			if (input === "/api/gateway/web-key") {
				return new Response(
					JSON.stringify({
						key: "gw-new-user-key-5678",
						userId: "u-new",
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}
			throw new Error(`Unexpected fetch URL: ${String(input)}`);
		});

		try {
			const result = await reconcile!({ fetchImpl });
			expect(result).toBe("switched");
			expect(fetchImpl).toHaveBeenCalledWith("/api/auth/session", {
				method: "GET",
				credentials: "same-origin",
				cache: "no-store",
			});
			expect(fetchImpl).toHaveBeenCalledWith("/api/gateway/web-key", {
				method: "POST",
				credentials: "same-origin",
			});
			expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
				"gw-new-user-key-5678",
			);
			expect(localStorage.getItem(mod.WEB_REMOTE_USER_ID_STORAGE_KEY)).toBe(
				"u-new",
			);
		} finally {
			mod.resetPortalSyncGuardForTests();
			localStorage.clear();
		}
	});

	it("preserves key and returns error on 404, 429, 500, HTML fallback, or network failure (offline/local dev safety)", async () => {
		const mod = await import("../web-auth");
		const reconcile = (
			mod as unknown as {
				reconcileWebAuthWithPortalSession?: (opts?: {
					fetchImpl?: typeof fetch;
					force?: boolean;
				}) => Promise<string>;
			}
		).reconcileWebAuthWithPortalSession;
		expect(typeof reconcile).toBe("function");

		const failureFetchers: Array<typeof fetch> = [
			vi.fn<typeof fetch>(async () => new Response("Not Found", { status: 404 })),
			vi.fn<typeof fetch>(async () => new Response("Too Many Requests", { status: 429 })),
			vi.fn<typeof fetch>(async () => new Response("Internal Error", { status: 500 })),
			vi.fn<typeof fetch>(
				async () =>
					new Response("<!DOCTYPE html><html><body>SPA</body></html>", {
						status: 200,
						headers: { "content-type": "text/html" },
					}),
			),
			vi.fn<typeof fetch>(async () => {
				throw new TypeError("Failed to fetch");
			}),
		];

		for (const fetchImpl of failureFetchers) {
			localStorage.clear();
			mod.resetPortalSyncGuardForTests();
			localStorage.setItem(
				mod.WEB_REMOTE_KEY_STORAGE_KEY,
				"gw-local-dev-key-1234",
			);
			localStorage.setItem(mod.WEB_REMOTE_USER_ID_STORAGE_KEY, "u-local");
			try {
				const result = await reconcile!({ fetchImpl });
				expect(result).toBe("error");
				expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
					"gw-local-dev-key-1234",
				);
				expect(mod.isWebAuthenticated()).toBe(true);
			} finally {
				mod.resetPortalSyncGuardForTests();
				localStorage.clear();
			}
		}
	});

	it("returns skipped and preserves key in kiosk demo mode or when unauthenticated", async () => {
		localStorage.clear();
		const mod = await import("../web-auth");
		mod.resetPortalSyncGuardForTests();
		const reconcile = (
			mod as unknown as {
				reconcileWebAuthWithPortalSession?: (opts?: {
					fetchImpl?: typeof fetch;
					force?: boolean;
				}) => Promise<string>;
			}
		).reconcileWebAuthWithPortalSession;
		expect(typeof reconcile).toBe("function");

		const fetchImpl = vi.fn<typeof fetch>(async () => new Response("null", { status: 200 }));
		// Unauthenticated -> skipped
		expect(await reconcile!({ fetchImpl })).toBe("skipped");
		expect(fetchImpl).not.toHaveBeenCalled();

		// Kiosk demo mode -> skipped and key preserved
		localStorage.setItem(
			mod.WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-kiosk-demo-key-1234",
		);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		try {
			expect(await reconcile!({ fetchImpl })).toBe("skipped");
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
				"gw-kiosk-demo-key-1234",
			);
		} finally {
			vi.unstubAllEnvs();
			mod.resetPortalSyncGuardForTests();
			localStorage.clear();
		}
	});
});

describe("Capacitor mobile deep-link OAuth", () => {
	it("uses land.naia.app://auth/callback on native runtime and consumes deep-link callback URL", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const mod = await import("../web-auth");
		const win = window as unknown as { Capacitor?: unknown };
		const prevCap = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };
		try {
			const built = mod.startWebLoginRedirect({
				lang: "ko",
				state: "cap-state-123",
				navigate: () => {},
			});
			expect(built.redirectUri).toBe("land.naia.app://auth/callback");
			expect(built.url).toContain(
				encodeURIComponent("land.naia.app://auth/callback"),
			);

			const res = await mod.consumeWebAuthCallbackFromUrl(
				"land.naia.app://auth/callback#key=gw-mobile-token-999&user_id=usr-mobile-1&onboarding_complete=1&state=cap-state-123",
			);
			expect(res.handled).toBe(true);
			expect(res.ok).toBe(true);
			expect(mod.isWebAuthenticated()).toBe(true);
			expect(localStorage.getItem(mod.WEB_REMOTE_KEY_STORAGE_KEY)).toBe(
				"gw-mobile-token-999",
			);
		} finally {
			if (prevCap === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCap;
			}
			localStorage.clear();
			sessionStorage.clear();
		}
	});
});

describe("standalone loopback portal probe guard (syncWebAuthFromPortalSession)", () => {
	it("skips POST /api/gateway/web-key on bare 127.0.0.1 when no fetchImpl is injected, while *.naia.land and injected fetchImpl still fetch normally", async () => {
		const mod = await import("../web-auth");
		localStorage.clear();
		mod.resetPortalSyncGuardForTests();

		const globalFetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(new Response(JSON.stringify({ key: "gw-portal-key-123456" }), { status: 200 }));

		const origLocation = window.location;
		try {
			// 1. Bare 127.0.0.1 without fetchImpl -> skips probe cleanly (zero fetch calls)
			Object.defineProperty(window, "location", {
				configurable: true,
				value: { ...origLocation, hostname: "127.0.0.1", origin: "http://127.0.0.1:41234", pathname: "/app" },
			});
			const loopbackRes = await mod.syncWebAuthFromPortalSession();
			expect(loopbackRes).toEqual({ ok: false, status: "unauthenticated" });
			expect(globalFetchSpy).not.toHaveBeenCalled();

			// 2. Explicit injected fetchImpl still works even on 127.0.0.1
			mod.resetPortalSyncGuardForTests();
			const injectedFetch = vi.fn().mockResolvedValue(
				new Response(null, { status: 401 }),
			);
			const injectedRes = await mod.syncWebAuthFromPortalSession({ fetchImpl: injectedFetch });
			expect(injectedRes).toEqual({ ok: false, status: "unauthenticated" });
			expect(injectedFetch).toHaveBeenCalledTimes(1);

			// 3. Hosted *.naia.land without fetchImpl still fetches /api/gateway/web-key normally
			mod.resetPortalSyncGuardForTests();
			Object.defineProperty(window, "location", {
				configurable: true,
				value: { ...origLocation, hostname: "dev.naia.land", origin: "https://dev.naia.land", pathname: "/app" },
			});
			globalFetchSpy.mockResolvedValueOnce(new Response(null, { status: 401 }));
			const hostedRes = await mod.syncWebAuthFromPortalSession();
			expect(hostedRes).toEqual({ ok: false, status: "unauthenticated" });
			expect(globalFetchSpy).toHaveBeenCalledTimes(1);
			expect(globalFetchSpy).toHaveBeenCalledWith(
				mod.PORTAL_WEB_KEY_ENDPOINT,
				expect.objectContaining({ method: "POST", credentials: "same-origin" }),
			);
		} finally {
			Object.defineProperty(window, "location", {
				configurable: true,
				value: origLocation,
			});
			mod.resetPortalSyncGuardForTests();
			localStorage.clear();
			vi.restoreAllMocks();
		}
	});
});
