import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import capacitorConfig from "../../../../capacitor.config";
import {
	MOBILE_OAUTH_REDIRECT_URL,
	getMobileBridgeTransportPolicy,
	isCapacitorNativeRuntime,
	isMobileOnDeviceLlmAllowed,
	registerMobileBackButtonHandler,
	resolveMobileOAuthRedirectUrl,
} from "../capacitor-runtime";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../../..");
const SHELL_ROOT = resolve(REPO_ROOT, "packages/shell");

describe("capacitor-runtime", () => {
	describe("isCapacitorNativeRuntime", () => {
		it("returns false for undefined, empty, or non-native windows without throwing", () => {
			expect(isCapacitorNativeRuntime(undefined)).toBe(false);
			expect(isCapacitorNativeRuntime(null)).toBe(false);
			expect(isCapacitorNativeRuntime({})).toBe(false);
			expect(isCapacitorNativeRuntime({ Capacitor: {} })).toBe(false);
			expect(
				isCapacitorNativeRuntime({
					Capacitor: { isNativePlatform: () => false },
				}),
			).toBe(false);
		});

		it("returns false when isNativePlatform throws or returns non-boolean truthy value", () => {
			expect(
				isCapacitorNativeRuntime({
					Capacitor: {
						isNativePlatform: () => {
							throw new Error("bridge unavailable");
						},
					},
				}),
			).toBe(false);
			expect(
				isCapacitorNativeRuntime({
					Capacitor: {
						isNativePlatform: () => "true" as unknown as boolean,
					},
				}),
			).toBe(false);
		});

		it("returns true only when Capacitor.isNativePlatform() returns true", () => {
			expect(
				isCapacitorNativeRuntime({
					Capacitor: { isNativePlatform: () => true },
				}),
			).toBe(true);
		});
	});

	describe("isMobileOnDeviceLlmAllowed", () => {
		it("returns false in Capacitor native runtime, true on web/desktop/null/undefined", () => {
			expect(
				isMobileOnDeviceLlmAllowed({
					Capacitor: { isNativePlatform: () => true },
				}),
			).toBe(false);
			expect(isMobileOnDeviceLlmAllowed({})).toBe(true);
			expect(
				isMobileOnDeviceLlmAllowed({
					Capacitor: { isNativePlatform: () => false },
				}),
			).toBe(true);
			expect(isMobileOnDeviceLlmAllowed(null)).toBe(true);
			expect(isMobileOnDeviceLlmAllowed(undefined)).toBe(true);
			expect(isMobileOnDeviceLlmAllowed()).toBe(true);
		});
	});

	describe("getMobileBridgeTransportPolicy", () => {
		it("disables local loopback sidecar and requires remote WSS relay in Capacitor native runtime", () => {
			const policy = getMobileBridgeTransportPolicy({
				Capacitor: { isNativePlatform: () => true },
			});
			expect(policy).toEqual({
				allowLocalLoopbackSidecar: false,
				requireRemoteRelay: true,
			});
		});

		it("preserves desktop/web transport policy outside Capacitor native runtime", () => {
			expect(getMobileBridgeTransportPolicy({})).toEqual({
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			});
			expect(
				getMobileBridgeTransportPolicy({
					Capacitor: { isNativePlatform: () => false },
				}),
			).toEqual({
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			});
		});
	});

	describe("resolveMobileOAuthRedirectUrl", () => {
		it("returns custom app scheme callback URL in native runtime", () => {
			expect(MOBILE_OAUTH_REDIRECT_URL).toBe("land.naia.app://auth/callback");
			expect(resolveMobileOAuthRedirectUrl("https://localhost", true)).toBe(
				"land.naia.app://auth/callback",
			);
			expect(resolveMobileOAuthRedirectUrl("https://www.naia.land", true)).toBe(
				"land.naia.app://auth/callback",
			);
		});

		it("returns normalized HTTPS callback URL for valid HTTPS origins in non-native runtime", () => {
			expect(
				resolveMobileOAuthRedirectUrl("https://www.naia.land", false),
			).toBe("https://www.naia.land/auth/callback");
			expect(
				resolveMobileOAuthRedirectUrl("https://dev.naia.land/app?foo=1", false),
			).toBe("https://dev.naia.land/auth/callback");
		});

		it.each([
			"http://www.naia.land",
			"http://127.0.0.1:18792",
			"javascript:alert(1)",
			"data:text/html,<script>alert(1)</script>",
			"file:///etc/passwd",
			"evil://auth/callback",
			"land.naia.app://auth/callback",
			"https://user:pass@www.naia.land",
			"",
			"not-a-valid-url",
		])("fails closed for non-HTTPS or arbitrary scheme origin %j", (origin) => {
			expect(() => resolveMobileOAuthRedirectUrl(origin, false)).toThrow();
		});
	});

	describe("registerMobileBackButtonHandler", () => {
		it("returns a safe no-op cleanup outside Capacitor native runtime", () => {
			const onBack = vi.fn();
			const cleanup = registerMobileBackButtonHandler(onBack, {});
			expect(() => cleanup()).not.toThrow();
			expect(onBack).not.toHaveBeenCalled();
		});

		it("registers and removes backButton listener when Capacitor App plugin is available", async () => {
			const remove = vi.fn();
			const holder: {
				cb: ((event: { canGoBack?: boolean }) => void) | null;
			} = { cb: null };
			const addListener = vi.fn(
				(_eventName: string, cb: (event: { canGoBack?: boolean }) => void) => {
					holder.cb = cb;
					return Promise.resolve({ remove });
				},
			);
			const onBack = vi.fn();
			const cleanup = registerMobileBackButtonHandler(onBack, {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: { App: { addListener } },
				},
			});
			expect(addListener).toHaveBeenCalledWith(
				"backButton",
				expect.any(Function),
			);
			holder.cb?.({ canGoBack: true });
			expect(onBack).toHaveBeenCalledWith({ canGoBack: true });
			cleanup();
			await Promise.resolve();
			expect(remove).toHaveBeenCalledTimes(1);
		});

		it("removes listener immediately if cleanup runs before addListener resolves", async () => {
			const remove = vi.fn();
			const deferred: {
				resolve: ((h: { remove: () => void }) => void) | null;
			} = { resolve: null };
			const addListener = vi.fn(
				() =>
					new Promise<{ remove: () => void }>((resolvePromise) => {
						deferred.resolve = resolvePromise;
					}),
			);
			const cleanup = registerMobileBackButtonHandler(vi.fn(), {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: { App: { addListener } },
				},
			});
			cleanup();
			deferred.resolve?.({ remove });
			await Promise.resolve();
			expect(remove).toHaveBeenCalledTimes(1);
		});
	});
});

