// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUnifiedAppRouteSync } from "../../lib/web-runtime/unified-app-route-sync";
import {
	setDesktopWebCoreForTests,
	setWebAssetsModeForTests,
} from "../../lib/web-runtime/web-assets";
import { resolveInitialAppFromLocation, useAppStore } from "../app";

function RouteSyncHarness() {
	const activeApp = useAppStore((s) => s.activeApp);
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	useUnifiedAppRouteSync(activeApp, setActiveApp);
	return <div data-testid="active-app">{activeApp ?? "home"}</div>;
}

describe("useUnifiedAppRouteSync (/app, /app/settings, /app/local-bridge)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		setDesktopWebCoreForTests(false);
		window.history.replaceState(null, "", "/app");
		useAppStore.setState({ activeApp: null, activatedApps: [], closedApps: [] });
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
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

	it("pushes history entries on user navigation and restores activeApp via real history.back() and history.forward()", async () => {
		const pushSpy = vi.spyOn(window.history, "pushState");
		render(<RouteSyncHarness />);

		expect(window.location.pathname).toBe("/app");
		expect(useAppStore.getState().activeApp).toBeNull();
		expect(pushSpy).toHaveBeenCalledTimes(0);

		const initialLen = window.history.length;

		// 1. /app -> /app/settings
		act(() => {
			useAppStore.getState().setActiveApp("settings");
		});
		expect(window.location.pathname).toBe("/app/settings");
		expect(pushSpy).toHaveBeenCalledTimes(1);
		expect(window.history.length).toBe(initialLen + 1);

		// 2. /app/settings -> /app/local-bridge
		act(() => {
			useAppStore.getState().setActiveApp("local-bridge");
		});
		expect(window.location.pathname).toBe("/app/local-bridge");
		expect(pushSpy).toHaveBeenCalledTimes(2);
		expect(window.history.length).toBe(initialLen + 2);

		// 3. Real browser Back -> /app/settings (no duplicate pushState)
		act(() => {
			window.history.back();
		});
		await waitFor(() => {
			expect(window.location.pathname).toBe("/app/settings");
			expect(useAppStore.getState().activeApp).toBe("settings");
		});
		expect(pushSpy).toHaveBeenCalledTimes(2);

		// 4. Real browser Back again -> /app (activeApp === null, no duplicate pushState)
		act(() => {
			window.history.back();
		});
		await waitFor(() => {
			expect(window.location.pathname).toBe("/app");
			expect(useAppStore.getState().activeApp).toBeNull();
		});
		expect(pushSpy).toHaveBeenCalledTimes(2);

		// 5. Real browser Forward -> /app/settings (no duplicate pushState)
		act(() => {
			window.history.forward();
		});
		await waitFor(() => {
			expect(window.location.pathname).toBe("/app/settings");
			expect(useAppStore.getState().activeApp).toBe("settings");
		});
		expect(pushSpy).toHaveBeenCalledTimes(2);
	});

	it("restores activeApp on initial mount at /app/settings and /app/local-bridge without pushing extra entries", () => {
		const pushSpy = vi.spyOn(window.history, "pushState");

		window.history.replaceState(null, "", "/app/settings");
		const first = render(<RouteSyncHarness />);
		expect(useAppStore.getState().activeApp).toBe("settings");
		expect(window.location.pathname).toBe("/app/settings");
		expect(pushSpy).toHaveBeenCalledTimes(0);
		first.unmount();

		useAppStore.setState({ activeApp: null, activatedApps: [], closedApps: [] });
		window.history.replaceState(null, "", "/app/local-bridge");
		render(<RouteSyncHarness />);
		expect(useAppStore.getState().activeApp).toBe("local-bridge");
		expect(window.location.pathname).toBe("/app/local-bridge");
		expect(pushSpy).toHaveBeenCalledTimes(0);
	});
});
