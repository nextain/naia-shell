// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	connectToAccountBridge,
	createLocalBridgeAgent,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	isLoopbackTargetUrl,
	isRemoteWssRelayTargetKey,
	isRemoteWssRelayUrl,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	loadLocalBridgeConfig,
	migrateLocalBridgeTokenStorage,
	MOBILE_LOOPBACK_BLOCKED_CODE,
	MobileLoopbackBlockedError,
	pairLocalBridge,
	probeLocalBridge,
	resetLocalBridgeRelayTransport,
	resolveBridgeFetch,
	revokeLocalBridge,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import {
	bootstrapLocalBridgeHashDiscovery,
	resetPendingLocalBridgeHashDiscoveryForTests,
} from "../local-bridge-hash";
import {
	resetLocalBridgeAutoPairForTests,
	runPendingLocalBridgeAutoPair,
} from "../local-bridge-autopair";

vi.mock("../local-bridge-lifecycle", () => ({
	activateLocalBridgeEngine: vi.fn(),
}));

import { activateLocalBridgeEngine } from "../local-bridge-lifecycle";

const activateMock = vi.mocked(activateLocalBridgeEngine);

function fakeWindow(hash: string): Window {
	return {
		location: { hash, pathname: "/", search: "" },
		history: { replaceState: () => {} },
	} as unknown as Window;
}

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/** `/v1/adapters` payload: every listed id is registered, `available` only if named. */
function adaptersResponse(available: string[], unavailable: string[] = []): Response {
	return jsonResponse({
		adapters: [
			...available.map((id) => ({ id, available: true })),
			...unavailable.map((id) => ({ id, available: false })),
		],
	});
}

const PAIR_HASH = "#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=123456";

/** Pairing succeeds; `/v1/adapters` answers with `adapters()`. */
function pairingFetch(adapters: () => Response | Promise<Response>) {
	return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		if (String(input).endsWith("/v1/adapters")) {
			expect(init?.headers).toMatchObject({ Authorization: "Bearer pair-tok" });
			return adapters();
		}
		return jsonResponse({ token: "pair-tok", tokenId: "tp" });
	});
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	resetPendingLocalBridgeHashDiscoveryForTests();
	resetLocalBridgeAutoPairForTests();
	activateMock.mockClear();
});

afterEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	resetPendingLocalBridgeHashDiscoveryForTests();
	resetLocalBridgeAutoPairForTests();
	vi.restoreAllMocks();
});

describe("runPendingLocalBridgeAutoPair", () => {
	it("pairs loopback HTTP deeplinks with transportMode http and persists the token", async () => {
		bootstrapLocalBridgeHashDiscovery(
			fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=123456"),
		);
		const requested: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requested.push(url);
			if (url.endsWith("/v1/adapters")) return adaptersResponse(["agy"]);
			return jsonResponse({ token: "auto-tok", tokenId: "t1", expiresAt: Date.now() + 1000 });
		});

		const ok = await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		expect(ok).toBe(true);
		// One code exchange, then one adapter-availability probe.
		expect(requested).toEqual([
			"http://127.0.0.1:3940/v1/pair/exchange",
			"http://127.0.0.1:3940/v1/adapters",
		]);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("auto-tok");
		const cfg = loadLocalBridgeConfig();
		expect(cfg.baseUrl).toBe("http://127.0.0.1:3940");
		expect(cfg.transportMode).toBe("http");
		expect(cfg.persistToken).toBe(true);
		expect(activateMock).toHaveBeenCalledTimes(1);
		expect(activateMock).toHaveBeenCalledWith({ baseUrl: "http://127.0.0.1:3940" });
	});

	it("uses loopback HTTP even when a relay transport is configured (no relay leak)", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			transportMode: "relay",
			relayUrl: "wss://relay.example/r",
			bridgeId: "remote-1",
		});
		bootstrapLocalBridgeHashDiscovery(
			fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=222222"),
		);
		const requested: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requested.push(url);
			if (url.endsWith("/v1/adapters")) return adaptersResponse(["agy"]);
			return jsonResponse({ token: "http-tok", tokenId: "t2" });
		});
		const ok = await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		expect(ok).toBe(true);
		expect(requested).toEqual([
			"http://127.0.0.1:3940/v1/pair/exchange",
			"http://127.0.0.1:3940/v1/adapters",
		]);
		expect(loadLocalBridgeConfig().transportMode).toBe("http");
	});

	it("never clobbers a working config when the link is expired or forged", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			transportMode: "relay",
			relayUrl: "wss://relay.example/r",
			bridgeId: "remote-1",
		});
		bootstrapLocalBridgeHashDiscovery(
			fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=999999"),
		);
		const fetchMock = vi.fn(async () =>
			jsonResponse({ error: "invalid_code", message: "bad code" }, 401),
		);
		const ok = await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		expect(ok).toBe(false);
		expect(activateMock).not.toHaveBeenCalled();
		const cfg = loadLocalBridgeConfig();
		expect(cfg.transportMode).toBe("relay");
		expect(cfg.bridgeId).toBe("remote-1");
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
	});

	it("consumes the one-shot code exactly once under StrictMode double-invoke", async () => {
		bootstrapLocalBridgeHashDiscovery(
			fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=333333"),
		);
		let resolveFetch!: (res: Response) => void;
		const gate = new Promise<Response>((resolve) => {
			resolveFetch = resolve;
		});
		const requested: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requested.push(url);
			if (url.endsWith("/v1/adapters")) return adaptersResponse(["agy"]);
			return gate;
		});
		const p1 = runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		const p2 = runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		resolveFetch(jsonResponse({ token: "once-tok", tokenId: "t3" }));
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toBe(true);
		expect(r2).toBe(true);
		expect(requested.filter((url) => url.endsWith("/v1/pair/exchange")).length).toBe(1);
		expect(requested.filter((url) => url.endsWith("/v1/adapters")).length).toBe(1);
	});

	it("does not consume relay deeplinks at boot (settings prefill stays)", async () => {
		bootstrapLocalBridgeHashDiscovery(
			fakeWindow("#naia-bridge?relay=wss%3A%2F%2Fr.example%2Fr&bridge=b9&code=444444"),
		);
		const fetchMock = vi.fn(async () => jsonResponse({ token: "x" }));
		const ok = await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		expect(ok).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(activateMock).not.toHaveBeenCalled();
	});

	it("returns false when no deeplink is pending", async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ token: "x" }));
		expect(await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch })).toBe(
			false,
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("is blocked in kiosk demo mode", async () => {
		const kioskFlag = await import("../../kiosk-demo/flag");
		const spy = vi.spyOn(kioskFlag, "isKioskDemo").mockReturnValue(true);
		try {
			bootstrapLocalBridgeHashDiscovery(
				fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=555555"),
			);
			const fetchMock = vi.fn(async () => jsonResponse({ token: "x" }));
			expect(
				await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch }),
			).toBe(false);
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});
});