describe("capacitor.config.ts contract", () => {
	it("defines expected Android app identity, dist-web dir, HTTPS scheme, and safe allowNavigation", () => {
		expect(capacitorConfig.appId).toBe("land.naia.app");
		expect(capacitorConfig.appName).toBe("Naia");
		expect(capacitorConfig.webDir).toBe("dist-web");
		expect(capacitorConfig.server?.androidScheme).toBe("https");
		expect(capacitorConfig.server?.allowNavigation).toEqual([
			"www.naia.land",
			"dev.naia.land",
			"api.naia.land",
			"api-dev.naia.land",
		]);
		expect(capacitorConfig.android?.allowMixedContent).toBe(false);
	});

	it("does not pollute packages/shell/package.json with Capacitor native dependencies", () => {
		const pkg = JSON.parse(
			readFileSync(resolve(SHELL_ROOT, "package.json"), "utf8"),
		) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};
		const allDeps = [
			...Object.keys(pkg.dependencies ?? {}),
			...Object.keys(pkg.devDependencies ?? {}),
		];
		expect(allDeps.filter((name) => name.startsWith("@capacitor/"))).toEqual(
			[],
		);
	});
});

describe(".github/workflows/build-mobile.yml contract", () => {
	it("contains workflow_dispatch instance choice, Java 21/Android SDK/Node 22/pnpm, cap sync, assembleDebug, smoke check, and APK artifact upload", () => {
		const workflow = readFileSync(
			resolve(REPO_ROOT, ".github/workflows/build-mobile.yml"),
			"utf8",
		);
		expect(workflow).toMatch(/workflow_dispatch:/);
		expect(workflow).toMatch(/instance:/);
		expect(workflow).toMatch(/default:\s*dev/);
		expect(workflow).toMatch(/runs-on:\s*ubuntu-latest/);
		expect(workflow).toMatch(/java-version:\s*["']?21["']?/);
		expect(workflow).toMatch(/setup-android/);
		expect(workflow).toMatch(/node-version:\s*["']?22/);
		expect(workflow).toMatch(/pnpm\/action-setup/);
		expect(workflow).toMatch(/build:web|vite build --mode web/);
		expect(workflow).toMatch(/cap add android/);
		expect(workflow).toMatch(/cap sync android/);
		expect(workflow).toMatch(/\.\/gradlew\s+(?:\S+\s+)*assembleDebug/);
		expect(workflow).toMatch(/upload-artifact/);
		expect(workflow).toMatch(/Naia-mobile-.*-debug\.apk/);
		expect(workflow).toMatch(/AndroidManifest\.xml/);
	});
});
