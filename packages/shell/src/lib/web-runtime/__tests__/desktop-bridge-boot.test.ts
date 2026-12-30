// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureDesktopBridgeAutoMasterBoot,
	resetDesktopBridgeBootStateForTests,
	startDesktopBridgeAutoMasterLifecycle,
} from "../desktop-bridge-boot";
import {
	bindLocalBridgeAccount,
	clearLocalBridgeToken,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenTargetKey,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	loadLocalBridgeConfig,
	pairLocalBridge,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import {
	autoStartAndPairDesktopBridge,
	stopDesktopSidecar,
} from "../local-bridge-desktop-ipc";
import {
	forgetInstalledChatEngineForTests,
	syncWebChatEngineWithAuth,
	syncWebChatEngineWithStoredChoice,
} from "../web-chat-engine-choice";
import {
	getLocalBridgeAgent,
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../web-engine-select";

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

	it("R15 B2: queued recheck is discarded when Bridge B is paired mid-flight, and later events also preserve Bridge B", async () => {
		localStorage.clear();
		sessionStorage.clear();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:41991",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
		});

		let sidecarStartCalls = 0;
		let sidecarStopCalls = 0;
		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				sidecarStartCalls += 1;
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 41991,
					pairingCode: "111222",
					bridgeId: "br_bridge_a",
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_stop") {
				sidecarStopCalls += 1;
				return true;
			}
			return true;
		});

		let resolveBridgeAExchange!: (res: Response) => void;
		const bridgeAExchangeReached = new Promise<void>((resolve) => {
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).endsWith("/v1/pair/exchange")) {
					resolve();
					return new Promise<Response>((res) => {
						resolveBridgeAExchange = res;
					});
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			});
			(globalThis as { __r15B2Fetch?: typeof fetch }).__r15B2Fetch =
				fetchImpl as unknown as typeof fetch;
		});
		const fetchImpl = (globalThis as { __r15B2Fetch?: typeof fetch })
			.__r15B2Fetch!;

		const activateEngine = vi.fn();
		const bindAccount = vi.fn();
		const bootDeps = {
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: (deps?: Parameters<typeof autoStartAndPairDesktopBridge>[0]) =>
				autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl,
				}),
			activateEngine,
			bindAccount,
			getAccountToken: () => null,
		};

		const stopLifecycle = startDesktopBridgeAutoMasterLifecycle(bootDeps);
		try {
			await bridgeAExchangeReached;

			// Queue a pending recheck while Bridge A exchange is in flight
			window.dispatchEvent(new Event("naia-config-changed"));

			// User pairs Bridge B at port 4999
			const bridgeBCfg = {
				baseUrl: "http://127.0.0.1:4999",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br_bridge_b",
			};
			saveLocalBridgeConfig(bridgeBCfg);
			const bridgeBTargetKey = getLocalBridgeTargetKey(bridgeBCfg);
			expect(
				setLocalBridgeToken("tok_bridge_b_live", true, bridgeBTargetKey),
			).toBe(true);

			// Now Bridge A exchange resolves late
			resolveBridgeAExchange(
				new Response(
					JSON.stringify({
						token: "tok_bridge_a_stale",
						tokenId: "tid-a",
						expiresAt: Date.now() + 60_000,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			await new Promise((r) => setTimeout(r, 40));

			expect(sidecarStopCalls).toBe(0);
			expect(sidecarStartCalls).toBe(1);
			expect(activateEngine).not.toHaveBeenCalled();
			expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:4999");
			expect(getLocalBridgeToken(bridgeBTargetKey)).toBe("tok_bridge_b_live");

			// Subsequent lifecycle events must ALSO preserve Bridge B
			window.dispatchEvent(new Event("naia-config-changed"));
			window.dispatchEvent(new Event("naia-web-auth-changed"));
			await new Promise((r) => setTimeout(r, 40));

			expect(sidecarStopCalls).toBe(0);
			expect(activateEngine).not.toHaveBeenCalled();
			expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:4999");
			expect(getLocalBridgeToken(bridgeBTargetKey)).toBe("tok_bridge_b_live");
		} finally {
			stopLifecycle();
			delete (globalThis as { __r15B2Fetch?: typeof fetch }).__r15B2Fetch;
		}
	});

	it("R15 B3: legacy untargeted token reuse handles target-key write failure, working upgrade, and mid-IPC clearLocalBridgeToken abort", async () => {
		const consumedCodeFetch = vi.fn(async () =>
			new Response(JSON.stringify({ error: "No active pairing code" }), {
				status: 400,
				headers: { "Content-Type": "application/json" },
			}),
		);
		const makeInvoke = (onSetConfig?: () => Promise<void>) =>
			vi.fn(async (cmd: string) => {
				if (cmd === "naia_bridge_sidecar_start") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 44612,
						pairingCode: "999000",
						bridgeId: "br_r15_b3",
						error: null,
					};
				}
				if (cmd === "naia_bridge_set_config" && onSetConfig) {
					await onSetConfig();
					return true;
				}
				return true;
			});

		// (a) Legacy untargeted token + target-key write failure -> returns { ok: false }, 0 stored token, 0 activations
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:44612",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			bridgeId: "br_r15_b3",
		});
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_untargeted_a");

		const origSetItem = Storage.prototype.setItem;
		const failTargetSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (key === LOCAL_BRIDGE_TOKEN_TARGET_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});
		const activateA = vi.fn();
		try {
			const resA = await ensureDesktopBridgeAutoMasterBoot({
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
						invokeFn: makeInvoke(),
						fetchImpl: consumedCodeFetch as unknown as typeof fetch,
					}),
				activateEngine: activateA,
				bindAccount: vi.fn(),
				getAccountToken: () => null,
			});
			expect(resA.status).toBe("failed");
			expect(activateA).not.toHaveBeenCalled();
			// R27 B1: atomic rollback preserves existing legacy credential on quota failure
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_legacy_untargeted_a",
			);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();
		} finally {
			failTargetSpy.mockRestore();
		}

		// (b) Legacy untargeted token + working storage -> succeeds inside ensureDesktopBridgeAutoMasterBoot with 1 activation and upgraded target key
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:44612",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			bridgeId: "br_r15_b3",
		});
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_untargeted_b");
		const activateB = vi.fn();
		const resB = await ensureDesktopBridgeAutoMasterBoot({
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
					invokeFn: makeInvoke(),
					fetchImpl: consumedCodeFetch as unknown as typeof fetch,
				}),
			activateEngine: activateB,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(resB).toEqual({
			status: "started_unbound",
			baseUrl: "http://127.0.0.1:44612",
			bridgeId: "br_r15_b3",
		});
		expect(activateB).toHaveBeenCalledTimes(1);
		const expectedTargetKey = getLocalBridgeTargetKey({
			...loadLocalBridgeConfig(),
			transportMode: "http",
			baseUrl: "http://127.0.0.1:44612",
		});
		expect(getLocalBridgeTokenTargetKey()).toBe(expectedTargetKey);
		expect(getLocalBridgeToken(expectedTargetKey)).toBe(
			"tok_legacy_untargeted_b",
		);

		// (c) Legacy token reuse + clearLocalBridgeToken() during persistDesktopHttpConfigBestEffort IPC await -> returns { ok: false, message: "aborted" }
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:44612",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			bridgeId: "br_r15_b3",
		});
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_untargeted_c");
		const resC = await autoStartAndPairDesktopBridge({
			adkPath: "/tmp/test-adk-r15-b3",
			workspaceAllow: [],
			allowExec: false,
			allowBrowser: false,
			relayUrl: "",
			invokeFn: makeInvoke(async () => {
				clearLocalBridgeToken();
			}),
			fetchImpl: consumedCodeFetch as unknown as typeof fetch,
		});
		expect(resC).toEqual({
			ok: false,
			externalLoopbackRequired: false,
			message: "aborted",
		});
	});

	it("R15 B4: failed replacement token write clears cached boot session so sign-in triggers ZERO /v1/account/bind requests", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();

		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 44614,
					pairingCode: "555666",
					bridgeId: "br_r15_b4",
					error: null,
				};
			}
			return true;
		});

		const bindRequests: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return new Response(
					JSON.stringify({
						token: "tok_r15_b4_initial",
						tokenId: "tid-b4",
						expiresAt: Date.now() + 60_000,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/v1/account/bind")) {
				bindRequests.push(url);
				return new Response(
					JSON.stringify({
						ok: true,
						accountId: "acc_b4",
						bridgeId: "br_r15_b4",
						isMaster: true,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});

		let accountToken: string | null = null;
		const bootDeps = {
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: (deps?: Parameters<typeof autoStartAndPairDesktopBridge>[0]) =>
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
			bindAccount: (opts: Parameters<typeof bindLocalBridgeAccount>[0]) =>
				bindLocalBridgeAccount({
					...opts,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				}),
			getAccountToken: () => accountToken,
		};

		// 1. Real initial boot succeeds while signed out
		const res1 = await ensureDesktopBridgeAutoMasterBoot(bootDeps);
		expect(res1.status).toBe("started_unbound");
		const initialTargetKey = getLocalBridgeTargetKey({
			baseUrl: "http://127.0.0.1:44614",
			transportMode: "http",
			bridgeId: "br_r15_b4",
		});
		const replacementTargetKey = getLocalBridgeTargetKey({
			baseUrl: "http://127.0.0.1:44614",
			transportMode: "http",
			bridgeId: "br_r15_b4_replace",
		});

		// 2. Failed replacement pairing via pairLocalBridge (target-key write throws) removes prior credential & fires tokenClearedListeners
		const replacementFetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			expect(String(input)).toBe("http://127.0.0.1:44614/v1/pair/exchange");
			return new Response(
				JSON.stringify({
					token: "tok_r15_b4_replacement",
					tokenId: "tid-b4-replace",
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (key === LOCAL_BRIDGE_TOKEN_TARGET_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});
		try {
			const pairRes = await pairLocalBridge(
				"http://127.0.0.1:44614",
				"999888",
				{
					persistToken: true,
					transportMode: "http",
					bridgeId: "br_r15_b4_replace",
					fetchImpl: replacementFetchImpl as unknown as typeof fetch,
				},
			);
			expect(pairRes.ok).toBe(false);
			expect(getLocalBridgeToken(initialTargetKey)).toBeNull();
			expect(getLocalBridgeToken(replacementTargetKey)).toBeNull();
		} finally {
			setItemSpy.mockRestore();
		}

		// 3. User signs in -> boot must skip (not bind the wiped cached token!)
		accountToken = "naia_acct_tok_b4";
		const res2 = await ensureDesktopBridgeAutoMasterBoot(bootDeps);
		expect(res2.status).toBe("skipped");
		expect(bindRequests).toHaveLength(0);
	});

	it("R15 Neon Nit#1: stopDesktopSidecar without clearing HTTP token keeps desktopBootDisconnected true until a newer token generation is stored", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();

		const cfg = {
			baseUrl: "http://127.0.0.1:44615",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_r15_nit1",
		};
		saveLocalBridgeConfig(cfg);
		const targetKey = getLocalBridgeTargetKey(cfg);
		setLocalBridgeToken("tok_before_stop", true, targetKey);

		const invokeFn = vi.fn(async () => true);
		await stopDesktopSidecar({ invokeFn });

		const autoStartAndPair = vi.fn().mockResolvedValue({
			ok: true,
			baseUrl: "http://127.0.0.1:44615",
			token: "tok_after_new_gen",
			snapshot: {
				running: true,
				mode: "embedded",
				host: "127.0.0.1",
				port: 44615,
				pairingCode: "123456",
				bridgeId: "br_r15_nit1",
				error: null,
			},
		});
		const bootDeps = {
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair,
			activateEngine: vi.fn(),
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		};

		// Same token generation still in storage -> must stay disconnected & skip
		expect(await ensureDesktopBridgeAutoMasterBoot(bootDeps)).toEqual({
			status: "skipped",
		});
		expect(autoStartAndPair).not.toHaveBeenCalled();

		// Storing a newer token generation clears desktopBootDisconnected
		setLocalBridgeToken("tok_after_new_gen", true, targetKey);
		const resAfterNewToken = await ensureDesktopBridgeAutoMasterBoot(bootDeps);
		expect(resAfterNewToken.status).toBe("started_unbound");
		expect(autoStartAndPair).toHaveBeenCalledTimes(1);
	});

	it("R16 Neon B1: tryReuseExistingToken commits scoped token when httpTargetKey !== startTargetKey without self-aborting", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();

		// Seed config with an unpaired target (3940) and adkPath
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
		});
		localStorage.setItem("naia-adk-path", "/tmp/adk-r16-b1");

		// Seed a scoped token for the running sidecar's target (44123)
		const runningBaseUrl = "http://127.0.0.1:44123";
		const runningTargetKey = getLocalBridgeTargetKey({
			baseUrl: runningBaseUrl,
			transportMode: "http",
		});
		expect(
			setLocalBridgeToken("tok_scoped_44123", true, runningTargetKey),
		).toBe(true);
		expect(getLocalBridgeTokenTargetKey()).toBe(runningTargetKey);

		const setConfigCalls: Array<Record<string, unknown>> = [];
		const invokeFn = vi.fn(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "naia_bridge_get_config") {
					return {
						base_url: "http://127.0.0.1:3940",
						transport_mode: "http",
						relay_url: null,
						bridge_id: null,
						workspace_allow: [],
						allow_exec: false,
						allow_browser: false,
					};
				}
				if (cmd === "naia_bridge_sidecar_start") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 44123,
						pairing_code: null,
						bridge_id: "br_r16_b1",
						error: null,
					};
				}
				if (cmd === "naia_bridge_set_config") {
					setConfigCalls.push(args ?? {});
					return true;
				}
				return null;
			},
		);

		const activateEngine = vi.fn();
		const res = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: (deps) =>
				autoStartAndPairDesktopBridge({
					...deps,
					invokeFn,
				}),
			activateEngine,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});

		expect(res.status).toBe("started_unbound");
		expect(activateEngine).toHaveBeenCalledTimes(1);
		expect(activateEngine).toHaveBeenCalledWith({ baseUrl: runningBaseUrl });
		expect(loadLocalBridgeConfig().baseUrl).toBe(runningBaseUrl);
		expect(setConfigCalls).toHaveLength(1);
		expect(
			(setConfigCalls[0]?.config as { base_url?: string } | undefined)?.base_url,
		).toBe(runningBaseUrl);
	});

	it("R16 Astra #2: Desktop WebCore preserves live relay session across both ensureDesktopBridgeAutoMasterBoot and syncWebChatEngineWithAuth", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();
		forgetInstalledChatEngineForTests();
		setLocalBridgeAgent(null);

		const relayCfg = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "relay" as const,
			relayUrl: "wss://relay.invalid",
			bridgeId: "pc-b",
		};
		saveLocalBridgeConfig(relayCfg);
		const relayTargetKey = getLocalBridgeTargetKey(relayCfg);
		expect(setLocalBridgeToken("fixture-relay", true, relayTargetKey)).toBe(
			true,
		);
		setWebChatEngine("local-bridge");

		const win = window as unknown as {
			__TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => unknown };
		};
		const prevTauriInternals = win.__TAURI_INTERNALS__;
		const prevWebSocket = globalThis.WebSocket;
		const prevFetch = globalThis.fetch;

		const invokedCmds: string[] = [];
		const invokeSpy = vi.fn(async (cmd: string) => {
			invokedCmds.push(cmd);
			return null;
		});
		const fetchCalls: string[] = [];
		const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
			fetchCalls.push(String(input));
			throw new Error("simulated offline");
		});
		class OfflineWebSocket {
			constructor(_url: string) {
				throw new Error("simulated relay offline");
			}
		}

		win.__TAURI_INTERNALS__ = { invoke: invokeSpy };
		(globalThis as unknown as { WebSocket: unknown }).WebSocket =
			OfflineWebSocket;
		globalThis.fetch = fetchSpy as unknown as typeof fetch;

		try {
			const bootRes = await ensureDesktopBridgeAutoMasterBoot({
				isDesktopWebCore: () => true,
				isMasWebCore: () => false,
				isDesktopBridgeIpcAvailable: () => true,
				autoStartAndPair: (deps) =>
					autoStartAndPairDesktopBridge({
						...deps,
						invokeFn: invokeSpy,
						fetchImpl: fetchSpy as unknown as typeof fetch,
					}),
				activateEngine: vi.fn(),
				bindAccount: vi.fn(),
				getAccountToken: () => null,
			});
			expect(bootRes.status).toBe("skipped");

			const authOfflineRes = await syncWebChatEngineWithAuth({
				canAutoStartDesktopBridge: () => true,
				probeLocalBridgeHealth: async () => ({ ok: false }),
				resolveEngine: () => "direct",
			});
			expect(authOfflineRes).toBe("unavailable");
			expect(getWebChatEngine()).toBe("local-bridge");

			const afterCfg = loadLocalBridgeConfig();
			expect(afterCfg.transportMode).toBe("relay");
			expect(afterCfg.bridgeId).toBe("pc-b");
			expect(getLocalBridgeToken(relayTargetKey)).toBe("fixture-relay");
			expect(
				invokedCmds.filter((c) => c === "naia_bridge_sidecar_start"),
			).toHaveLength(0);
			expect(
				fetchCalls.filter((u) => u.includes("/v1/pair/exchange")),
			).toHaveLength(0);

			const storedOfflineRes = await syncWebChatEngineWithStoredChoice({
				canAutoStartDesktopBridge: () => true,
				probeLocalBridgeHealth: async () => ({ ok: false }),
			});
			expect(storedOfflineRes).toBe("unavailable");
			expect(getWebChatEngine()).toBe("local-bridge");

			const reconnectedAgent = {
				send: vi.fn(),
			} as unknown as Parameters<typeof setLocalBridgeAgent>[0];
			const activateLocalBridge = vi.fn(() => {
				setLocalBridgeAgent(reconnectedAgent);
			});
			const authOnlineRes = await syncWebChatEngineWithAuth({
				canAutoStartDesktopBridge: () => true,
				probeLocalBridgeHealth: async () => ({ ok: true }),
				activateLocalBridge,
				resolveEngine: () => "direct",
			});
			expect(authOnlineRes).toBe("ready");
			expect(activateLocalBridge).toHaveBeenCalledTimes(1);
			expect(getLocalBridgeAgent()).toBe(reconnectedAgent);
			expect(getWebChatEngine()).toBe("local-bridge");
		} finally {
			win.__TAURI_INTERNALS__ = prevTauriInternals;
			globalThis.WebSocket = prevWebSocket;
			globalThis.fetch = prevFetch;
			forgetInstalledChatEngineForTests();
			setLocalBridgeAgent(null);
			setWebChatEngine("direct");
		}
	});

	it("R21 B1: two cold desktop boots reconnect same embedded sidecar across ephemeral port changes while preserving external/relay/other-bridge sessions", async () => {
		localStorage.clear();
		sessionStorage.clear();

		let sidecarPort = 45001;
		let sidecarCode = "111111";
		let sidecarBridgeId = "br_same_pc";
		const pairUrls: string[] = [];

		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: sidecarPort,
					pairing_code: sidecarCode,
					bridge_id: sidecarBridgeId,
					error: null,
				};
			}
			return true;
		});

		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			pairUrls.push(url);
			return new Response(
				JSON.stringify({
					token: `tok_${sidecarPort}`,
					tokenId: `tid_${sidecarPort}`,
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		// Boot 1: pairs with embedded sidecar on 45001 and saves embeddedSidecar: true
		const activateBoot1 = vi.fn();
		const boot1 = await ensureDesktopBridgeAutoMasterBoot({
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
			activateEngine: activateBoot1,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(boot1.status).toBe("started_unbound");
		expect(activateBoot1).toHaveBeenCalledTimes(1);
		expect(loadLocalBridgeConfig()).toMatchObject({
			baseUrl: "http://127.0.0.1:45001",
			transportMode: "http",
			bridgeId: "br_same_pc",
			embeddedSidecar: true,
		});

		// Cold Boot 2: fresh boot state, same embedded bridgeId on new ephemeral port 45002
		resetDesktopBridgeBootStateForTests();
		sidecarPort = 45002;
		sidecarCode = "222222";
		const activateBoot2 = vi.fn();
		const boot2 = await ensureDesktopBridgeAutoMasterBoot({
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
			activateEngine: activateBoot2,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(boot2.status).toBe("started_unbound");
		expect(activateBoot2).toHaveBeenCalledTimes(1);
		expect(pairUrls).toContain("http://127.0.0.1:45002/v1/pair/exchange");
		expect(loadLocalBridgeConfig()).toMatchObject({
			baseUrl: "http://127.0.0.1:45002",
			transportMode: "http",
			bridgeId: "br_same_pc",
			embeddedSidecar: true,
		});
		expect(
			getLocalBridgeToken("http|http://127.0.0.1:45002"),
		).toBe("tok_45002");

		// Guard 1a: Explicitly manual external loopback bridge (embeddedSidecar: false, same bridgeId) -> skipped
		resetDesktopBridgeBootStateForTests();
		sidecarPort = 45003;
		sidecarCode = "333333";
		const extCfg = {
			baseUrl: "http://127.0.0.1:45001",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_same_pc",
			embeddedSidecar: false,
		};
		saveLocalBridgeConfig(extCfg);
		expect(loadLocalBridgeConfig().embeddedSidecar).toBe(false);
		setLocalBridgeToken("tok_ext", true, getLocalBridgeTargetKey(extCfg));
		const activateExt = vi.fn();
		const startResults: Awaited<
			ReturnType<typeof autoStartAndPairDesktopBridge>
		>[] = [];
		const bootExt = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: async (deps) => {
				const res = await autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				});
				startResults.push(res);
				return res;
			},
			activateEngine: activateExt,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(bootExt.status).toBe("skipped");
		expect(startResults.at(-1)).toMatchObject({
			ok: false,
			message: "external_session_active",
		});
		expect(activateExt).not.toHaveBeenCalled();

		// Guard 1b: Manual loopback bridge with no bridgeId (bridgeId: undefined) -> skipped
		resetDesktopBridgeBootStateForTests();
		const noBridgeIdCfg = {
			baseUrl: "http://127.0.0.1:45001",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(noBridgeIdCfg);
		setLocalBridgeToken(
			"tok_no_bridge_id",
			true,
			getLocalBridgeTargetKey(noBridgeIdCfg),
		);
		const activateNoBridgeId = vi.fn();
		const bootNoBridgeId = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: async (deps) => {
				const res = await autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				});
				startResults.push(res);
				return res;
			},
			activateEngine: activateNoBridgeId,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(bootNoBridgeId.status).toBe("skipped");
		expect(startResults.at(-1)).toMatchObject({
			ok: false,
			message: "external_session_active",
		});
		expect(activateNoBridgeId).not.toHaveBeenCalled();

		// Guard 2: Active relay session -> skipped
		resetDesktopBridgeBootStateForTests();
		const relayCfg = {
			baseUrl: "http://127.0.0.1:45001",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "relay" as const,
			relayUrl: "wss://relay.example.test",
			bridgeId: "br_same_pc",
		};
		saveLocalBridgeConfig(relayCfg);
		setLocalBridgeToken("tok_relay", true, getLocalBridgeTargetKey(relayCfg));
		const activateRelay = vi.fn();
		const bootRelay = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: async (deps) => {
				const res = await autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				});
				startResults.push(res);
				return res;
			},
			activateEngine: activateRelay,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(bootRelay.status).toBe("skipped");
		expect(startResults.at(-1)).toMatchObject({
			ok: false,
			message: "external_session_active",
		});
		expect(activateRelay).not.toHaveBeenCalled();

		// Guard 3: Different bridgeId (br_other) even with embeddedSidecar: true -> skipped
		resetDesktopBridgeBootStateForTests();
		sidecarBridgeId = "br_other";
		sidecarPort = 45004;
		sidecarCode = "444444";
		const otherCfg = {
			baseUrl: "http://127.0.0.1:45001",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_same_pc",
			embeddedSidecar: true,
		};
		saveLocalBridgeConfig(otherCfg);
		setLocalBridgeToken("tok_other", true, getLocalBridgeTargetKey(otherCfg));
		const activateOther = vi.fn();
		const bootOther = await ensureDesktopBridgeAutoMasterBoot({
			isDesktopWebCore: () => true,
			isMasWebCore: () => false,
			isDesktopBridgeIpcAvailable: () => true,
			autoStartAndPair: async (deps) => {
				const res = await autoStartAndPairDesktopBridge({
					...deps,
					workspaceAllow: [],
					allowExec: false,
					allowBrowser: false,
					relayUrl: "",
					invokeFn,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				});
				startResults.push(res);
				return res;
			},
			activateEngine: activateOther,
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});
		expect(bootOther.status).toBe("skipped");
		expect(startResults.at(-1)).toMatchObject({
			ok: false,
			message: "external_session_active",
		});
		expect(activateOther).not.toHaveBeenCalled();
	});

	it("R21 fix4: pre-upgrade desktop config without embeddedSidecar recovers across ephemeral port change and upgrades to embeddedSidecar: true", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetDesktopBridgeBootStateForTests();

		const preUpgradeCfg = {
			baseUrl: "http://127.0.0.1:45001",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_same_pc",
		};
		saveLocalBridgeConfig(preUpgradeCfg);
		expect(loadLocalBridgeConfig().embeddedSidecar).toBeUndefined();
		setLocalBridgeToken(
			"tok_pre_upgrade_45001",
			true,
			getLocalBridgeTargetKey(preUpgradeCfg),
		);

		const pairUrls: string[] = [];
		const invokeFn = vi.fn(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 45002,
					pairing_code: "222222",
					bridge_id: "br_same_pc",
					error: null,
				};
			}
			return true;
		});
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			pairUrls.push(url);
			return new Response(
				JSON.stringify({
					token: "tok_upgraded_45002",
					tokenId: "tid_45002",
					expiresAt: Date.now() + 60_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		const activateEngine = vi.fn();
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
			bindAccount: vi.fn(),
			getAccountToken: () => null,
		});

		expect(res).toEqual({
			status: "started_unbound",
			baseUrl: "http://127.0.0.1:45002",
			bridgeId: "br_same_pc",
		});
		expect(pairUrls).toContain("http://127.0.0.1:45002/v1/pair/exchange");
		expect(activateEngine).toHaveBeenCalledTimes(1);
		expect(activateEngine).toHaveBeenCalledWith({
			baseUrl: "http://127.0.0.1:45002",
		});
		expect(loadLocalBridgeConfig()).toMatchObject({
			baseUrl: "http://127.0.0.1:45002",
			transportMode: "http",
			bridgeId: "br_same_pc",
			embeddedSidecar: true,
		});
		expect(getLocalBridgeToken("http|http://127.0.0.1:45002")).toBe(
			"tok_upgraded_45002",
		);
	});
});
