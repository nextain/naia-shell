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
import { bgmPlayback } from "../../lib/bgm-playback";
import { resetBgmLibraryCache } from "../../lib/bgm-library-store";
import { useAppStore } from "../../stores/app";
import { useAvatarStore } from "../../stores/avatar";

const mockAttachMediaElementToSharedContext = vi.fn();
let mockWebMode = true;
let mockMasWebCore = false;

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("../../lib/adk-store", () => ({
	getAdkPath: vi.fn().mockReturnValue(null),
	writeNaiaUiConfig: vi.fn().mockResolvedValue(true),
	listNaiaAssets: vi.fn().mockResolvedValue([]),
	toLocalBlobUrl: vi.fn().mockResolvedValue("blob:mock"),
	registerMasAdkSnapshotSync: vi.fn(),
}));
vi.mock("../../lib/bgm-sidecar-url", () => ({
	ensureBgmSidecar: vi.fn().mockResolvedValue("http://localhost:18791"),
	bgmSidecarBaseUrl: () => "http://localhost:18791",
	BGM_SIDECAR_BASE_URL: "http://localhost:18791",
}));
vi.mock("../../lib/broadcast-audio-bridge", () => ({
	attachMediaElementToSharedContext: (...args: unknown[]) =>
		mockAttachMediaElementToSharedContext(...args),
	isBroadcastActive: () => false,
	useBroadcastBridge: () => ({ state: "idle" }),
}));
vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => mockWebMode,
		isMasWebCore: () => mockMasWebCore,
		usesWebAgentCore: () => mockWebMode || mockMasWebCore,
	};
});

import { BgmPlayer } from "../BgmPlayer";
import { resetUiPreferencesForTests } from "../../lib/ui-preferences";

