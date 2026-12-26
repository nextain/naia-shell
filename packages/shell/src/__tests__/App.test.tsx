// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockSendAppSkills = vi.fn().mockResolvedValue(true);
const mockSendAppSkillsClear = vi.fn().mockResolvedValue(true);
const mockAddAllowedTool = vi.fn();
const mockFetchUnreadAnnouncements = vi.fn().mockResolvedValue([]);
const mockLastMainContentProps = vi.hoisted(() => ({
	current: null as Record<string, unknown> | null,
}));
const mockListNaiaAssets = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<string[]>>());
const mockToLocalBlobUrl = vi.hoisted(() => vi.fn<(p: string) => Promise<string>>());
const mockReadNaiaConfig = vi.hoisted(() => vi.fn<() => Promise<Record<string, unknown> | null>>());
const mockReadNaiaUiConfig = vi.hoisted(() => vi.fn<() => Promise<Record<string, unknown> | null>>());
const mockWriteNaiaConfig = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>());
const mockWriteNaiaUiConfig = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>());

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/webview", () => ({
	getCurrentWebview: vi.fn().mockReturnValue({
		onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
	}),
}));

vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: vi.fn().mockReturnValue({
		show: vi.fn().mockResolvedValue(undefined),
		setFocus: vi.fn().mockResolvedValue(undefined),
		innerSize: vi.fn().mockResolvedValue({ width: 1200, height: 800 }),
		setTheme: vi.fn().mockResolvedValue(undefined),
		onCloseRequested: vi.fn().mockResolvedValue(() => {}),
	}),
}));

vi.mock("../components/AppMainContent", () => ({
	AppMainContent: (props: Record<string, unknown>) => {
		mockLastMainContentProps.current = props;
		return null;
	},
}));
vi.mock("../components/SplashScreen", () => ({
	SplashScreen: () => null,
}));
vi.mock("../components/AppBar", () => ({
	AppBar: () => null,
}));
vi.mock("../components/ChatArea", () => ({
	ChatArea: () => null,
}));
vi.mock("../components/OnboardingFlow", () => ({
	OnboardingFlow: () => null,
}));
vi.mock("../components/AdkSetup", () => ({
	AdkSetup: () => null,
}));
vi.mock("../components/AppContainer", () => ({
	AppContainer: () => null,
}));
vi.mock("../components/AvatarView", () => ({
	AvatarView: () => null,
}));
vi.mock("../components/BgmPlayer", () => ({
	BgmPlayer: () => null,
}));
vi.mock("../hooks/useAgentAuthSync", () => ({
	useAgentAuthSync: vi.fn(),
}));

vi.mock("../lib/chat-service", () => ({
	sendAppSkills: (...args: unknown[]) => mockSendAppSkills(...args),
	sendAppSkillsClear: (...args: unknown[]) => mockSendAppSkillsClear(...args),
	sendNotifyConfig: vi.fn().mockResolvedValue(true),
	fetchAgentSkills: vi.fn().mockResolvedValue([]),
	isNewCore: vi.fn().mockReturnValue(false),
}));

vi.mock("../lib/config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../lib/config")>();
	return {
		...actual,
		addAllowedTool: (...args: unknown[]) => mockAddAllowedTool(...args),
		isOnboardingComplete: vi.fn().mockReturnValue(true),
		loadConfig: vi.fn(() => actual.loadConfig()),
		loadConfigWithSecrets: vi
			.fn()
			.mockResolvedValue({ onboardingComplete: true }),
		mergeBootConfig: vi.fn((local, file, ui) =>
			actual.mergeBootConfig(local, file, ui) ??
			local ?? { onboardingComplete: true },
		),
		migrateLabKeyToNaiaKey: vi.fn(),
		migrateLegacyDna3OllamaModel: vi.fn(),
		migrateLiveProviderToUnifiedModel: vi.fn(),
		migrateSpeechStyleValues: vi.fn(),
		reconcileExplicitLocalProfile: vi.fn((c) => c || {}),
		saveConfig: vi.fn((cfg) => actual.saveConfig(cfg)),
		isToolAllowed: vi.fn().mockReturnValue(true),
	};
});

vi.mock("../lib/announcements", () => ({
	fetchUnreadAnnouncements: (...args: unknown[]) => mockFetchUnreadAnnouncements(...args),
}));