describe("runPendingLocalBridgeAutoPair adapter fallback", () => {
	it("first pairing prefers claude over the default agy when both are installed", async () => {
		bootstrapLocalBridgeHashDiscovery(fakeWindow(PAIR_HASH));
		const fetchMock = pairingFetch(() => adaptersResponse(["agy", "codex", "claude"]));
		expect(await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch })).toBe(
			true,
		);
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("claude");
		expect(cfg.model).toBeUndefined();
		expect(cfg.transportMode).toBe("http");
		expect(activateMock).toHaveBeenCalledTimes(1);
	});

	it("first pairing falls back in market-share order when agy is missing", async () => {
		bootstrapLocalBridgeHashDiscovery(fakeWindow(PAIR_HASH));
		const fetchMock = pairingFetch(() =>
			adaptersResponse(["muse", "codex"], ["agy", "claude", "opencode"]),
		);
		expect(await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch })).toBe(
			true,
		);
		expect(loadLocalBridgeConfig().adapter).toBe("codex");
	});

	it("keeps an explicitly saved adapter that is installed (no priority reshuffle)", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: false,
		});
		bootstrapLocalBridgeHashDiscovery(fakeWindow(PAIR_HASH));
		const fetchMock = pairingFetch(() => adaptersResponse(["agy", "codex", "claude"]));
		expect(await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch })).toBe(
			true,
		);
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("agy");
		expect(cfg.model).toBe("gemini-3-pro");
	});

	it("replaces a saved adapter that is not installed and clears its model", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: false,
		});
		bootstrapLocalBridgeHashDiscovery(fakeWindow(PAIR_HASH));
		const fetchMock = pairingFetch(() => adaptersResponse(["codex", "claude"], ["agy"]));
		expect(await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch })).toBe(
			true,
		);
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("claude");
		expect(cfg.model).toBeUndefined();
	});

	it("never overrides a saved remote SSH adapter", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "ssh",
			target: "dev-box",
			persistToken: false,
		});
		bootstrapLocalBridgeHashDiscovery(fakeWindow(PAIR_HASH));
		const fetchMock = pairingFetch(() => adaptersResponse(["claude", "codex"], ["ssh"]));
		expect(await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch })).toBe(
			true,
		);
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("ssh");
		expect(cfg.target).toBe("dev-box");
	});

	it("still pairs and keeps the adapter when the /v1/adapters probe fails", async () => {
		for (const failure of [
			() => jsonResponse({ error: "boom" }, 500),
			() => Promise.reject(new TypeError("Failed to fetch")),
			() => jsonResponse({ adapters: [] }),
		]) {
			localStorage.clear();
			sessionStorage.clear();
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeAutoPairForTests();
			activateMock.mockClear();
			bootstrapLocalBridgeHashDiscovery(fakeWindow(PAIR_HASH));
			const fetchMock = pairingFetch(failure);
			expect(
				await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch }),
			).toBe(true);
			const cfg = loadLocalBridgeConfig();
			expect(cfg.adapter).toBe("agy");
			expect(cfg.baseUrl).toBe("http://127.0.0.1:3940");
			expect(cfg.transportMode).toBe("http");
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("pair-tok");
			expect(activateMock).toHaveBeenCalledTimes(1);
		}
	});

	it("auto-pairs trusted production relay deeplinks (wss://api.naia.land) alongside dev relay", async () => {
		const originalWebSocket = globalThis.WebSocket;
		class FakeRelayWebSocket {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;
			readyState = FakeRelayWebSocket.CONNECTING;
			private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
			constructor(public readonly url: string) {
				queueMicrotask(() => {
					this.readyState = FakeRelayWebSocket.OPEN;
					this.dispatch("open", {});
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
			send(raw: string) {
				const frame = JSON.parse(raw) as {
					type?: string;
					requestId?: string;
					path?: string;
				};
				if (frame.type === "client_pair") {
					queueMicrotask(() => {
						this.dispatch("message", {
							data: JSON.stringify({
								type: "client_pair_result",
								ok: true,
								token: "relay-tok",
								expiresAt: Date.now() + 60_000,
							}),
						});
					});
				} else if (frame.type === "rpc_request" && frame.requestId) {
					const body = frame.path?.includes("/v1/adapters")
						? { adapters: [{ id: "codex", available: true }] }
						: {};
					queueMicrotask(() => {
						this.dispatch("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body,
							}),
						});
					});
				}
			}
			close() {
				this.readyState = FakeRelayWebSocket.CLOSED;
				this.dispatch("close", { code: 1000, reason: "closed" });
			}
			private dispatch(type: string, ev: unknown) {
				for (const fn of this.listeners.get(type) ?? []) fn(ev);
			}
		}

		try {
			(globalThis as unknown as { WebSocket: typeof FakeRelayWebSocket }).WebSocket =
				FakeRelayWebSocket;
			for (const relayUrl of [
				"wss://api.naia.land/v1/bridge/relay",
				"wss://api-dev.naia.land/v1/bridge/relay",
			]) {
				localStorage.clear();
				sessionStorage.clear();
				resetLocalBridgeRelayTransport();
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeAutoPairForTests();
				activateMock.mockClear();

				const hash = `#naia-bridge?relay=${encodeURIComponent(relayUrl)}&bridge=br-trusted-1&code=778899`;
				bootstrapLocalBridgeHashDiscovery(fakeWindow(hash));

				const ok = await runPendingLocalBridgeAutoPair();
				expect(ok).toBe(true);
				const cfg = loadLocalBridgeConfig();
				expect(cfg.transportMode).toBe("relay");
				expect(cfg.relayUrl).toBe(relayUrl);
				expect(cfg.bridgeId).toBe("br-trusted-1");
				expect(cfg.persistToken).toBe(true);
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("relay-tok");
				expect(activateMock).toHaveBeenCalledTimes(1);
			}
		} finally {
			resetLocalBridgeRelayTransport();
			globalThis.WebSocket = originalWebSocket;
		}
	});

	it("R13 B2: loopback and relay Connect URL autopair preserve persistToken: false (sessionStorage only)", async () => {
		// 1. Loopback HTTP autopair
		localStorage.clear();
		sessionStorage.clear();
		resetPendingLocalBridgeHashDiscoveryForTests();
		resetLocalBridgeAutoPairForTests();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			transportMode: "http",
		});

		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return new Response(
					JSON.stringify({ token: "loopback-session-tok", tokenId: "t1" }),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response(
				JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});

		bootstrapLocalBridgeHashDiscovery(
			fakeWindow(
				"#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A4567&code=123456",
			),
		);
		expect(
			await runPendingLocalBridgeAutoPair({
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		).toBe(true);
		expect(loadLocalBridgeConfig().persistToken).toBe(false);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"loopback-session-tok",
		);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

		// 2. Trusted relay autopair
		const originalWebSocket = globalThis.WebSocket;
		class FakeRelayWebSocket {
			static readonly OPEN = 1;
			static readonly CLOSED = 3;
			readyState = FakeRelayWebSocket.OPEN;
			private listeners = new Map<string, Array<(ev: unknown) => void>>();
			constructor(_url: string) {
				queueMicrotask(() => this.dispatch("open", {}));
			}
			addEventListener(type: string, fn: (ev: unknown) => void) {
				const list = this.listeners.get(type) ?? [];
				list.push(fn);
				this.listeners.set(type, list);
			}
			removeEventListener(type: string, fn: (ev: unknown) => void) {
				const list = this.listeners.get(type) ?? [];
				this.listeners.set(
					type,
					list.filter((f) => f !== fn),
				);
			}
			send(raw: string) {
				const frame = JSON.parse(raw) as {
					type?: string;
					requestId?: string;
					path?: string;
				};
				if (frame.type === "client_pair") {
					queueMicrotask(() => {
						this.dispatch("message", {
							data: JSON.stringify({
								type: "client_pair_result",
								ok: true,
								token: "relay-session-tok",
								expiresAt: Date.now() + 60_000,
							}),
						});
					});
				} else if (frame.type === "rpc_request" && frame.requestId) {
					queueMicrotask(() => {
						this.dispatch("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { adapters: [{ id: "agy", available: true }] },
							}),
						});
					});
				}
			}
			close() {
				this.readyState = FakeRelayWebSocket.CLOSED;
				this.dispatch("close", { code: 1000, reason: "closed" });
			}
			private dispatch(type: string, ev: unknown) {
				for (const fn of this.listeners.get(type) ?? []) fn(ev);
			}
		}

		try {
			(
				globalThis as unknown as { WebSocket: typeof FakeRelayWebSocket }
			).WebSocket = FakeRelayWebSocket;
			localStorage.clear();
			sessionStorage.clear();
			resetLocalBridgeRelayTransport();
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeAutoPairForTests();
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: false,
				transportMode: "http",
			});

			const relayUrl = "wss://api.naia.land/v1/bridge/relay";
			bootstrapLocalBridgeHashDiscovery(
				fakeWindow(
					`#naia-bridge?relay=${encodeURIComponent(relayUrl)}&bridge=br-session-only&code=654321`,
				),
			);
			expect(await runPendingLocalBridgeAutoPair()).toBe(true);
			expect(loadLocalBridgeConfig().persistToken).toBe(false);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"relay-session-tok",
			);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		} finally {
			resetLocalBridgeRelayTransport();
			globalThis.WebSocket = originalWebSocket;
		}
	});

	it("R15 fix1 B1: refuses persistent token write and fails pairLocalBridge when sessionStorage removal fails", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const baseUrl = "http://127.0.0.1:44621";
		const targetKey = getLocalBridgeTargetKey({
			baseUrl,
			transportMode: "http",
		});

		// Seed an obsolete credential in sessionStorage
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_old_session");
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, targetKey);

		const origRemoveItem = Storage.prototype.removeItem;
		const origSetItem = Storage.prototype.setItem;
		const removeSpy = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === sessionStorage) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origRemoveItem.call(this, key);
			});
		const setSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === sessionStorage) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			// Direct setLocalBridgeToken(..., true, ...) must fail without writing to localStorage
			const stored = setLocalBridgeToken("tok_new_persistent", true, targetKey);
			expect(stored).toBe(false);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(getLocalBridgeToken(targetKey)).toBe("tok_old_session");

			// End-to-end pairLocalBridge with persistToken: true must also fail without writing to localStorage
			const fetchImpl = vi.fn(async () =>
				jsonResponse({
					token: "tok_new_persistent",
					tokenId: "tid-r15-fix1-b1",
					expiresAt: Date.now() + 60_000,
				}),
			);
			const pairRes = await pairLocalBridge(baseUrl, "123456", {
				persistToken: true,
				fetchImpl: fetchImpl as unknown as typeof fetch,
			});
			expect(pairRes.ok).toBe(false);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		} finally {
			removeSpy.mockRestore();
			setSpy.mockRestore();
		}
	});

	it("R16 Neon NB#1: migrateLocalBridgeTokenStorage prioritizes sessionStorage canonical token and restores prior localStorage token on rollback", () => {
		localStorage.clear();
		sessionStorage.clear();
		const sessionTarget = "http|http://127.0.0.1:44701";
		const localTarget = "http|http://127.0.0.1:44702";

		// (a) Dual storage: sessionStorage active token wins over stale localStorage token on opt-in
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_session_active");
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, sessionTarget);
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_local_stale");
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, localTarget);

		expect(migrateLocalBridgeTokenStorage(true)).toBe(true);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"tok_session_active",
		);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
			sessionTarget,
		);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();

		// (b) When sessionStorage.removeItem throws on opt-in, returns false and restores tok_local_stale
		localStorage.clear();
		sessionStorage.clear();
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_session_active");
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, sessionTarget);
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_local_stale");
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, localTarget);

		const origRemoveItem = Storage.prototype.removeItem;
		const removeSpy = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === sessionStorage) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origRemoveItem.call(this, key);
			});

		try {
			expect(migrateLocalBridgeTokenStorage(true)).toBe(false);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_local_stale",
			);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
				localTarget,
			);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_session_active",
			);
		} finally {
			removeSpy.mockRestore();
		}
	});

	it("R18 Fable NB2: incomplete relay config falls back to http|<baseUrl> (never relay||) and isolates tokens across baseUrl changes", () => {
		localStorage.clear();
		sessionStorage.clear();

		const keyEmptyRelay = getLocalBridgeTargetKey({
			baseUrl: "http://127.0.0.1:44801/",
			transportMode: "relay",
			relayUrl: "",
			bridgeId: "",
		});
		expect(keyEmptyRelay).toBe("http|http://127.0.0.1:44801");
		expect(keyEmptyRelay).not.toBe("relay||");

		const keyMissingBridgeId = getLocalBridgeTargetKey({
			baseUrl: "http://127.0.0.1:44802",
			transportMode: "relay",
			relayUrl: "wss://relay.example.test",
			bridgeId: "   ",
		});
		expect(keyMissingBridgeId).toBe("http|http://127.0.0.1:44802");

		const keyCompleteRelay = getLocalBridgeTargetKey({
			baseUrl: "http://127.0.0.1:44802",
			transportMode: "relay",
			relayUrl: "wss://relay.example.test",
			bridgeId: "br-complete-1",
		});
		expect(keyCompleteRelay).toBe(
			"relay|wss://relay.example.test|br-complete-1",
		);

		expect(setLocalBridgeToken("tok-bridge-a", true, keyEmptyRelay)).toBe(true);
		expect(getLocalBridgeToken(keyEmptyRelay)).toBe("tok-bridge-a");
		expect(getLocalBridgeToken(keyMissingBridgeId)).toBeNull();
	});

	it("R18 Neon Nit #1/#2: setLocalBridgeToken scrubs via setItem('') fallback when other.removeItem throws, and fails closed when omitted targetKey leaves stale target bytes", () => {
		localStorage.clear();
		sessionStorage.clear();
		const targetKey = "http|http://127.0.0.1:44901";

		// (a) other.storage.removeItem throws on initial scrub -> scrubTokenKeysFromStorage falls back to setItem('', '') and write succeeds
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_old_session");
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, targetKey);
		const origRemoveItem = Storage.prototype.removeItem;
		const removeSpyA = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === sessionStorage) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return origRemoveItem.call(this, key);
			});
		try {
			expect(setLocalBridgeToken("tok_new_persistent", true, targetKey)).toBe(
				true,
			);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_new_persistent",
			);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
				targetKey,
			);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("");
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe("");
		} finally {
			removeSpyA.mockRestore();
		}

		// (b) targetKey omitted, but stale target bytes in dest cannot be cleared -> fails closed and rolls back token
		localStorage.clear();
		sessionStorage.clear();
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, "http|http://stale:1");
		const origSetItem = Storage.prototype.setItem;
		const removeSpyB = vi
			.spyOn(Storage.prototype, "removeItem")
			.mockImplementation(function (this: Storage, key: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_TARGET_KEY) {
					// Simulate silent no-op removal of target key
					return;
				}
				return origRemoveItem.call(this, key);
			});
		const setSpyB = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (
					this === localStorage &&
					key === LOCAL_BRIDGE_TOKEN_TARGET_KEY &&
					value === ""
				) {
					// Simulate fallback scrub failing to clear stale target bytes
					return;
				}
				return origSetItem.call(this, key, value);
			});
		try {
			expect(setLocalBridgeToken("tok_without_target", true)).toBe(false);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		} finally {
			removeSpyB.mockRestore();
			setSpyB.mockRestore();
		}
	});

	it("R20 Neon #1: getLocalBridgeToken fails closed on mobile requireRemoteRelay for HTTP or unscoped targets while allowing complete relay targets", () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			// (a) HTTP-scoped token must fail closed whether expectedTargetKey is http|... or omitted
			localStorage.clear();
			sessionStorage.clear();
			expect(
				setLocalBridgeToken("tok_http_only", true, "http|http://127.0.0.1:3940"),
			).toBe(true);
			expect(getLocalBridgeToken("http|http://127.0.0.1:3940")).toBeNull();
			expect(getLocalBridgeToken()).toBeNull();
			expect(
				getLocalBridgeToken("relay|wss://relay.example.test|br_1"),
			).toBeNull();

			// (b) Legacy unscoped token must fail closed when expectedTargetKey is omitted or http|...
			localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_unscoped");
			localStorage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			expect(getLocalBridgeToken()).toBeNull();
			expect(getLocalBridgeToken("http|http://127.0.0.1:3940")).toBeNull();

			// (c) Complete relay target succeeds with matching relay-scoped token
			const relayTarget = "relay|wss://relay.example.test|br_1";
			expect(setLocalBridgeToken("tok_relay_ok", true, relayTarget)).toBe(true);
			expect(getLocalBridgeToken(relayTarget)).toBe("tok_relay_ok");
			expect(getLocalBridgeToken()).toBe("tok_relay_ok");
			expect(
				getLocalBridgeToken("relay|wss://relay.example.test|br_other"),
			).toBeNull();
		} finally {
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R21 B4: pairLocalBridge and probeLocalBridge fail closed on mobile requireRemoteRelay for non-relay HTTP configs with zero fetch calls and zero stored tokens", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			localStorage.clear();
			sessionStorage.clear();
			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, token: "should_not_be_fetched" }),
			);

			const pairRes = await pairLocalBridge(
				"https://bridge.example.test",
				"123456",
				{
					transportMode: "http",
					fetchImpl: fetchImpl as unknown as typeof fetch,
				},
			);
			expect(pairRes.ok).toBe(false);
			expect(pairRes.error).toContain("Remote wss:// relay URL and bridge ID");

			const probeRes = await probeLocalBridge(
				"https://bridge.example.test",
				fetchImpl as unknown as typeof fetch,
				{ transportMode: "http" },
			);
			expect(probeRes.ok).toBe(false);
			expect(probeRes.error).toContain("Remote wss:// relay URL and bridge ID");

			expect(fetchImpl).not.toHaveBeenCalled();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		} finally {
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R21 fix2: mobile requireRemoteRelay rejects insecure/loopback relay URLs with zero transport calls while allowing remote wss://", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			localStorage.clear();
			sessionStorage.clear();
			resetLocalBridgeRelayTransport();

			// Direct helper checks
			expect(isRemoteWssRelayUrl("wss://api.naia.land/relay")).toBe(true);
			expect(isRemoteWssRelayUrl("ws://localhost:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://127.0.0.1:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("ws://relay.example.test")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://sub.localhost/relay")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://[::1]:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://0.0.0.0:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://[::]:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://[::ffff:127.0.0.1]:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://user:pass@api.naia.land/relay")).toBe(
				false,
			);
			expect(
				isRemoteWssRelayTargetKey("relay|wss://api.naia.land/relay|br_1"),
			).toBe(true);
			expect(isRemoteWssRelayTargetKey("relay|ws://localhost:3940|br_1")).toBe(
				false,
			);
			expect(isRemoteWssRelayTargetKey("relay|wss://127.0.0.1:3940|br_1")).toBe(
				false,
			);
			expect(
				isRemoteWssRelayTargetKey("relay|ws://relay.example.test|br_1"),
			).toBe(false);

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, token: "should_not_be_fetched" }),
			);
			const wsFactory = vi.fn(() => {
				throw new Error("webSocketFactory must not be called");
			});

			for (const badRelayUrl of [
				"ws://localhost:3940",
				"wss://127.0.0.1:3940",
				"ws://relay.example.test",
			]) {
				const pairRes = await pairLocalBridge(
					"http://127.0.0.1:3940",
					"123456",
					{
						transportMode: "relay",
						relayUrl: badRelayUrl,
						bridgeId: "br_1",
						fetchImpl: fetchImpl as unknown as typeof fetch,
						webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
					},
				);
				expect(pairRes.ok).toBe(false);
				expect(pairRes.error).toBe(
					"Remote wss:// relay URL and bridge ID are required on mobile",
				);

				const probeRes = await probeLocalBridge(
					"http://127.0.0.1:3940",
					fetchImpl as unknown as typeof fetch,
					{
						transportMode: "relay",
						relayUrl: badRelayUrl,
						bridgeId: "br_1",
						webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
					},
				);
				expect(probeRes.ok).toBe(false);
				expect(probeRes.error).toBe(
					"Remote wss:// relay URL and bridge ID are required on mobile",
				);

				expect(() =>
					resolveBridgeFetch(fetchImpl as unknown as typeof fetch, {
						config: {
							baseUrl: "http://127.0.0.1:3940",
							adapter: "agy",
							persistToken: true,
							transportMode: "relay",
							relayUrl: badRelayUrl,
							bridgeId: "br_1",
						},
						webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
					}),
				).toThrow(MobileLoopbackBlockedError);
			}

			expect(wsFactory).not.toHaveBeenCalled();
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

			// getLocalBridgeToken rejects loopback/insecure relay target keys on mobile
			expect(
				setLocalBridgeToken("tok_bad_relay", true, "relay|ws://localhost:3940|br_1"),
			).toBe(true);
			expect(getLocalBridgeToken("relay|ws://localhost:3940|br_1")).toBeNull();
			expect(getLocalBridgeToken()).toBeNull();

			// Valid remote wss:// relay succeeds
			localStorage.clear();
			sessionStorage.clear();
			resetLocalBridgeRelayTransport();
			class FakeRemoteRelayWs {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				readyState = FakeRemoteRelayWs.CONNECTING;
				private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(public readonly url: string) {
					queueMicrotask(() => {
						this.readyState = FakeRemoteRelayWs.OPEN;
						this.dispatch("open", {});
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
				send(raw: string) {
					const frame = JSON.parse(raw) as {
						type?: string;
						requestId?: string;
					};
					if (frame.type === "client_pair") {
						queueMicrotask(() => {
							this.dispatch("message", {
								data: JSON.stringify({
									type: "client_pair_result",
									ok: true,
									token: "tok_remote_wss_ok",
									expiresAt: Date.now() + 60_000,
								}),
							});
						});
					} else if (frame.type === "rpc_request" && frame.requestId) {
						queueMicrotask(() => {
							this.dispatch("message", {
								data: JSON.stringify({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: { ok: true, version: "1.0.0" },
								}),
							});
						});
					}
				}
				close() {
					this.readyState = FakeRemoteRelayWs.CLOSED;
					this.dispatch("close", { code: 1000, reason: "closed" });
				}
				private dispatch(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
			}

			const okWsFactory = vi.fn(
				(url: string) => new FakeRemoteRelayWs(url) as unknown as WebSocket,
			);
			const okPair = await pairLocalBridge("http://127.0.0.1:3940", "654321", {
				transportMode: "relay",
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_remote_1",
				webSocketFactory: okWsFactory,
			});
			expect(okPair.ok).toBe(true);
			expect(
				getLocalBridgeToken("relay|wss://api.naia.land/relay|br_remote_1"),
			).toBe("tok_remote_wss_ok");

			const okProbe = await probeLocalBridge(
				"http://127.0.0.1:3940",
				fetchImpl as unknown as typeof fetch,
				{
					transportMode: "relay",
					relayUrl: "wss://api.naia.land/relay",
					bridgeId: "br_remote_1",
					webSocketFactory: okWsFactory,
				},
			);
			expect(okProbe.ok).toBe(true);
			expect(okWsFactory).toHaveBeenCalledTimes(1);
		} finally {
			resetLocalBridgeRelayTransport();
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R21 fix3: strips trailing FQDN dots and rejects ::ffff:0:/0.* unspecified/loopback IPv4-mapped hosts on mobile requireRemoteRelay", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			localStorage.clear();
			sessionStorage.clear();
			resetLocalBridgeRelayTransport();

			expect(isLoopbackTargetUrl("http://localhost.:3940")).toBe(true);
			expect(isLoopbackTargetUrl("http://foo.localhost.:3940")).toBe(true);
			expect(isLoopbackTargetUrl("http://[::ffff:127.0.0.1]:3940")).toBe(true);

			const badRelayUrls = [
				"wss://localhost.:3940",
				"wss://sub.localhost.:3940",
				"wss://[::ffff:127.0.0.1]:3940",
				"wss://[::ffff:0.0.0.0]:3940",
			];

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, token: "should_not_be_fetched" }),
			);
			const wsFactory = vi.fn(() => {
				throw new Error("webSocketFactory must not be called");
			});

			for (const badRelayUrl of badRelayUrls) {
				expect(isRemoteWssRelayUrl(badRelayUrl)).toBe(false);
				expect(isRemoteWssRelayTargetKey(`relay|${badRelayUrl}|br_1`)).toBe(
					false,
				);

				const pairRes = await pairLocalBridge(
					"http://127.0.0.1:3940",
					"123456",
					{
						transportMode: "relay",
						relayUrl: badRelayUrl,
						bridgeId: "br_1",
						fetchImpl: fetchImpl as unknown as typeof fetch,
						webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
					},
				);
				expect(pairRes.ok).toBe(false);
				expect(pairRes.error).toBe(
					"Remote wss:// relay URL and bridge ID are required on mobile",
				);

				const probeRes = await probeLocalBridge(
					"http://127.0.0.1:3940",
					fetchImpl as unknown as typeof fetch,
					{
						transportMode: "relay",
						relayUrl: badRelayUrl,
						bridgeId: "br_1",
						webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
					},
				);
				expect(probeRes.ok).toBe(false);
				expect(probeRes.error).toBe(
					"Remote wss:// relay URL and bridge ID are required on mobile",
				);
			}

			expect(wsFactory).not.toHaveBeenCalled();
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

			for (const badRelayUrl of badRelayUrls) {
				localStorage.clear();
				sessionStorage.clear();
				const targetKey = `relay|${badRelayUrl}|br_1`;
				expect(setLocalBridgeToken("tok_bad_fqdn", true, targetKey)).toBe(true);
				expect(getLocalBridgeToken(targetKey)).toBeNull();
				expect(getLocalBridgeToken()).toBeNull();
			}
		} finally {
			resetLocalBridgeRelayTransport();
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R22 Fix1: mobile requireRemoteRelay fails closed in connectToAccountBridge, createLocalBridgeAgent, and allows revokeLocalBridge token cleanup", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			localStorage.clear();
			sessionStorage.clear();
			resetLocalBridgeRelayTransport();

			expect(isRemoteWssRelayUrl("wss://[::ffff:0.1.2.3]:3940")).toBe(false);
			expect(isRemoteWssRelayUrl("wss://[::ffff:0.255.255.255]:3940")).toBe(
				false,
			);

			const badUrls = [
				"ws://localhost:3940",
				"wss://127.0.0.1:3940",
				"wss://localhost.:3940",
				"wss://[::ffff:0.1.2.3]:3940",
			];
			const wsFactory = vi.fn(() => {
				throw new Error("WebSocket must not be constructed");
			});
			const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));

			// 1. connectToAccountBridge rejects all blocked URLs with 0 WS calls and 0 storage writes
			for (const badUrl of badUrls) {
				const res = await connectToAccountBridge({
					relayUrl: badUrl,
					bridgeId: "br_mobile_1",
					accountToken: "acc_tok_secret",
					webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
					fetchImpl: fetchImpl as unknown as typeof fetch,
				});
				expect(res.ok).toBe(false);
				expect(res.error).toBe(
					"Remote wss:// relay URL and bridge ID are required on mobile",
				);
			}
			expect(wsFactory).not.toHaveBeenCalled();
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBeNull();

			// 2. Valid remote wss:// relay connects via connectToAccountBridge
			class FakeAccountWs {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				readyState = FakeAccountWs.CONNECTING;
				private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(public readonly url: string) {
					queueMicrotask(() => {
						this.readyState = FakeAccountWs.OPEN;
						this.dispatch("open", {});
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
				send(raw: string) {
					const frame = JSON.parse(raw) as { type?: string };
					if (frame.type === "client_pair") {
						queueMicrotask(() => {
							this.dispatch("message", {
								data: JSON.stringify({
									type: "client_pair_result",
									ok: true,
									token: "tok_account_remote_ok",
									expiresAt: Date.now() + 60_000,
								}),
							});
						});
					}
				}
				close() {
					this.readyState = FakeAccountWs.CLOSED;
					this.dispatch("close", { code: 1000, reason: "closed" });
				}
				private dispatch(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
			}

			const okWsFactory = vi.fn(
				(url: string) => new FakeAccountWs(url) as unknown as WebSocket,
			);
			const okRes = await connectToAccountBridge({
				relayUrl: "wss://relay.example.test/relay/client",
				bridgeId: "br_remote_ok",
				accountToken: "acc_tok_secret",
				webSocketFactory: okWsFactory,
			});
			expect(okRes.ok).toBe(true);
			expect(okWsFactory).toHaveBeenCalledTimes(1);

			// 3. createLocalBridgeAgent with explicit getToken + parsed.adapter fails closed
			for (const badUrl of ["ws://localhost:3940", "wss://127.0.0.1:3940"]) {
				const emitted: Array<{ type?: string; code?: string }> = [];
				const agent = createLocalBridgeAgent({
					emit: (_event, payload) => {
						emitted.push(JSON.parse(payload) as { type?: string; code?: string });
					},
					getConfig: () => ({
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "relay",
						relayUrl: badUrl,
						bridgeId: "br_1",
					}),
					getToken: () => "explicit_override_token",
					fetchImpl: fetchImpl as unknown as typeof fetch,
					webSocketFactory: wsFactory as unknown as (url: string) => WebSocket,
				});
				agent.sendLine(
					JSON.stringify({
						type: "chat_request",
						requestId: "req_blocked_1",
						prompt: "hello",
						adapter: "agy",
					}),
				);
				await vi.waitFor(() => {
					expect(emitted.some((e) => e.type === "error")).toBe(true);
				});
				const errEv = emitted.find((e) => e.type === "error");
				expect(errEv?.code).toBe(MOBILE_LOOPBACK_BLOCKED_CODE);
			}
			expect(wsFactory).not.toHaveBeenCalled();
			expect(fetchImpl).not.toHaveBeenCalled();

			// 4. revokeLocalBridge still clears stored token even when stored mobile relay URL is blocked
			localStorage.clear();
			sessionStorage.clear();
			const blockedCfg = {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: "ws://localhost:3940",
				bridgeId: "br_blocked",
			};
			saveLocalBridgeConfig(blockedCfg);
			const blockedTargetKey = getLocalBridgeTargetKey(blockedCfg);
			setLocalBridgeToken("tok_stale_blocked", true, blockedTargetKey);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_stale_blocked",
			);
			const revoked = await revokeLocalBridge(
				blockedCfg.baseUrl,
				"tok_stale_blocked",
				fetchImpl as unknown as typeof fetch,
				{
					transportMode: "relay",
					relayUrl: blockedCfg.relayUrl,
					bridgeId: blockedCfg.bridgeId,
				},
			);
			expect(revoked).toBe(true);
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		} finally {
			resetLocalBridgeRelayTransport();
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R22 Fix3: HTTP deep-link auto-pair clears prior embeddedSidecar:true and stale bridgeId", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:45001",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			embeddedSidecar: true,
			bridgeId: "br_A",
		});

		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResponse({ ok: true, token: "tok_http_deeplink" });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({
					adapters: [{ id: "agy", available: true, version: "1.0.0" }],
				});
			}
			return jsonResponse({ ok: true });
		});

		bootstrapLocalBridgeHashDiscovery(
			fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A47009&code=123456"),
		);
		const ok = await runPendingLocalBridgeAutoPair({
			fetchImpl: fetchImpl as unknown as typeof fetch,
			accountTokenOverride: null,
		});
		expect(ok).toBe(true);
		const saved = loadLocalBridgeConfig();
		expect(saved.transportMode).toBe("http");
		expect(saved.baseUrl).toBe("http://127.0.0.1:47009");
		expect(saved.embeddedSidecar).toBe(false);
		expect(saved.bridgeId).toBeUndefined();
	});

	it("R24 Fix1 (Astra NB2): skips consuming blocked loopback HTTP discovery on mobile native runtime", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		try {
			win.Capacitor = { isNativePlatform: () => true };
			bootstrapLocalBridgeHashDiscovery(
				fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=123456"),
			);
			const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
			const ok = await runPendingLocalBridgeAutoPair({
				fetchImpl: fetchImpl as unknown as typeof fetch,
				accountTokenOverride: null,
			});
			expect(ok).toBe(false);
			expect(fetchImpl).not.toHaveBeenCalled();
			const { peekPendingLocalBridgeHashDiscovery } = await import(
				"../local-bridge-hash"
			);
			expect(peekPendingLocalBridgeHashDiscovery()).toMatchObject({
				baseUrl: "http://127.0.0.1:3940",
				pairingCode: "123456",
			});
		} finally {
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R25 Astra NB4 + Neon Nit 1: skips consuming loopback ws://127.0.0.1 and ws://localhost relay discoveries on mobile native runtime", async () => {
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		try {
			win.Capacitor = { isNativePlatform: () => true };
			const { peekPendingLocalBridgeHashDiscovery } = await import(
				"../local-bridge-hash"
			);

			for (const relayUrl of [
				"ws://127.0.0.1:3940/relay/client",
				"ws://localhost:3940/relay/client",
			]) {
				bootstrapLocalBridgeHashDiscovery(
					fakeWindow(
						`#naia-bridge?relay=${encodeURIComponent(relayUrl)}&bridge=br_local_mob&code=123456`,
					),
				);
				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
				const ok = await runPendingLocalBridgeAutoPair({
					fetchImpl: fetchImpl as unknown as typeof fetch,
					accountTokenOverride: null,
				});
				expect(ok).toBe(false);
				expect(fetchImpl).not.toHaveBeenCalled();
				expect(peekPendingLocalBridgeHashDiscovery()).toMatchObject({
					relayUrl,
					bridgeId: "br_local_mob",
					pairingCode: "123456",
				});
			}
		} finally {
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
		}
	});

	it("R26 NB1: boot auto-pair against same normalized embedded HTTP URL preserves embeddedSidecar:true and bridgeId", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetLocalBridgeAutoPairForTests();

		const httpUrl = "http://127.0.0.1:3940";
		saveLocalBridgeConfig({
			baseUrl: httpUrl,
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			embeddedSidecar: true,
			bridgeId: "br_embedded_autopair",
		});

		bootstrapLocalBridgeHashDiscovery(
			fakeWindow(
				`#naia-bridge?url=${encodeURIComponent(`${httpUrl}/`)}&code=654321`,
			),
		);
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1/pair/exchange")) {
				return jsonResponse({
					token: "tok_autopair_nb1",
					tokenId: "tid-nb1",
					expiresAt: Date.now() + 60_000,
				});
			}
			return jsonResponse({
				ok: true,
				adapters: [{ id: "agy", available: true }],
			});
		});

		const ok = await runPendingLocalBridgeAutoPair({
			fetchImpl: fetchImpl as unknown as typeof fetch,
			accountTokenOverride: null,
		});
		expect(ok).toBe(true);
		const saved = loadLocalBridgeConfig();
		expect(saved.embeddedSidecar).toBe(true);
		expect(saved.bridgeId).toBe("br_embedded_autopair");
		expect(getLocalBridgeToken(`http|${httpUrl}`)).toBe("tok_autopair_nb1");
	});

	it("R28 B3: cross-tab pairing committed directly into localStorage during auto-pair exchange prevents older auto-pair from overwriting newer session", async () => {
		localStorage.clear();
		sessionStorage.clear();
		resetLocalBridgeAutoPairForTests();
		activateMock.mockClear();

		const olderUrl = "http://127.0.0.1:3940";
		const newerUrl = "http://127.0.0.1:3947";
		const newerTargetKey = `http|${newerUrl}`;

		bootstrapLocalBridgeHashDiscovery(
			fakeWindow(`#naia-bridge?url=${encodeURIComponent(olderUrl)}&code=112233`),
		);

		let releaseOlderExchange: ((res: Response) => void) | null = null;
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1/pair/exchange")) {
				return await new Promise<Response>((resolve) => {
					releaseOlderExchange = resolve;
				});
			}
			return jsonResponse({
				ok: true,
				adapters: [{ id: "agy", available: true }],
			});
		});

		const autoPairPromise = runPendingLocalBridgeAutoPair({
			fetchImpl: fetchImpl as unknown as typeof fetch,
			accountTokenOverride: null,
		});

		await vi.waitFor(() => {
			expect(releaseOlderExchange).not.toBeNull();
		});

		// Simulate Tab 2 committing a newer pairing directly into localStorage (without touching this tab's in-memory tokenGen)
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: newerUrl,
				adapter: "claude",
				persistToken: true,
				useLocalBridgeVoice: false,
				transportMode: "http",
			}),
		);
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_tab2_3947");
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, newerTargetKey);

		// Now release Tab 1's older 3940 exchange
		releaseOlderExchange!(
			jsonResponse({
				token: "tok_tab1_stale_3940",
				tokenId: "tid-stale-3940",
				expiresAt: Date.now() + 60_000,
			}),
		);

		expect(await autoPairPromise).toBe(false);
		expect(loadLocalBridgeConfig().baseUrl).toBe(newerUrl);
		expect(getLocalBridgeToken(newerTargetKey)).toBe("tok_tab2_3947");
		expect(getLocalBridgeToken(`http|${olderUrl}`)).toBeNull();
		expect(activateMock).not.toHaveBeenCalled();
	});
});
