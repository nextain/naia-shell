import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_MOBILE_OAUTH_CALLBACK_URL,
	getCapacitorPlatform,
	getMobileBridgeTransportPolicy,
	isCapacitorNativeRuntime,
	registerMobileBackButtonHandler,
	registerMobileDeepLinkHandler,
	resolveMobileOAuthRedirectUrl,
} from "../src/runtime.js";

describe("capacitor-native-bridge runtime", () => {
	describe("isCapacitorNativeRuntime & getCapacitorPlatform", () => {
		it("returns false and web for undefined, empty, or throwing Capacitor globals", () => {
			expect(isCapacitorNativeRuntime(undefined)).toBe(false);
			expect(isCapacitorNativeRuntime(null)).toBe(false);
			expect(isCapacitorNativeRuntime({})).toBe(false);
			expect(
				isCapacitorNativeRuntime({
					Capacitor: {
						isNativePlatform: () => {
							throw new Error("boom");
						},
					},
				}),
			).toBe(false);

			expect(getCapacitorPlatform(undefined)).toBe("web");
			expect(getCapacitorPlatform({})).toBe("web");
			expect(
				getCapacitorPlatform({
					Capacitor: {
						getPlatform: () => {
							throw new Error("boom");
						},
					},
				}),
			).toBe("web");
			expect(
				getCapacitorPlatform({
					Capacitor: { getPlatform: () => "electron" },
				}),
			).toBe("web");
		});

		it("detects native android and ios platforms accurately", () => {
			expect(
				isCapacitorNativeRuntime({
					Capacitor: { isNativePlatform: () => true },
				}),
			).toBe(true);
			expect(
				getCapacitorPlatform({
					Capacitor: { getPlatform: () => "android" },
				}),
			).toBe("android");
			expect(
				getCapacitorPlatform({
					Capacitor: { getPlatform: () => "ios" },
				}),
			).toBe("ios");
		});
	});

	describe("getMobileBridgeTransportPolicy", () => {
		it("disables loopback sidecar and requires remote relay in native runtime", () => {
			expect(
				getMobileBridgeTransportPolicy({
					Capacitor: { isNativePlatform: () => true },
				}),
			).toEqual({
				allowLocalLoopbackSidecar: false,
				requireRemoteRelay: true,
			});
		});

		it("allows loopback sidecar outside native runtime", () => {
			expect(getMobileBridgeTransportPolicy({})).toEqual({
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			});
		});
	});

	describe("resolveMobileOAuthRedirectUrl", () => {
		it("supports default and custom app schemes for native runtimes", () => {
			expect(DEFAULT_MOBILE_OAUTH_CALLBACK_URL).toBe(
				"land.naia.app://auth/callback",
			);
			expect(resolveMobileOAuthRedirectUrl("https://www.naia.land", true)).toBe(
				"land.naia.app://auth/callback",
			);
			expect(
				resolveMobileOAuthRedirectUrl(
					"https://word.naia.land",
					true,
					"land.naia.word://auth/callback",
				),
			).toBe("land.naia.word://auth/callback");
			expect(
				resolveMobileOAuthRedirectUrl(
					"https://team.naia.io",
					true,
					"io.naia.team://auth/callback",
				),
			).toBe("io.naia.team://auth/callback");
		});

		it("rejects malformed oauthCallbackUrl fail-closed", () => {
			for (const bad of [
				"javascript://auth/callback?x=1",
				"land.naia.app://evil/callback",
				"UPPER://auth/callback",
				"https://www.naia.land/auth/callback",
				"",
			]) {
				expect(() =>
					resolveMobileOAuthRedirectUrl("https://www.naia.land", true, bad),
				).toThrow();
			}
		});

		it("resolves HTTPS origin for non-native runtimes and blocks non-HTTPS / credentials", () => {
			expect(
				resolveMobileOAuthRedirectUrl("https://www.naia.land/app", false),
			).toBe("https://www.naia.land/auth/callback");

			for (const bad of [
				"http://www.naia.land",
				"javascript:alert(1)",
				"file:///etc/passwd",
				"https://user:pass@www.naia.land",
				"",
				"not-a-url",
			]) {
				expect(() => resolveMobileOAuthRedirectUrl(bad, false)).toThrow();
			}
		});
	});

	describe("backButton & deepLink handlers", () => {
		it("registers and cleans up backButton handler", async () => {
			const remove = vi.fn();
			let cb: ((ev: { canGoBack?: boolean }) => void) | undefined;
			const onBack = vi.fn();
			const cleanup = registerMobileBackButtonHandler(onBack, {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						App: {
							addListener: (_name, listener) => {
								cb = listener;
								return Promise.resolve({ remove });
							},
						},
					},
				},
			});
			cb?.({ canGoBack: false });
			expect(onBack).toHaveBeenCalledWith({ canGoBack: false });
			cleanup();
			await Promise.resolve();
			expect(remove).toHaveBeenCalledTimes(1);
		});

		it("handles cold-start getLaunchUrl and live appUrlOpen with deduplication", async () => {
			const remove = vi.fn();
			let cb: ((ev: { url?: string }) => void) | undefined;
			const onUrl = vi.fn();
			const cleanup = registerMobileDeepLinkHandler(onUrl, {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						App: {
							addListener: (_name, listener) => {
								cb = listener;
								return { remove };
							},
							getLaunchUrl: async () => ({
								url: "io.naia.team://auth/callback?code=abc",
							}),
						},
					},
				},
			});
			await Promise.resolve();
			expect(onUrl).toHaveBeenCalledTimes(1);
			expect(onUrl).toHaveBeenCalledWith(
				"io.naia.team://auth/callback?code=abc",
			);

			// Duplicate URL is deduplicated
			cb?.({ url: "io.naia.team://auth/callback?code=abc" });
			expect(onUrl).toHaveBeenCalledTimes(1);

			// New URL is delivered
			cb?.({ url: "io.naia.team://auth/callback?code=def" });
			expect(onUrl).toHaveBeenCalledTimes(2);

			cleanup();
			expect(remove).toHaveBeenCalledTimes(1);
		});
	});
});