vi.mock("../lib/updater", () => ({
	checkForUpdate: vi.fn().mockResolvedValue(null),
	shouldShowStartupUpdatePrompt: vi.fn().mockReturnValue(false),
}));

vi.mock("../lib/adk-store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../lib/adk-store")>();
	return {
		beginNaiaConfigHydration: vi.fn(),
		buildNaiaConfigEnv: vi.fn(),
		completeNaiaConfigHydration: vi.fn(),
		getAdkPath: vi.fn().mockReturnValue("/test/adk"),
		isAdkInitialized: vi.fn().mockReturnValue(true),
		listNaiaAssets: (...args: unknown[]) =>
			mockListNaiaAssets.getMockImplementation()
				? mockListNaiaAssets(...args)
				: actual.listNaiaAssets(
						args[0] as "background" | "vrm-files" | "nva-files",
					),
		readNaiaConfig: () =>
			mockReadNaiaConfig.getMockImplementation()
				? mockReadNaiaConfig()
				: Promise.resolve({ onboardingComplete: true }),
		readNaiaConfigUnlocked: () =>
			mockReadNaiaConfig.getMockImplementation()
				? mockReadNaiaConfig()
				: Promise.resolve({ onboardingComplete: true }),
		readNaiaUiConfig: () =>
			mockReadNaiaUiConfig.getMockImplementation()
				? mockReadNaiaUiConfig()
				: Promise.resolve({}),
		readNaiaUiConfigUnlocked: () =>
			mockReadNaiaUiConfig.getMockImplementation()
				? mockReadNaiaUiConfig()
				: Promise.resolve({}),
		setAdkPath: vi.fn().mockResolvedValue(undefined),
		toLocalBlobUrl: (p: string) =>
			mockToLocalBlobUrl.getMockImplementation()
				? mockToLocalBlobUrl(p)
				: actual.toLocalBlobUrl(p),
		withWebConfigLock: <T,>(task: () => Promise<T>) => task(),
		writeNaiaConfig: (...args: unknown[]) =>
			mockWriteNaiaConfig.getMockImplementation()
				? mockWriteNaiaConfig(...args)
				: Promise.resolve(undefined),
		writeNaiaConfigJsonOnlyUnlocked: (...args: unknown[]) =>
			mockWriteNaiaConfig.getMockImplementation()
				? mockWriteNaiaConfig(...args)
				: Promise.resolve(null),
		writeNaiaConfigPreservingUiPreferences: (
			getConfig: () => Record<string, unknown> | null,
		) => {
			const cfg = getConfig();
			if (!cfg) return Promise.resolve(undefined);
			return mockWriteNaiaConfig.getMockImplementation()
				? mockWriteNaiaConfig(cfg)
				: Promise.resolve(undefined);
		},
		writeNaiaUiConfig: (...args: unknown[]) =>
			mockWriteNaiaUiConfig.getMockImplementation()
				? mockWriteNaiaUiConfig(...args)
				: Promise.resolve(true),
	};
});

vi.mock("../lib/app-loader", () => ({
	areInstalledAppsSettled: vi.fn().mockReturnValue(true),
	invalidateInstalledApps: vi.fn(),
	loadInstalledApps: vi.fn().mockResolvedValue([]),
}));

vi.mock("../lib/app-registry", () => ({
	appRegistry: {
		list: vi.fn().mockReturnValue([]),
		get: vi.fn().mockReturnValue(undefined),
		getApi: vi.fn().mockReturnValue(undefined),
		register: vi.fn(),
		unregister: vi.fn(),
	},
}));

