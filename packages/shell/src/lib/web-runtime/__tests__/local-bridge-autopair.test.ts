// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	LOCAL_BRIDGE_TOKEN_KEY,
	loadLocalBridgeConfig,
	saveLocalBridgeConfig,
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
});
