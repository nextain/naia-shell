// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../lib/web-runtime/web-auth";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import {
	resetUiPreferencesForTests,
	setStoredAvatarVisible,
} from "../../lib/ui-preferences";
import { useAppStore } from "../../stores/app";
import { useChatStore } from "../../stores/chat";
import { AppMainContent } from "../AppMainContent";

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

function loadWebModeCss(): string {
	const candidates = [
		join(process.cwd(), "src/styles/web-mode.css"),
		join(process.cwd(), "packages/shell/src/styles/web-mode.css"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return readFileSync(candidate, "utf8");
	}
	throw new Error("web-mode.css not found from cwd " + process.cwd());
}

const webModeCss = loadWebModeCss();

function baseProps() {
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
	} as unknown as React.ComponentProps<typeof AppMainContent>;
}

describe("review RED — starter cards CSS + avatar-hidden full-height chat", () => {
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
	});

	it("web-mode.css에 스타터 카드 그리드·카드 규칙이 있다", () => {
		expect(webModeCss).toMatch(/\.web-starter-cards__grid/);
		expect(webModeCss).toMatch(/\.web-starter-cards__card/);
		expect(webModeCss).toMatch(/\.web-starter-cards__header/);
		expect(webModeCss).toMatch(/\.web-starter-cards__close/);
	});

	it("avatarVisible=false이면 채팅 래퍼가 data-avatar-visible=false이고 고정 높이를 버린다", () => {
		setStoredAvatarVisible(false);
		const { container } = render(<AppMainContent {...baseProps()} />);
		const wrapper = container.querySelector(".naia-chat-wrapper");
		expect(wrapper).not.toBeNull();
		expect(wrapper?.getAttribute("data-avatar-visible")).toBe("false");
		expect(wrapper?.getAttribute("style") ?? "").not.toMatch(/height/);
	});
});
