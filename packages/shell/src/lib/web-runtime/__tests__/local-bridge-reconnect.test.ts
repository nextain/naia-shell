// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as agentBridge from "../agent-bridge";
import {
	clearLocalBridgeToken,
	createLocalBridgeAgent,
	getLastLocalBridgeHealth,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	loadLocalBridgeConfig,
	migrateLocalBridgeTokenStorage,
	onLocalBridgeTokenSet,
	pairLocalBridge,
	resetLocalBridgeRelayTransport,
	saveLocalBridgeConfig,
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

	it("R20 Neon #1: non-mobile incomplete relay config runs offline-safe /health probe instead of blindly hydrating", async () => {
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
		expect(calledUrls).toEqual(["http://127.0.0.1:44911/health"]);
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
});
