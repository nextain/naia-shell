// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../lib/app-registry";
import {
	isDesktopWebCore,
	isTauriDesktopHost,
	isUnifiedWebUi,
	isWebMode,
	setDesktopWebCoreForTests,
	setWebAssetsModeForTests,
	syncWebModeRootAttribute,
} from "../../lib/web-runtime/web-assets";
import { isWebLoginRequired, setWebLoginRequiredForTests } from "../../lib/web-runtime/web-auth";
import {
	ensureDesktopBridgeAutoMasterBoot,
	resetDesktopBridgeBootStateForTests,
} from "../../lib/web-runtime/desktop-bridge-boot";
import { registerClockApp } from "../../apps/clock/index";
import { registerDiscoverApp } from "../../apps/discover/index";
import { registerMusicApp } from "../../apps/music/index";
import { registerSessionsApp } from "../../apps/sessions/index";
import { registerTerminalApp } from "../../apps/terminal/index";
import { registerProjectsApp } from "../../apps/projects/index";
import { syncStudioAppRegistration } from "../../apps/studio/index";
import {
	LOCAL_BRIDGE_APP_ID,
	registerLocalBridgeApp,
} from "../../apps/local-bridge/index";
import { LocalBridgeApp } from "../../apps/local-bridge/LocalBridgeApp";
import "../../apps/workspace/index";
import { useAppStore } from "../../stores/app";
import {
	activateLocalBridgeEngine,
	deactivateLocalBridgeEngine,
} from "../../lib/web-runtime/local-bridge-lifecycle";
import { SettingsTab } from "../SettingsTab";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
	convertFileSrc: (p: string) => p,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