vi.mock("../lib/logger", () => ({
	Logger: {
		info: vi.fn(),
		warn: vi.fn(),
		debug: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("../lib/i18n", () => ({
	t: (k: string) => k,
	tKo: (k: string) => k,
	getLocale: () => "ko",
	initializeI18n: vi.fn().mockResolvedValue(undefined),
	setLocale: vi.fn().mockResolvedValue(undefined),
}));

import { invoke } from "@tauri-apps/api/core";
import { App, restoreStartupBackground } from "../App";
import { BGM_APP_ID, SKILL_YOUTUBE_BGM } from "../lib/bgm-skill";
import { loadConfig, loadConfigWithSecrets } from "../lib/config";
import { Logger } from "../lib/logger";
import { setWebAssetsModeForTests } from "../lib/web-runtime/web-assets";
import { useAvatarStore } from "../stores/avatar";

describe("App startup BGM skill registration, allowed tools, and announcements", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockSendAppSkills.mockResolvedValue(true);
		mockSendAppSkillsClear.mockResolvedValue(true);
		mockFetchUnreadAnnouncements.mockResolvedValue([]);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllEnvs();
	});

	it("registers BGM skill and allows skill_youtube_bgm while skipping external announcements in web mode", async () => {
		vi.stubEnv("MODE", "web");
		render(<App />);

		await waitFor(() => {
			expect(mockAddAllowedTool).toHaveBeenCalledWith("skill_app");
			expect(mockAddAllowedTool).toHaveBeenCalledWith("skill_youtube_bgm");
			expect(mockSendAppSkills).toHaveBeenCalledWith(BGM_APP_ID, [
				SKILL_YOUTUBE_BGM,
			]);
		});

		// Announcements must NOT be fetched from external server in web mode
		expect(mockFetchUnreadAnnouncements).not.toHaveBeenCalled();
	});

	it("registers BGM skill, allows skill_youtube_bgm, and fetches announcements in desktop mode", async () => {
		render(<App />);

		await waitFor(() => {
			expect(mockAddAllowedTool).toHaveBeenCalledWith("skill_app");
			expect(mockAddAllowedTool).toHaveBeenCalledWith("skill_youtube_bgm");
		});

		await waitFor(() => {
			expect(mockSendAppSkills).toHaveBeenCalledWith(BGM_APP_ID, [
				SKILL_YOUTUBE_BGM,
			]);
		});

		await waitFor(() => {
			expect(mockFetchUnreadAnnouncements).toHaveBeenCalled();
		});
	});
});

describe("App startup background video restoration (r8)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockLastMainContentProps.current = null;
		mockListNaiaAssets.mockReset();
		mockToLocalBlobUrl.mockReset();
		mockReadNaiaConfig.mockReset();
		mockReadNaiaUiConfig.mockReset();
		mockWriteNaiaConfig.mockReset();
		mockWriteNaiaUiConfig.mockReset();
		localStorage.clear();
		useAvatarStore.getState().setBackgroundMediaType("");
		useAvatarStore.getState().setBackgroundVideoUrl("");
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.unstubAllEnvs();
	});

	it("restores saved live MP4 background in web mode and renders <video class='app-bg-video'> in AppShellFrame", async () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-remote-key", "test-web-key");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "naia-starlight-lake-live.mp4",
			}),
		);

		const { container } = render(<App />);

		await waitFor(() => {
			expect(useAvatarStore.getState().backgroundMediaType).toBe("video");
			expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
				"/backgrounds/naia-starlight-lake-live.mp4",
			);
		});

		await waitFor(() => {
			const video = container.querySelector(
				"video.app-bg-video",
			) as HTMLVideoElement | null;
			expect(video).toBeTruthy();
			expect(video?.getAttribute("src")).toBe(
				"/backgrounds/naia-starlight-lake-live.mp4",
			);
		});
	});

	it("restores desktop background asset in desktop mode without replacing saved filename with web catalog URL", async () => {
		setWebAssetsModeForTests(false);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "custom-desktop-bg.mp4",
			}),
		);
		mockReadNaiaUiConfig.mockImplementation(() =>
			Promise.resolve({ backgroundVideo: "custom-desktop-bg.mp4" }),
		);
		mockListNaiaAssets.mockImplementation(() =>
			Promise.resolve([
				"/test/adk/naia-settings/background/custom-desktop-bg.mp4",
			]),
		);
		mockToLocalBlobUrl.mockImplementation((p: string) =>
			Promise.resolve(`blob:${p}`),
		);

		const { container } = render(<App />);

		await waitFor(() => {
			expect(useAvatarStore.getState().backgroundMediaType).toBe("video");
			expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
				"blob:/test/adk/naia-settings/background/custom-desktop-bg.mp4",
			);
		});

		const video = container.querySelector(
			"video.app-bg-video",
		) as HTMLVideoElement | null;
		expect(video).toBeTruthy();
		expect(video?.getAttribute("src")).toBe(
			"blob:/test/adk/naia-settings/background/custom-desktop-bg.mp4",
		);
		expect(video?.getAttribute("src")).not.toContain("/backgrounds/");
		expect(loadConfig()?.backgroundVideo).toBe("custom-desktop-bg.mp4");
	});

	it("restores saved live MP4 background in web mode when workspace config hydration fails with TypeError without invoking config write commands", async () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-remote-key", "test-web-key");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "naia-starlight-lake-live.mp4",
			}),
		);
		const opfsError = new TypeError(
			"undefined is not an object (evaluating 'navigator.storage.getDirectory')",
		);
		mockReadNaiaConfig.mockImplementation(() => Promise.reject(opfsError));
		mockReadNaiaUiConfig.mockImplementation(() => Promise.reject(opfsError));
		mockWriteNaiaConfig.mockImplementation(async (cfg) => {
			await invoke("write_naia_config", {
				adkPath: "/test/adk",
				json: JSON.stringify(cfg),
			});
		});
		mockWriteNaiaUiConfig.mockImplementation(async (cfg) => {
			await invoke("write_naia_ui_config", {
				adkPath: "/test/adk",
				json: JSON.stringify(cfg),
			});
			return true;
		});

		const { container, unmount } = render(<App />);

		await waitFor(() => {
			expect(Logger.error).toHaveBeenCalledWith(
				"App",
				"workspace config hydration failed",
				expect.objectContaining({
					error: expect.stringContaining("navigator.storage.getDirectory"),
				}),
			);
		});

		await waitFor(() => {
			expect(useAvatarStore.getState().backgroundMediaType).toBe("video");
			expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
				"/backgrounds/naia-starlight-lake-live.mp4",
			);
		});

		await waitFor(() => {
			const video = container.querySelector(
				"video.app-bg-video",
			) as HTMLVideoElement | null;
			expect(video).toBeTruthy();
			expect(video?.getAttribute("src")).toBe(
				"/backgrounds/naia-starlight-lake-live.mp4",
			);
		});

		window.dispatchEvent(new CustomEvent("naia-config-changed"));
		await new Promise((resolve) => setTimeout(resolve, 900));
		unmount();

		expect(mockWriteNaiaConfig).not.toHaveBeenCalled();
		expect(mockWriteNaiaUiConfig).not.toHaveBeenCalled();
		const invokedCommands = vi.mocked(invoke).mock.calls.map((c) => c[0]);
		expect(invokedCommands).not.toContain("write_naia_config");
		expect(invokedCommands).not.toContain("write_naia_ui_config");
		expect(invokedCommands).not.toContain("write_slots_manifest");
	});

	it("clears stale cache except backgroundVideo and shows onboarding in web mode when workspace has no config files, without writing stale fields after 800ms boot sync", async () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-remote-key", "test-web-key");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "openai",
				model: "gpt-4o",
				agentName: "StalePersona",
				backgroundVideo: "naia-starlight-lake-live.mp4",
			}),
		);
		mockReadNaiaConfig.mockImplementation(() => Promise.resolve(null));
		mockReadNaiaUiConfig.mockImplementation(() => Promise.resolve(null));
		mockWriteNaiaConfig.mockImplementation(async (cfg) => {
			await invoke("write_naia_config", {
				adkPath: "/test/adk",
				json: JSON.stringify(cfg),
			});
		});

		const { container, unmount } = render(<App />);

		await waitFor(() => {
			expect(container.querySelector(".app-root")).toHaveAttribute(
				"data-ui-mode",
				"onboarding",
			);
			expect(mockLastMainContentProps.current?.showOnboarding).toBe(true);
		});

		const rawCache = localStorage.getItem("naia-config");
		expect(rawCache).toBeTruthy();
		const parsedCache = JSON.parse(rawCache ?? "{}") as Record<string, unknown>;
		expect(parsedCache.backgroundVideo).toBe("naia-starlight-lake-live.mp4");
		expect(parsedCache.onboardingComplete).toBeUndefined();
		expect(parsedCache.provider).toBeUndefined();
		expect(parsedCache.model).toBeUndefined();
		expect(parsedCache.agentName).toBeUndefined();

		await waitFor(() => {
			const video = container.querySelector(
				"video.app-bg-video",
			) as HTMLVideoElement | null;
			expect(video?.getAttribute("src")).toBe(
				"/backgrounds/naia-starlight-lake-live.mp4",
			);
		});

		await new Promise((resolve) => setTimeout(resolve, 900));
		unmount();

		expect(mockWriteNaiaConfig).toHaveBeenCalled();
		for (const call of mockWriteNaiaConfig.mock.calls) {
			const written = (call[0] ?? {}) as Record<string, unknown>;
			expect(written.provider).toBeUndefined();
			expect(written.model).toBeUndefined();
			expect(written.agentName).toBeUndefined();
			expect(written.onboardingComplete).toBeUndefined();
		}
	});

	it("removes entire naia-config cache and shows onboarding in desktop mode when workspace has no config files", async () => {
		setWebAssetsModeForTests(false);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "openai",
				model: "gpt-4o",
				backgroundVideo: "naia-starlight-lake-live.mp4",
			}),
		);
		mockReadNaiaConfig.mockImplementation(() => Promise.resolve(null));
		mockReadNaiaUiConfig.mockImplementation(() => Promise.resolve(null));

		const { container, unmount } = render(<App />);

		await waitFor(() => {
			expect(container.querySelector(".app-root")).toHaveAttribute(
				"data-ui-mode",
				"onboarding",
			);
			expect(mockLastMainContentProps.current?.showOnboarding).toBe(true);
		});

		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}")).toMatchObject({ locale: "ko" });
		expect(loadConfig()?.backgroundVideo).toBeUndefined();
		unmount();
	});

	it("does not restore startup background in desktop mode when workspace config hydration fails (desktop invariant)", async () => {
		setWebAssetsModeForTests(false);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "naia-starlight-lake-live.mp4",
			}),
		);
		const readError = new TypeError(
			"undefined is not an object (evaluating 'navigator.storage.getDirectory')",
		);
		mockReadNaiaConfig.mockImplementation(() => Promise.reject(readError));
		mockReadNaiaUiConfig.mockImplementation(() => Promise.reject(readError));
		mockListNaiaAssets.mockImplementation(() =>
			Promise.resolve([
				"/test/adk/naia-settings/background/naia-starlight-lake-live.mp4",
			]),
		);
		mockToLocalBlobUrl.mockImplementation((p: string) =>
			Promise.resolve(`blob:${p}`),
		);
		mockWriteNaiaConfig.mockImplementation(async (cfg) => {
			await invoke("write_naia_config", {
				adkPath: "/test/adk",
				json: JSON.stringify(cfg),
			});
		});

		const { container, unmount } = render(<App />);

		await waitFor(() => {
			expect(Logger.error).toHaveBeenCalledWith(
				"App",
				"workspace config hydration failed",
				expect.anything(),
			);
		});

		await Promise.resolve();
		await Promise.resolve();

		expect(mockListNaiaAssets).not.toHaveBeenCalled();
		expect(useAvatarStore.getState().backgroundMediaType).toBe("");
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe("");
		expect(container.querySelector("video.app-bg-video")).toBeNull();

		unmount();
		expect(mockWriteNaiaConfig).not.toHaveBeenCalled();
		const invokedCommands = vi.mocked(invoke).mock.calls.map((c) => c[0]);
		expect(invokedCommands).not.toContain("write_naia_config");
		expect(invokedCommands).not.toContain("write_naia_ui_config");
	});

	it("keeps only the latest background when restoreStartupBackground calls overlap", async () => {
		setWebAssetsModeForTests(true);
		let firstBlobPending = false;
		let resolveFirstBlob: (url: string) => void = () => {};
		mockToLocalBlobUrl.mockImplementation((p: string) => {
			if (p.endsWith("naia-autumn-office.webp")) {
				firstBlobPending = true;
				return new Promise<string>((resolve) => {
					resolveFirstBlob = resolve;
				});
			}
			return Promise.resolve(p);
		});

		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "naia-autumn-office.webp",
			}),
		);
		const firstCall = restoreStartupBackground({
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
		});
		await waitFor(() => {
			expect(firstBlobPending).toBe(true);
		});

		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "naia-starlight-lake-live.mp4",
			}),
		);
		const secondCall = restoreStartupBackground({
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
		});

		await secondCall;
		resolveFirstBlob("/backgrounds/naia-autumn-office.webp");
		await firstCall;

		expect(useAvatarStore.getState().backgroundMediaType).toBe("video");
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
			"/backgrounds/naia-starlight-lake-live.mp4",
		);
	});

	it("resolves a full user identifier to the user file beside a same-name bundle", async () => {
		setWebAssetsModeForTests(true);
		const bundled = "/backgrounds/my-photo.webp";
		const user = "opfs://naia-adk/naia-settings/background/my-photo.webp";
		mockListNaiaAssets.mockResolvedValue([bundled, user]);
		mockToLocalBlobUrl.mockImplementation(async (p: string) => `blob:${p}`);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, backgroundVideo: user }),
		);
		await restoreStartupBackground({
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
		});
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(`blob:${user}`);
	});

	it("resolves a legacy bare filename to the bundled file when a same-name user file exists", async () => {
		setWebAssetsModeForTests(true);
		const bundled = "/backgrounds/my-photo.webp";
		const user = "opfs://naia-adk/naia-settings/background/my-photo.webp";
		mockListNaiaAssets.mockResolvedValue([user, bundled]);
		mockToLocalBlobUrl.mockImplementation(async (p: string) => `blob:${p}`);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, backgroundVideo: "my-photo.webp" }),
		);
		await restoreStartupBackground({
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
		});
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(`blob:${bundled}`);
	});

	it("never matches a longer filename by suffix when resolving the saved background", async () => {
		setWebAssetsModeForTests(true);
		mockListNaiaAssets.mockResolvedValue([
			"/backgrounds/xmy-photo.webp",
			"/backgrounds/naia-autumn-office-live.mp4",
		]);
		mockToLocalBlobUrl.mockImplementation(async (p: string) => `blob:${p}`);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, backgroundVideo: "my-photo.webp" }),
		);
		await restoreStartupBackground({
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
		});
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
			"blob:/backgrounds/naia-autumn-office-live.mp4",
		);
	});

	it("falls back to the default background and reports the cause when the saved file is gone", async () => {
		setWebAssetsModeForTests(true);
		const gone = "opfs://naia-adk/naia-settings/background/gone.png";
		mockListNaiaAssets.mockResolvedValue([
			gone,
			"/backgrounds/naia-autumn-office-live.mp4",
		]);
		mockToLocalBlobUrl.mockImplementation(async (p: string) => {
			if (p === gone) throw new Error("web_workspace_bundled_404");
			return `blob:${p}`;
		});
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, backgroundVideo: gone }),
		);
		const onFallback = vi.fn();
		await restoreStartupBackground({
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
			onFallback,
		});
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
			"blob:/backgrounds/naia-autumn-office-live.mp4",
		);
		expect(onFallback).toHaveBeenCalledOnce();
		expect(onFallback.mock.calls[0]![0]).toMatchObject({ requested: gone });
	});

	it("surfaces the real storage failure instead of a generic missing-file message", async () => {
		setWebAssetsModeForTests(true);
		const quota = new DOMException("full", "QuotaExceededError");
		mockListNaiaAssets.mockRejectedValue(quota);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, backgroundVideo: "a.webp" }),
		);
		const onFallback = vi.fn();
		const setBackgroundVideoUrl = vi.fn();
		await restoreStartupBackground({
			setBackgroundMediaType: vi.fn(),
			setBackgroundVideoUrl,
			onFallback,
		});
		expect(setBackgroundVideoUrl).not.toHaveBeenCalled();
		expect(onFallback).toHaveBeenCalledOnce();
		expect(onFallback.mock.calls[0]![0]).toMatchObject({
			reason: expect.stringContaining("QuotaExceededError"),
		});
	});

	it("resolves desktop backgrounds by exact basename without suffix confusion", async () => {
		const mod = (await import("../App")) as Record<string, unknown>;
		expect(typeof mod.resolveDesktopBackgroundSelection).toBe("function");
		const resolveDesktop = mod.resolveDesktopBackgroundSelection as (
			saved: string | undefined,
			paths: readonly string[],
		) => string | null;
		const desktop = "C:\\adk\\naia-settings\\background\\my-photo.webp";
		expect(resolveDesktop("my-photo.webp", [desktop])).toBe(desktop);
		expect(
			resolveDesktop("my-photo.webp", [
				"C:\\adk\\naia-settings\\background\\xmy-photo.webp",
			]),
		).toBeNull();
		expect(resolveDesktop("..\\evil.webp", [desktop])).toBeNull();
	});

	it("regenerates the temporary blob URL on every startup restore", async () => {
		setWebAssetsModeForTests(true);
		mockListNaiaAssets.mockResolvedValue([
			"/backgrounds/naia-autumn-office-live.mp4",
		]);
		let next = 0;
		mockToLocalBlobUrl.mockImplementation(async () => `blob:boot-${(next += 1)}`);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				backgroundVideo: "naia-autumn-office-live.mp4",
			}),
		);
		const options = {
			setBackgroundMediaType: useAvatarStore.getState().setBackgroundMediaType,
			setBackgroundVideoUrl: useAvatarStore.getState().setBackgroundVideoUrl,
		};
		await restoreStartupBackground(options);
		const first = useAvatarStore.getState().backgroundVideoUrl;
		await restoreStartupBackground(options);
		const second = useAvatarStore.getState().backgroundVideoUrl;
		expect(first).toBe("blob:boot-1");
		expect(second).toBe("blob:boot-2");
	});

	it("reconciles portal logout on mount and on throttled visibilitychange in web mode", async () => {
		setWebAssetsModeForTests(true);
		const webAuth = await import("../lib/web-runtime/web-auth");
		webAuth.resetPortalSyncGuardForTests();
		localStorage.clear();
		localStorage.setItem(
			webAuth.WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-stale-portal-key-1234",
		);
		localStorage.setItem(webAuth.WEB_REMOTE_USER_ID_STORAGE_KEY, "u-1");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				naiaKey: "gw-stale-portal-key-1234",
				naiaUserId: "u-1",
			}),
		);

		let sessionCalls = 0;
		const origFetch = globalThis.fetch;
		const fetchSpy = vi.fn<typeof fetch>(async (input) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url === "/api/auth/session") {
				sessionCalls += 1;
				if (sessionCalls === 1) {
					return new Response(JSON.stringify({ user: { id: "u-1" } }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				}
				return new Response("null", {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			return new Response(JSON.stringify({}), { status: 200 });
		});
		globalThis.fetch = fetchSpy;
		const configChanged = vi.fn();
		window.addEventListener("naia-config-changed", configChanged);
		try {
			render(<App />);
			await waitFor(() => {
				expect(sessionCalls).toBe(1);
			});
			expect(webAuth.isWebAuthenticated()).toBe(true);

			// Simulate returning to the /app tab after portal logout in another tab
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => "visible",
			});
			document.dispatchEvent(new Event("visibilitychange"));
			await waitFor(() => {
				expect(webAuth.isWebAuthenticated()).toBe(false);
			});
			expect(
				localStorage.getItem(webAuth.WEB_REMOTE_KEY_STORAGE_KEY),
			).toBeNull();
			expect(configChanged).toHaveBeenCalled();
		} finally {
			window.removeEventListener("naia-config-changed", configChanged);
			globalThis.fetch = origFetch;
			webAuth.resetPortalSyncGuardForTests();
			setWebAssetsModeForTests(null);
			localStorage.clear();
		}
	});
});

