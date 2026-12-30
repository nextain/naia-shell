// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureDesktopBridgeAutoMasterBoot,
	resetDesktopBridgeBootStateForTests,
	startDesktopBridgeAutoMasterLifecycle,
} from "../desktop-bridge-boot";
import {
	clearLocalBridgeToken,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	loadLocalBridgeConfig,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import {
	autoStartAndPairDesktopBridge,
	stopDesktopSidecar,
} from "../local-bridge-desktop-ipc";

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
		expect(autoStartAndPair).toHaveBeenCalledWith(
			expect.objectContaining({
				persistToken: true,
				getPersistToken: expect.any(Function),
				shouldCommit: expect.any(Function),
			}),
		);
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
		expect(autoStartAndPair).toHaveBeenCalledWith(
			expect.objectContaining({
				persistToken: false,
				getPersistToken: expect.any(Function),
				shouldCommit: expect.any(Function),
			}),
		);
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

	it("R14 B2: opting out of persistToken while desktop auto-boot pairing is in flight stores token in sessionStorage only", async () => {
		localStorage.clear();
		sessionStorage.clear();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
		});

		let resolvePair!: (res: Response) => void;
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolvePair = resolve;
				}),
		);
		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 44601,
					pairing_code: "123456",
					bridge_id: "br_r14_b2",
					error: null,
				};
			}
			return true;
		});

		const bootPromise = ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: (deps) =>
				autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				}),
			activateEngine: vi.fn(),
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});

		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

		// User unchecks "keep connected" while exchange is in flight
		saveLocalBridgeConfig({
			...loadLocalBridgeConfig(),
			persistToken: false,
		});

		resolvePair(
			new Response(
				JSON.stringify({
					token: "tok_r14_b2_session_only",
					tokenId: "tid-b2",
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const res = await bootPromise;
		expect(res.status).toBe("started_unbound");
		expect(loadLocalBridgeConfig().persistToken).toBe(false);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"tok_r14_b2_session_only",
		);
	});

	it("R14 B3: delayed desktop auto-boot for Bridge A does not overwrite independently paired Bridge B or activate A", async () => {
		localStorage.clear();
		sessionStorage.clear();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
		});

		let resolvePairA!: (res: Response) => void;
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolvePairA = resolve;
				}),
		);
		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 44602,
					pairing_code: "654321",
					bridge_id: "br_r14_a",
					error: null,
				};
			}
			return true;
		});
		const activateEngine = vi.fn();
		const bindAccount = vi.fn();

		const bootPromise = ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: (deps) =>
				autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				}),
			activateEngine,
			bindAccount,
			getAccountToken: () => "acct-tok-b3",
		});

		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

		// User independently pairs Bridge B while A's desktop auto-boot is in flight
		const cfgB = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "codex" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_r14_b",
		};
		saveLocalBridgeConfig(cfgB);
		setLocalBridgeToken("tok_bridge_b_r14", true, getLocalBridgeTargetKey(cfgB));

		resolvePairA(
			new Response(
				JSON.stringify({
					token: "tok_bridge_a_late",
					tokenId: "tid-a",
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const res = await bootPromise;
		expect(res.status).not.toBe("bound");
		expect(activateEngine).not.toHaveBeenCalled();
		expect(bindAccount).not.toHaveBeenCalled();
		expect(loadLocalBridgeConfig().baseUrl).toBe(cfgB.baseUrl);
		expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgB))).toBe(
			"tok_bridge_b_r14",
		);
	});

	it("R14 N2: post-revoke sign-in does not bind obsolete cached desktop session", async () => {
		localStorage.clear();
		sessionStorage.clear();
		let accountToken: string | null = null;
		const baseUrl = "http://127.0.0.1:44603";
		const autoStartAndPair = vi.fn().mockImplementation(async () => {
			const cfg = {
				baseUrl,
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br_r14_n2",
			};
			saveLocalBridgeConfig(cfg);
			setLocalBridgeToken("tok_r14_n2", true, getLocalBridgeTargetKey(cfg));
			return {
				ok: true,
				baseUrl,
				token: "tok_r14_n2",
				snapshot: {
					running: true,
					mode: "embedded" as const,
					host: "127.0.0.1",
					port: 44603,
					pairingCode: "111222",
					bridgeId: "br_r14_n2",
					error: null,
				},
			};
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

		// User explicitly disconnects / revokes local bridge
		clearLocalBridgeToken();

		// Later, user signs into Naia account
		accountToken = "naia-login-after-revoke";
		window.dispatchEvent(new Event("naia-web-auth-changed"));
		await new Promise((r) => setTimeout(r, 30));

		expect(bindAccount).not.toHaveBeenCalled();
		expect(autoStartAndPair).toHaveBeenCalledTimes(1);
		stop();
	});

	it("R14 fix1: internal consumed pairing-code recovery stop does not abort desktop auto-boot", async () => {
		localStorage.clear();
		sessionStorage.clear();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
		});

		let startCalls = 0;
		const startArgsList: Array<Record<string, unknown> | undefined> = [];
		const invokeFn = vi.fn(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "naia_bridge_sidecar_start") {
					startCalls += 1;
					startArgsList.push(args);
					if (startCalls === 1) {
						return {
							running: true,
							mode: "embedded",
							host: "127.0.0.1",
							port: 44610,
							pairing_code: "111111",
							bridge_id: "br_r14_fix1",
							error: null,
						};
					}
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 44611,
						pairing_code: "222222",
						bridge_id: "br_r14_fix1",
						error: null,
					};
				}
				if (cmd === "naia_bridge_sidecar_stop") {
					return true;
				}
				return true;
			},
		);

		let pairCalls = 0;
		const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			pairCalls += 1;
			const body = JSON.parse(String(init?.body ?? "{}")) as { code?: string };
			if (pairCalls === 1) {
				expect(body.code).toBe("111111");
				return new Response(
					JSON.stringify({ error: "No active pairing code" }),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}
			expect(body.code).toBe("222222");
			return new Response(
				JSON.stringify({
					token: "tok_r14_fix1_fresh",
					tokenId: "tid-fix1",
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		const activateEngine = vi.fn();
		const bindAccount = vi.fn();

		const res = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: (deps) =>
				autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				}),
			activateEngine,
			bindAccount,
			getAccountToken: () => null,
		});

		expect(res).toEqual({
			status: "started_unbound",
			baseUrl: "http://127.0.0.1:44611",
			bridgeId: "br_r14_fix1",
		});
		expect(invokeFn).toHaveBeenCalledWith("naia_bridge_sidecar_stop", undefined);
		expect(startCalls).toBe(2);
		expect(startArgsList[1]).toMatchObject({ forceRestart: true });
		expect(pairCalls).toBe(2);
		expect(activateEngine).toHaveBeenCalledWith({
			baseUrl: "http://127.0.0.1:44611",
		});
		const expectedTargetKey = getLocalBridgeTargetKey({
			...loadLocalBridgeConfig(),
			transportMode: "http",
			baseUrl: "http://127.0.0.1:44611",
		});
		expect(getLocalBridgeToken(expectedTargetKey)).toBe("tok_r14_fix1_fresh");

		// External user/UI stopDesktopSidecar still notifies listeners and invalidates cached boot state
		await stopDesktopSidecar({ invokeFn });
		clearLocalBridgeToken();
		const afterExternalStop = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: vi.fn(),
			activateEngine,
			bindAccount,
			getAccountToken: () => null,
		});
		expect(afterExternalStop).toEqual({ status: "skipped" });
	});
});
