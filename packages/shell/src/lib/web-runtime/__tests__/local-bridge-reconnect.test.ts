// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as agentBridge from "../agent-bridge";
import {
	clearLocalBridgeToken,
	commitPairedLocalBridgeSession,
	connectToAccountBridge,
	createLocalBridgeAgent,
	getCachedRelayTransportBearerToken,
	getLastLocalBridgeHealth,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	loadLocalBridgeConfig,
	migrateLocalBridgeTokenStorage,
	onLocalBridgeTokenCleared,
	onLocalBridgeTokenSet,
	pairLocalBridge,
	probeLocalBridge,
	resetLocalBridgeRelayTransport,
	resolveBridgeFetch,
	saveLocalBridgeConfig,
	setLocalBridgePersistTokenPreference,
	setLocalBridgeToken,
} from "../local-bridge-client";
import { syncWebChatEngineWithAuth } from "../web-chat-engine-choice";
import { resetLocalBridgeReconnectForTests } from "../local-bridge-reconnect";
import { isLocalBridgeWebFsActive, setLocalBridgeWebFs } from "../web-fs";
import { getLocalBridgeAgent, setLocalBridgeAgent } from "../web-engine-select";

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	setLocalBridgeWebFs(null);
	setLocalBridgeAgent(null);
	agentBridge.setLocalBridgeExplicitlyDeactivated(false);
	resetLocalBridgeReconnectForTests();
});

afterEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	setLocalBridgeWebFs(null);
	setLocalBridgeAgent(null);
	agentBridge.setLocalBridgeExplicitlyDeactivated(false);
	resetLocalBridgeReconnectForTests();
	vi.restoreAllMocks();
});

async function reconnect(opts?: { fetchImpl?: typeof fetch }) {
	const { reconnectPersistedLocalBridgeOnBoot } = await import("../local-bridge-reconnect");
	return reconnectPersistedLocalBridgeOnBoot(opts);
}

