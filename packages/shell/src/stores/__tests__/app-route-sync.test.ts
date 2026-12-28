// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	setDesktopWebCoreForTests,
	setWebAssetsModeForTests,
} from "../../lib/web-runtime/web-assets";
import { resolveInitialAppFromLocation, useAppStore } from "../app";

describe("app route sync (/app/settings & /app/local-bridge)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		setDesktopWebCoreForTests(false);
		window.history.replaceState(null, "", "/app");
		useAppStore.setState({ activeApp: null, activatedApps: [], closedApps: [] });
	});

	afterEach(() => {
		setWebAssetsModeForTests(false);
		setDesktopWebCoreForTests(false);
		window.history.replaceState(null, "", "/");
		useAppStore.setState({ activeApp: null, activatedApps: [], closedApps: [] });
	});

	it("maps /app/settings, /settings, /app/local-bridge, and /local-bridge cleanly", () => {
		expect(resolveInitialAppFromLocation("/app/settings")).toBe("settings");
		expect(resolveInitialAppFromLocation("/app/settings/")).toBe("settings");
		expect(resolveInitialAppFromLocation("/settings")).toBe("settings");
		expect(resolveInitialAppFromLocation("/settings/")).toBe("settings");
		expect(resolveInitialAppFromLocation("/app/local-bridge")).toBe(
			"local-bridge",
		);
		expect(resolveInitialAppFromLocation("/app/local-bridge/")).toBe(
			"local-bridge",
		);
		expect(resolveInitialAppFromLocation("/local-bridge")).toBe("local-bridge");
		expect(resolveInitialAppFromLocation("/local-bridge/")).toBe("local-bridge");
		expect(resolveInitialAppFromLocation("/app")).toBeNull();
		expect(resolveInitialAppFromLocation("/app/")).toBeNull();
		expect(resolveInitialAppFromLocation("/")).toBeNull();
		expect(resolveInitialAppFromLocation("/app/other-user")).toBeNull();
	});

	it("restores activeApp on reload/direct open and transitions cleanly on popstate", () => {
		const syncFromLocation = () => {
			const next = resolveInitialAppFromLocation(window.location.pathname);
			if (useAppStore.getState().activeApp !== next) {
				useAppStore.getState().setActiveApp(next);
			}
		};
		window.addEventListener("popstate", syncFromLocation);
		try {
			// Direct open / reload at /app/settings
			window.history.replaceState(null, "", "/app/settings");
			expect(resolveInitialAppFromLocation()).toBe("settings");
			syncFromLocation();
			expect(useAppStore.getState().activeApp).toBe("settings");

			// Direct open / reload at /app/local-bridge
			window.history.replaceState(null, "", "/app/local-bridge");
			window.dispatchEvent(new PopStateEvent("popstate"));
			expect(useAppStore.getState().activeApp).toBe("local-bridge");

			// Back to /app
			window.history.replaceState(null, "", "/app");
			window.dispatchEvent(new PopStateEvent("popstate"));
			expect(useAppStore.getState().activeApp).toBeNull();

			// Forward to /app/settings/
			window.history.replaceState(null, "", "/app/settings/");
			window.dispatchEvent(new PopStateEvent("popstate"));
			expect(useAppStore.getState().activeApp).toBe("settings");
		} finally {
			window.removeEventListener("popstate", syncFromLocation);
		}
	});
});
