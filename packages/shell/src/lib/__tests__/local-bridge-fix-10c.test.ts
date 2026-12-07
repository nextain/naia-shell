// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalBridgeSettingsSection } from "../../components/LocalBridgeSettingsSection";
import { createBgmPlaybackPort } from "../bgm-playback";
import { executeBgmSkill } from "../bgm-skill";
import { browserHostTools } from "../browser-host-skill";
import { isReadyToChat } from "../config";
import { setMasWebCoreForTests } from "../web-runtime/mas-web-core";
import {
	forgetInstalledChatEngineForTests,
	syncWebChatEngineWithAuth,
	syncWebChatEngineWithStoredChoice,
} from "../web-runtime/web-chat-engine-choice";
import {
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../web-runtime/web-engine-select";

describe("B-FIX-10C regressions ([H3], [H4], [M1], [L1])", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setLocalBridgeAgent(null);
		setWebChatEngine("direct");
		forgetInstalledChatEngineForTests();
		setMasWebCoreForTests(null);
	});

	afterEach(() => {
		cleanup();
		setMasWebCoreForTests(null);
		setLocalBridgeAgent(null);
		forgetInstalledChatEngineForTests();
		vi.restoreAllMocks();
	});

	describe("[H3] Desktop persistToken: true restart hydration", () => {
		it("probes health and calls activateLocalBridge with baseUrl when desktop sidecar is reachable", async () => {
			setWebChatEngine("local-bridge");
			const probeLocalBridgeHealth = vi.fn(async () => ({
				ok: true,
				baseUrl: "http://127.0.0.1:41234",
			}));
			const autoStartDesktopBridge = vi.fn(async () => ({
				ok: true,
				baseUrl: "http://127.0.0.1:49999",
			}));
			const activateLocalBridge = vi.fn();

			const status = await syncWebChatEngineWithStoredChoice({
				hasLocalBridgeToken: () => true,
				canAutoStartDesktopBridge: () => true,
				probeLocalBridgeHealth,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(status).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");
			expect(probeLocalBridgeHealth).toHaveBeenCalledTimes(1);
			expect(autoStartDesktopBridge).not.toHaveBeenCalled();
			expect(activateLocalBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).toHaveBeenCalledWith({
				baseUrl: "http://127.0.0.1:41234",
			});
		});

		it("re-runs autoStartDesktopBridge and re-activates when persisted token points to a dead sidecar", async () => {
			setWebChatEngine("local-bridge");
			const probeLocalBridgeHealth = vi.fn(async () => ({
				ok: false,
				baseUrl: "http://127.0.0.1:41234",
			}));
			const autoStartDesktopBridge = vi.fn(async () => ({
				ok: true,
				baseUrl: "http://127.0.0.1:54321",
			}));
			const activateLocalBridge = vi.fn();

			const status = await syncWebChatEngineWithAuth({
				resolveEngine: () => "direct",
				isMobile: () => false,
				hasLocalBridgeToken: () => true,
				canAutoStartDesktopBridge: () => true,
				probeLocalBridgeHealth,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(status).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");
			expect(probeLocalBridgeHealth).toHaveBeenCalledTimes(1);
			expect(autoStartDesktopBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).toHaveBeenCalledWith({
				baseUrl: "http://127.0.0.1:54321",
			});
		});

		it("falls back to direct when persisted token sidecar is dead and auto-start fails", async () => {
			setWebChatEngine("local-bridge");
			const probeLocalBridgeHealth = vi.fn(async () => ({ ok: false }));
			const autoStartDesktopBridge = vi.fn(async () => ({ ok: false }));
			const activateLocalBridge = vi.fn();

			const status = await syncWebChatEngineWithStoredChoice({
				hasLocalBridgeToken: () => true,
				canAutoStartDesktopBridge: () => true,
				probeLocalBridgeHealth,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(status).toBe("direct");
			expect(getWebChatEngine()).toBe("direct");
			expect(probeLocalBridgeHealth).toHaveBeenCalledTimes(1);
			expect(autoStartDesktopBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).not.toHaveBeenCalled();
		});

		it("deduplicates concurrent desktop persisted-token hydrations", async () => {
			setWebChatEngine("local-bridge");
			let resolveProbe!: (val: { ok: boolean; baseUrl?: string }) => void;
			const probeLocalBridgeHealth = vi.fn(
				() =>
					new Promise<{ ok: boolean; baseUrl?: string }>((resolve) => {
						resolveProbe = resolve;
					}),
			);
			const activateLocalBridge = vi.fn();

			const calls = [
				syncWebChatEngineWithStoredChoice({
					hasLocalBridgeToken: () => true,
					canAutoStartDesktopBridge: () => true,
					probeLocalBridgeHealth,
					activateLocalBridge,
				}),
				syncWebChatEngineWithStoredChoice({
					hasLocalBridgeToken: () => true,
					canAutoStartDesktopBridge: () => true,
					probeLocalBridgeHealth,
					activateLocalBridge,
				}),
			];

			expect(probeLocalBridgeHealth).toHaveBeenCalledTimes(1);
			resolveProbe({ ok: true, baseUrl: "http://127.0.0.1:45555" });
			const results = await Promise.all(calls);
			expect(results).toEqual(["ready", "ready"]);
			expect(activateLocalBridge).toHaveBeenCalledTimes(1);
		});
	});

	describe("[M1] browserHostTools hides BROWSER_HOST_TOOLS in MAS", () => {
		it("returns empty list in MAS even when browser host flag is enabled", () => {
			setMasWebCoreForTests(true);
			const tools = browserHostTools("darwin", {
				env: { VITE_NAIA_EGO_HOST: "1" },
				config: null,
			});
			expect(tools).toEqual([]);
		});

		it("advertises BROWSER_HOST_TOOLS on non-MAS desktop when enabled", () => {
			setMasWebCoreForTests(false);
			const tools = browserHostTools("darwin", {
				env: { VITE_NAIA_EGO_HOST: "1" },
				config: null,
			});
			expect(tools.length).toBeGreaterThan(0);
		});
	});

	describe("[H4] MAS usesWebAgentCore parity in config and bgm-skill", () => {
		it("treats webllm as ready to chat without API key in MAS", () => {
			localStorage.setItem(
				"naia-config",
				JSON.stringify({ provider: "webllm", model: "Qwen3.5-4B-q4f16_1-MLC" }),
			);
			setMasWebCoreForTests(false);
			expect(isReadyToChat()).toBe(false);

			setMasWebCoreForTests(true);
			expect(isReadyToChat()).toBe(true);
		});

		it("updates BGM playback state immediately on pause/resume/stop in MAS", async () => {
			setMasWebCoreForTests(true);
			const playback = createBgmPlaybackPort();
			const started = playback.request({
				videoId: "abc123def45",
				title: "MAS Test Track",
			});
			playback.observe({
				playbackId: started.playbackId,
				sequence: started.sequence + 1,
				status: "playing",
			});
			const emitBgm = vi.fn(async () => {});
			const search = vi.fn(async () => []);

			await executeBgmSkill({ action: "pause" }, { playback, emitBgm, search });
			expect(playback.current()?.status).toBe("paused");

			await executeBgmSkill({ action: "resume" }, { playback, emitBgm, search });
			expect(playback.current()?.status).toBe("playing");

			await executeBgmSkill({ action: "stop" }, { playback, emitBgm, search });
			expect(playback.current()?.status).toBe("ended");
			expect(emitBgm).toHaveBeenCalledTimes(3);
		});
	});

	describe("[L1] LocalBridgeSettingsSection pairing hint uses npx @nextain/naia-bridge", () => {
		it("displays npx @nextain/naia-bridge instead of node ./bin/naia-bridge.mjs", () => {
			render(createElement(LocalBridgeSettingsSection));
			const help = screen.getByTestId("local-bridge-pair-help");
			expect(help.textContent).toContain("npx @nextain/naia-bridge");
			expect(help.textContent).not.toContain("node ./bin/naia-bridge.mjs");
		});
	});
});
