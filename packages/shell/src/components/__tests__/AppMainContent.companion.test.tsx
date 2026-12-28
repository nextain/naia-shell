// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { resetUiPreferencesForTests } from "../../lib/ui-preferences";
import { useChatStore } from "../../stores/chat";
import { useAppStore } from "../../stores/app";
import { t } from "../../lib/i18n";
import {
	AppMainContent,
	type AppMainContentProps,
} from "../AppMainContent";

vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({
		isMaximized: vi.fn().mockResolvedValue(false),
		maximize: vi.fn().mockResolvedValue(undefined),
		unmaximize: vi.fn(),
		minimize: vi.fn(),
		close: vi.fn(),
		startDragging: vi.fn(),
	}),
}));

vi.mock("../AppBar", () => ({
	AppBar: () => <div data-testid="mock-app-bar" />,
}));
vi.mock("../AiControlBar", () => ({
	AiControlBar: () => <div data-testid="mock-ai-control-bar" />,
}));
vi.mock("../DeferredChatArea", () => ({
	DeferredChatArea: ({ headerControls }: { headerControls?: unknown }) => (
		<div data-testid="mock-chat-area">{headerControls as never}</div>
	),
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

describe("AppMainContent companion header (UC-WEB-COMPANION-1219)", () => {
	beforeEach(() => {
		useChatStore.setState({ messages: [] });
		useAppStore.setState({ activeApp: null });
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		setWebAssetsModeForTests(null);
		resetUiPreferencesForTests();
		cleanup();
	});

	it("keeps the avatar panel accessible through the kiosk header", () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		render(<AppMainContent {...baseProps()} />);
		fireEvent.click(screen.getByTestId("avatar-controls-toggle"));
		expect(screen.getByTestId("avatar-controls-panel")).toBeInTheDocument();
	});

	it("web: hides the corner avatar popover and the header AI strip", () => {
		setWebAssetsModeForTests(true);
		render(<AppMainContent {...baseProps()} />);
		expect(
			screen.queryByTestId("avatar-controls-toggle"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("avatar-controls-panel"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByTestId("mock-ai-control-bar"),
		).not.toBeInTheDocument();
	});

	it("web: narrow menu drops avatar and AI duplicates but keeps navigation", () => {
		setWebAssetsModeForTests(true);
		render(<AppMainContent {...baseProps()} />);
		fireEvent.click(screen.getByTestId("web-home-narrow-apps-btn"));
		expect(
			screen.queryByTestId("toggle-avatar-visibility-mobile"),
		).not.toBeInTheDocument();
		expect(screen.queryByText(t("ai.avatarZoomIn"))).not.toBeInTheDocument();
		expect(screen.queryByText(t("ai.avatarZoomOut"))).not.toBeInTheDocument();
		expect(screen.getByTestId("web-home-apps-dialog")).toBeInTheDocument();
		expect(
			screen.getByTestId("web-home-dialog-open-settings"),
		).toBeInTheDocument();
	});

	it("non-web: keeps the corner avatar popover trigger and header AI strip", async () => {
		setWebAssetsModeForTests(false);
		render(<AppMainContent {...baseProps()} />);
		expect(
			screen.getByTestId("avatar-controls-toggle"),
		).toBeInTheDocument();
		expect(
			await screen.findByTestId("mock-ai-control-bar"),
		).toBeInTheDocument();
	});
});
