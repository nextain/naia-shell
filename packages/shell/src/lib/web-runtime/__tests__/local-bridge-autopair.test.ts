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
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			expect(String(input)).toBe("http://127.0.0.1:3940/v1/pair/exchange");
			return jsonResponse({ token: "auto-tok", tokenId: "t1", expiresAt: Date.now() + 1000 });
		});

		const ok = await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		expect(ok).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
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
			requested.push(String(input));
			return jsonResponse({ token: "http-tok", tokenId: "t2" });
		});
		const ok = await runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		expect(ok).toBe(true);
		expect(requested).toEqual(["http://127.0.0.1:3940/v1/pair/exchange"]);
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
		const fetchMock = vi.fn(async () => gate);
		const p1 = runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		const p2 = runPendingLocalBridgeAutoPair({ fetchImpl: fetchMock as typeof fetch });
		resolveFetch(jsonResponse({ token: "once-tok", tokenId: "t3" }));
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toBe(true);
		expect(r2).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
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