describe("reconnectPersistedLocalBridgeOnBoot", () => {
	it("does nothing without a token (zero network calls)", async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("is blocked when the bridge was explicitly deactivated", async () => {
		setLocalBridgeToken("tok-dead", true);
		agentBridge.setLocalBridgeExplicitlyDeactivated(true);
		const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(getLocalBridgeToken()).toBe("tok-dead");
	});

	it("is blocked in kiosk demo mode", async () => {
		setLocalBridgeToken("tok-kiosk", true);
		const kioskFlag = await import("../../kiosk-demo/flag");
		const spy = vi.spyOn(kioskFlag, "isKioskDemo").mockReturnValue(true);
		try {
			const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
			expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(false);
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});

	it("restores the runtime when the bridge is online with a valid token", async () => {
		setLocalBridgeToken("good-tok", true);
		const calls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push(url);
			if (url.endsWith("/health")) {
				return jsonResponse({ ok: true, version: "0.1.3", workspaceSource: "default" });
			}
			expect(init?.headers).toMatchObject({ Authorization: "Bearer good-tok" });
			return jsonResponse({ ok: true, entries: [], items: [] });
		});
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(true);
		// The adapter-availability probe is fire-and-forget after the runtime is up.
		await vi.waitFor(() => {
			expect(calls).toEqual([
				"http://127.0.0.1:3940/health",
				"http://127.0.0.1:3940/v1/fs/list?path=",
				"http://127.0.0.1:3940/v1/adapters",
			]);
		});
		const { getLocalBridgeAgent } = await import("../web-engine-select");
		expect(getLocalBridgeAgent()).not.toBeNull();
	});

	it("switches away from an adapter that is no longer installed, without blocking boot", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: true,
		});
		setLocalBridgeToken("good-tok", true);
		let releaseAdapters!: (res: Response) => void;
		const adaptersGate = new Promise<Response>((resolve) => {
			releaseAdapters = resolve;
		});
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/health")) return jsonResponse({ ok: true, version: "0.1.3" });
			if (url.endsWith("/v1/adapters")) return adaptersGate;
			return jsonResponse({ ok: true, entries: [], items: [] });
		});
		// Boot resolves while the adapter probe is still pending.
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(true);
		expect(loadLocalBridgeConfig().adapter).toBe("agy");

		releaseAdapters(
			jsonResponse({
				adapters: [
					{ id: "agy", available: false },
					{ id: "codex", available: true },
					{ id: "claude", available: true },
				],
			}),
		);
		await vi.waitFor(() => {
			expect(loadLocalBridgeConfig().adapter).toBe("claude");
		});
		expect(loadLocalBridgeConfig().model).toBeUndefined();
	});

	it("keeps the saved adapter when the boot adapter probe fails", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: true,
		});
		setLocalBridgeToken("good-tok", true);
		let adapterProbes = 0;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/health")) return jsonResponse({ ok: true, version: "0.1.3" });
			if (url.endsWith("/v1/adapters")) {
				adapterProbes += 1;
				throw new TypeError("Failed to fetch");
			}
			return jsonResponse({ ok: true, entries: [], items: [] });
		});
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(true);
		await vi.waitFor(() => {
			expect(adapterProbes).toBe(1);
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("agy");
		expect(cfg.model).toBe("gemini-3-pro");
	});

	it("keeps the token and OPFS on offline bridges (network error / 5xx)", async () => {
		setLocalBridgeToken("offline-tok", true);
		const offline = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		});
		expect(await reconnect({ fetchImpl: offline as typeof fetch })).toBe(false);
		expect(getLocalBridgeToken()).toBe("offline-tok");

		const flaky = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("/health")) {
				return jsonResponse({ ok: true, version: "0.1.3" });
			}
			return jsonResponse({ error: "boom" }, 500);
		});
		expect(await reconnect({ fetchImpl: flaky as typeof fetch })).toBe(false);
		expect(getLocalBridgeToken()).toBe("offline-tok");
	});

	it("clears expired tokens on 401 but keeps OPFS boot working", async () => {
		setLocalBridgeToken("expired-tok", true);
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("/health")) {
				return jsonResponse({ ok: true, version: "0.1.3" });
			}
			return jsonResponse({ error: "unauthorized" }, 401);
		});
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(false);
		expect(getLocalBridgeToken()).toBeNull();
	});

	it("keeps relay mode behavior without forcing offline", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			transportMode: "relay",
			relayUrl: "wss://relay.example/r",
			bridgeId: "b-relay",
		});
		setLocalBridgeToken("relay-tok", true);
		const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(true);
		expect(loadLocalBridgeConfig().transportMode).toBe("relay");
	});

	it("R11 B3/Neon #2: target-scoped token for Bridge A is never sent to Bridge B across worker sync, hydrate, agent, and boot reconnect", async () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};

		// Store token scoped strictly to Bridge A, then point saved config at Bridge B
		saveLocalBridgeConfig(cfgA);
		setLocalBridgeToken("tok_only_for_A", true, getLocalBridgeTargetKey(cfgA));
		saveLocalBridgeConfig(cfgB);

		// 1. syncAgentWorkerBridgeConfig() must clear pending worker bridge config (not emit Bridge B URL + Bridge A token)
		agentBridge.syncAgentWorkerBridgeConfig();
		expect(agentBridge.getPendingWorkerBridgeConfigForTests()).toBeNull();

		// 2. hydrateLocalBridgeRuntime() must return false and keep worker config null
		expect(agentBridge.hydrateLocalBridgeRuntime(() => {})).toBe(false);
		expect(agentBridge.getPendingWorkerBridgeConfigForTests()).toBeNull();

		// 3. reconnectPersistedLocalBridgeOnBoot() must return false with zero network calls
		const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
		expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();

		// 4. createLocalBridgeAgent() must emit local_bridge_unpaired and never send Bridge A's token to Bridge B
		const emitted: Array<{ event: string; payload: Record<string, unknown> }> =
			[];
		const agent = createLocalBridgeAgent({
			emit: (event, payload) => {
				emitted.push({ event, payload: JSON.parse(payload) });
			},
			fetchImpl: fetchMock as typeof fetch,
		});
		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-b3-1",
				message: "hello",
			}),
		);
		await vi.waitFor(() => {
			expect(emitted.length).toBeGreaterThan(0);
		});
		expect(emitted[0]?.payload.code).toBe("local_bridge_unpaired");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("R12 B3: delayed boot-reconnect 401 and delayed adapter fallback do not clear or overwrite a newer session", async () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			model: "model-a",
			persistToken: true,
			transportMode: "http" as const,
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "codex" as const,
			model: "model-b",
			persistToken: true,
			transportMode: "http" as const,
		};

		// 1. Delayed 401 on /v1/fs/list after user re-paired with Bridge B
		saveLocalBridgeConfig(cfgA);
		setLocalBridgeToken("tok_stale_a", true, getLocalBridgeTargetKey(cfgA));
		let resolveList!: (res: Response) => void;
		const listGate = new Promise<Response>((resolve) => {
			resolveList = resolve;
		});
		const fetch401 = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/health")) {
				return jsonResponse({ ok: true, version: "0.1.3" });
			}
			return listGate;
		});

		const reconnectPromise = reconnect({ fetchImpl: fetch401 as typeof fetch });
		await vi.waitFor(() => {
			expect(fetch401).toHaveBeenCalledTimes(2);
		});

		// User pairs with Bridge B while Bridge A's boot probe is still in flight
		saveLocalBridgeConfig(cfgB);
		setLocalBridgeToken("tok_fresh_b", true, getLocalBridgeTargetKey(cfgB));

		resolveList(jsonResponse({ error: "unauthorized" }, 401));
		expect(await reconnectPromise).toBe(false);
		// Bridge B's fresh token must NOT be cleared by Bridge A's delayed 401
		expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgB))).toBe("tok_fresh_b");

		// 2. Delayed fire-and-forget /v1/adapters fallback after user switched to Bridge C
		resetLocalBridgeReconnectForTests();
		setLocalBridgeWebFs(null);
		setLocalBridgeAgent(null);
		let resolveAdapters!: (res: Response) => void;
		const adaptersGate = new Promise<Response>((resolve) => {
			resolveAdapters = resolve;
		});
		const fetchAdapters = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/health")) return jsonResponse({ ok: true, version: "0.1.3" });
			if (url.endsWith("/v1/adapters")) return adaptersGate;
			return jsonResponse({ ok: true, entries: [], items: [] });
		});

		expect(await reconnect({ fetchImpl: fetchAdapters as typeof fetch })).toBe(true);
		await vi.waitFor(() => {
			expect(fetchAdapters).toHaveBeenCalledTimes(3);
		});

		// User switches to Bridge C before Bridge B's /v1/adapters returns
		const cfgC = {
			baseUrl: "http://127.0.0.1:5111",
			adapter: "agy" as const,
			model: "model-c",
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfgC);
		setLocalBridgeToken("tok_fresh_c", true, getLocalBridgeTargetKey(cfgC));

		resolveAdapters(
			jsonResponse({
				adapters: [
					{ id: "codex", available: false },
					{ id: "claude", available: true },
				],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(loadLocalBridgeConfig().baseUrl).toBe(cfgC.baseUrl);
		expect(loadLocalBridgeConfig().adapter).toBe("agy");
		expect(loadLocalBridgeConfig().model).toBe("model-c");
	});

	it("R13 B1 / Neon #5: fails closed on target transition when sessionStorage is full and rolls back unscoped token on target key write error", () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: false,
			transportMode: "http" as const,
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "agy" as const,
			persistToken: false,
			transportMode: "http" as const,
		};

		saveLocalBridgeConfig(cfgA);
		// Simulate legacy untargeted token in sessionStorage
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_unscoped");
		sessionStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);

		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (
					this === sessionStorage &&
					key === LOCAL_BRIDGE_TOKEN_TARGET_KEY
				) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			// Transitioning A -> B while sessionStorage refuses target-key write must fail closed
			saveLocalBridgeConfig(cfgB);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgB))).toBeNull();
			expect(loadLocalBridgeConfig().baseUrl).toBe(cfgB.baseUrl);

			// Direct setLocalBridgeToken with targetKey must not leave an unscoped token when target-key write throws
			setLocalBridgeToken(
				"tok_partial_fail",
				false,
				getLocalBridgeTargetKey(cfgB),
			);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgB))).toBeNull();
		} finally {
			setItemSpy.mockRestore();
		}
	});

	it("R13 Neon #4: readLocalBridgeTokenFast rejects cross-target stored token during engine auth sync", async () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfgA);
		setLocalBridgeToken("tok_target_a", true, getLocalBridgeTargetKey(cfgA));
		saveLocalBridgeConfig(cfgB);

		const restoreMock = vi.fn(async () => true);
		const stored: string[] = ["local-bridge"];
		const status = await syncWebChatEngineWithAuth({
			readStored: () => stored[stored.length - 1] as "local-bridge" | "direct",
			store: (next) => stored.push(next),
			resolveEngine: () => "direct",
			canAutoStartDesktopBridge: () => false,
			restoreLocalBridge: restoreMock,
		});
		expect(status).toBe("direct");
		expect(restoreMock).not.toHaveBeenCalled();
	});

	it("R13-fix1: scopes legacy untargeted token to default target even with no prior saved config", () => {
		localStorage.clear();
		sessionStorage.clear();
		// No LOCAL_BRIDGE_CONFIG_KEY saved yet; legacy untargeted token exists
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_no_prior_cfg");
		localStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);

		const nextCfg = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(nextCfg);

		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
			"http|http://127.0.0.1:3940",
		);
		expect(getLocalBridgeToken("http|http://127.0.0.1:4999")).toBeNull();
		expect(getLocalBridgeToken("http|http://127.0.0.1:3940")).toBe(
			"tok_legacy_no_prior_cfg",
		);
	});

	it("R13-fix1: fails closed and clears legacy untargeted token on QuotaExceededError when no prior config was saved", () => {
		localStorage.clear();
		sessionStorage.clear();
		// No LOCAL_BRIDGE_CONFIG_KEY saved yet; legacy untargeted token exists in sessionStorage
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_quota_fail");
		sessionStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);

		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (
					(this === sessionStorage || this === localStorage) &&
					key === LOCAL_BRIDGE_TOKEN_TARGET_KEY
				) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			const nextCfg = {
				baseUrl: "http://127.0.0.1:4999",
				adapter: "agy" as const,
				persistToken: false,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(nextCfg);

			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(getLocalBridgeToken()).toBeNull();
			expect(getLocalBridgeToken("http|http://127.0.0.1:4999")).toBeNull();
			expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:4999");
		} finally {
			setItemSpy.mockRestore();
		}
	});

	it("R14 B1: migrateLocalBridgeTokenStorage rolls back destination token on target-key QuotaExceededError", () => {
		localStorage.clear();
		sessionStorage.clear();
		const targetA = "http|http://127.0.0.1:4101";
		const targetB = "http|http://127.0.0.1:4202";
		expect(setLocalBridgeToken("tok_session_a", false, targetA)).toBe(true);

		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_TARGET_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			expect(migrateLocalBridgeTokenStorage(true)).toBe(false);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_session_a",
			);
			expect(getLocalBridgeToken(targetA)).toBe("tok_session_a");
			expect(getLocalBridgeToken(targetB)).toBeNull();
		} finally {
			setItemSpy.mockRestore();
		}
	});

	it("R14 N1: setLocalBridgeToken returns false on storage failure without firing listeners and pairLocalBridge fails closed", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const listener = vi.fn();
		const off = onLocalBridgeTokenSet(listener);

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
			const targetKey = "http|http://127.0.0.1:4199";
			expect(setLocalBridgeToken("tok_fail", true, targetKey)).toBe(false);
			expect(listener).not.toHaveBeenCalled();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();

			const fetchImpl = vi.fn(async () =>
				jsonResponse({
					token: "tok_pair_fail",
					tokenId: "tid-fail",
					expiresAt: Date.now() + 60_000,
				}),
			);
			const res = await pairLocalBridge("http://127.0.0.1:4199", "123456", {
				persistToken: true,
				fetchImpl: fetchImpl as unknown as typeof fetch,
			});
			expect(res.ok).toBe(false);
			expect(listener).not.toHaveBeenCalled();
			expect(getLastLocalBridgeHealth(targetKey)).toBeNull();
		} finally {
			off();
			setItemSpy.mockRestore();
		}
	});

	it("R16 Astra #1a: opt-out clearLocalBridgeToken scrubs localStorage when removeItem throws SecurityError", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const baseUrl = "http://127.0.0.1:44801";
		const cfg = {
			baseUrl,
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfg);
		const targetKey = getLocalBridgeTargetKey(cfg);
		expect(setLocalBridgeToken("tok_opt_out_scrub", true, targetKey)).toBe(
			true,
		);

		const origRemoveItem = Storage.prototype.removeItem;
		const removeSpy = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origRemoveItem.call(this, key);
			});

		try {
			saveLocalBridgeConfig({ ...cfg, persistToken: false });
			expect(migrateLocalBridgeTokenStorage(false)).toBe(false);
			clearLocalBridgeToken();

			expect(!localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(true);
			expect(getLocalBridgeToken(targetKey)).toBeNull();

			const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
			expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(
				false,
			);
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			removeSpy.mockRestore();
		}
	});

	it("R16 Astra #1b: persistToken=false strictly isolates residual localStorage token even when both removeItem and setItem throw", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const baseUrl = "http://127.0.0.1:44802";
		const cfg = {
			baseUrl,
			adapter: "agy" as const,
			persistToken: false,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfg);
		const targetKey = getLocalBridgeTargetKey(cfg);

		// Simulate residual bytes left behind in localStorage while persistToken === false
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_residual_unscrubbable");
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, targetKey);

		const origRemoveItem = Storage.prototype.removeItem;
		const origSetItem = Storage.prototype.setItem;
		const removeSpy = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origRemoveItem.call(this, key);
			});
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			clearLocalBridgeToken();
			// Residual bytes still exist in localStorage
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_residual_unscrubbable",
			);
			// Yet read isolation refuses to read localStorage when persistToken === false
			expect(getLocalBridgeToken(targetKey)).toBeNull();

			const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
			expect(await reconnect({ fetchImpl: fetchMock as typeof fetch })).toBe(
				false,
			);
			expect(fetchMock).not.toHaveBeenCalled();
			expect(getLocalBridgeAgent()).toBeNull();
		} finally {
			removeSpy.mockRestore();
			setItemSpy.mockRestore();
		}
	});

	it("R20 Neon #1: mobile requireRemoteRelay fails closed with incomplete relay config + HTTP or legacy unscoped token (zero network calls, never hydrates)", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			const incompleteRelayCfg = {
				baseUrl: "http://127.0.0.1:44910",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: "",
				bridgeId: "",
			};
			saveLocalBridgeConfig(incompleteRelayCfg);

			// (a) HTTP-scoped token
			setLocalBridgeToken(
				"tok_http_scoped",
				true,
				"http|http://127.0.0.1:44910",
			);
			const fetchMockA = vi.fn(async () => jsonResponse({ ok: true }));
			expect(
				await reconnect({ fetchImpl: fetchMockA as typeof fetch }),
			).toBe(false);
			expect(fetchMockA).not.toHaveBeenCalled();
			expect(isLocalBridgeWebFsActive()).toBe(false);
			expect(getLocalBridgeAgent()).toBeNull();

			// (b) Legacy unscoped token
			localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_unscoped");
			localStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			resetLocalBridgeReconnectForTests();
			const fetchMockB = vi.fn(async () => jsonResponse({ ok: true }));
			expect(
				await reconnect({ fetchImpl: fetchMockB as typeof fetch }),
			).toBe(false);
			expect(fetchMockB).not.toHaveBeenCalled();
			expect(isLocalBridgeWebFsActive()).toBe(false);
			expect(getLocalBridgeAgent()).toBeNull();
		} finally {
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R20 Neon #1 / R26 B1: non-mobile incomplete relay config fails closed without HTTP fallback and never blindly hydrates", async () => {
		const incompleteRelayCfg = {
			baseUrl: "http://127.0.0.1:44911",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "relay" as const,
			relayUrl: "",
			bridgeId: "",
		};
		saveLocalBridgeConfig(incompleteRelayCfg);
		const targetKey = getLocalBridgeTargetKey(incompleteRelayCfg);
		expect(targetKey).toBe("http|http://127.0.0.1:44911");
		setLocalBridgeToken("tok_http_fallback", true, targetKey);

		const calledUrls: string[] = [];
		const offlineFetch = vi.fn(async (input: RequestInfo | URL) => {
			calledUrls.push(String(input));
			throw new TypeError("Failed to fetch");
		});
		expect(
			await reconnect({ fetchImpl: offlineFetch as typeof fetch }),
		).toBe(false);
		expect(calledUrls).toEqual([]);
		expect(isLocalBridgeWebFsActive()).toBe(false);
		expect(getLocalBridgeAgent()).toBeNull();
	});

	it("R25 Astra B4: createLocalBridgeAgent pre-chat Master sync clears stale local endpoint over both HTTP and WSS relay when Master omits bridgeEndpoint", async () => {
		// 1. Direct HTTP path
		const httpUrl = "http://127.0.0.1:44920";
		const httpCfg = {
			baseUrl: httpUrl,
			adapter: "local-openai" as const,
			model: "old-model",
			endpoint: "http://localhost:11434/v1",
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(httpCfg);
		setLocalBridgeToken("tok_b4_http", true, getLocalBridgeTargetKey(httpCfg));

		let capturedHttpChatBody: Record<string, unknown> | null = null;
		const httpFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1/master-state/snapshot")) {
				return jsonResponse({
					ok: true,
					data: {
						settings: {
							bridgeAdapter: "local-openai",
							bridgeLocalOpenAiModel: "fresh-model",
						},
					},
				});
			}
			if (url.endsWith("/v1/chat/stream")) {
				capturedHttpChatBody = JSON.parse(String(init?.body ?? "{}")) as Record<
					string,
					unknown
				>;
				return new Response('event: done\ndata: {}\n\n', {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			return jsonResponse({ ok: true });
		});

		let httpDone = false;
		const httpAgent = createLocalBridgeAgent({
			fetchImpl: httpFetch as unknown as typeof fetch,
			emit: (_event, line) => {
				const r = JSON.parse(line) as { type?: string };
				if (r.type === "finish") httpDone = true;
			},
		});
		httpAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-b4-http",
				text: "hi",
			}),
		);

		await vi.waitFor(() => {
			expect(httpDone).toBe(true);
		});
		expect(capturedHttpChatBody).not.toBeNull();
		expect(capturedHttpChatBody!.endpoint).toBeUndefined();
		expect(capturedHttpChatBody!.model).toBe("fresh-model");
		expect(loadLocalBridgeConfig().endpoint).toBeUndefined();
		expect(loadLocalBridgeConfig().model).toBe("fresh-model");

		// 2. WSS relay path
		const origWebSocket = globalThis.WebSocket;
		let capturedRelayChatBody: Record<string, unknown> | null = null;

		class MockB4RelayWs {
			static OPEN = 1;
			static CLOSED = 3;
			readyState = MockB4RelayWs.OPEN;
			private listeners = new Map<string, Set<(ev: unknown) => void>>();
			constructor(_url: string) {
				queueMicrotask(() => this.emit("open", {}));
			}
			addEventListener(type: string, fn: (ev: unknown) => void) {
				if (!this.listeners.has(type)) this.listeners.set(type, new Set());
				this.listeners.get(type)!.add(fn);
			}
			removeEventListener(type: string, fn: (ev: unknown) => void) {
				this.listeners.get(type)?.delete(fn);
			}
			private emit(type: string, ev: unknown) {
				for (const fn of this.listeners.get(type) ?? []) fn(ev);
			}
			send(raw: string) {
				const msg = JSON.parse(raw) as {
					type?: string;
					requestId?: string;
					path?: string;
					body?: Record<string, unknown>;
				};
				if (msg.type === "rpc_request") {
					if (msg.path?.includes("/v1/master-state/snapshot")) {
						queueMicrotask(() => {
							this.emit("message", {
								data: JSON.stringify({
									type: "rpc_response",
									requestId: msg.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: {
										ok: true,
										data: {
											settings: {
												bridgeAdapter: "local-openai",
												bridgeLocalOpenAiModel: "fresh-relay-model",
											},
										},
									},
								}),
							});
						});
						return;
					}
					if (msg.path === "/v1/chat/stream") {
						capturedRelayChatBody = msg.body ?? null;
						const reqId = msg.requestId!;
						queueMicrotask(() => {
							this.emit("message", {
								data: JSON.stringify({
									type: "rpc_response",
									requestId: reqId,
									status: 200,
									headers: { "content-type": "text/event-stream" },
									stream: true,
								}),
							});
							this.emit("message", {
								data: JSON.stringify({
									type: "rpc_stream_chunk",
									requestId: reqId,
									data: 'event: done\ndata: {}\n\n',
								}),
							});
							this.emit("message", {
								data: JSON.stringify({
									type: "rpc_stream_end",
									requestId: reqId,
								}),
							});
						});
					}
				}
			}
			close() {
				this.readyState = MockB4RelayWs.CLOSED;
			}
		}

		try {
			globalThis.WebSocket = MockB4RelayWs as unknown as typeof WebSocket;
			resetLocalBridgeRelayTransport();
			const relayCfg = {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "local-openai" as const,
				model: "old-relay-model",
				endpoint: "http://localhost:11434/v1",
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: "wss://relay-b4.example.test/relay/client",
				bridgeId: "br_b4",
			};
			saveLocalBridgeConfig(relayCfg);
			setLocalBridgeToken(
				"tok_b4_relay",
				true,
				getLocalBridgeTargetKey(relayCfg),
			);

			let relayDone = false;
			const relayAgent = createLocalBridgeAgent({
				emit: (_event, line) => {
					const r = JSON.parse(line) as { type?: string };
					if (r.type === "finish") relayDone = true;
				},
			});
			relayAgent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-b4-relay",
					text: "hi relay",
				}),
			);

			await vi.waitFor(() => {
				expect(relayDone).toBe(true);
			});
			expect(capturedRelayChatBody).not.toBeNull();
			expect(capturedRelayChatBody!.endpoint).toBeUndefined();
			expect(capturedRelayChatBody!.model).toBe("fresh-relay-model");
			expect(loadLocalBridgeConfig().endpoint).toBeUndefined();
			expect(loadLocalBridgeConfig().model).toBe("fresh-relay-model");
		} finally {
			resetLocalBridgeRelayTransport();
			globalThis.WebSocket = origWebSocket;
		}
	});

	it("R26 B1: incomplete relay target fails closed with zero saved-field inheritance and zero HTTP/WS calls", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetLocalBridgeRelayTransport();

		// Case 1: Saved HTTP bridge A, explicit incomplete relay B (no bridgeId)
		const httpCfg = {
			baseUrl: "http://127.0.0.1:44910",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(httpCfg);
		const httpTargetKey = getLocalBridgeTargetKey(httpCfg);
		setLocalBridgeToken("tok_http_r26", true, httpTargetKey);

		const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
		const wsFactory = vi.fn(() => {
			throw new Error("WebSocket must not be created");
		});

		const probeRes1 = await probeLocalBridge(
			httpCfg.baseUrl,
			fetchMock as unknown as typeof fetch,
			{
				transportMode: "relay",
				relayUrl: "wss://relay-b.example.test/relay/client",
				bridgeId: undefined,
				webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
			},
		);
		expect(probeRes1.ok).toBe(false);
		expect(probeRes1.error).toContain("Relay URL and bridge ID are required");

		const pairRes1 = await pairLocalBridge(httpCfg.baseUrl, "123456", {
			transportMode: "relay",
			relayUrl: "wss://relay-b.example.test/relay/client",
			bridgeId: undefined,
			fetchImpl: fetchMock as unknown as typeof fetch,
			webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
		});
		expect(pairRes1.ok).toBe(false);
		expect(pairRes1.error).toContain("Relay URL and bridge ID are required");

		// resolveBridgeFetch also fails closed for incomplete relay config
		const failClosedFetch = resolveBridgeFetch(
			fetchMock as unknown as typeof fetch,
			{
				config: {
					...httpCfg,
					transportMode: "relay",
					relayUrl: "wss://relay-b.example.test/relay/client",
					bridgeId: undefined,
				},
			},
		);
		await expect(failClosedFetch("http://127.0.0.1:44910/health")).rejects.toThrow(
			/Relay URL and bridge ID are required/,
		);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(wsFactory).not.toHaveBeenCalled();
		expect(loadLocalBridgeConfig().transportMode).toBe("http");
		expect(getLocalBridgeToken(httpTargetKey)).toBe("tok_http_r26");

		// Case 2: Saved relay A (br_A), explicit incomplete relay B (no bridgeId) must NOT inherit br_A
		const relayCfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "relay" as const,
			relayUrl: "wss://relay-a.example.test/relay/client",
			bridgeId: "br_A",
		};
		saveLocalBridgeConfig(relayCfgA);
		const relayTargetKeyA = getLocalBridgeTargetKey(relayCfgA);
		setLocalBridgeToken("tok_relay_a_r26", true, relayTargetKeyA);

		const probeRes2 = await probeLocalBridge(
			relayCfgA.baseUrl,
			fetchMock as unknown as typeof fetch,
			{
				transportMode: "relay",
				relayUrl: "wss://relay-b.example.test/relay/client",
				bridgeId: undefined,
				webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
			},
		);
		expect(probeRes2.ok).toBe(false);
		expect(probeRes2.error).toContain("Relay URL and bridge ID are required");

		const pairRes2 = await pairLocalBridge(relayCfgA.baseUrl, "123456", {
			transportMode: "relay",
			relayUrl: "wss://relay-b.example.test/relay/client",
			bridgeId: undefined,
			fetchImpl: fetchMock as unknown as typeof fetch,
			webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
		});
		expect(pairRes2.ok).toBe(false);
		expect(pairRes2.error).toContain("Relay URL and bridge ID are required");

		expect(fetchMock).not.toHaveBeenCalled();
		expect(wsFactory).not.toHaveBeenCalled();
		expect(loadLocalBridgeConfig().bridgeId).toBe("br_A");
		expect(getLocalBridgeToken(relayTargetKeyA)).toBe("tok_relay_a_r26");
	});

	it("R26 B2: same-target pairing always uses disposable isolated transport and preserves active WSS chat stream on abort and on success", async () => {
		const origWebSocket = globalThis.WebSocket;
		const sockets: MockR26Ws[] = [];
		let holdPairResponse: ((token: string) => void) | null = null;
		let finishChatStream: (() => void) | null = null;
		let lastSeenChatBearerToken: string | null = null;

		class MockR26Ws {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;
			readyState = MockR26Ws.CONNECTING;
			private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
			constructor(public readonly url: string) {
				sockets.push(this);
				queueMicrotask(() => {
					if (this.readyState === MockR26Ws.CLOSED) return;
					this.readyState = MockR26Ws.OPEN;
					this.emit("open", {});
				});
			}
			addEventListener(type: string, fn: (ev: unknown) => void) {
				const set = this.listeners.get(type) ?? new Set();
				set.add(fn);
				this.listeners.set(type, set);
			}
			removeEventListener(type: string, fn: (ev: unknown) => void) {
				this.listeners.get(type)?.delete(fn);
			}
			emit(type: string, ev: unknown) {
				for (const fn of this.listeners.get(type) ?? []) fn(ev);
			}
			send(raw: string) {
				const msg = JSON.parse(raw) as {
					type?: string;
					requestId?: string;
					path?: string;
					token?: string;
				};
				if (msg.type === "client_pair") {
					holdPairResponse = (token: string) => {
						if (this.readyState !== MockR26Ws.OPEN) return;
						this.emit("message", {
							data: JSON.stringify({
								type: "client_pair_result",
								ok: true,
								token,
								expiresAt: Date.now() + 60_000,
							}),
						});
					};
					return;
				}
				if (msg.type === "rpc_request" && msg.path?.includes("/v1/master-state/snapshot")) {
					const reqId = msg.requestId!;
					queueMicrotask(() => {
						this.emit("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: reqId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: {
									protocolVersion: 1,
									schemaVersion: 1,
									bridgeId: "br_A",
									masterEpoch: 1,
									stateRev: 1,
									unchanged: false,
									data: { settings: {} },
								},
							}),
						});
					});
					return;
				}
				if (msg.type === "rpc_request" && msg.path === "/v1/chat/stream") {
					lastSeenChatBearerToken = msg.token ?? null;
					const reqId = msg.requestId!;
					queueMicrotask(() => {
						this.emit("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: reqId,
								status: 200,
								headers: { "content-type": "text/event-stream" },
								stream: true,
							}),
						});
					});
					finishChatStream = () => {
						this.emit("message", {
							data: JSON.stringify({
								type: "rpc_stream_chunk",
								requestId: reqId,
								data: 'event: done\ndata: {}\n\n',
							}),
						});
						this.emit("message", {
							data: JSON.stringify({
								type: "rpc_stream_end",
								requestId: reqId,
							}),
						});
					};
				}
			}
			close() {
				this.readyState = MockR26Ws.CLOSED;
				this.emit("close", { code: 1000, reason: "closed" });
			}
		}

		try {
			globalThis.WebSocket = MockR26Ws as unknown as typeof WebSocket;
			resetLocalBridgeRelayTransport();

			const relayCfg = {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: "wss://relay-a.example.test/relay/client",
				bridgeId: "br_A",
			};
			saveLocalBridgeConfig(relayCfg);
			const targetKeyA = getLocalBridgeTargetKey(relayCfg);
			setLocalBridgeToken("tok_A_v1", true, targetKeyA);

			let chatDone = false;
			const agent = createLocalBridgeAgent({
				emit: (_event, line) => {
					const parsed = JSON.parse(line) as { type?: string };
					if (parsed.type === "finish") chatDone = true;
				},
			});
			agent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-b2-stream",
					text: "hello",
				}),
			);

			await vi.waitFor(() => {
				expect(finishChatStream).not.toBeNull();
			});
			const chatSocket = sockets[0]!;
			expect(chatSocket.readyState).toBe(MockR26Ws.OPEN);
			expect(lastSeenChatBearerToken).toBe("tok_A_v1");

			// (a) Same-target manual pairLocalBridge aborted while streaming
			const abortManual = new AbortController();
			const manualPairPromise = pairLocalBridge(relayCfg.baseUrl, "123456", {
				transportMode: "relay",
				relayUrl: relayCfg.relayUrl,
				bridgeId: relayCfg.bridgeId,
				signal: abortManual.signal,
			});
			await vi.waitFor(() => {
				expect(sockets.length).toBe(2);
				expect(holdPairResponse).not.toBeNull();
			});
			abortManual.abort();
			const manualRes = await manualPairPromise;
			expect(manualRes.ok).toBe(false);
			expect(chatSocket.readyState).toBe(MockR26Ws.OPEN);
			expect(sockets[1]!.readyState).toBe(MockR26Ws.CLOSED);
			expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A_v1");

			// (b) Same-target connectToAccountBridge aborted while streaming
			holdPairResponse = null;
			const abortAcct = new AbortController();
			const acctPairPromise = connectToAccountBridge({
				relayUrl: relayCfg.relayUrl,
				bridgeId: relayCfg.bridgeId,
				accountToken: "acc_tok_r26",
				signal: abortAcct.signal,
			});
			await vi.waitFor(() => {
				expect(sockets.length).toBe(3);
				expect(holdPairResponse).not.toBeNull();
			});
			abortAcct.abort();
			const acctRes = await acctPairPromise;
			expect(acctRes.ok).toBe(false);
			expect(chatSocket.readyState).toBe(MockR26Ws.OPEN);
			expect(sockets[2]!.readyState).toBe(MockR26Ws.CLOSED);
			expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A_v1");

			// (c) Same-target pairing succeeds while chat is streaming: chatSocket stays OPEN, disposable closed
			holdPairResponse = null;
			const okPairPromise = pairLocalBridge(relayCfg.baseUrl, "654321", {
				transportMode: "relay",
				relayUrl: relayCfg.relayUrl,
				bridgeId: relayCfg.bridgeId,
			});
			await vi.waitFor(() => {
				expect(sockets.length).toBe(4);
				expect(holdPairResponse).not.toBeNull();
			});
			holdPairResponse!("tok_A_v2");
			const okRes = await okPairPromise;
			expect(okRes.ok).toBe(true);
			expect(getCachedRelayTransportBearerToken()).toBe("tok_A_v2");
			expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A_v2");
			expect(chatSocket.readyState).toBe(MockR26Ws.OPEN);
			expect(sockets[3]!.readyState).toBe(MockR26Ws.CLOSED);

			// Finish the active chat stream cleanly
			finishChatStream!();
			await vi.waitFor(() => {
				expect(chatDone).toBe(true);
			});

			// Send a second chat turn on the same agent and verify it reuses the open chatSocket with the updated bearer token
			chatDone = false;
			finishChatStream = null;
			lastSeenChatBearerToken = null;
			agent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-b2-stream-2",
					text: "hello again",
				}),
			);
			await vi.waitFor(() => {
				expect(finishChatStream).not.toBeNull();
			});
			expect(sockets.length).toBe(4);
			expect(chatSocket.readyState).toBe(MockR26Ws.OPEN);
			expect(lastSeenChatBearerToken).toBe("tok_A_v2");
			finishChatStream!();
			await vi.waitFor(() => {
				expect(chatDone).toBe(true);
			});
		} finally {
			resetLocalBridgeRelayTransport();
			globalThis.WebSocket = origWebSocket;
		}
	});

	it("R26 B4: replacement pairing rolls back both token and config atomically on 0-char and partial quota failures while keeping live socket open", async () => {
		const origWebSocket = globalThis.WebSocket;
		const sockets: MockQuotaWs[] = [];

		class MockQuotaWs {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;
			readyState = MockQuotaWs.CONNECTING;
			private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
			constructor(public readonly url: string) {
				sockets.push(this);
				queueMicrotask(() => {
					if (this.readyState === MockQuotaWs.CLOSED) return;
					this.readyState = MockQuotaWs.OPEN;
					this.emit("open", {});
				});
			}
			addEventListener(type: string, fn: (ev: unknown) => void) {
				const set = this.listeners.get(type) ?? new Set();
				set.add(fn);
				this.listeners.set(type, set);
			}
			removeEventListener(type: string, fn: (ev: unknown) => void) {
				this.listeners.get(type)?.delete(fn);
			}
			emit(type: string, ev: unknown) {
				for (const fn of this.listeners.get(type) ?? []) fn(ev);
			}
			send(raw: string) {
				const msg = JSON.parse(raw) as { type?: string; requestId?: string };
				if (msg.type === "client_pair") {
					queueMicrotask(() => {
						this.emit("message", {
							data: JSON.stringify({
								type: "client_pair_result",
								ok: true,
								token: "tok_B_new",
								expiresAt: Date.now() + 60_000,
							}),
						});
					});
					return;
				}
				if (msg.type === "rpc_request") {
					const reqId = msg.requestId!;
					queueMicrotask(() => {
						this.emit("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: reqId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { ok: true },
							}),
						});
					});
				}
			}
			close() {
				this.readyState = MockQuotaWs.CLOSED;
				this.emit("close", { code: 1000, reason: "closed" });
			}
		}

		try {
			globalThis.WebSocket = MockQuotaWs as unknown as typeof WebSocket;
			resetLocalBridgeRelayTransport();

			const cfgA = {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: "wss://relay-a.example.test/relay/client",
				bridgeId: "br_A",
			};
			saveLocalBridgeConfig(cfgA);
			const targetKeyA = getLocalBridgeTargetKey(cfgA);
			expect(setLocalBridgeToken("tok_A", true, targetKeyA)).toBe(true);

			// Establish live socket wsA
			await probeLocalBridge(cfgA.baseUrl, fetch, {
				transportMode: "relay",
				relayUrl: cfgA.relayUrl,
				bridgeId: cfgA.bridgeId,
			});
			const wsA = sockets[0]!;
			expect(wsA.readyState).toBe(MockQuotaWs.OPEN);

			const clearedListener = vi.fn();
			const setListener = vi.fn();
			const offCleared = onLocalBridgeTokenCleared(clearedListener);
			const offSet = onLocalBridgeTokenSet(setListener);

			const origSetItem = Storage.prototype.setItem;

			// (a) 0-char quota: token write throws QuotaExceededError
			const spyZero = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (key === LOCAL_BRIDGE_TOKEN_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			const resZero = await connectToAccountBridge({
				relayUrl: "wss://relay-b.example.test/relay/client",
				bridgeId: "br_B",
				accountToken: "acc_tok_b4",
			});
			spyZero.mockRestore();

			expect(resZero.ok).toBe(false);
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_A");
			expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A");
			expect(wsA.readyState).toBe(MockQuotaWs.OPEN);
			expect(clearedListener).not.toHaveBeenCalled();
			expect(setListener).not.toHaveBeenCalled();

			// (b) Partial quota: token write succeeds, config write throws QuotaExceededError -> BOTH roll back
			const spyPartial = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (key === LOCAL_BRIDGE_CONFIG_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			const resPartial = await connectToAccountBridge({
				relayUrl: "wss://relay-b.example.test/relay/client",
				bridgeId: "br_B",
				accountToken: "acc_tok_b4",
			});
			spyPartial.mockRestore();

			expect(resPartial.ok).toBe(false);
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_A");
			expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A");
			expect(wsA.readyState).toBe(MockQuotaWs.OPEN);
			expect(clearedListener).not.toHaveBeenCalled();
			expect(setListener).not.toHaveBeenCalled();

			// Same partial quota check for pairLocalBridge with commitConfig
			const spyPartialPair = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (key === LOCAL_BRIDGE_CONFIG_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			const resPartialPair = await pairLocalBridge(cfgA.baseUrl, "123456", {
				transportMode: "relay",
				relayUrl: "wss://relay-b.example.test/relay/client",
				bridgeId: "br_B",
				commitConfig: {
					...cfgA,
					relayUrl: "wss://relay-b.example.test/relay/client",
					bridgeId: "br_B",
				},
			});
			spyPartialPair.mockRestore();

			expect(resPartialPair.ok).toBe(false);
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_A");
			expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A");
			expect(wsA.readyState).toBe(MockQuotaWs.OPEN);
			expect(clearedListener).not.toHaveBeenCalled();
			expect(setListener).not.toHaveBeenCalled();

			offCleared();
			offSet();
		} finally {
			resetLocalBridgeRelayTransport();
			globalThis.WebSocket = origWebSocket;
		}
	});

	it("R26 r1 Blocker #1: snapshot read error aborts before any write in commitPairedLocalBridgeSession and saveLocalBridgeConfig", () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "relay" as const,
			relayUrl: "wss://relay-a.example.test/relay/client",
			bridgeId: "br_A",
		};
		const cfgB = {
			...cfgA,
			relayUrl: "wss://relay-b.example.test/relay/client",
			bridgeId: "br_B",
		};
		expect(saveLocalBridgeConfig(cfgA)).toBe(true);
		const targetKeyA = getLocalBridgeTargetKey(cfgA);
		const targetKeyB = getLocalBridgeTargetKey(cfgB);
		expect(setLocalBridgeToken("tok_A_existing", true, targetKeyA)).toBe(true);

		const clearedListener = vi.fn();
		const setListener = vi.fn();
		const offCleared = onLocalBridgeTokenCleared(clearedListener);
		const offSet = onLocalBridgeTokenSet(setListener);

		const origGetItem = Storage.prototype.getItem;
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
		const removeItemSpy = vi.spyOn(Storage.prototype, "removeItem");

		// (a) Throw while reading LOCAL_BRIDGE_CONFIG_KEY during commitPairedLocalBridgeSession
		const getSpyConfig = vi
			.spyOn(Storage.prototype, "getItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (key === LOCAL_BRIDGE_CONFIG_KEY) {
					throw new Error("Simulated config snapshot read error");
				}
				return origGetItem.call(this, key);
			});

		expect(
			commitPairedLocalBridgeSession({
				token: "tok_B_new",
				persistToken: true,
				targetKey: targetKeyB,
				config: cfgB,
			}),
		).toBe(false);
		expect(saveLocalBridgeConfig(cfgB)).toBe(false);
		expect(setItemSpy).toHaveBeenCalledTimes(0);
		expect(removeItemSpy).toHaveBeenCalledTimes(0);
		expect(clearedListener).not.toHaveBeenCalled();
		expect(setListener).not.toHaveBeenCalled();
		getSpyConfig.mockRestore();

		// (b) Throw while reading LOCAL_BRIDGE_TOKEN_KEY during commitPairedLocalBridgeSession
		const getSpyToken = vi
			.spyOn(Storage.prototype, "getItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (key === LOCAL_BRIDGE_TOKEN_KEY) {
					throw new Error("Simulated token snapshot read error");
				}
				return origGetItem.call(this, key);
			});

		expect(
			commitPairedLocalBridgeSession({
				token: "tok_B_new",
				persistToken: true,
				targetKey: targetKeyB,
				config: cfgB,
			}),
		).toBe(false);
		expect(setItemSpy).toHaveBeenCalledTimes(0);
		expect(removeItemSpy).toHaveBeenCalledTimes(0);
		expect(clearedListener).not.toHaveBeenCalled();
		expect(setListener).not.toHaveBeenCalled();
		getSpyToken.mockRestore();

		setItemSpy.mockRestore();
		removeItemSpy.mockRestore();
		offCleared();
		offSet();

		// Existing token and config remain completely untouched
		expect(getLocalBridgeToken(targetKeyA)).toBe("tok_A_existing");
		expect(loadLocalBridgeConfig().bridgeId).toBe("br_A");
	});

	it("R26 r1 Blocker #2: other.storage partial rollback mismatch scrubs untargeted token so no cross-target leakage survives", () => {
		const targetA = "http|http://127.0.0.1:3940";
		const targetB = "http|http://127.0.0.1:4940";
		expect(setLocalBridgeToken("tok_session_old", false, targetA)).toBe(true);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"tok_session_old",
		);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(targetA);

		const origRemoveItem = Storage.prototype.removeItem;
		const origSetItem = Storage.prototype.setItem;
		let blockedFirstSessionTokenRemove = false;
		let blockedFirstSessionTokenOverwrite = false;

		// Scrubbing sessionStorage removes LOCAL_BRIDGE_TOKEN_TARGET_KEY while leaving LOCAL_BRIDGE_TOKEN_KEY
		// on the first scrub attempt (forcing rollback), and restoring LOCAL_BRIDGE_TOKEN_TARGET_KEY throws
		// during rollback. Rollback must detect the mismatch and scrub sessionStorage completely.
		const removeSpy = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (
					this === sessionStorage &&
					key === LOCAL_BRIDGE_TOKEN_KEY &&
					!blockedFirstSessionTokenRemove
				) {
					blockedFirstSessionTokenRemove = true;
					return;
				}
				return origRemoveItem.call(this, key);
			});

		const setSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (
					this === sessionStorage &&
					key === LOCAL_BRIDGE_TOKEN_KEY &&
					value === "" &&
					!blockedFirstSessionTokenOverwrite
				) {
					blockedFirstSessionTokenOverwrite = true;
					throw new DOMException("SecurityError", "SecurityError");
				}
				if (
					this === sessionStorage &&
					key === LOCAL_BRIDGE_TOKEN_TARGET_KEY
				) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		const committed = commitPairedLocalBridgeSession({
			token: "tok_local_new",
			persistToken: true,
			targetKey: targetB,
		});

		removeSpy.mockRestore();
		setSpy.mockRestore();

		expect(committed).toBe(false);
		expect(blockedFirstSessionTokenRemove).toBe(true);
		expect(blockedFirstSessionTokenOverwrite).toBe(true);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();
		expect(getLocalBridgeToken("http|http://unrelated:9999")).toBeNull();
	});

	it("R27 B4: standalone saveLocalBridgeConfig preserves legacy untargeted token when LOCAL_BRIDGE_CONFIG_KEY throws QuotaExceededError", () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_legacy_a",
		};
		expect(saveLocalBridgeConfig(cfgA)).toBe(true);
		// Store a legacy untargeted token in localStorage
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_untargeted_b4");
		localStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);

		const origSetItem = Storage.prototype.setItem;
		const setSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		const saved = saveLocalBridgeConfig({
			...cfgA,
			baseUrl: "http://127.0.0.1:4940",
			bridgeId: "br_legacy_b",
		});
		setSpy.mockRestore();

		expect(saved).toBe(false);
		expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:3940");
		expect(loadLocalBridgeConfig().bridgeId).toBe("br_legacy_a");
		// Legacy untargeted credential must remain 100% intact
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"tok_legacy_untargeted_b4",
		);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();
	});

	it("R27 B4: standalone saveLocalBridgeConfig fails fast with zero mutations when getItem throws on LOCAL_BRIDGE_TOKEN_KEY", () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		expect(saveLocalBridgeConfig(cfgA)).toBe(true);

		const origGetItem = Storage.prototype.getItem;
		const setSpy = vi.spyOn(Storage.prototype, "setItem");
		const removeSpy = vi.spyOn(Storage.prototype, "removeItem");
		const getSpy = vi
			.spyOn(Storage.prototype, "getItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origGetItem.call(this, key);
			});

		const saved = saveLocalBridgeConfig({
			...cfgA,
			baseUrl: "http://127.0.0.1:4941",
		});

		getSpy.mockRestore();
		expect(saved).toBe(false);
		expect(setSpy).not.toHaveBeenCalled();
		expect(removeSpy).not.toHaveBeenCalled();
		setSpy.mockRestore();
		removeSpy.mockRestore();
		expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:3940");
	});

	it("R27 r1 Blocker #2: same-target saveLocalBridgeConfig fails fast with zero mutations on token read or sessionStorage access error", () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		expect(saveLocalBridgeConfig(cfgA)).toBe(true);

		const origGetItem = Storage.prototype.getItem;
		const setSpy = vi.spyOn(Storage.prototype, "setItem");
		const removeSpy = vi.spyOn(Storage.prototype, "removeItem");

		// (a) Same-target save with LOCAL_BRIDGE_TOKEN_KEY getItem error
		const getSpy = vi
			.spyOn(Storage.prototype, "getItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origGetItem.call(this, key);
			});

		const savedTokenErr = saveLocalBridgeConfig({
			...cfgA,
			adapter: "codex",
		});
		getSpy.mockRestore();

		expect(savedTokenErr).toBe(false);
		expect(setSpy).toHaveBeenCalledTimes(0);
		expect(removeSpy).toHaveBeenCalledTimes(0);
		expect(loadLocalBridgeConfig()).toMatchObject({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
		});

		// (b) Same-target save with sessionStorage getter throwing SecurityError
		const origSessionDescriptor = Object.getOwnPropertyDescriptor(
			globalThis,
			"sessionStorage",
		);
		Object.defineProperty(globalThis, "sessionStorage", {
			configurable: true,
			get() {
				throw new DOMException("SecurityError", "SecurityError");
			},
		});
		let savedSessionErr = true;
		try {
			savedSessionErr = saveLocalBridgeConfig({
				...cfgA,
				adapter: "codex",
			});
		} finally {
			if (origSessionDescriptor) {
				Object.defineProperty(
					globalThis,
					"sessionStorage",
					origSessionDescriptor,
				);
			}
		}

		expect(savedSessionErr).toBe(false);
		expect(setSpy).toHaveBeenCalledTimes(0);
		expect(removeSpy).toHaveBeenCalledTimes(0);
		setSpy.mockRestore();
		removeSpy.mockRestore();
		expect(loadLocalBridgeConfig()).toMatchObject({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
		});
	});

	it("R27 Neon NB1: Relay -> HTTP pairLocalBridge closes open cachedRelayTransport only after commit succeeds", async () => {
		const origWebSocket = globalThis.WebSocket;
		const sockets: Array<{ readyState: number; close: ReturnType<typeof vi.fn> }> = [];
		class MockRelayWs {
			static CONNECTING = 0;
			static OPEN = 1;
			static CLOSING = 2;
			static CLOSED = 3;
			readyState = MockRelayWs.OPEN;
			private listeners = new Map<string, Set<(ev?: unknown) => void>>();
			addEventListener(type: string, fn: (ev?: unknown) => void) {
				let set = this.listeners.get(type);
				if (!set) {
					set = new Set();
					this.listeners.set(type, set);
				}
				set.add(fn);
			}
			removeEventListener(type: string, fn: (ev?: unknown) => void) {
				this.listeners.get(type)?.delete(fn);
			}
			private emit(type: string, ev?: unknown) {
				for (const fn of this.listeners.get(type) ?? []) {
					fn(ev);
				}
			}
			close = vi.fn(() => {
				this.readyState = MockRelayWs.CLOSED;
				this.emit("close", { code: 1000, reason: "" });
			});
			send = vi.fn((raw: string) => {
				const frame = JSON.parse(raw) as {
					requestId?: string;
					type?: string;
				};
				if (frame.type === "rpc_request" && frame.requestId) {
					queueMicrotask(() => {
						this.emit("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: {
									ok: true,
									version: "2.0.0",
									adapters: [],
								},
							}),
						});
					});
				}
			});
			constructor() {
				sockets.push(this);
				queueMicrotask(() => {
					this.emit("open");
					this.emit("message", {
						data: JSON.stringify({
							type: "relay_ready",
							bridgeOnline: true,
						}),
					});
				});
			}
		}

		try {
			globalThis.WebSocket = MockRelayWs as unknown as typeof WebSocket;
			resetLocalBridgeRelayTransport();

			const relayCfg = {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: "wss://relay-nb1.example.test/relay/client",
				bridgeId: "br_relay_nb1",
			};
			const relayTargetKey = getLocalBridgeTargetKey(relayCfg);
			saveLocalBridgeConfig(relayCfg);
			setLocalBridgeToken("tok_relay_nb1", true, relayTargetKey);

			// Open cachedRelayTransport via probeLocalBridge
			const relayProbe = await probeLocalBridge(relayCfg.baseUrl, undefined, {
				transportMode: "relay",
				relayUrl: relayCfg.relayUrl,
				bridgeId: relayCfg.bridgeId,
			});
			expect(relayProbe.ok).toBe(true);
			expect(sockets.length).toBe(1);
			expect(getCachedRelayTransportBearerToken()).toBe("tok_relay_nb1");
			expect(sockets[0]!.readyState).toBe(MockRelayWs.OPEN);

			// 1) Failed HTTP commit (QuotaExceededError) must keep live relay socket open
			const origSetItem = Storage.prototype.setItem;
			const setSpy = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});
			const failedHttpPair = await pairLocalBridge(
				"http://127.0.0.1:3949",
				"123456",
				{
					transportMode: "http",
					persistToken: true,
					commitConfig: {
						baseUrl: "http://127.0.0.1:3949",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					},
					fetchImpl: vi.fn(async () =>
						jsonResponse({ ok: true, token: "tok_http_fail" }),
					) as unknown as typeof fetch,
				},
			);
			setSpy.mockRestore();
			expect(failedHttpPair.ok).toBe(false);
			expect(sockets[0]!.close).not.toHaveBeenCalled();
			expect(getCachedRelayTransportBearerToken()).toBe("tok_relay_nb1");

			// 2) Successful HTTP commit closes cachedRelayTransport
			const okHttpPair = await pairLocalBridge(
				"http://127.0.0.1:3949",
				"123456",
				{
					transportMode: "http",
					persistToken: true,
					commitConfig: {
						baseUrl: "http://127.0.0.1:3949",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					},
					fetchImpl: vi.fn(async () =>
						jsonResponse({ ok: true, token: "tok_http_ok" }),
					) as unknown as typeof fetch,
				},
			);
			expect(okHttpPair.ok).toBe(true);
			expect(sockets[0]!.close).toHaveBeenCalledTimes(1);
			expect(getCachedRelayTransportBearerToken()).toBeNull();
		} finally {
			resetLocalBridgeRelayTransport();
			globalThis.WebSocket = origWebSocket;
		}
	});

	it("R28 B6: saveLocalBridgeConfig derives prevTargetKey directly from verified prevRawConfig snapshot without a second localStorage read", () => {
		localStorage.clear();
		sessionStorage.clear();
		const prevUrl = "http://127.0.0.1:3943";
		const nextUrl = "http://127.0.0.1:3949";
		saveLocalBridgeConfig({
			baseUrl: prevUrl,
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
		});
		// Seed a legacy untargeted token that must be tagged with prevTargetKey (3943, NOT default 3940)
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_3943");
		localStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);

		const origGetItem = Storage.prototype.getItem;
		const origSetItem = Storage.prototype.setItem;
		let configReadsBeforeWrite = 0;
		let configWritten = false;
		const setSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
					configWritten = true;
				}
				return origSetItem.call(this, key, value);
			});
		const getSpy = vi
			.spyOn(Storage.prototype, "getItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY && !configWritten) {
					configReadsBeforeWrite += 1;
					if (configReadsBeforeWrite >= 2) {
						throw new DOMException("SecurityError", "SecurityError");
					}
				}
				return origGetItem.call(this, key);
			});

		try {
			const ok = saveLocalBridgeConfig({
				baseUrl: nextUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			expect(ok).toBe(true);
			expect(configReadsBeforeWrite).toBe(1);
		} finally {
			getSpy.mockRestore();
			setSpy.mockRestore();
		}

		// Legacy token must be tagged with 3943 (from verified prevRawConfig), never default 3940
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
			`http|${prevUrl}`,
		);
		expect(getLocalBridgeToken(`http|${prevUrl}`)).toBe("tok_legacy_3943");
		expect(getLocalBridgeToken(`http|${nextUrl}`)).toBeNull();
	});

	it("R28 B7: two-phase rollback reclaims grown replacement config before restoring longer previous credential under tight quota", () => {
		localStorage.clear();
		sessionStorage.clear();

		// Seed previous session with a long relay target key and short HTTP-like config
		const prevCfg = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const prevTarget =
			"relay|wss://very-long-relay-hostname.example.test/v1/bridge/relay|br_previous_long_id_01";
		const prevToken = "tok_previous_session_credential_123456";
		saveLocalBridgeConfig(prevCfg);
		setLocalBridgeToken(prevToken, true, prevTarget);

		const prevRawCfg = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)!;
		const totalSize = () => {
			let sum = 0;
			for (let i = 0; i < localStorage.length; i++) {
				const k = localStorage.key(i)!;
				sum += k.length + (localStorage.getItem(k)?.length ?? 0);
			}
			return sum;
		};

		// Quota allows the previous state + small headroom (enough for replacement token+grown config,
		// but NOT enough to hold grown replacement config AND restored long prevTarget simultaneously!)
		const prevBytes = totalSize();
		const quotaCap = prevBytes + 10;

		const origSetItem = Storage.prototype.setItem;
		const origGetItem = Storage.prototype.getItem;
		let configReadbackFailedOnce = false;
		const setSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage) {
					const existing = origGetItem.call(this, key);
					const delta =
						(existing === null ? key.length : 0) +
						value.length -
						(existing?.length ?? 0);
					if (totalSize() + delta > quotaCap) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
				}
				return origSetItem.call(this, key, value);
			});
		const getSpy = vi
			.spyOn(Storage.prototype, "getItem")
			.mockImplementation(function (this: Storage, key: string) {
				const val = origGetItem.call(this, key);
				if (
					this === localStorage &&
					key === LOCAL_BRIDGE_CONFIG_KEY &&
					!configReadbackFailedOnce &&
					val !== null &&
					val !== prevRawCfg
				) {
					// Trigger rollback right after grown replacement config is written
					configReadbackFailedOnce = true;
					return "corrupted-readback";
				}
				return val;
			});

		try {
			// Replacement has SHORTER target (-50+ chars) and GROWN config (+22+ chars)
			const ok = commitPairedLocalBridgeSession({
				token: "tok_short_new",
				persistToken: true,
				targetKey: "http|http://127.0.0.1:3940",
				config: {
					baseUrl: "http://127.0.0.1:3940",
					adapter: "claude",
					model: "claude-sonnet-4-20250514",
					persistToken: true,
					transportMode: "http",
				},
			});
			expect(ok).toBe(false);
		} finally {
			setSpy.mockRestore();
			getSpy.mockRestore();
		}

		// Phase 1 freed grown replacement config first, so BOTH previous config and longer previous token+target restored cleanly!
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(prevRawCfg);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(prevToken);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
			prevTarget,
		);
	});

	it("R28 r1 Blocker #2: setLocalBridgePersistTokenPreference(false) rolls back session migration if config save fails", () => {
		localStorage.clear();
		sessionStorage.clear();
		const cfg = {
			baseUrl: "http://127.0.0.1:3945",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const targetKey = getLocalBridgeTargetKey(cfg);
		saveLocalBridgeConfig(cfg);
		setLocalBridgeToken("tok_optout_rollback_ok", true, targetKey);

		const origSetItem = Storage.prototype.setItem;
		const cfgThrowSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			const res = setLocalBridgePersistTokenPreference(false);
			expect(res).toEqual({
				ok: false,
				migrated: false,
				configSaved: false,
				sessionInvalidated: false,
			});
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_optout_rollback_ok",
			);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
				targetKey,
			);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(loadLocalBridgeConfig().persistToken).toBe(true);
		} finally {
			cfgThrowSpy.mockRestore();
		}
	});

	it("R28 r1 Blocker #2: setLocalBridgePersistTokenPreference(false) fails closed when both config save and rollback restore fail", () => {
		localStorage.clear();
		sessionStorage.clear();
		const cfg = {
			baseUrl: "http://127.0.0.1:3946",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const targetKey = getLocalBridgeTargetKey(cfg);
		saveLocalBridgeConfig(cfg);
		setLocalBridgeToken("tok_optout_rollback_fail", true, targetKey);

		const origSetItem = Storage.prototype.setItem;
		const localWriteThrowSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (
					this === localStorage &&
					(key === LOCAL_BRIDGE_CONFIG_KEY || key === LOCAL_BRIDGE_TOKEN_KEY)
				) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			const res = setLocalBridgePersistTokenPreference(false);
			expect(res).toEqual({
				ok: false,
				migrated: false,
				configSaved: false,
				sessionInvalidated: true,
			});
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(getLocalBridgeToken(targetKey)).toBeNull();
			expect(loadLocalBridgeConfig().persistToken).toBe(true);
		} finally {
			localWriteThrowSpy.mockRestore();
		}
	});
});
