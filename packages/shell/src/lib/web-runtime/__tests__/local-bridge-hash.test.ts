// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	bootstrapLocalBridgeHashDiscovery,
	consumeLocalBridgeHashDiscovery,
	hasPendingLocalBridgeHashDiscovery,
	parseLoopbackBridgeBaseUrl,
	peekPendingLocalBridgeHashDiscovery,
	resetPendingLocalBridgeHashDiscoveryForTests,
	takePendingLocalBridgeHashDiscovery,
} from "../local-bridge-hash";

function fakeWindow(hash: string): Window & { replaced: () => string | null } {
	let replacedWith: string | null = null;
	return {
		location: { hash, pathname: "/", search: "" },
		history: {
			replaceState: (_a: unknown, _b: string, url: string) => {
				replacedWith = url;
			},
		},
		replaced: () => replacedWith,
	} as unknown as Window & { replaced: () => string | null };
}

beforeEach(() => {
	resetPendingLocalBridgeHashDiscoveryForTests();
});

afterEach(() => {
	resetPendingLocalBridgeHashDiscoveryForTests();
});

describe("parseLoopbackBridgeBaseUrl", () => {
	it("accepts loopback http URLs with default or valid ports", () => {
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:3940")).toBe("http://127.0.0.1:3940");
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:3940/")).toBe("http://127.0.0.1:3940");
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1")).toBe("http://127.0.0.1");
		expect(parseLoopbackBridgeBaseUrl("http://localhost:8080")).toBe("http://localhost:8080");
		expect(parseLoopbackBridgeBaseUrl("http://[::1]:3940")).toBe("http://[::1]:3940");
	});

	it("rejects non-loopback, non-http, credentialed and path URLs", () => {
		expect(parseLoopbackBridgeBaseUrl("https://evil.example")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://evil.example")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://192.168.1.2:3940")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://10.0.0.1:3940")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://user:pass@127.0.0.1:3940")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:3940/app")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:3940/?q=1")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:3940/#x")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:0")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("http://127.0.0.1:65536")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("not a url")).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl(null)).toBeUndefined();
		expect(parseLoopbackBridgeBaseUrl("")).toBeUndefined();
	});
});

describe("loopback #naia-bridge?url deep-link discovery", () => {
	it("parses url + code, exposes baseUrl and scrubs the hash", () => {
		const win = fakeWindow("#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=123456");
		const discovered = bootstrapLocalBridgeHashDiscovery(win);
		expect(discovered?.baseUrl).toBe("http://127.0.0.1:3940");
		expect(discovered?.pairingCode).toBe("123456");
		expect(win.replaced()).toBe("/");
		expect(hasPendingLocalBridgeHashDiscovery()).toBe(true);
		expect(peekPendingLocalBridgeHashDiscovery()?.baseUrl).toBe("http://127.0.0.1:3940");
		expect(hasPendingLocalBridgeHashDiscovery()).toBe(true);
		const taken = takePendingLocalBridgeHashDiscovery();
		expect(taken?.baseUrl).toBe("http://127.0.0.1:3940");
		expect(hasPendingLocalBridgeHashDiscovery()).toBe(false);
	});

	it("drops non-loopback urls but keeps the pairing code", () => {
		const win = fakeWindow("#naia-bridge?url=https%3A%2F%2Fevil.example&code=123456");
		const discovered = bootstrapLocalBridgeHashDiscovery(win);
		expect(discovered?.baseUrl).toBeUndefined();
		expect(discovered?.pairingCode).toBe("123456");
	});

	it("keeps relay deep-links working", () => {
		const win = fakeWindow("#naia-bridge?relay=wss%3A%2F%2Fr.example%2Fr&bridge=b1&code=111111");
		const discovered = consumeLocalBridgeHashDiscovery(win);
		expect(discovered?.relayUrl).toBe("wss://r.example/r");
		expect(discovered?.bridgeId).toBe("b1");
		expect(discovered?.baseUrl).toBeUndefined();
	});

	it("returns null for empty hashes", () => {
		expect(bootstrapLocalBridgeHashDiscovery(fakeWindow(""))).toBeNull();
		expect(bootstrapLocalBridgeHashDiscovery(fakeWindow("#"))).toBeNull();
		expect(hasPendingLocalBridgeHashDiscovery()).toBe(false);
	});
});
