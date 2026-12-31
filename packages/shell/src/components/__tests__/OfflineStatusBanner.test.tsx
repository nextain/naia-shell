// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	initOfflineFirstBoot,
	resetEmbeddedBootPlan,
} from "../../lib/mobile/embedded-boot";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { OfflineStatusBanner } from "../OfflineStatusBanner";

const testState = vi.hoisted(() => ({ kioskDemoFlag: false }));
vi.mock("../../lib/kiosk-demo/flag", () => ({
	isKioskDemo: () => testState.kioskDemoFlag,
}));

function setNavigatorOnline(value: boolean): void {
	Object.defineProperty(navigator, "onLine", {
		configurable: true,
		value,
	});
}

describe("OfflineStatusBanner", () => {
	beforeEach(() => {
		testState.kioskDemoFlag = false;
		setWebAssetsModeForTests(false);
		setNavigatorOnline(true);
		resetEmbeddedBootPlan();
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		resetEmbeddedBootPlan();
		setNavigatorOnline(true);
	});

	it("stays hidden when browser is online and renders on offline event", () => {
		render(<OfflineStatusBanner reserveMenuSpace />);
		expect(screen.queryByTestId("offline-status-banner")).toBeNull();

		act(() => {
			setNavigatorOnline(false);
			window.dispatchEvent(new Event("offline"));
		});

		const banner = screen.getByTestId("offline-status-banner");
		expect(banner.getAttribute("role")).toBe("status");
		expect(banner.getAttribute("aria-live")).toBe("polite");
	});

	it("renders immediately when initial navigator.onLine is false", () => {
		setNavigatorOnline(false);
		render(<OfflineStatusBanner reserveMenuSpace />);
		expect(screen.getByTestId("offline-status-banner")).toBeTruthy();
	});

	it("exposes CSS-class mobile clearance markup, content container, and action/dismiss buttons", () => {
		setNavigatorOnline(false);
		const { rerender } = render(<OfflineStatusBanner reserveMenuSpace />);

		const banner = screen.getByTestId("offline-status-banner");
		expect(banner.getAttribute("class")).toBe(
			"offline-status-banner offline-status-banner--reserve-menu",
		);
		expect(screen.getByTestId("offline-status-banner-content")).toBeTruthy();
		expect(
			screen.getByTestId("offline-status-banner-open-bridge"),
		).toBeTruthy();
		expect(screen.getByTestId("offline-status-banner-dismiss")).toBeTruthy();

		rerender(<OfflineStatusBanner reserveMenuSpace={false} />);
		expect(
			screen.getByTestId("offline-status-banner").getAttribute("class"),
		).toBe("offline-status-banner");
	});

	it("dismisses on click, auto-hides on online, and re-arms on next offline transition", () => {
		setNavigatorOnline(false);
		render(<OfflineStatusBanner reserveMenuSpace />);
		expect(screen.getByTestId("offline-status-banner")).toBeTruthy();

		fireEvent.click(screen.getByTestId("offline-status-banner-dismiss"));
		expect(screen.queryByTestId("offline-status-banner")).toBeNull();

		// Going online resets dismissed state; next offline transition shows banner again.
		act(() => {
			setNavigatorOnline(true);
			window.dispatchEvent(new Event("online"));
		});
		expect(screen.queryByTestId("offline-status-banner")).toBeNull();

		act(() => {
			setNavigatorOnline(false);
			window.dispatchEvent(new Event("offline"));
		});
		expect(screen.getByTestId("offline-status-banner")).toBeTruthy();

		// Auto-hides immediately when back online.
		act(() => {
			setNavigatorOnline(true);
			window.dispatchEvent(new Event("online"));
		});
		expect(screen.queryByTestId("offline-status-banner")).toBeNull();
	});

	it("invokes onOpenLocalBridge when action button is clicked", () => {
		setNavigatorOnline(false);
		const onOpenLocalBridge = vi.fn();
		render(
			<OfflineStatusBanner
				reserveMenuSpace
				onOpenLocalBridge={onOpenLocalBridge}
			/>,
		);

		fireEvent.click(screen.getByTestId("offline-status-banner-open-bridge"));
		expect(onOpenLocalBridge).toHaveBeenCalledTimes(1);
	});

	it("is suppressed in kiosk demo mode even when offline", () => {
		testState.kioskDemoFlag = true;
		setNavigatorOnline(false);
		render(<OfflineStatusBanner reserveMenuSpace />);
		expect(screen.queryByTestId("offline-status-banner")).toBeNull();
	});

	it("reactively subscribes to embedded boot plan updates", async () => {
		setNavigatorOnline(false);
		render(<OfflineStatusBanner reserveMenuSpace />);
		expect(
			screen
				.getByTestId("offline-status-banner")
				.getAttribute("data-offline-embedded"),
		).toBe("false");

		await act(async () => {
			await initOfflineFirstBoot({
				isOnline: false,
				fetchImpl: async () =>
					new Response(
						JSON.stringify({
							manifestVersion: 1,
							shellVersion: "0.2.6",
							releaseTag: "web-v0.2.6",
							gitSha: "0123456789abcdef0123456789abcdef01234567",
							builtAt: "2026-12-31T00:00:00Z",
							target: "web",
							bridgeProtocolVersion: 1,
							minBridgeVersion: "2.0.0",
							stateSchemaVersion: 1,
							offlineCapable: true,
							indexSha256: "a".repeat(64),
							assetCount: 4,
						}),
						{
							status: 200,
							headers: { "content-type": "application/json" },
						},
					),
			});
		});

		expect(
			screen
				.getByTestId("offline-status-banner")
				.getAttribute("data-offline-embedded"),
		).toBe("true");
	});
});