describe("Wave 2G: PC unified core (VITE_NAIA_DESKTOP_WEB_CORE=1) <-> Web 1:1 UI parity & single Bridge UI", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setWebAssetsModeForTests(false);
		setDesktopWebCoreForTests(true);
		setWebLoginRequiredForTests(null);
		resetDesktopBridgeBootStateForTests();
		syncWebModeRootAttribute();
		useAppStore.getState().setActiveApp("settings");
		useAppStore.getState().setRequestedSettingsTab(null);
	});

	afterEach(() => {
		cleanup();
		deactivateLocalBridgeEngine();
		setDesktopWebCoreForTests(null);
		setWebAssetsModeForTests(null);
		setWebLoginRequiredForTests(null);
		resetDesktopBridgeBootStateForTests();
		syncWebModeRootAttribute();
		document.documentElement.removeAttribute("data-naia-controls");
	});

	it("syncs data-naia-unified='true' while keeping data-naia-web null for PC unified core", () => {
		expect(isWebMode()).toBe(false);
		expect(isDesktopWebCore()).toBe(true);
		expect(isUnifiedWebUi()).toBe(true);
		expect(isTauriDesktopHost()).toBe(false);
		expect(document.documentElement.getAttribute("data-naia-unified")).toBe("true");
		expect(document.documentElement.getAttribute("data-naia-web")).toBeNull();
	});

	it("registers all unified built-in apps including local-bridge under isDesktopWebCore()", () => {
		registerClockApp();
		registerDiscoverApp();
		registerMusicApp();
		registerSessionsApp();
		registerTerminalApp();
		registerProjectsApp();
		registerLocalBridgeApp();
		syncStudioAppRegistration();

		for (const id of [
			"naia-discover",
			"clock",
			"music",
			"sessions",
			"terminal",
			LOCAL_BRIDGE_APP_ID,
			"projects",
			"workspace",
			"land.naia.studio",
		]) {
			expect(appRegistry.get(id), `expected built-in app '${id}'`).toBeTruthy();
		}
		const bridgeApp = appRegistry.get(LOCAL_BRIDGE_APP_ID);
		expect(bridgeApp?.names?.ko).toBe("나이아 브릿지");
		expect(bridgeApp?.names?.en).toBe("Naia Bridge");
	});

	it("renders all 14 modern Settings tabs including standalone top-level 'local', modern Avatar 4-page submenu, and NO inline local bridge inside 'general'", () => {
		const { container } = render(<SettingsTab />);

		const navButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>(".settings-tab-btn"),
		);
		expect(navButtons.length).toBe(14);

		// Standalone top-level 'local' tab exists in navigation
		const localTabBtn = container.querySelector<HTMLButtonElement>(
			'.settings-tab-btn[data-settings-tab="local"]',
		);
		expect(localTabBtn).toBeTruthy();

		// Clicking standalone 'local' tab mounts LocalBridgeSettingsSection viewMode="full"
		fireEvent.click(localTabBtn!);
		expect(screen.getByTestId("local-bridge-settings-section")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-step-1")).toBeTruthy();

		// Clicking 'general' tab does NOT show a 'local' row and does NOT mount LocalBridgeSettingsSection
		const generalTabBtn = container.querySelector<HTMLButtonElement>(
			'.settings-tab-btn[data-settings-tab="general"]',
		);
		expect(generalTabBtn).toBeTruthy();
		fireEvent.click(generalTabBtn!);
		expect(screen.queryByTestId("local-bridge-settings-section")).toBeNull();
		const generalRowButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>(".settings-branch"),
		);
		expect(
			generalRowButtons.some(
				(btn) => btn.textContent?.includes("로컬 연결") || btn.textContent?.includes("Local Connection"),
			),
		).toBe(false);

		// Clicking 'avatar' tab renders all 4 modern Avatar submenu pages
		const avatarTabBtn = container.querySelector<HTMLButtonElement>(
			'.settings-tab-btn[data-settings-tab="avatar"]',
		);
		expect(avatarTabBtn).toBeTruthy();
		fireEvent.click(avatarTabBtn!);
		const avatarPages = Array.from(
			container.querySelectorAll<HTMLButtonElement>("[data-avatar-page]"),
		).map((btn) => btn.getAttribute("data-avatar-page"));
		expect(avatarPages).toEqual(["type", "position", "conversation", "themes"]);
	});

	it("renders unified LocalBridgeSettingsSection inside LocalBridgeApp and closes cleanly", () => {
		useAppStore.getState().setActiveApp(LOCAL_BRIDGE_APP_ID);
		render(<LocalBridgeApp />);

		expect(screen.getByTestId("local-bridge-app")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-settings-section")).toBeTruthy();

		fireEvent.click(screen.getByTestId("local-bridge-app-close"));
		expect(useAppStore.getState().activeApp).toBeNull();
	});

	it("supports 100% offline Desktop WebCore boot without cloud login wall", async () => {
		setWebLoginRequiredForTests(true);
		expect(isWebLoginRequired("1")).toBe(false);
		expect(isWebLoginRequired()).toBe(false);

		const activateEngine = vi.fn();
		const bindAccount = vi.fn();
		const result = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: vi.fn().mockResolvedValue({
				ok: true,
				baseUrl: "http://127.0.0.1:43123",
				token: "tok-offline-loopback",
				snapshot: {
					running: true,
					port: 43123,
					bridgeId: "br-offline-01",
				},
			}),
			activateEngine,
			bindAccount,
			getAccountToken: () => null,
			getStoredBridgeId: () => "br-offline-01",
		});

		expect(result.status).toBe("started_unbound");
		expect(result.baseUrl).toBe("http://127.0.0.1:43123");
		expect(activateEngine).toHaveBeenCalledWith({
			baseUrl: "http://127.0.0.1:43123",
		});
		expect(bindAccount).not.toHaveBeenCalled();
	});

	it("Brain tab shortcut switches cleanly to standalone 'local' Settings tab", () => {
		activateLocalBridgeEngine({ baseUrl: "http://127.0.0.1:43123" });
		useAppStore.getState().setRequestedSettingsTab("brain");
		const { container } = render(<SettingsTab />);

		const openLocalBtn = screen.getByTestId("local-bridge-open-connection-settings");
		fireEvent.click(openLocalBtn);
		const activeLocalTab = container.querySelector(
			'.settings-tab-btn[data-settings-tab="local"].active, .settings-tab-btn[data-settings-tab="local"][aria-current="page"]',
		);
		expect(activeLocalTab).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-open-connection-settings")).toBeNull();
		expect(screen.getByTestId("local-bridge-settings-section")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-step-1")).toBeTruthy();
	});
});
