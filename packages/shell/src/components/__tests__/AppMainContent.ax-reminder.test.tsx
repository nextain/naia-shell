// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listScheduleItems, upsertScheduleItem } from "../../apps/ax-dashboard/ax-store";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../../lib/web-runtime/web-fs";
import { useAppStore } from "../../stores/app";
import { useChatStore } from "../../stores/chat";
import { AppMainContent, type AppMainContentProps } from "../AppMainContent";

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

describe("AppMainContent shell-level AX reminder watcher & banner", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		vi.stubGlobal("Notification", undefined);
		setWebAssetsModeForTests(true);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		useChatStore.setState({ messages: [] });
		useAppStore.setState({ activeApp: null });
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
		setWebFsForTests(null);
		setWebAssetsModeForTests(null);
		vi.unstubAllGlobals();
	});

	it("fires due schedule reminder banner at shell level even when AX dashboard is never opened (activeApp=null)", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.setSystemTime(new Date("2026-12-01T08:50:00"));

		const item = await upsertScheduleItem(
			{
				title: "매주 화요일 오전 9시 스탠드업",
				kind: "routine",
				start: "2026-12-01T09:00",
				repeat: "weekly",
				reminderMinutesBefore: 10,
			},
			fs,
		);

		render(<AppMainContent {...baseProps({ activeApp: null })} />);

		// AX dashboard itself is NOT mounted
		expect(screen.queryByTestId("ax-dashboard-root")).toBeNull();

		// Shell-level reminder banner still renders and is NOT inside any inert/aria-hidden slot
		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});
		const banner = screen.getByTestId("ax-reminder-banner");
		expect(banner).toHaveTextContent("매주 화요일 오전 9시 스탠드업");
		expect(banner.closest("[inert]")).toBeNull();
		expect(banner.closest("[aria-hidden='true']")).toBeNull();

		// Acknowledge dismisses banner and persists remindedAt
		await act(async () => {
			fireEvent.click(screen.getByTestId(`ax-reminder-ack-${item.id}`));
		});

		await waitFor(() => {
			expect(screen.queryByTestId("ax-reminder-banner")).toBeNull();
		});

		const updated = await listScheduleItems({}, fs);
		expect(updated[0].remindedAt).toBe("2026-12-01T09:00");
	});

	it("restores reminder banner without unhandled rejection when acknowledge persistence fails", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.setSystemTime(new Date("2026-12-01T08:50:00"));

		const item = await upsertScheduleItem(
			{
				title: "저장 실패 테스트 일정",
				kind: "schedule",
				start: "2026-12-01T09:00",
				reminderMinutesBefore: 10,
			},
			fs,
		);

		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		render(<AppMainContent {...baseProps({ activeApp: null })} />);

		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});

		// Make subsequent schedule write fail during acknowledge
		const origWrite = fs.writeBytes.bind(fs);
		const writeSpy = vi
			.spyOn(fs, "writeBytes")
			.mockRejectedValueOnce(new Error("opfs_quota_exceeded"));

		await act(async () => {
			fireEvent.click(screen.getByTestId(`ax-reminder-ack-${item.id}`));
		});

		// Banner must be restored so user isn't silently misled, and warning logged
		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});
		expect(warnSpy).toHaveBeenCalled();

		// Retry after write recovers -> succeeds cleanly
		writeSpy.mockImplementation(origWrite);
		await act(async () => {
			fireEvent.click(screen.getByTestId(`ax-reminder-ack-${item.id}`));
		});
		await waitFor(() => {
			expect(screen.queryByTestId("ax-reminder-banner")).toBeNull();
		});
		warnSpy.mockRestore();
	});
});
