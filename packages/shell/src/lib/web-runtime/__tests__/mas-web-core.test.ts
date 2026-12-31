// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildDesktopOAuthLoginParams,
	isDesktopWebCore,
	isMasWebCore,
	setDesktopWebCoreForTests,
	setMasWebCoreForTests,
	usesWebAgentCore,
} from "../mas-web-core";
import { setWebAssetsModeForTests } from "../web-assets";

describe("mas-web-core (#11 Desktop WebCore vs MAS Sandbox)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(null);
		setMasWebCoreForTests(null);
		setDesktopWebCoreForTests(null);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		setWebAssetsModeForTests(null);
		setMasWebCoreForTests(null);
		setDesktopWebCoreForTests(null);
	});

	it("separates isDesktopWebCore() from MAS sandbox while unifying usesWebAgentCore()", () => {
		setWebAssetsModeForTests(false);
		vi.stubEnv("VITE_NAIA_MAS_WEB_CORE", "0");
		vi.stubEnv("VITE_NAIA_DESKTOP_WEB_CORE", "0");
		expect(isMasWebCore()).toBe(false);
		expect(isDesktopWebCore()).toBe(false);
		expect(usesWebAgentCore()).toBe(false);

		// General PC Desktop WebCore (VITE_NAIA_DESKTOP_WEB_CORE=1 or true)
		vi.stubEnv("VITE_NAIA_DESKTOP_WEB_CORE", "1");
		expect(isMasWebCore()).toBe(false);
		expect(isDesktopWebCore()).toBe(true);
		expect(usesWebAgentCore()).toBe(true);

		vi.stubEnv("VITE_NAIA_DESKTOP_WEB_CORE", "true");
		expect(isMasWebCore()).toBe(false);
		expect(isDesktopWebCore()).toBe(true);
		expect(usesWebAgentCore()).toBe(true);

		// MAS App Sandbox implies isDesktopWebCore() && usesWebAgentCore()
		vi.stubEnv("VITE_NAIA_DESKTOP_WEB_CORE", "0");
		vi.stubEnv("VITE_NAIA_MAS_WEB_CORE", "1");
		expect(isMasWebCore()).toBe(true);
		expect(isDesktopWebCore()).toBe(true);
		expect(usesWebAgentCore()).toBe(true);

		// Web mode overrides both desktop flags
		setWebAssetsModeForTests(true);
		expect(isMasWebCore()).toBe(false);
		expect(isDesktopWebCore()).toBe(false);
		expect(usesWebAgentCore()).toBe(true);
	});

	it("preserves loopback redirect_uri on general PC Desktop WebCore and omits it only in MAS", () => {
		const callbackUrl = "http://127.0.0.1:18792/auth/callback";
		setWebAssetsModeForTests(false);
		setMasWebCoreForTests(false);
		setDesktopWebCoreForTests(true);

		const pcParams = buildDesktopOAuthLoginParams({
			state: "st-pc",
			callbackUrl,
		});
		expect(pcParams.get("redirect_uri")).toBe(callbackUrl);
		expect(pcParams.get("state")).toBe("st-pc");

		setMasWebCoreForTests(true);
		const masParams = buildDesktopOAuthLoginParams({
			state: "st-mas",
			callbackUrl,
		});
		expect(masParams.has("redirect_uri")).toBe(false);
		expect(masParams.get("state")).toBe("st-mas");
	});
});
