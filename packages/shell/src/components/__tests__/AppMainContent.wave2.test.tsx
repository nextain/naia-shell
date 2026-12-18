// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../lib/app-registry";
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

	it("빈 우측 데스크톱에 스타터 카드 그리드를 보여준다", () => {
		render(<AppMainContent {...baseProps()} />);
		expect(screen.getByTestId("web-starter-cards")).toBeTruthy();
		expect(screen.getByTestId("web-starter-create-page")).toBeTruthy();
		expect(
			screen.getByTestId("web-starter-open-workspace"),
		).toBeTruthy();
	});

	it("앱을 열면 스타터 카드가 자동으로 숨는다", () => {
		appRegistry.register({
			id: "wave2-probe-app",
			name: "Probe",
			center: () => <div data-testid="probe-center" />,
		});
		try {
			const view = render(<AppMainContent {...baseProps()} />);
			expect(screen.getByTestId("web-starter-cards")).toBeTruthy();
			act(() => {
				useAppStore.getState().setActiveApp("wave2-probe-app");
			});
			view.rerender(
				<AppMainContent {...baseProps({ activeApp: "wave2-probe-app" })} />,
			);
			expect(screen.queryByTestId("web-starter-cards")).toBeNull();
		} finally {
			appRegistry.unregister("wave2-probe-app");
		}
	});

	it("앱을 한 번 열면 해제 표시를 저장해 앱을 닫아도 스타터가 다시 뜨지 않는다", () => {
		appRegistry.register({
			id: "wave2-probe-app",
			name: "Probe",
			center: () => <div data-testid="probe-center" />,
		});
		try {
			const view = render(<AppMainContent {...baseProps()} />);
			expect(screen.getByTestId("web-starter-cards")).toBeTruthy();
			view.rerender(
				<AppMainContent {...baseProps({ activeApp: "wave2-probe-app" })} />,
			);
			expect(localStorage.getItem(WEB_STARTER_CARDS_DISMISSED_KEY)).toBe(
				"1",
			);
			view.rerender(<AppMainContent {...baseProps()} />);
			expect(screen.queryByTestId("web-starter-cards")).toBeNull();
		} finally {
			appRegistry.unregister("wave2-probe-app");
		}
	});

	it("해제 표시가 저장돼 있으면 스타터 카드를 마운트하지 않는다", () => {
		localStorage.setItem(WEB_STARTER_CARDS_DISMISSED_KEY, "1");
		render(<AppMainContent {...baseProps()} />);
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
	});

	it("스타터 닫기를 누르면 그리드가 접힌다", () => {
		render(<AppMainContent {...baseProps()} />);
		fireEvent.click(screen.getByTestId("web-starter-cards-close"));
		expect(screen.queryByTestId("web-starter-cards")).toBeNull();
	});
});