describe("BgmPlayer mobile music player & close UX (WP-1, WP-2, WP-3)", () => {
	beforeEach(() => {
		mockWebMode = true;
		mockMasWebCore = false;
		mockAttachMediaElementToSharedContext.mockReset();
		localStorage.clear();
		resetBgmLibraryCache();
		resetUiPreferencesForTests();
		bgmPlayback.reset();
		useAvatarStore.setState({ bgmVideoUrl: "", bgmTrackUrl: "", isSpeaking: false });
		useAppStore.setState({ activeApp: "chat" });
		document.documentElement.dataset.naiaMobile = "true";
		document.documentElement.dataset.layoutOrientation = "portrait";
		delete document.documentElement.dataset.bgmMobileYtDocked;
		Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
		Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
		vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
		vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
	});

	afterEach(() => {
		cleanup();
		delete document.documentElement.dataset.naiaMobile;
		delete document.documentElement.dataset.layoutOrientation;
		delete document.documentElement.dataset.bgmMobileYtDocked;
		vi.restoreAllMocks();
	});

	it("WP-1: docks YouTube in panel when expanded on YouTube tab, switches to mini on tab switch or close, and cleans up on stop", async () => {
		render(<BgmPlayer />);
		fireEvent(window, new Event("naia:bgm-toggle"));

		const panel = document.querySelector(".bgm-yt-app") as HTMLElement;
		expect(panel).toBeTruthy();
		expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(false);

		act(() => {
			useAvatarStore.setState({
				bgmVideoUrl: "https://www.youtube-nocookie.com/embed/test123?autoplay=1&playsinline=1",
			});
		});

		await waitFor(() => {
			expect(document.documentElement.dataset.bgmMobileYtDocked).toBe("panel");
		});
		expect(screen.getByTestId("bgm-mobile-yt-slot")).toBeTruthy();
		expect(Number.parseInt(panel.style.height, 10)).toBeGreaterThanOrEqual(360);

		// Switching to Local tab moves YouTube to mini dock without unmounting bgmVideoUrl
		const tabs = document.querySelectorAll(".bgm-app-tab");
		fireEvent.click(tabs[1]);
		await waitFor(() => {
			expect(document.documentElement.dataset.bgmMobileYtDocked).toBe("mini");
		});
		expect(screen.queryByTestId("bgm-mobile-yt-slot")).toBeNull();
		expect(useAvatarStore.getState().bgmVideoUrl).toContain("test123");

		// Closing panel shows persistent top-right mini bar with Open & Stop controls
		fireEvent.click(screen.getByTestId("bgm-backdrop"));
		await waitFor(() => {
			expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(true);
		});
		expect(screen.getByTestId("bgm-mobile-mini-bar")).toBeTruthy();

		// Clicking Open re-opens on YouTube tab in panel mode
		fireEvent.click(screen.getByTestId("bgm-mobile-mini-open"));
		await waitFor(() => {
			expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(false);
			expect(document.documentElement.dataset.bgmMobileYtDocked).toBe("panel");
		});

		// Close again and tap Stop on mini bar -> unmounts bgmVideoUrl & clears dock state
		fireEvent.click(screen.getByTestId("bgm-backdrop"));
		await waitFor(() => {
			expect(screen.getByTestId("bgm-mobile-mini-stop")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("bgm-mobile-mini-stop"));
		await waitFor(() => {
			expect(useAvatarStore.getState().bgmVideoUrl).toBe("");
			expect(document.documentElement.dataset.bgmMobileYtDocked).toBeUndefined();
		});
	});

	it("WP-2: bypasses attachMediaElementToSharedContext in web mode, preserves it in desktop and MAS Tauri modes", () => {
		// Pure web mode -> never attaches
		mockWebMode = true;
		mockMasWebCore = false;
		const { unmount } = render(<BgmPlayer />);
		expect(mockAttachMediaElementToSharedContext).not.toHaveBeenCalled();
		unmount();

		// Standard desktop Tauri -> attaches
		mockWebMode = false;
		mockMasWebCore = false;
		const desktop = render(<BgmPlayer />);
		expect(mockAttachMediaElementToSharedContext).toHaveBeenCalledTimes(1);
		desktop.unmount();

		// MAS desktop Tauri (isWebMode=false, isMasWebCore=true) -> still attaches!
		mockAttachMediaElementToSharedContext.mockReset();
		mockWebMode = false;
		mockMasWebCore = true;
		const mas = render(<BgmPlayer />);
		expect(mockAttachMediaElementToSharedContext).toHaveBeenCalledTimes(1);
		mas.unmount();
	});

	it("WP-3: closes via backdrop, capture-phase Escape without bubbling to ChatArea, accessible close button, and 12px handle tap tolerance", async () => {
		render(<BgmPlayer />);
		fireEvent(window, new Event("naia:bgm-toggle"));

		const panel = document.querySelector(".bgm-yt-app") as HTMLElement;
		const closeBtn = document.querySelector(".bgm-app-close") as HTMLButtonElement;
		expect(closeBtn.getAttribute("aria-label")).toBeTruthy();

		// Escape in capture phase closes BGM and prevents bubble listeners (like ChatArea)
		const chatBubbleSpy = vi.fn();
		window.addEventListener("keydown", chatBubbleSpy);
		fireEvent.keyDown(window, { key: "Escape" });
		window.removeEventListener("keydown", chatBubbleSpy);

		await waitFor(() => {
			expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(true);
		});
		expect(chatBubbleSpy).not.toHaveBeenCalled();

		// Re-open and test 10px jitter tap on drawer handle -> closes panel (<= 12px)
		fireEvent(window, new Event("naia:bgm-toggle"));
		await waitFor(() => {
			expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(false);
		});
		const handle = document.querySelector(".bgm-yt-drawer-handle") as HTMLButtonElement;
		handle.setPointerCapture = vi.fn();
		fireEvent.pointerDown(handle, { pointerId: 1, clientY: 300 });
		fireEvent.pointerMove(handle, { pointerId: 1, clientY: 310 });
		fireEvent.pointerUp(handle, { pointerId: 1, clientY: 310 });
		await waitFor(() => {
			expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(true);
		});

		// Re-open and test 30px drag on drawer handle -> stays open and resizes
		fireEvent(window, new Event("naia:bgm-toggle"));
		await waitFor(() => {
			expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(false);
		});
		const initialHeight = Number.parseInt(panel.style.height, 10);
		fireEvent.pointerDown(handle, { pointerId: 2, clientY: 300 });
		fireEvent.pointerMove(handle, { pointerId: 2, clientY: 330 });
		fireEvent.pointerUp(handle, { pointerId: 2, clientY: 330 });
		expect(panel.classList.contains("bgm-yt-app--hidden")).toBe(false);
		expect(Number.parseInt(panel.style.height, 10)).toBeGreaterThan(initialHeight);
	});

	it("P1-1: renders mobile tap-to-play hint visibly inside .bgm-yt-app on youtube_start_timeout without cycling fallback tracks", async () => {
		vi.useFakeTimers();
		try {
			render(<BgmPlayer />);
			fireEvent(window, new Event("naia:bgm-toggle"));

			const panel = document.querySelector(".bgm-yt-app") as HTMLElement;
			expect(panel).toBeTruthy();

			// Click a YouTube catalog genre / track via Play toggle (starts first web catalog track)
			const playBtn = document.querySelector(".bgm-btn--play") as HTMLButtonElement;
			expect(playBtn).toBeTruthy();
			fireEvent.click(playBtn);

			const initialUrl = useAvatarStore.getState().bgmVideoUrl;
			expect(initialUrl).toContain("youtube-nocookie.com/embed/");

			const slot = screen.getByTestId("bgm-mobile-yt-slot");
			let slotTop = 180;
			vi.spyOn(slot, "getBoundingClientRect").mockImplementation(() => ({
				top: slotTop,
				left: 16,
				width: 320,
				height: 150,
				right: 336,
				bottom: slotTop + 150,
				x: 16,
				y: slotTop,
				toJSON: () => {},
			}));

			// Simulate notice pushing the slot down by 50px when youtube_start_timeout fires
			slotTop = 230;
			await act(async () => {
				await vi.advanceTimersByTimeAsync(12_500);
			});

			const notice = screen.getByTestId("bgm-youtube-panel-notice");
			expect(panel.contains(notice)).toBe(true);
			expect(useAvatarStore.getState().bgmVideoUrl).toBe(initialUrl);
			// Verify --bgm-mobile-yt-top re-synced immediately when youtubeNotice mounted
			expect(
				document.documentElement.style.getPropertyValue("--bgm-mobile-yt-top"),
			).toBe("230px");
		} finally {
			vi.useRealTimers();
		}
	});
});
