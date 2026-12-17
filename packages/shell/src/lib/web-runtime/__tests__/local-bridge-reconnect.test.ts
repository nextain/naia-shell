// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as agentBridge from "../agent-bridge";
import {
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import { resetLocalBridgeReconnectForTests } from "../local-bridge-reconnect";
import { setLocalBridgeWebFs } from "../web-fs";
import { setLocalBridgeAgent } from "../web-engine-select";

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
		expect(calls).toEqual([
			"http://127.0.0.1:3940/health",
			"http://127.0.0.1:3940/v1/fs/list?path=",
		]);
		const { getLocalBridgeAgent } = await import("../web-engine-select");
		expect(getLocalBridgeAgent()).not.toBeNull();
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
});