describe("App onboarding avatar preview race protection (Wave 4.16b)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockLastMainContentProps.current = null;
		mockReadNaiaConfig.mockReset();
		mockReadNaiaUiConfig.mockReset();
		localStorage.clear();
		useAvatarStore.getState().setModelPath("");
		mockReadNaiaConfig.mockResolvedValue({
			onboardingComplete: false,
			avatarProvider: "naia-video-avatar",
			nvaModel: "naia",
		});
		mockReadNaiaUiConfig.mockResolvedValue({});
		vi.mocked(loadConfigWithSecrets).mockResolvedValue({
			provider: "nextain",
			model: "gpt-6-luna",
			apiKey: "",
			onboardingComplete: false,
			avatarProvider: "naia-video-avatar",
			nvaModel: "naia",
		});
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		useAvatarStore.getState().setModelPath("");
		vi.unstubAllEnvs();
	});

	it("preserves VRM avatar preview during onboarding when naia-config-changed fires", async () => {
		render(<App />);

		await waitFor(() => {
			expect(mockLastMainContentProps.current?.showOnboarding).toBe(true);
			expect(mockLastMainContentProps.current?.avatarProvider).toBe(
				"naia-video-avatar",
			);
		});

		act(() => {
			window.dispatchEvent(
				new CustomEvent("naia-avatar-preview", {
					detail: {
						provider: "vrm",
						model: "03-OL_Woman.vrm",
						modelPath: "/avatars/03-OL_Woman.vrm",
					},
				}),
			);
		});

		await waitFor(() => {
			expect(mockLastMainContentProps.current?.avatarProvider).toBe("vrm");
			expect(useAvatarStore.getState().modelPath).toBe(
				"/avatars/03-OL_Woman.vrm",
			);
		});

		// Simulate background config change (e.g. WebCreditChip balance sync or saveConfig)
		act(() => {
			window.dispatchEvent(new CustomEvent("naia-config-changed"));
		});

		await waitFor(() => {
			expect(vi.mocked(loadConfigWithSecrets).mock.calls.length).toBeGreaterThanOrEqual(2);
		});

		expect(mockLastMainContentProps.current?.avatarProvider).toBe("vrm");
		expect(useAvatarStore.getState().modelPath).toBe(
			"/avatars/03-OL_Woman.vrm",
		);
	});

	it("supports VRM -> NVA -> VRM round-trip during onboarding and applies persisted config after completion", async () => {
		render(<App />);

		await waitFor(() => {
			expect(mockLastMainContentProps.current?.showOnboarding).toBe(true);
		});

		// VRM -> NVA -> VRM
		act(() => {
			window.dispatchEvent(
				new CustomEvent("naia-avatar-preview", {
					detail: {
						provider: "vrm",
						model: "03-OL_Woman.vrm",
						modelPath: "/avatars/03-OL_Woman.vrm",
					},
				}),
			);
		});
		await waitFor(() => {
			expect(mockLastMainContentProps.current?.avatarProvider).toBe("vrm");
		});

		act(() => {
			window.dispatchEvent(
				new CustomEvent("naia-avatar-preview", {
					detail: { provider: "naia-video-avatar", model: "naia" },
				}),
			);
		});
		await waitFor(() => {
			expect(mockLastMainContentProps.current?.avatarProvider).toBe(
				"naia-video-avatar",
			);
			expect(mockLastMainContentProps.current?.nvaModel).toBe("naia");
		});

		act(() => {
			window.dispatchEvent(
				new CustomEvent("naia-avatar-preview", {
					detail: {
						provider: "vrm",
						model: "01-Sendagaya-Shino-uniform.vrm",
						modelPath: "/avatars/01-Sendagaya-Shino-uniform.vrm",
					},
				}),
			);
		});
		await waitFor(() => {
			expect(mockLastMainContentProps.current?.avatarProvider).toBe("vrm");
			expect(useAvatarStore.getState().modelPath).toBe(
				"/avatars/01-Sendagaya-Shino-uniform.vrm",
			);
		});

		// Complete onboarding with persisted VRM config
		vi.mocked(loadConfigWithSecrets).mockResolvedValue({
			provider: "nextain",
			model: "gpt-6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "vrm",
			vrmModel: "/avatars/01-Sendagaya-Shino-uniform.vrm",
		});

		const onComplete = mockLastMainContentProps.current
			?.onOnboardingComplete as () => void;
		act(() => {
			onComplete();
		});

		await waitFor(() => {
			expect(mockLastMainContentProps.current?.showOnboarding).toBe(false);
			expect(mockLastMainContentProps.current?.avatarProvider).toBe("vrm");
			expect(useAvatarStore.getState().modelPath).toBe(
				"/avatars/01-Sendagaya-Shino-uniform.vrm",
			);
		});

		// After onboarding ends, subsequent config changes MUST take effect normally
		vi.mocked(loadConfigWithSecrets).mockResolvedValue({
			provider: "nextain",
			model: "gpt-6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "naia",
		});
		act(() => {
			window.dispatchEvent(new CustomEvent("naia-config-changed"));
		});

		await waitFor(() => {
			expect(mockLastMainContentProps.current?.avatarProvider).toBe(
				"naia-video-avatar",
			);
			expect(mockLastMainContentProps.current?.nvaModel).toBe("naia");
		});
	});
});
