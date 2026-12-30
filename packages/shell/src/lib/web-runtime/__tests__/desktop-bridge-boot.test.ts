// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureDesktopBridgeAutoMasterBoot,
	resetDesktopBridgeBootStateForTests,
	startDesktopBridgeAutoMasterLifecycle,
} from "../desktop-bridge-boot";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
	saveLocalBridgeConfig,
} from "../local-bridge-client";
import { autoStartAndPairDesktopBridge } from "../local-bridge-desktop-ipc";

describe("desktop-bridge-boot (#11 zero-setup auto-master boot)", () => {
	beforeEach(() => {
		resetDesktopBridgeBootStateForTests();
	});

	afterEach(() => {
		resetDesktopBridgeBootStateForTests();
		vi.restoreAllMocks();
	});

	it("skips when not Desktop WebCore, when MAS sandbox, or when Tauri IPC is unavailable", async () => {
		const autoStartAndPair = vi.fn();

		// Legacy desktop / web
		expect(
			await ensureDesktopBridgeAutoMasterBoot({
				isDesktopWebCore: () => false,
				isMasWebCore: () => false,
				isDesktopBridgeIpcAvailable: () => true,
				autoStartAndPair,
			}),
		).toEqual({ status: "skipped" });

		// MAS App Sandbox must never auto-start embedded sidecar
		expect(
			await ensureDesktopBridgeAutoMasterBoot({
				isDesktopWebCore: () => true,
				isMasWebCore: () => true,
				isDesktopBridgeIpcAvailable: () => true,
				autoStartAndPair,
			}),
		).toEqual({ status: "skipped" });

		// Missing Tauri IPC (e.g. web browser)
		expect(
			await ensureDesktopBridgeAutoMasterBoot({
				isDesktopWebCore: () => true,
				isMasWebCore: () => false,
				isDesktopBridgeIpcAvailable: () => false,
				autoStartAndPair,
			}),
		).toEqual({ status: "skipped" });

		expect(autoStartAndPair).not.toHaveBeenCalled();
	});

	it("auto-starts, pairs, activates local-bridge, and binds as pc account master once token arrives (deduped)", async () => {
		let accountToken: string | null = null;
		const autoStartAndPair = vi.fn().mockResolvedValue({
			ok: true,
			baseUrl: "http://127.0.0.1:42424",
			token: "bridge-session-token",
			snapshot: {
				running: true,
				mode: "embedded",
				host: "127.0.0.1",
				port: 42424,
				pairingCode: "123456",
				bridgeId: "br_pc_dev_1",
				error: null,
			},
		});
		const activateEngine = vi.fn();
		const bindAccount = vi.fn().mockResolvedValue({
			ok: true,
			accountId: "acc_1",
			bridgeId: "br_pc_dev_1",
			isMaster: true,
		});

		const deps = {
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair,
			activateEngine,
			bindAccount,
			getAccountToken: () => accountToken,
		};

		// 1. Boot before sign-in: starts sidecar and activates engine, does not bind yet
		const res1 = await ensureDesktopBridgeAutoMasterBoot(deps);
		expect(res1).toEqual({
			status: "started_unbound",
			baseUrl: "http://127.0.0.1:42424",
			bridgeId: "br_pc_dev_1",
		});
		expect(autoStartAndPair).toHaveBeenCalledTimes(1);
		expect(autoStartAndPair).toHaveBeenCalledWith({ persistToken: true });
		expect(activateEngine).toHaveBeenCalledWith({
			baseUrl: "http://127.0.0.1:42424",
		});
		expect(bindAccount).not.toHaveBeenCalled();

		// 2. Sign-in occurs: binds account as platform "pc" without restarting sidecar
		accountToken = "naia-account-token-1";
		const res2 = await ensureDesktopBridgeAutoMasterBoot(deps);
		expect(res2).toEqual({
			status: "bound",
			baseUrl: "http://127.0.0.1:42424",
			bridgeId: "br_pc_dev_1",
		});
		expect(autoStartAndPair).toHaveBeenCalledTimes(1);
		expect(bindAccount).toHaveBeenCalledTimes(1);
		expect(bindAccount).toHaveBeenCalledWith({
			baseUrl: "http://127.0.0.1:42424",
			transportMode: "http",
			bridgeId: "br_pc_dev_1",
			accountToken: "naia-account-token-1",
			platform: "pc",
			token: "bridge-session-token",
		});

		// 3. Repeated event with same bridgeId + token is deduped
		const res3 = await ensureDesktopBridgeAutoMasterBoot(deps);
		expect(res3).toEqual({
			status: "already_bound",
			baseUrl: "http://127.0.0.1:42424",
			bridgeId: "br_pc_dev_1",
		});
		expect(bindAccount).toHaveBeenCalledTimes(1);
	});

	it("listens for naia-web-auth-changed and naia-config-changed to bind upon login", async () => {
		let accountToken: string | null = null;
		const autoStartAndPair = vi.fn().mockResolvedValue({
			ok: true,
			baseUrl: "http://127.0.0.1:43434",
			token: "bridge-token-2",
			snapshot: {
				running: true,
				mode: "embedded",
				host: "127.0.0.1",
				port: 43434,
				pairingCode: "654321",
				bridgeId: "br_pc_dev_2",
				error: null,
			},
		});
		const activateEngine = vi.fn();
		const bindAccount = vi.fn().mockResolvedValue({ ok: true });

		const stop = startDesktopBridgeAutoMasterLifecycle({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair,
			activateEngine,
			bindAccount,
			getAccountToken: () => accountToken,
		});

		await vi.waitFor(() => expect(autoStartAndPair).toHaveBeenCalledTimes(1));
		expect(bindAccount).not.toHaveBeenCalled();

		accountToken = "naia-login-key-2";
		window.dispatchEvent(new Event("naia-web-auth-changed"));
		await vi.waitFor(() => expect(bindAccount).toHaveBeenCalledTimes(1));
		expect(bindAccount).toHaveBeenCalledWith(
			expect.objectContaining({
				baseUrl: "http://127.0.0.1:43434",
				transportMode: "http",
				bridgeId: "br_pc_dev_2",
				accountToken: "naia-login-key-2",
				platform: "pc",
			}),
		);

		stop();
	});

	it("R13 B2: desktop auto-start preserves persistToken: false from saved config", async () => {
		localStorage.clear();
		sessionStorage.clear();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			transportMode: "http",
		});
		const autoStartAndPair = vi.fn().mockResolvedValue({
			ok: true,
			baseUrl: "http://127.0.0.1:43435",
			token: "bridge-session-only-token",
			snapshot: {
				running: true,
				mode: "embedded",
				host: "127.0.0.1",
				port: 43435,
				pairingCode: "123456",
				bridgeId: "br_pc_session_only",
				error: null,
			},
		});
		const res = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair,
			activateEngine: vi.fn(),
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(res.status).toBe("started_unbound");
		expect(autoStartAndPair).toHaveBeenCalledWith({ persistToken: false });
		localStorage.removeItem(LOCAL_BRIDGE_CONFIG_KEY);
	});

	it("R13 N1: autoStartAndPairDesktopBridge persists HTTP mode via naia_bridge_set_config when adkPath is set", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_get_config") {
				return {
					base_url: "http://127.0.0.1:3940",
					transport_mode: "relay",
					relay_url: "wss://api.naia.land/v1/bridge/relay",
					bridge_id: "br_prev",
					workspace_allow: ["/tmp/ws-1"],
					allow_exec: true,
					allow_browser: false,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 44556,
					pairing_code: "654321",
					bridge_id: "br_pc_n1",
					error: null,
				};
			}
			if (cmd === "naia_bridge_set_config") {
				return true;
			}
			throw new Error(`unexpected cmd: ${cmd}`);
		});
		const fetchImpl = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					token: "tok_n1_http",
					tokenId: "tid-n1",
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		const result = await autoStartAndPairDesktopBridge({
			adkPath: "/tmp/adk-r13-n1",
			persistToken: false,
			invokeFn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result.ok).toBe(true);
		expect(invokeFn).toHaveBeenCalledWith(
			"naia_bridge_set_config",
			expect.objectContaining({
				adkPath: "/tmp/adk-r13-n1",
				config: expect.objectContaining({
					base_url: "http://127.0.0.1:44556",
					transport_mode: "http",
					bridge_id: "br_pc_n1",
					workspace_allow: ["/tmp/ws-1"],
					allow_exec: true,
					allow_browser: false,
				}),
			}),
		);
	});
});
