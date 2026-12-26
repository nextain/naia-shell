// @vitest-environment jsdom
// UC-WEB-HOME-1219 / FR-WEB-HOME-1219.1+5 — 첫 화면 무차단·터치 규격 회귀.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../lib/web-runtime/web-auth";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import { resetUiPreferencesForTests } from "../../lib/ui-preferences";
import { useAppStore } from "../../stores/app";
import { useChatStore } from "../../stores/chat";
import {
	AppMainContent,
	type AppMainContentProps,
} from "../AppMainContent";

const mockGetCurrentWindow = vi.hoisted(() =>
	vi.fn(() => ({
		isMaximized: vi.fn().mockResolvedValue(false),
		maximize: vi.fn(),
		unmaximize: vi.fn(),
		minimize: vi.fn(),
		close: vi.fn(),
		startDragging: vi.fn(),
	})),
);

vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => mockGetCurrentWindow(),
}));

vi.mock("../AppBar", () => ({
	AppBar: ({ homeCompact }: { homeCompact?: boolean }) => (
		<div data-testid="mock-app-bar" data-compact={String(homeCompact)} />
	),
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

function loadWebModeCss(): string {
	const candidates = [
		join(process.cwd(), "src/styles/web-mode.css"),
		join(process.cwd(), "packages/shell/src/styles/web-mode.css"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return readFileSync(candidate, "utf8");
	}
	throw new Error("web-mode.css를 찾지 못함");
}

const webModeCss = loadWebModeCss();

function baseProps(
	overrides: Partial<AppMainContentProps> = {},
): AppMainContentProps {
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

describe("AppMainContent web-home-no-block — 첫 화면 무차단 회귀", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "test-remote-key-12345");
		setWebAdkStatus({ phase: "ready" });
		useChatStore.setState({ messages: [] });
		useAppStore.getState().setActiveApp(null);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		resetWebAdkStatusForTests();
		resetUiPreferencesForTests();
		useAppStore.setState(useAppStore.getInitialState());
		useChatStore.setState({ messages: [] });
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	it.each(["landscape", "portrait"] as const)("%s 화면에서 설정과 작업공간은 같은 상단 탐색을 사용한다", (direction) => {
		vi.stubGlobal("innerWidth", direction === "landscape" ? 1366 : 390);
		vi.stubGlobal("innerHeight", 844);
		const props = baseProps({ activeApp: "settings" });
		const { rerender } = render(<AppMainContent {...props} />);
		expect(screen.getByTestId("mock-app-bar").dataset.compact).toBe(
			"true",
		);
		rerender(<AppMainContent {...props} activeApp="workspace" />);
		expect(screen.getByTestId("mock-app-bar").dataset.compact).toBe("true");
	});

	it("대화에서 호스트 역할을 확인하고 홈을 떠나지 않고 끝낸다", () => {
		useAppStore.setState({
			activeAppContext: { type: "charcard", data: { character: "호수 탐정" } },
			activeAppContextOwnerId: "land.naia.charcard",
		});
		render(<AppMainContent {...baseProps()} />);
		expect(screen.getByTestId("web-chat-role").textContent).toContain("호수 탐정");
		fireEvent.click(screen.getByTestId("web-chat-end-role"));
		expect(useAppStore.getState().activeAppContext).toBeNull();
		expect(screen.queryByTestId("web-chat-role")).toBeNull();
	});

	it("깨끗한 첫 실행에 고정 전면 가림막이 없다", () => {
		const { container } = render(<AppMainContent {...baseProps()} />);
		expect(screen.queryByTestId("web-starter-cards-overlay")).toBeNull();
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
		// 가림막이 없으므로 홈 진입점이 그대로 노출된다.
		expect(screen.getByTestId("web-home-all-apps-btn")).toBeTruthy();
		expect(screen.queryByTestId("web-home-help-btn")).toBeNull();
		expect(
			container.querySelector('[data-testid="mock-chat-area"]'),
		).not.toBeNull();
	});

	it("web-mode.css에 시작 전면 덮개 잔재가 없다", () => {
		expect(webModeCss).not.toMatch(/z-index:\s*66/);
	});

	it("모바일 실행 단추·메뉴·서랍 닫기는 44px 이상 터치 규격을 둔다", () => {
		expect(webModeCss).toMatch(/\.web-mobile-menu-apps/);
		const appsRule = webModeCss.match(
			/\.web-mobile-menu-apps\s*\{[^}]*\}/s,
		)?.[0];
		expect(appsRule ?? "").toMatch(/min-height:\s*44px/);
		expect(webModeCss).toMatch(
			/\.web-starter-quick \.web-starter-cards__card\s*\{\s*min-height:\s*44px/,
		);
	});

	it.each(["settings", "workspace", "ax-dashboard"])(
		"%s 화면에서는 닫기만 남기고 앱·메뉴로 상단 조작을 가리지 않는다",
		(activeApp) => {
			const { container, rerender } = render(
				<AppMainContent {...baseProps({ activeApp })} />,
			);
			// Settings owns a single header close action. Do not cover it with a second floating button.
			expect(Boolean(container.querySelector(".web-mobile-workspace-close"))).toBe(
				activeApp !== "settings",
			);
			expect(screen.queryByTestId("web-home-narrow-apps-btn")).toBeNull();
			expect(screen.queryByTestId("web-mobile-menu-trigger")).toBeNull();
			rerender(<AppMainContent {...baseProps()} />);
			expect(screen.getByTestId("web-home-narrow-apps-btn")).toBeTruthy();
		},
	);

	it("좁은 화면 앱 단추가 서랍을 여닫고 초점을 되돌린다", () => {
		render(<AppMainContent {...baseProps()} />);
		const narrowAppsBtn = screen.getByTestId("web-home-narrow-apps-btn");
		fireEvent.click(narrowAppsBtn);
		expect(screen.getByTestId("web-home-apps-dialog")).toBeTruthy();
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("web-home-apps-dialog")).toBeNull();
		expect(document.activeElement).toBe(narrowAppsBtn);
	});
});
