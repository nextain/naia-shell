// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../lib/app-registry";
import { resetDistributionChannelForTests } from "../../lib/distribution";

const {
	mockNavigate,
	mockSetActiveApp,
	mockCloseApp,
	mockSendAppSkillsClear,
	mockEmit,
	mockInvoke,
	channel,
	registeredApps,
	appListVersion,
	storeRuntime,
} = vi.hoisted(() => ({
	channel: { value: "standard" },
	mockNavigate: vi.fn(),
	mockSetActiveApp: vi.fn(),
	mockCloseApp: vi.fn(),
	mockSendAppSkillsClear: vi.fn().mockResolvedValue(true),
	mockEmit: vi.fn().mockResolvedValue(undefined),
	mockInvoke: vi.fn(),
	registeredApps: {
		value: [] as Array<{
			id: string;
			name: string;
			center: () => null;
			builtIn?: boolean;
			keepAlive?: boolean;
			icon?: string;
			names?: Record<string, string>;
		}>,
	},
	appListVersion: { value: 0 },
	storeRuntime: {
		activeApp: null as string | null,
		activatedApps: [] as string[],
		closedApps: [] as string[],
	},
}));

// ── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => {
		mockInvoke(...args);
		return Promise.resolve(args[0] === "get_distribution_channel" ? channel.value : undefined);
	},
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: mockEmit,
}));


const mockLoadBrowserShortcuts = vi.fn().mockResolvedValue([]);
const mockRemoveBrowserShortcut = vi.fn();
const mockReorderBrowserShortcuts = vi.fn();
const mockUpdateBrowserShortcutIcon = vi.fn();

vi.mock("../../lib/browser-prefs", () => ({
	loadBrowserShortcuts: (...a: unknown[]) => mockLoadBrowserShortcuts(...a),
	addBrowserShortcut: vi.fn().mockResolvedValue([]),
	removeBrowserShortcut: (...a: unknown[]) => mockRemoveBrowserShortcut(...a),
	reorderBrowserShortcuts: (...a: unknown[]) =>
		mockReorderBrowserShortcuts(...a),
	updateBrowserShortcutIcon: (...a: unknown[]) =>
		mockUpdateBrowserShortcutIcon(...a),
	onBrowserPrefsChanged: vi.fn().mockReturnValue(() => {}),
}));

vi.mock("../../lib/config", () => ({
	loadConfig: vi.fn().mockReturnValue(null),
	NAIA_WEB_BASE_URL: "https://dev.naia.land",
	saveConfig: vi.fn(),
}));

vi.mock("../../lib/app-loader", () => ({
	removeInstalledApp: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../lib/chat-service", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/chat-service")>();
	return {
		...actual,
		sendAppSkillsClear: (...a: unknown[]) => mockSendAppSkillsClear(...a),
	};
});

vi.mock("../../lib/app-registry", () => ({
	appRegistry: {
		list: vi.fn(() => registeredApps.value),
		get: vi.fn().mockReturnValue(undefined),
		getApi: vi.fn((id: string) =>
			id === "browser" ? { navigate: mockNavigate } : undefined,
		),
		register: vi.fn((descriptor: (typeof registeredApps.value)[number]) => {
			registeredApps.value = [...registeredApps.value, descriptor];
		}),
		unregister: vi.fn(),
	},
	// Stub bridge: active-bridge.ts constructs one at module load. Keep it a
	// no-op so the registry stays fully isolated from stores/app (the real
	// pushContext dynamic-imports the store). (#313 added ActiveAppBridge.)
	ActiveAppBridge: class {
		pushContext = vi.fn();
		onToolCall = vi.fn().mockReturnValue(() => {});
		callTool = vi.fn().mockResolvedValue("ok");
		logBehavior = vi.fn().mockResolvedValue(undefined);
	},
}));

vi.mock("../../lib/i18n", () => ({
	t: (k: string) => k,
	tKo: (k: string) => k,
	getLocale: () => "ko",
}));

vi.mock("../../lib/logger", () => ({
	Logger: {
		info: vi.fn(),
		warn: vi.fn(),
		debug: vi.fn(),
		error: vi.fn(),
	},
}));

const mockPushModal = vi.fn();
const mockPopModal = vi.fn();

