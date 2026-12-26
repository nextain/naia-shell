// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../lib/web-runtime/web-auth";
import {
	resetUiPreferencesForTests,
	setStoredAvatarVisible,
} from "../../lib/ui-preferences";
import { useAppStore } from "../../stores/app";
import { useChatStore } from "../../stores/chat";
import { WEB_STARTER_CARDS_DISMISSED_KEY } from "../WebStarterCards";
import {
	AppMainContent,
	type AppMainContentProps,
} from "../AppMainContent";
import { openWebHomeHelp } from "../WebHome";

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
	AppBar: () => <div data-testid="mock-app-bar" />,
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

function enterWebDesktopEmptyState() {
	setWebAssetsModeForTests(true);
	localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "test-remote-key-12345");
	setWebAdkStatus({ phase: "ready" });
	act(() => {
		useChatStore.setState({ messages: [] });
		useAppStore.getState().setActiveApp(null);
	});
}

describe("AppMainContent wave2 — avatar visibility + starter cards", () => {
	beforeEach(() => {
		enterWebDesktopEmptyState();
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
	});

	it("아바타 숨기기 시 스테이지를 숨기고 채팅이 공간을 유지한다", () => {
		setStoredAvatarVisible(false);
		const { container } = render(<AppMainContent {...baseProps()} />);
		expect(
			container.querySelector('[data-testid="mock-avatar-canvas"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="mock-video-avatar-canvas"]'),
		).toBeNull();
		// 음성/채팅 기능은 그대로 있다.
		expect(
			container.querySelector('[data-testid="mock-chat-area"]'),
		).not.toBeNull();
	});

	it("아바타 보이기 기본값에서는 스테이지를 그대로 둔다", async () => {
		setStoredAvatarVisible(true);
		render(<AppMainContent {...baseProps()} />);
		// AvatarCanvas는 lazy 로딩이라 비동기로 뜬다.
		expect(await screen.findByTestId("mock-avatar-canvas")).toBeTruthy();
	});

	it("첫 화면에 시작 가림막을 두지 않고 홈 조작을 바로 둔다", () => {
		render(<AppMainContent {...baseProps()} />);
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
		expect(screen.queryByTestId("web-starter-cards-overlay")).toBeNull();
		expect(screen.queryByTestId("web-starter-quick")).toBeNull();
		// 상단·홈 진입점이 중간 클릭 없이 그대로 있다.
		expect(screen.getByTestId("mock-app-bar")).toBeTruthy();
		expect(screen.queryByTestId("web-home-help-btn")).toBeNull();
		expect(screen.getByTestId("web-home-all-apps-btn")).toBeTruthy();
		expect(screen.getByTestId("web-home-tile-workspace")).toBeTruthy();
		expect(screen.getByTestId("mock-chat-area")).toBeTruthy();
	});

	it("도움말에서 빠른 시작 네 동작을 주문형으로 제공한다", async () => {
		render(<AppMainContent {...baseProps()} />);
		act(() => openWebHomeHelp());
		expect(screen.getByTestId("web-starter-quick")).toBeTruthy();
		expect(screen.getByTestId("web-starter-create-page")).toBeTruthy();
		expect(screen.getByTestId("web-starter-open-workspace")).toBeTruthy();
		expect(
			screen.getByTestId("web-starter-open-character"),
		).toBeTruthy();
		expect(screen.getByTestId("web-starter-open-bridge")).toBeTruthy();
		expect(
			screen
				.getByTestId("web-starter-open-workspace")
				.getAttribute("data-track-id"),
		).toBe("web.desktop.starter-open-workspace");

		fireEvent.click(screen.getByTestId("web-starter-open-workspace"));
		expect(useAppStore.getState().activeApp).toBe("workspace");
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-help-dialog")).toBeNull(),
		);
		// 빠른 시작을 고르면 해제 표시를 저장해 표시가 사라진다.
		expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBe(
			"1",
		);
		expect(screen.queryByTestId("web-home-help-dot")).toBeNull();
	});

	it("앱을 한 번 열면 해제 표시를 저장해 표시가 다시 뜨지 않는다", () => {
		const view = render(<AppMainContent {...baseProps()} />);
		expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBeNull();
		view.rerender(
			<AppMainContent {...baseProps({ activeApp: "workspace" })} />,
		);
		expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBe(
			"1",
		);
		view.rerender(<AppMainContent {...baseProps()} />);
		expect(screen.queryByTestId("web-starter-cards-overlay")).toBeNull();
		expect(screen.queryByTestId("web-home-help-dot")).toBeNull();
	});

	it("해제 표시가 저장돼 있으면 미확인 표시를 두지 않는다", () => {
		localStorage.setItem(WEB_STARTER_CARDS_DISMISSED_KEY, "1");
		render(<AppMainContent {...baseProps()} />);
		expect(screen.queryByTestId("web-home-help-dot")).toBeNull();
		expect(screen.queryByTestId("web-starter-cards-overlay")).toBeNull();
	});

	it("닫힌 도움말은 Escape를 가로채지 않고 열린 도움말은 닫는다", async () => {
		render(<AppMainContent {...baseProps()} />);
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("web-home-help-dialog")).toBeNull();

		const allAppsBtn = screen.getByTestId("web-home-all-apps-btn");
		allAppsBtn.focus();
		act(() => openWebHomeHelp(allAppsBtn));
		expect(screen.getByTestId("web-home-help-dialog")).toBeTruthy();
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-help-dialog")).toBeNull(),
		);
		expect(document.activeElement).toBe(allAppsBtn);
	});

	it("좁은 화면 앱 단추가 같은 모든 앱 서랍을 열고 초점을 되돌린다", async () => {
		render(<AppMainContent {...baseProps()} />);
		const narrowAppsBtn = screen.getByTestId("web-home-narrow-apps-btn");
		expect(narrowAppsBtn.getAttribute("data-track-id")).toBe(
			"web.home.narrow-apps",
		);
		fireEvent.click(narrowAppsBtn);
		expect(screen.getByTestId("web-home-apps-dialog")).toBeTruthy();
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-apps-dialog")).toBeNull(),
		);
		expect(document.activeElement).toBe(narrowAppsBtn);
	});
});
