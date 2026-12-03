// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MacSafariNotice } from "../MacSafariNotice";
import { setLocale } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { isWebMode } from "../../lib/web-runtime/web-assets";

vi.mock("../../lib/kiosk-demo/flag", () => ({
	isKioskDemo: vi.fn(() => false),
}));
vi.mock("../../lib/web-runtime/web-assets", () => ({
	isWebMode: vi.fn(() => true),
}));

const MAC_SAFARI_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
const IPHONE_SAFARI_UA =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";

function mockNavigator(
	userAgent: string,
	platform: string,
	maxTouchPoints: number,
) {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
	vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
	Object.defineProperty(navigator, "maxTouchPoints", {
		configurable: true,
		value: maxTouchPoints,
	});
}

afterEach(() => {
	cleanup();
	sessionStorage.clear();
	vi.restoreAllMocks();
	vi.mocked(isKioskDemo).mockReturnValue(false);
	vi.mocked(isWebMode).mockReturnValue(true);
});

describe("Mac Safari notice rendering", () => {
	it("only renders in the regular web runtime and supplies translated, accessible copy", async () => {
		mockNavigator(MAC_SAFARI_UA, "MacIntel", 0);
		await setLocale("en");
		const view = render(<MacSafariNotice />);
		expect(
			screen.getByText(
				"Some features like avatars may not display properly in Safari. Please open Naia in Chrome.",
			),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Get Chrome" })).toHaveAttribute(
			"href",
			"https://www.google.com/chrome/",
		);
		await setLocale("ko");
		view.rerender(<MacSafariNotice />);
		expect(
			screen.getByText(
				"Safari에서는 아바타 등 일부 기능이 제한될 수 있어요. Chrome으로 나이아를 열어 주세요.",
			),
		).toBeInTheDocument();
		vi.mocked(isKioskDemo).mockReturnValue(true);
		view.rerender(<MacSafariNotice />);
		expect(screen.queryByTestId("mac-safari-notice")).toBeNull();
		vi.mocked(isKioskDemo).mockReturnValue(false);
		vi.mocked(isWebMode).mockReturnValue(false);
		view.rerender(<MacSafariNotice />);
		expect(screen.queryByTestId("mac-safari-notice")).toBeNull();
	});

	it("renders on iOS and iPadOS Safari as well as macOS Safari", async () => {
		await setLocale("ko");
		mockNavigator(IPHONE_SAFARI_UA, "iPhone", 5);
		const view = render(<MacSafariNotice />);
		expect(screen.getByTestId("mac-safari-notice")).toBeInTheDocument();

		view.unmount();
		mockNavigator(MAC_SAFARI_UA, "MacIntel", 5);
		render(<MacSafariNotice />);
		expect(screen.getByTestId("mac-safari-notice")).toBeInTheDocument();
	});

	it("dismisses on close button click, persists in sessionStorage, and tolerates storage errors", async () => {
		await setLocale("ko");
		mockNavigator(MAC_SAFARI_UA, "MacIntel", 0);
		const view = render(<MacSafariNotice reserveMenuSpace />);
		const dismiss = screen.getByTestId("mac-safari-notice-dismiss");
		expect(dismiss).toHaveAttribute("aria-label", "닫기");

		fireEvent.click(dismiss);
		expect(screen.queryByTestId("mac-safari-notice")).toBeNull();
		expect(sessionStorage.getItem("naia.safariNotice.dismissed")).toBe("1");

		// Stays hidden across remounts in the same session
		view.unmount();
		render(<MacSafariNotice />);
		expect(screen.queryByTestId("mac-safari-notice")).toBeNull();

		// Still dismisses in memory if sessionStorage throws
		sessionStorage.clear();
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(() => {
				throw new Error("QuotaExceededError");
			});
		render(<MacSafariNotice />);
		fireEvent.click(screen.getByTestId("mac-safari-notice-dismiss"));
		expect(screen.queryByTestId("mac-safari-notice")).toBeNull();
		setItemSpy.mockRestore();
	});

	it("keeps showMacSafariNotice enabled after login in App.tsx", () => {
		const appSource = readFileSync(resolve(__dirname, "../../App.tsx"), "utf8");
		expect(appSource).toContain("showMacSafariNotice={true}");
		expect(appSource).not.toContain("showMacSafariNotice={!webAuthenticated}");
	});

	it("does not use stale Mac-only wording in macSafari.title across any locale", () => {
		const localesDir = resolve(__dirname, "../../lib/locales");
		const localeFiles = readdirSync(localesDir).filter((file) =>
			/^[a-z]{2}\.ts$/.test(file),
		);
		expect(localeFiles.length).toBeGreaterThanOrEqual(14);
		for (const file of localeFiles) {
			const content = readFileSync(resolve(localesDir, file), "utf8");
			const match = content.match(/"macSafari\.title":\s*"([^"]+)"/);
			expect(match, `${file} should define macSafari.title`).not.toBeNull();
			expect(
				match?.[1],
				`${file} should not restrict macSafari.title to Mac`,
			).not.toContain("On Mac");
		}
	});
});
