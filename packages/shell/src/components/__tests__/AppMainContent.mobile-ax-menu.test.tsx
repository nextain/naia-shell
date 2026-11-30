// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { resetDistributionChannelForTests } from "../../lib/distribution";
import { resetUiPreferencesForTests } from "../../lib/ui-preferences";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { useChatStore } from "../../stores/chat";
import { AppMainContent, type AppMainContentProps } from "../AppMainContent";

const { mockInvoke } = vi.hoisted(() => ({
	mockInvoke: vi.fn().mockResolvedValue([]),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => mockInvoke(...args),
	convertFileSrc: vi.fn((path: string) => `file://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({
		isMaximized: vi.fn().mockResolvedValue(false),
		maximize: vi.fn(),
		unmaximize: vi.fn(),
		minimize: vi.fn(),
		close: vi.fn(),
		startDragging: vi.fn(),
	}),
}));

vi.mock("../AiControlBar", () => ({
	AiControlBar: () => <div data-testid="mock-ai-control-bar" />,
}));
vi.mock("../DeferredChatArea", () => ({
	DeferredChatArea: () => <div data-testid="mock-chat-area" />,
}));
vi.mock("../DeferredAdkSetupScreen", () => ({
	DeferredAdkSetupScreen: () => <div data-testid="mock-adk-setup" />,
}));
vi.mock("../DeferredOnboardingWizard", () => ({
	DeferredOnboardingWizard: () => <div data-testid="mock-onboarding" />,
}));
vi.mock("../AvatarCanvas", () => ({
	AvatarCanvas: () => <div data-testid="mock-avatar-canvas" />,
}));
vi.mock("../VideoAvatarCanvas", () => ({
	VideoAvatarCanvas: () => <div data-testid="mock-video-avatar-canvas" />,
}));

function makeProps(overrides: Partial<AppMainContentProps> = {}): AppMainContentProps {
	return {
		activeApp: null,
		announcements: [],
		appInstallRequest: null,
		appTitle: "Naia",
		avatarProvider: "vrm",
		chatModeOverride: "app",
		chatDragRef: { current: null },
		chatHeight: 280,
		chatVisible: true,
		configSaveError: null,
		handleNaiaWidthPointerDown: vi.fn(),
		handleNaiaWidthPointerMove: vi.fn(),
		handleNaiaWidthPointerUp: vi.fn(),
		naiaVisible: true,
		naiaWidth: 320,
		nvaModel: "naia",
		onAdkSetupComplete: vi.fn(),
		onOnboardingComplete: vi.fn(),
		railCollapsed: false,
		setAnnouncements: vi.fn(),
		setAppInstallRequest: vi.fn(),
		setChatHeight: vi.fn(),
		setChatMode: vi.fn(),
		setChatVisible: vi.fn(),
		setShowAppInstall: vi.fn(),
		setShowUpdatePrompt: vi.fn(),
		setUpdateInfo: vi.fn(),
		showAdkSetup: false,
		showAppInstall: false,
		showOnboarding: false,
		showSplash: false,
		showUpdatePrompt: false,
		toggleNaia: vi.fn(),
		toggleRailCollapsed: vi.fn(),
		uiMode: "app",
		updateInfo: null,
		...overrides,
	};
}

describe("AppMainContent mobile menu AX Dashboard entry", () => {
	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
		resetUiPreferencesForTests();
		resetDistributionChannelForTests();
		setWebAssetsModeForTests(true);
		useChatStore.setState(useChatStore.getInitialState());
		useAppStore.setState(useAppStore.getInitialState());
		await setLocale("ko");
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
	});

	it("renders AX Dashboard button right before Workspace in mobile menu and opens ax-dashboard on click", () => {
		render(<AppMainContent {...makeProps()} />);

		const trigger = screen.getByRole("button", { name: "Menu" });
		fireEvent.click(trigger);

		const axBtn = screen.getByTestId(
			"web-ax-dashboard-mobile-btn",
		) as HTMLButtonElement;
		expect(axBtn.textContent).toContain("📋");
		expect(axBtn.textContent).toContain("AX 대시보드");

		const menuList = axBtn.closest(".web-mobile-menu-list");
		expect(menuList).not.toBeNull();
		const buttons = Array.from(menuList?.querySelectorAll("button") ?? []);
		const wsIdx = buttons.findIndex((b) => b.textContent?.includes("📁"));
		const axIdx = buttons.indexOf(axBtn);
		expect(wsIdx).toBeGreaterThanOrEqual(0);
		expect(axIdx).toBe(wsIdx - 1);

		fireEvent.click(axBtn);
		expect(useAppStore.getState().activeApp).toBe("ax-dashboard");
		expect(screen.queryByTestId("web-ax-dashboard-mobile-btn")).toBeNull();
	});

	it("renders mobile close button when ax-dashboard is active", () => {
		render(<AppMainContent {...makeProps({ activeApp: "ax-dashboard" })} />);
		const closeBtn = screen.getByRole("button", { name: "Close" });
		expect(closeBtn.className).toContain("web-mobile-workspace-close");
	});
});

describe("web-mode.css collapsed mobile sheet .chat-app overflow", () => {
	it("enforces overflow: hidden !important on [data-mobile-sheet=\"collapsed\"] .chat-app in all 3 mobile/portrait blocks", () => {
		const testDir = dirname(fileURLToPath(import.meta.url));
		const cssPath = resolve(testDir, "../../styles/web-mode.css");
		const css = readFileSync(cssPath, "utf8");

		expect(css).toMatch(
			/\[data-naia-mobile="true"\]:not\(\[data-layout-orientation="landscape"\]\)\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-app\s*\{\s*overflow:\s*hidden\s*!important;\s*\}/,
		);
		expect(css).toMatch(
			/:root:not\(\[data-layout-orientation="landscape"\]\)\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-app\s*\{\s*overflow:\s*hidden\s*!important;\s*\}/,
		);
		expect(css).toMatch(
			/\[data-layout-orientation="portrait"\]\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-app\s*\{\s*overflow:\s*hidden\s*!important;\s*\}/,
		);
		expect(css).not.toMatch(
			/\[data-mobile-sheet="(?:half|expanded)"\]\s+\.chat-app\s*\{[^}]*overflow:\s*hidden/,
		);
	});

	it("enforces display: none !important on [data-mobile-sheet=\"collapsed\"] .chat-messages in all 3 mobile/portrait blocks to override inline style=display:flex", () => {
		const testDir = dirname(fileURLToPath(import.meta.url));
		const cssPath = resolve(testDir, "../../styles/web-mode.css");
		const css = readFileSync(cssPath, "utf8");

		// All 3 mobile/portrait collapsed blocks must use !important so inline style="display: flex" on .chat-messages cannot win
		expect(css).toMatch(
			/\[data-naia-mobile="true"\]:not\(\[data-layout-orientation="landscape"\]\)\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-messages[^{]*\{\s*display:\s*none\s*!important;\s*\}/,
		);
		expect(css).toMatch(
			/:root:not\(\[data-layout-orientation="landscape"\]\)\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-messages[^{]*\{\s*display:\s*none\s*!important;\s*\}/,
		);
		expect(css).toMatch(
			/\[data-layout-orientation="portrait"\]\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-messages[^{]*\{\s*display:\s*none\s*!important;\s*\}/,
		);

		// Verify actual CSS cascade in jsdom: inline style="display: flex" is hidden when collapsed, preserved when half/expanded
		const portraitRuleMatch = css.match(
			/\[data-layout-orientation="portrait"\]\s+\[data-mobile-sheet="collapsed"\]\s+\.chat-header[\s\S]*?\{[^}]*\}/,
		);
		expect(portraitRuleMatch).not.toBeNull();

		const styleEl = document.createElement("style");
		styleEl.textContent = portraitRuleMatch?.[0] ?? "";
		document.head.appendChild(styleEl);

		const root = document.createElement("div");
		root.setAttribute("data-layout-orientation", "portrait");
		const sheet = document.createElement("div");
		sheet.setAttribute("data-mobile-sheet", "collapsed");
		const chatApp = document.createElement("div");
		chatApp.className = "chat-app";
		const chatMessages = document.createElement("div");
		chatMessages.className = "chat-messages";
		chatMessages.style.display = "flex";
		chatApp.appendChild(chatMessages);
		sheet.appendChild(chatApp);
		root.appendChild(sheet);
		document.body.appendChild(root);

		try {
			expect(getComputedStyle(chatMessages).display).toBe("none");
			sheet.setAttribute("data-mobile-sheet", "half");
			expect(getComputedStyle(chatMessages).display).toBe("flex");
			sheet.setAttribute("data-mobile-sheet", "expanded");
			expect(getComputedStyle(chatMessages).display).toBe("flex");
		} finally {
			root.remove();
			styleEl.remove();
		}
	});
});
