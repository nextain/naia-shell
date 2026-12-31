// @vitest-environment jsdom
import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
import {
	getWebAuthKey,
	isWebLoginRequired,
	setWebLoginRequiredForTests,
} from "../../lib/web-runtime/web-auth";
import {
	ensureDesktopBridgeAutoMasterBoot,
	resetDesktopBridgeBootStateForTests,
} from "../../lib/web-runtime/desktop-bridge-boot";
import {
	clearLocalBridgeToken,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
} from "../../lib/web-runtime/local-bridge-client";
import { autoStartAndPairDesktopBridge } from "../../lib/web-runtime/local-bridge-desktop-ipc";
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

	it("supports 100% offline Desktop WebCore boot with real naia-bridge autoStartAndPair and zero cloud calls", async () => {
		setWebLoginRequiredForTests(true);
		expect(isWebLoginRequired("1")).toBe(false);
		expect(isWebLoginRequired()).toBe(false);
		expect(getWebAuthKey()).toBeFalsy();
		clearLocalBridgeToken();

		const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "naia-w2g-boot-"));
		const stateDir = path.join(tempRoot, "state");
		const workspaceDir = path.join(tempRoot, "workspace");
		await fsp.mkdir(stateDir, { recursive: true });
		await fsp.mkdir(workspaceDir, { recursive: true });

		const bridgeBin = path.resolve(
			__dirname,
			"../../../../naia-bridge/bin/naia-bridge.mjs",
		);
		const bridge = await new Promise<{
			port: number;
			pairingCode: string;
			bridgeId: string;
			close: () => Promise<void>;
		}>((resolve, reject) => {
			const child = spawn(
				process.execPath,
				[
					bridgeBin,
					"--no-interactive",
					"--no-open",
					"--host",
					"127.0.0.1",
					"--port",
					"0",
					"--state-dir",
					stateDir,
					"--workspace-allow",
					workspaceDir,
					"--origin-allow",
					window.location.origin,
					"--origin-allow",
					"http://127.0.0.1",
					"--origin-allow",
					"http://localhost",
					"--require-approval",
					"--no-relay",
					"--print-ready-json",
				],
				{ stdio: ["pipe", "pipe", "pipe"] },
			) as unknown as {
				stdout: { on: (ev: "data", cb: (chunk: Buffer) => void) => void };
				stderr: { on: (ev: "data", cb: (chunk: Buffer) => void) => void };
				on: (ev: "exit", cb: (code: number | null) => void) => void;
				once: (ev: "exit", cb: () => void) => void;
				kill: (sig?: NodeJS.Signals) => boolean;
			};
			let out = "";
			let settled = false;
			const timer = setTimeout(() => {
				if (!settled) {
					settled = true;
					child.kill("SIGTERM");
					reject(new Error(`Timed out starting naia-bridge: ${out}`));
				}
			}, 15000);
			child.stdout.on("data", (chunk: Buffer) => {
				out += chunk.toString("utf8");
				for (const line of out.split(/\r?\n/)) {
					const trimmed = line.trim();
					if (!trimmed.startsWith("{")) continue;
					try {
						const parsed = JSON.parse(trimmed) as {
							port?: number;
							pairingCode?: string;
							bridgeId?: string;
						};
						if (typeof parsed.port === "number" && typeof parsed.pairingCode === "string") {
							if (!settled) {
								settled = true;
								clearTimeout(timer);
								resolve({
									port: parsed.port,
									pairingCode: parsed.pairingCode,
									bridgeId: parsed.bridgeId ?? "br-offline-ut",
									close: () =>
										new Promise((done) => {
											child.once("exit", () => done());
											child.kill("SIGTERM");
											setTimeout(() => {
												try {
													child.kill("SIGKILL");
												} catch {}
												done();
											}, 3000);
										}),
								});
							}
						}
					} catch {
						// keep reading
					}
				}
			});
			child.stderr.on("data", (chunk: Buffer) => {
				out += chunk.toString("utf8");
			});
			child.on("exit", (code) => {
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					reject(new Error(`naia-bridge exited early (${code}): ${out}`));
				}
			});
		});
		const expectedBaseUrl = `http://127.0.0.1:${bridge.port}`;
		const realFetch = globalThis.fetch.bind(globalThis);
		const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (!url.startsWith(expectedBaseUrl)) {
				throw new Error(`Unexpected non-loopback network call during offline boot: ${url}`);
			}
			return realFetch(input, init);
		});

		try {
			const invokeFn = vi.fn(async (cmd: string) => {
				if (cmd === "naia_bridge_sidecar_start" || cmd === "naia_bridge_sidecar_status") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: bridge.port,
						pairingCode: bridge.pairingCode,
						bridgeId: bridge.bridgeId,
						error: null,
					};
				}
				if (cmd === "naia_bridge_get_config") {
					return {
						base_url: expectedBaseUrl,
						transport_mode: "http",
						relay_url: null,
						bridge_id: bridge.bridgeId,
						workspace_allow: [workspaceDir],
						allow_exec: false,
						allow_browser: false,
					};
				}
				return null;
			});

			const bindAccount = vi.fn();
			const result = await ensureDesktopBridgeAutoMasterBoot({
				isDesktopWebCore: () => true,
				isMasWebCore: () => false,
				isDesktopBridgeIpcAvailable: () => true,
				autoStartAndPair: (opts) =>
					autoStartAndPairDesktopBridge({
						...opts,
						invokeFn,
						fetchImpl: fetchSpy as unknown as typeof fetch,
					}),
				bindAccount,
			});

			expect(result.status).toBe("started_unbound");
			expect(result.baseUrl).toBe(expectedBaseUrl);
			expect(bindAccount).not.toHaveBeenCalled();

			const persistedToken = getLocalBridgeToken();
			expect(persistedToken).toBeTruthy();
			expect(loadLocalBridgeConfig().baseUrl).toBe(expectedBaseUrl);

			// Verify real HTTP /health responds 200 on the paired loopback bridge
			const healthRes = await realFetch(`${expectedBaseUrl}/health`, {
				headers: { Authorization: `Bearer ${persistedToken}` },
			});
			expect(healthRes.status).toBe(200);
		} finally {
			await bridge.close();
			await fsp.rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("preserves Local Connection Settings tab and Naia Bridge app in classic desktop mode", () => {
		setDesktopWebCoreForTests(false);
		setWebAssetsModeForTests(false);
		registerLocalBridgeApp();
		expect(appRegistry.get(LOCAL_BRIDGE_APP_ID)).toBeTruthy();

		const { container } = render(<SettingsTab />);
		const localTabBtn = container.querySelector<HTMLButtonElement>(
			'.settings-tab-btn[data-settings-tab="local"]',
		);
		expect(localTabBtn).toBeTruthy();
		fireEvent.click(localTabBtn!);
		expect(screen.getByTestId("local-bridge-settings-section")).toBeTruthy();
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