vi.mock("../../stores/app", () => {
	// state 는 lazy 생성(호출 시점) — 팩토리는 hoist 되어 module-level mock 보다 먼저 실행되므로.
	const getState = () => ({
		activeApp: storeRuntime.activeApp,
		activatedApps: storeRuntime.activatedApps,
		closedApps: storeRuntime.closedApps,
		setActiveApp: mockSetActiveApp,
		closeApp: mockCloseApp,
		setActiveAppContext: vi.fn(),
		appListVersion: appListVersion.value,
		bumpAppListVersion: () => {
			appListVersion.value += 1;
		},
		pushModal: mockPushModal,
		popModal: mockPopModal,
	});
	// zustand 정적 getState 도 제공 — active-bridge 의 동적 import 가 useAppStore.getState() 호출.
	const useAppStore: any = vi.fn((selector?: (s: any) => any) => {
		const state = getState();
		return selector ? selector(state) : state;
	});
	useAppStore.getState = getState;
	return { useAppStore };
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "@testing-library/react";
import { AppBar } from "../AppBar";

const SHORTCUT = {
	title: "Google",
	url: "https://google.com",
	iconUrl: undefined,
	createdAt: 1000,
};

// ── Tests ──────────────────────────────────────────────────────────────────

describe("AppBar — add dialog", () => {
	beforeEach(() => {
		localStorage.removeItem("naia-app-bar-order");
		registeredApps.value = [];
		appListVersion.value = 0;
		vi.mocked(appRegistry.list).mockImplementation(() => registeredApps.value);
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		mockInvoke.mockReset();
		mockEmit.mockReset().mockResolvedValue(undefined);
		mockLoadBrowserShortcuts.mockResolvedValue([]);
		registeredApps.value = [];
		appListVersion.value = 0;
		vi.mocked(appRegistry.list).mockImplementation(() => registeredApps.value);
	});

	it("renders + button", () => {
		render(<AppBar />);
		expect(screen.getByTitle("appbar.addItem")).toBeDefined();
	});

	it("keeps desktop, browser, workspace as the first three tabs", () => {
		render(<AppBar />);
		const buttons = Array.from(
			document.querySelectorAll(".app-bar-tabs > button"),
		).slice(0, 3);
		// 문구가 아니라 키로 단정한다. 글자로 단정하면 그 자리가 i18n 을
		// 지나는지 알 수 없고, 번역이 바뀔 때마다 테스트가 깨진다.
		expect(buttons.map((node) => node.getAttribute("aria-label"))).toEqual([
			"appbar.desktop",
			"appbar.browser",
			"appbar.workspace",
		]);
		expect(buttons.map((node) => node.getAttribute("data-app-id"))).toEqual([
			"desktop",
			"browser",
			"workspace",
		]);
	});

	it("shows a fixed App Store action and opens it without switching apps", async () => {
		channel.value = "standard";
		resetDistributionChannelForTests();
		render(<AppBar />);

		const appStore = await screen.findByRole("button", {
			name: "appbar.appStore",
		});
		expect(appStore).toHaveAttribute("title", "appbar.appStore");
		expect(appStore).not.toHaveAttribute("data-app-id");
		fireEvent.click(appStore);

		await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("focus_or_create_app_store_window", expect.any(Object)));
		expect(mockSetActiveApp).not.toHaveBeenCalled();
		expect(mockNavigate).not.toHaveBeenCalled();
	});

	it("keeps the fixed App Store action outside app edit and removal controls", async () => {
		channel.value = "standard";
		resetDistributionChannelForTests();
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		render(<AppBar />);
		await act(async () => {});
		const appStore = await screen.findByRole("button", {
			name: "appbar.appStore",
		});

		fireEvent.click(document.querySelector(".app-bar-edit")!);

		expect(appStore).toBeInTheDocument();
		expect(appStore.closest(".app-bar-tab-wrapper")).toBeNull();
		expect(appStore).not.toHaveAttribute("data-app-id");
	});

	it("opens a closable notice dialog from the fixed App Store action in kiosk demo", async () => {
		channel.value = "unknown";
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		try {
			resetDistributionChannelForTests();
			const onAddApp = vi.fn();
			render(<AppBar onAddApp={onAddApp} />);
			const appStore = await screen.findByRole("button", {
				name: "appbar.appStore",
			});
			fireEvent.click(appStore);
			expect(
				await screen.findByRole("dialog", { name: "appbar.appStore" }),
			).toHaveTextContent("hardkoG1a.appBar.webStoreNotice");
			expect(onAddApp).not.toHaveBeenCalled();
			expect(mockInvoke).not.toHaveBeenCalledWith(
				"focus_or_create_app_store_window",
				expect.anything(),
			);
			fireEvent.click(screen.getByRole("button", { name: "hardkoG1a.close" }));
			expect(
				screen.queryByRole("dialog", { name: "appbar.appStore" }),
			).toBeNull();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("shows a built-in app registered after the first render and keeps the first tabs", async () => {
		const { useAppStore } = await import("../../stores/app");
		const { rerender } = render(<AppBar />);
		expect(screen.queryByTitle("프로젝트")).toBeNull();

		appRegistry.register({
			id: "projects",
			name: "Projects",
			names: { ko: "프로젝트" },
			icon: "🤖",
			builtIn: true,
			center: () => null,
		});
		useAppStore.getState().bumpAppListVersion();
		rerender(<AppBar />);

		expect(screen.getByTitle("프로젝트")).toBeDefined();
		expect(
			screen.getByTitle("프로젝트").querySelector(".app-bar-tab-icon")
				?.textContent,
		).toBe("🤖");
		const firstTabs = Array.from(
			document.querySelectorAll(".app-bar-tabs > button"),
		).slice(0, 3);
		expect(firstTabs.map((node) => node.getAttribute("data-app-id"))).toEqual([
			"desktop",
			"browser",
			"workspace",
		]);
	});

	it("keeps direct app install as the second add-dialog item", () => {
		const onAddApp = vi.fn();
		render(<AppBar onAddApp={onAddApp} />);
		fireEvent.click(screen.getByTitle("appbar.addItem"));
		fireEvent.click(screen.getByText("appbar.addApp").closest("button")!);

		expect(onAddApp).toHaveBeenCalledTimes(1);
		expect(mockInvoke).not.toHaveBeenCalledWith("focus_or_create_app_store_window", expect.anything());
	});

	it("routes repeated app-store clicks through the single backend window command", async () => {
		channel.value = "standard";
		resetDistributionChannelForTests();
		render(<AppBar />);
		const storeButton = await screen.findByRole("button", {
			name: "appbar.appStore",
		});
		fireEvent.click(storeButton);
		fireEvent.click(storeButton);
		const storeCalls = () => mockInvoke.mock.calls.filter(([command]) => command === "focus_or_create_app_store_window");
		await waitFor(() => expect(storeCalls()).toHaveLength(1));
		fireEvent.click(storeButton);
		await waitFor(() => expect(storeCalls()).toHaveLength(2));
		expect(mockInvoke).toHaveBeenCalledWith("focus_or_create_app_store_window", { url: "https://dev.naia.land/ko/apps" });
		expect(mockSetActiveApp).not.toHaveBeenCalledWith("browser");
		expect(mockNavigate).not.toHaveBeenCalled();
	});

	it("hides the web app store item on the Steam build (#727)", async () => {
		channel.value = "steam";
		resetDistributionChannelForTests();
		try {
			render(<AppBar />);
			await new Promise((r) => setTimeout(r, 20));
			expect(
				screen.queryByRole("button", { name: "appbar.appStore" }),
			).toBeNull();
			fireEvent.click(screen.getByTitle("appbar.addItem"));
			await new Promise((r) => setTimeout(r, 20));
			expect(screen.queryByText("appbar.appStore")).toBeNull();
			expect(screen.getByText("appbar.addShortcut")).toBeDefined();
		} finally {
			channel.value = "standard";
			resetDistributionChannelForTests();
		}
	});

	it("opens add-url dialog when + clicked", async () => {
		resetDistributionChannelForTests();
		render(<AppBar />);
		fireEvent.click(screen.getByTitle("appbar.addItem"));
		expect(screen.getByText("appbar.addShortcut")).toBeDefined();
		expect(screen.getByText("appbar.addApp")).toBeDefined();
		expect(await screen.findByText("appbar.appStore")).toBeDefined();
		// 바로가기·앱·파일·앱스토어 넷. 앱스토어 항목이 #471 에서 늘었다.
		expect(
			document.querySelectorAll(".app-bar-url-dialog__section"),
		).toHaveLength(4);
	});

	it("calls pushModal when add dialog opens", () => {
		render(<AppBar />);
		fireEvent.click(screen.getByTitle("appbar.addItem"));
		expect(mockPushModal).toHaveBeenCalledTimes(1);
	});

	it("calls popModal when overlay is clicked (dialog closes)", () => {
		render(<AppBar />);
		fireEvent.click(screen.getByTitle("appbar.addItem"));
		// click overlay (dialog backdrop)
		const overlay = document.querySelector(".app-bar-url-dialog-overlay")!;
		fireEvent.click(overlay);
		expect(mockPopModal).toHaveBeenCalledTimes(1);
	});

	it("opens URL input dialog when 링크 추가 section clicked", () => {
		render(<AppBar />);
		fireEvent.click(screen.getByTitle("appbar.addItem"));
		fireEvent.click(screen.getByText("appbar.addShortcut").closest("button")!);
		expect(screen.getByPlaceholderText("appbar.enterUrl")).toBeDefined();
	});

	it("pushModal stays at 1 during addUrlDialog→urlInputDialog transition", () => {
		render(<AppBar />);
		fireEvent.click(screen.getByTitle("appbar.addItem"));
		// pushModal called once when isAnyDialogOpen first becomes true
		expect(mockPushModal).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByText("appbar.addShortcut").closest("button")!);
		// isAnyDialogOpen stays true during transition — effect does NOT re-run,
		// so pushModal is NOT called again (single-boolean optimization prevents
		// browser_wv_show/hide flash between dialogs)
		expect(mockPushModal).toHaveBeenCalledTimes(1);
	});
});

describe("AppBar — installed app removal", () => {
	beforeEach(() => {
		localStorage.removeItem("naia-app-bar-order");
		registeredApps.value = [];
		appListVersion.value = 0;
		vi.mocked(appRegistry.list).mockImplementation(() => registeredApps.value);
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	/** 설치된 앱을 목록에 하나 세우고 우클릭 메뉴를 연다. */
	async function renderWithInstalledApp() {
		const { appRegistry } = await import("../../lib/app-registry");
		const descriptor = {
			id: "notes",
			name: "Notes",
			source: "installed" as const,
			center: () => null,
		};
		vi.mocked(appRegistry.list).mockReturnValue([descriptor]);
		vi.mocked(appRegistry.get).mockImplementation((id: string) =>
			id === descriptor.id ? descriptor : undefined,
		);
		render(<AppBar />);
		fireEvent.contextMenu(screen.getByTitle("Notes"));
	}

	// 디스크에서 지우는 것은 되돌릴 수 없다(UC-QUALITY-DESTRUCTIVE-AFFORDANCE).
	// 확인을 거절하면 지우는 호출 자체가 일어나지 않아야 한다 — 물어만 보고
	// 답과 무관하게 지우면 확인은 장식이다.
	it("does not remove anything when the user declines the confirmation", async () => {
		const { removeInstalledApp } = await import("../../lib/app-loader");
		vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));

		await renderWithInstalledApp();
		fireEvent.click(screen.getByText("appbar.removeApp"));

		expect(globalThis.confirm).toHaveBeenCalledTimes(1);
		expect(removeInstalledApp).not.toHaveBeenCalled();
		expect(screen.getByTitle("Notes")).toBeInTheDocument();
	});

	it("removes the app only after the user confirms", async () => {
		const { removeInstalledApp } = await import("../../lib/app-loader");
		vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
		vi.mocked(removeInstalledApp).mockResolvedValueOnce(undefined);

		await renderWithInstalledApp();
		fireEvent.click(screen.getByText("appbar.removeApp"));

		expect(globalThis.confirm).toHaveBeenCalledTimes(1);
		expect(removeInstalledApp).toHaveBeenCalledWith("notes");
	});

	it("keeps the app visible and announces a disk removal failure", async () => {
		const { appRegistry } = await import("../../lib/app-registry");
		const { removeInstalledApp } = await import("../../lib/app-loader");
		const descriptor = {
			id: "notes",
			name: "Notes",
			source: "installed" as const,
			center: () => null,
		};
		vi.mocked(appRegistry.list).mockReturnValue([descriptor]);
		vi.mocked(appRegistry.get).mockImplementation((id: string) =>
			id === descriptor.id ? descriptor : undefined,
		);
		vi.mocked(removeInstalledApp).mockRejectedValueOnce(
			new Error("permission denied"),
		);
		vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));

		render(<AppBar />);
		// 제거는 탭 우클릭 메뉴로 옮겨졌다(#471).
		fireEvent.contextMenu(screen.getByTitle("Notes"));
		fireEvent.click(screen.getByText("appbar.removeApp"));

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"hardkoG1a.appBar.removeFailed",
		);
		expect(screen.getByTitle("Notes")).toBeInTheDocument();
	});

	it("separates appbar.closeApp above appbar.removeApp only when the app is active or mounted in background (#872)", async () => {
		const { appRegistry } = await import("../../lib/app-registry");
		const { removeInstalledApp } = await import("../../lib/app-loader");
		const descriptor = {
			id: "notes",
			name: "Notes",
			source: "installed" as const,
			keepAlive: true,
			center: () => null,
		};
		vi.mocked(appRegistry.list).mockReturnValue([descriptor]);
		vi.mocked(appRegistry.get).mockImplementation((id: string) =>
			id === descriptor.id ? descriptor : undefined,
		);
		storeRuntime.activeApp = null;
		storeRuntime.activatedApps = [];
		storeRuntime.closedApps = [];

		const { rerender } = render(<AppBar />);
		expect(document.querySelector(".app-bar-tab__running-dot")).toBeNull();
		fireEvent.contextMenu(screen.getByTitle("Notes"));
		expect(screen.queryByText("appbar.closeApp")).toBeNull();
		expect(screen.getByText("appbar.removeApp")).toBeInTheDocument();

		// Background-mounted keepAlive app: running dot + closeApp above removeApp
		fireEvent.click(window);
		storeRuntime.activatedApps = ["notes"];
		rerender(<AppBar />);
		expect(document.querySelector(".app-bar-tab__running-dot")).not.toBeNull();

		fireEvent.contextMenu(screen.getByTitle("Notes"));
		const items = Array.from(
			document.querySelectorAll(".app-bar-ctx-menu__item"),
		).map((el) => el.textContent);
		expect(items).toEqual(["appbar.closeApp", "appbar.removeApp"]);
		expect(document.querySelector(".app-bar-ctx-menu__divider")).not.toBeNull();

		fireEvent.click(screen.getByText("appbar.closeApp"));
		expect(mockCloseApp).toHaveBeenCalledWith("notes");
		expect(mockSendAppSkillsClear).toHaveBeenCalledWith("notes");
		expect(removeInstalledApp).not.toHaveBeenCalled();

		storeRuntime.activeApp = null;
		storeRuntime.activatedApps = [];
		storeRuntime.closedApps = [];
	});

	it("portals the right-click context menu to document.body and stops propagation in web mode", async () => {
		vi.stubEnv("MODE", "web");
		const windowCtxSpy = vi.fn();
		window.addEventListener("contextmenu", windowCtxSpy);
		try {
			const { appRegistry } = await import("../../lib/app-registry");
			const installedApp = {
				id: "notes",
				name: "Notes",
				source: "installed" as const,
				builtIn: false,
				center: () => null,
			};
			const builtInApp = {
				id: "projects",
				name: "Projects",
				builtIn: true,
				center: () => null,
			};
			vi.mocked(appRegistry.list).mockReturnValue([installedApp, builtInApp]);
			vi.mocked(appRegistry.get).mockImplementation((id: string) =>
				id === installedApp.id
					? installedApp
					: id === builtInApp.id
						? builtInApp
						: undefined,
			);

			render(<AppBar />);

			// Built-in app must remain non-removable (shows disabled built-in notice)
			fireEvent.contextMenu(screen.getByTitle("Projects"), {
				clientX: 80,
				clientY: 20,
			});
			expect(document.querySelector(".app-bar-ctx-menu")).not.toBeNull();
			expect(screen.getByTestId("app-bar-ctx-builtin-notice")).toBeDisabled();
			expect(screen.queryByText("appbar.removeApp")).toBeNull();

			// Non-builtIn app opens context menu portaled to document.body without bubbling to window
			windowCtxSpy.mockClear();
			fireEvent.contextMenu(screen.getByTitle("Notes"), {
				clientX: 120,
				clientY: 20,
			});
			const menu = document.querySelector(".app-bar-ctx-menu") as HTMLElement | null;
			expect(menu).not.toBeNull();
			expect(menu?.parentElement).toBe(document.body);
			expect(menu?.closest(".app-bar")).toBeNull();
			expect(screen.getByText("appbar.removeApp")).toBeInTheDocument();
			expect(windowCtxSpy).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("contextmenu", windowCtxSpy);
			vi.unstubAllEnvs();
		}
	});
});

