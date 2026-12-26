// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { SettingsTab } from "../SettingsTab";

const { mockInvoke } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
	save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn(),
	openUrl: vi.fn(),
}));

const TABS = [
	"profile",
	"persona",
	"avatar",
	"voice",
	"brain",
	"memory",
	"knowledge",
	"general",
] as const;

function clickTab(tab: string) {
	const btn = document.querySelector<HTMLButtonElement>(
		`[data-settings-tab="${tab}"]`,
	);
	expect(btn, `tab button ${tab}`).not.toBeNull();
	fireEvent.click(btn as HTMLButtonElement);
}

describe("SettingsTab redesign 1219 (FR-WEB-SETTINGS-REDESIGN-1219.1/2)", () => {
	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
		useAppStore.getState().setActiveApp(null);
		useAppStore.getState().setRequestedSettingsTab(null);
		useAppStore.getState().setRequestedReturnApp(null);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("keeps every existing tab id with grouped icon nav, title and close", () => {
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		expect(screen.getByText("설정")).toBeTruthy();
		for (const tab of TABS) {
			expect(
				document.querySelector(`[data-settings-tab="${tab}"]`),
				`tab ${tab}`,
			).not.toBeNull();
		}
		const tabs = [...document.querySelectorAll("[data-settings-tab]")].map(
			(element) => element.getAttribute("data-settings-tab"),
		);
		expect(tabs).not.toContain("skills");
		expect(tabs).toEqual([
			"overview", "profile", "brain", "memory", "knowledge", "voice",
			"hearing", "vision", "avatar", "persona", "display", "storage", "general",
		]);
		expect(screen.getByText("나의 나이아")).toBeTruthy();
		expect(screen.getByText("사고와 기억")).toBeTruthy();
		expect(screen.getByText("모습과 성격")).toBeTruthy();
		expect(screen.getByText("감각")).toBeTruthy();
		expect(screen.getByText("일반 설정")).toBeTruthy();
		const close = screen.getByTestId("settings-close-btn");
		expect(close.getAttribute("aria-label")).toContain("설정 닫기");
		fireEvent.click(close);
		expect(useAppStore.getState().activeApp).toBeNull();
	});

	it("marks the selected tab and unmounts the previous panel", () => {
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		const profile = document.querySelector(
			'[data-settings-tab="profile"]',
		) as HTMLButtonElement;
		expect(screen.getByTestId("settings-overview")).toBeTruthy();
		clickTab("profile");
		expect(profile.getAttribute("aria-current")).toBe("page");
		expect(screen.getByTestId("profile-naia-login")).toBeTruthy();
		clickTab("storage");
		expect(
			document
				.querySelector('[data-settings-tab="storage"]')
				?.getAttribute("aria-current"),
		).toBe("page");
		expect(profile.getAttribute("aria-current")).toBeNull();
		expect(screen.queryByTestId("profile-naia-login")).toBeNull();
		expect(screen.getByTestId("web-storage-persist-section")).toBeTruthy();
	});

	it("honours the avatar deep link and keeps the .nva import and back target", async () => {
		setWebAssetsModeForTests(true);
		useAppStore.getState().setRequestedSettingsTab("avatar");
		useAppStore.getState().setRequestedReturnApp("charcard-test-return");
		render(<SettingsTab />);
		expect(
			document
				.querySelector('[data-settings-tab="avatar"]')
				?.getAttribute("aria-current"),
		).toBe("page");
		// The .naia entry lives in the same avatar tab …
		expect(
			document.querySelector(
				'[data-testid="character-theme-naia-import-btn"]',
			),
		).not.toBeNull();
		// … and the .nva import appears once the video-avatar provider is picked.
		clickTab("avatar");
		fireEvent.click(screen.getByText("아바타 유형"));
		const provider = document.querySelector(
			"#avatar-provider",
		) as HTMLSelectElement;
		expect(provider).not.toBeNull();
		fireEvent.change(provider, { target: { value: "naia-video-avatar" } });
		await waitFor(() =>
			expect(
				document.querySelector('[data-testid="settings-nva-web-file-input"]'),
			).not.toBeNull(),
		);
		expect(
			screen.getByTestId("settings-avatar-back-to-charcard-btn"),
		).toBeTruthy();
		const headerBack = screen.getByTestId("settings-avatar-back-to-charcard-btn");
		expect(headerBack.closest("header")).toBeTruthy();
		expect(document.querySelectorAll('[data-track-id*="back_to_charcard"]')).toHaveLength(1);
		fireEvent.click(headerBack);
		expect(useAppStore.getState().requestedReturnApp).toBeNull();
	});

	it("keeps screen preferences and hearing separate from other actions", () => {
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		clickTab("display");
		expect(screen.getByTestId("ui-font-scale-section")).toBeTruthy();
		expect(screen.getByTestId("settings-manage-apps")).toBeTruthy();
		expect(document.querySelectorAll("[data-testid^=appearance-]")).toHaveLength(2);
		fireEvent.click(screen.getByTestId("appearance-espresso"));
		expect(document.documentElement.dataset.theme).toBe("espresso");
		fireEvent.click(screen.getByTestId("appearance-midnight"));
		expect(document.documentElement.dataset.theme).toBe("midnight");
		clickTab("vision");
		expect(screen.getByTestId("settings-vision").textContent).toBe("개발 예정입니다.");
		expect(screen.queryByTestId("ui-font-scale-section")).toBeNull();
		clickTab("avatar");
		expect(document.querySelectorAll("[data-avatar-page]")).toHaveLength(4);
		fireEvent.click(screen.getByText("대화 방식"));
		expect(screen.getByTestId("avatar-interference")).toBeTruthy();
		expect(screen.queryByTestId("companion-avatar-pan")).toBeNull();
		fireEvent.click(screen.getByTestId("settings-categories"));
		fireEvent.click(screen.getByText("위치와 크기"));
		expect(screen.getByTestId("companion-avatar-pan")).toBeTruthy();
		expect(screen.queryByTestId("avatar-interference")).toBeNull();
	});

	it("moves focus with arrow keys across grouped categories", () => {
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		const profile = document.querySelector(
			'[data-settings-tab="profile"]',
		) as HTMLButtonElement;
		profile.focus();
		const nav = document.querySelector(
			".settings-redesign__nav",
		) as HTMLElement;
		fireEvent.keyDown(nav, { key: "ArrowDown" });
		expect(
			(document.activeElement as HTMLElement)?.getAttribute(
				"data-settings-tab",
			),
		).toBe("brain");
	});

	it("ships a responsive, motion-safe scoped stylesheet (no legacy strip)", () => {
		const testDir = dirname(fileURLToPath(import.meta.url));
		const css = readFileSync(
			resolve(testDir, "../SettingsRedesign1219.css"),
			"utf8",
		);
		expect(css).toContain(".settings-redesign__nav");
		expect(css).toContain(".character-theme-preview");
		// Narrow phones navigate from list to detail within the settings container.
		expect(css).toMatch(/@media\s*\(max-width:\s*700px\)/);
		expect(css).toContain("[data-navigation=detail] .settings-redesign__nav");
		// Touch targets stay reachable.
		expect(css).toMatch(/min-height:\s*(44|56)px/);
		// Reduced motion and shared shell tokens for light/dark.
		expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
		expect(css).toContain("var(--bg-secondary)");
		expect(css).toContain("var(--text-primary)");
		// New nav must outrank the legacy web-mode tab-strip rules.
		expect(css).toContain(".settings-redesign.settings-tab .settings-tab-bar");
	});
});