// ── Edit mode (#295) ─────────────────────────────────────────────────────────

describe("AppBar — edit mode (#295)", () => {
	beforeEach(() => {
		localStorage.removeItem("naia-app-bar-order");
		registeredApps.value = [];
		appListVersion.value = 0;
		vi.mocked(appRegistry.list).mockImplementation(() => registeredApps.value);
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("edit button hidden when no shortcuts", async () => {
		mockLoadBrowserShortcuts.mockResolvedValue([]);
		render(<AppBar />);
		// Wait for shortcuts to load (async)
		await act(async () => {});
		expect(document.querySelector(".app-bar-edit")).toBeNull();
	});

	it("edit button appears when shortcuts exist", async () => {
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		render(<AppBar />);
		await act(async () => {});
		expect(document.querySelector(".app-bar-edit")).toBeDefined();
	});

	it("clicking edit button toggles app-bar-edit--active class", async () => {
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		render(<AppBar />);
		await act(async () => {});
		const btn = document.querySelector(".app-bar-edit") as HTMLButtonElement;
		expect(btn.classList.contains("app-bar-edit--active")).toBe(false);
		fireEvent.click(btn);
		expect(btn.classList.contains("app-bar-edit--active")).toBe(true);
	});

	it("in edit mode, ✕ delete button appears on each shortcut", async () => {
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		render(<AppBar />);
		await act(async () => {});
		// Enter edit mode
		fireEvent.click(document.querySelector(".app-bar-edit")!);
		// ✕ button should appear
		expect(screen.getByTitle("hardkoG1a.appBar.deleteShortcut")).toBeDefined();
	});

	it("clicking ✕ calls removeBrowserShortcut with correct url", async () => {
		const updated: (typeof SHORTCUT)[] = [];
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		mockRemoveBrowserShortcut.mockResolvedValue(updated);
		render(<AppBar />);
		await act(async () => {});
		fireEvent.click(document.querySelector(".app-bar-edit")!);
		fireEvent.click(screen.getByTitle("hardkoG1a.appBar.deleteShortcut"));
		expect(mockRemoveBrowserShortcut).toHaveBeenCalledWith(SHORTCUT.url);
	});

	it("clicking shortcut in edit mode opens icon editor dialog", async () => {
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		render(<AppBar />);
		await act(async () => {});
		fireEvent.click(document.querySelector(".app-bar-edit")!);
		// In edit mode, clicking shortcut opens icon editor (not browser navigation)
		const shortcutBtn = document.querySelector(
			".app-bar-tab--edit",
		) as HTMLButtonElement;
		fireEvent.click(shortcutBtn);
		// Icon editor input should appear
		expect(
			screen.getByPlaceholderText("hardkoG1a.appBar.shortcutIconPlaceholder"),
		).toBeDefined();
	});

	it("icon editor save calls updateBrowserShortcutIcon", async () => {
		const afterUpdate = [{ ...SHORTCUT, iconUrl: "🎯" }];
		mockLoadBrowserShortcuts.mockResolvedValue([SHORTCUT]);
		mockUpdateBrowserShortcutIcon.mockResolvedValue(afterUpdate);
		render(<AppBar />);
		await act(async () => {});
		fireEvent.click(document.querySelector(".app-bar-edit")!);
		fireEvent.click(document.querySelector(".app-bar-tab--edit")!);
		// Type new icon
		const input = screen.getByPlaceholderText(
			"hardkoG1a.appBar.shortcutIconPlaceholder",
		);
		fireEvent.change(input, { target: { value: "🎯" } });
		// Submit
		fireEvent.click(screen.getByText("settings.save"));
		await act(async () => {});
		expect(mockUpdateBrowserShortcutIcon).toHaveBeenCalledWith(
			SHORTCUT.url,
			"🎯",
		);
	});

	it("renders BgmPlayer in web mode for YouTube BGM playback", async () => {
		vi.stubEnv("MODE", "web");
		try {
			const { container } = render(<AppBar />);
			await act(async () => {});
			// The first render loads the player through React.lazy on a cold worker.
			await waitFor(
				() => expect(container.querySelector(".bgm-player")).not.toBeNull(),
				{ timeout: 4000 },
			);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("preserves the same audio element when opening an app and returning home", async () => {
		vi.stubEnv("MODE", "web");
		try {
			const view = render(<AppBar homeCompact />);
			const player = () => view.container.querySelector(".bgm-player audio");
			await waitFor(() => expect(player()).toBeTruthy(), { timeout: 4000 });
			const before = player();
			view.rerender(<AppBar />);
			expect(player()).toBe(before);
			view.rerender(<AppBar homeCompact />);
			expect(player()).toBe(before);
			expect(view.container.querySelectorAll(".bgm-player")).toHaveLength(1);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("R8: web mode places settings once directly after the BGM player", async () => {
		vi.stubEnv("MODE", "web");
		try {
			const { container } = render(<AppBar />);
			await act(async () => {});
			await waitFor(
				() => expect(container.querySelector(".bgm-player")).not.toBeNull(),
				{ timeout: 4000 },
			);
			const bgm = container.querySelector(".bgm-player")!;
			const settings = container.querySelector(".app-bar-settings")!;
			// 설정 버튼은 한 번만 렌더된다.
			expect(container.querySelectorAll(".app-bar-settings")).toHaveLength(1);
			for (const id of ["web-brain-status-badge", "web-open-harness-btn", "web-character-card-quick-btn", "web-login-free-credits-btn"]) {
				expect(screen.queryByTestId(id)).toBeNull();
			}
			// 음악 플레이어 바로 뒤가 설정이며, 설정이 상단바 끝이다.
			expect(bgm.nextElementSibling).toBe(settings);
			expect(container.querySelector(".app-bar")?.lastElementChild).toBe(settings);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("R8: web mode settings keeps entry behavior and keyboard order after the BGM player", async () => {
		vi.stubEnv("MODE", "web");
		try {
			const { container } = render(<AppBar />);
			await act(async () => {});
			await waitFor(() =>
				expect(container.querySelector(".bgm-player")).not.toBeNull(),
			);
			const settings = container.querySelector(
				".app-bar-settings",
			) as HTMLButtonElement;
			// 기존 진입 동작 보존: 클릭하면 설정 앱으로 전환된다.
			fireEvent.click(settings);
			expect(mockSetActiveApp).toHaveBeenCalledWith("settings");
			// 키보드 순서: DOM 순서가 탭 순서를 결정하므로 BGM 뒤·설정이 마지막이다.
			const bar = container.querySelector(".app-bar")!;
			const order = Array.from(
				bar.querySelectorAll("button, [tabindex], audio, input"),
			);
			const bgmIndex = order.findIndex((el) =>
				el.closest(".bgm-player"),
			);
			expect(order.indexOf(settings)).toBeGreaterThan(bgmIndex);
			expect(order[order.length - 1]?.closest(".app-bar-settings")).not.toBeNull();
			// 좁은 화면 가로 배치: 상단바는 가로 flex(세로 적층 아님)이며 설정은 축소되지 않는다.
			const css = readFileSync(resolve(__dirname, "../../styles/global.css"), "utf8");
			expect(css).toMatch(/\.app-bar\s*\{[^}]*display:\s*flex;/s);
			expect(css).toMatch(/\.app-bar-settings\s*\{[^}]*flex-shrink:\s*0;/s);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("R8: desktop mode keeps the BGM player before settings", async () => {
		const { container } = render(<AppBar />);
		await act(async () => {});
		await waitFor(() => expect(container.querySelector(".bgm-player")).not.toBeNull());
		expect(container.querySelector(".bgm-player")?.nextElementSibling).toBe(
			container.querySelector(".app-bar-settings"),
		);
	});
});

// ── Drag-to-reorder mini-apps ────────────────────────────────────────────────

describe("AppBar — drag-to-reorder mini-apps", () => {
	const APPS = [
		{ id: "ax-dashboard", name: "AX Dashboard", icon: "📊", center: () => null },
		{ id: "land.naia.charcard", name: "CharCard", icon: "🃏", center: () => null },
		{ id: "land.naia.slides", name: "Slides", icon: "📽️", center: () => null },
	];

	function getRenderedModeIds(container: HTMLElement): string[] {
		return Array.from(
			container.querySelectorAll(".app-bar-tab-wrapper[data-app-id]"),
		).map((el) => el.getAttribute("data-app-id") ?? "");
	}

	beforeEach(() => {
		localStorage.removeItem("naia-app-bar-order");
		registeredApps.value = [];
		appListVersion.value = 0;
		vi.mocked(appRegistry.list).mockImplementation(() => registeredApps.value);
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		localStorage.removeItem("naia-app-bar-order");
		registeredApps.value = [];
		appListVersion.value = 0;
		vi.mocked(appRegistry.list).mockImplementation(() => registeredApps.value);
	});

	it("renders default app rail in exact order: ax-dashboard -> workspace (explorer) -> app-store -> remaining apps", async () => {
		channel.value = "standard";
		resetDistributionChannelForTests();
		registeredApps.value = [
			{ id: "land.naia.slides", name: "Slides", icon: "📽️", center: () => null },
			{ id: "ax-dashboard", name: "AX Dashboard", icon: "📊", center: () => null },
			{ id: "land.naia.charcard", name: "CharCard", icon: "🃏", center: () => null },
		];

		const { container } = render(<AppBar />);
		await screen.findByRole("button", { name: "appbar.appStore" });

		const tabBar = container.querySelector(".app-bar-tabs") as HTMLElement;
		const orderedIds = Array.from(tabBar.children)
			.map((el) => {
				const appId = el.getAttribute("data-app-id");
				if (appId) return appId;
				if (el.getAttribute("aria-label") === "appbar.appStore") {
					return "app-store";
				}
				return null;
			})
			.filter((id): id is string => id !== null && id !== "desktop" && id !== "browser");

		expect(orderedIds).toEqual([
			"ax-dashboard",
			"workspace",
			"app-store",
			"land.naia.slides",
			"land.naia.charcard",
		]);
	});

	it("marks mini-app tab wrappers draggable, highlights drag-over, reorders on drop, and persists across remount", () => {
		registeredApps.value = APPS;
		const { container, unmount } = render(<AppBar />);

		expect(getRenderedModeIds(container)).toEqual([
			"ax-dashboard",
			"land.naia.charcard",
			"land.naia.slides",
		]);

		const slidesWrapper = container.querySelector(
			'.app-bar-tab-wrapper[data-app-id="land.naia.slides"]',
		) as HTMLElement;
		const axWrapper = container.querySelector(
			'.app-bar-tab-wrapper[data-app-id="ax-dashboard"]',
		) as HTMLElement;

		expect(slidesWrapper.getAttribute("draggable")).toBe("true");
		expect(axWrapper.getAttribute("draggable")).toBe("true");

		fireEvent.dragStart(slidesWrapper);
		fireEvent.dragOver(axWrapper);
		expect(axWrapper.classList.contains("app-bar-tab-wrapper--drag-over")).toBe(
			true,
		);

		fireEvent.drop(axWrapper);
		fireEvent.dragEnd(slidesWrapper);

		expect(axWrapper.classList.contains("app-bar-tab-wrapper--drag-over")).toBe(
			false,
		);
		expect(getRenderedModeIds(container)).toEqual([
			"land.naia.slides",
			"ax-dashboard",
			"land.naia.charcard",
		]);
		expect(JSON.parse(localStorage.getItem("naia-app-bar-order") ?? "[]")).toEqual([
			"land.naia.slides",
			"ax-dashboard",
			"land.naia.charcard",
		]);

		// Simulate reload/remount and verify persisted order is restored
		unmount();
		const remounted = render(<AppBar />);
		expect(getRenderedModeIds(remounted.container)).toEqual([
			"land.naia.slides",
			"ax-dashboard",
			"land.naia.charcard",
		]);

		// Core fixed tabs remain anchored in their left slots
		const coreTabs = Array.from(
			remounted.container.querySelectorAll(".app-bar-tabs > button[data-app-id]"),
		).map((el) => el.getAttribute("data-app-id"));
		expect(coreTabs).toEqual(["desktop", "browser", "workspace"]);
	});

	it("preserves right-click context menu portal after reordering", () => {
		const installedApps = APPS.map((app) => ({
			...app,
			source: "installed" as const,
			builtIn: false,
		}));
		registeredApps.value = installedApps;
		vi.mocked(appRegistry.get).mockImplementation((id: string) =>
			installedApps.find((a) => a.id === id) as any,
		);

		const { container } = render(<AppBar />);
		const slidesWrapper = container.querySelector(
			'.app-bar-tab-wrapper[data-app-id="land.naia.slides"]',
		) as HTMLElement;
		const axWrapper = container.querySelector(
			'.app-bar-tab-wrapper[data-app-id="ax-dashboard"]',
		) as HTMLElement;

		fireEvent.dragStart(slidesWrapper);
		fireEvent.dragOver(axWrapper);
		fireEvent.drop(axWrapper);
		fireEvent.dragEnd(slidesWrapper);

		fireEvent.contextMenu(screen.getByTitle("Slides"), {
			clientX: 100,
			clientY: 20,
		});
		const menu = document.querySelector(".app-bar-ctx-menu");
		expect(menu).not.toBeNull();
		expect(menu?.parentElement).toBe(document.body);
		expect(screen.getByText("appbar.removeApp")).toBeInTheDocument();
	});

	it("opens non-silent context menu with disabled built-in notice when right-clicking a built-in app", () => {
		const builtInApps = [
			{
				id: "ax-dashboard",
				name: "AX 대시보드",
				icon: "📋",
				center: () => null,
				source: "code" as const,
				builtIn: true,
			},
		];
		registeredApps.value = builtInApps;
		vi.mocked(appRegistry.get).mockImplementation((id: string) =>
			builtInApps.find((a) => a.id === id) as any,
		);

		render(<AppBar />);
		fireEvent.contextMenu(screen.getByTitle("AX 대시보드"), {
			clientX: 120,
			clientY: 24,
		});

		const menu = document.querySelector(".app-bar-ctx-menu");
		expect(menu).not.toBeNull();
		expect(menu?.parentElement).toBe(document.body);
		const notice = screen.getByTestId("app-bar-ctx-builtin-notice");
		expect(notice).toBeDisabled();
		expect(notice).toHaveTextContent("appbar.builtInCannotRemove");
		expect(screen.queryByText("appbar.removeApp")).toBeNull();
	});
});
