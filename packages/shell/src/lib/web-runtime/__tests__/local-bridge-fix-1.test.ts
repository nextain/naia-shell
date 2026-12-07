// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearLocalBridgeToken,
	createLocalBridgeAgent,
	fetchLocalBridgeAdapters,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	pairLocalBridge,
	resetLocalBridgeRelayTransport,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";

class MockRelayWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;

	readyState = MockRelayWebSocket.CONNECTING;
	readonly url: string;
	readonly sentFrames: Array<Record<string, unknown>> = [];
	private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

	constructor(
		url: string,
		private readonly onFrame: (ws: MockRelayWebSocket, frame: Record<string, unknown>) => void,
	) {
		this.url = url;
		queueMicrotask(() => {
			this.readyState = MockRelayWebSocket.OPEN;
			this.dispatch("open", {});
		});
	}

	addEventListener(type: string, listener: (ev: unknown) => void): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	removeEventListener(type: string, listener: (ev: unknown) => void): void {
		this.listeners.get(type)?.delete(listener);
	}

	send(data: string): void {
		const frame = JSON.parse(data) as Record<string, unknown>;
		this.sentFrames.push(frame);
		this.onFrame(this, frame);
	}

	emitMessage(frame: Record<string, unknown>): void {
		this.dispatch("message", { data: JSON.stringify(frame) });
	}

	close(): void {
		this.readyState = MockRelayWebSocket.CLOSED;
		this.dispatch("close", { code: 1000, reason: "closed" });
	}

	private dispatch(type: string, ev: unknown): void {
		for (const listener of this.listeners.get(type) ?? []) {
			listener(ev);
		}
	}
}

describe("B-FIX-1 WssRelayTransport runtime wiring in local-bridge-client", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		resetLocalBridgeRelayTransport();
	});

	afterEach(() => {
		resetLocalBridgeRelayTransport();
		vi.restoreAllMocks();
	});

	it("persists and loads transportMode, relayUrl, and bridgeId in LocalBridgeConfig", () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			transportMode: "relay",
			relayUrl: "wss://api.naia.land/relay",
			bridgeId: "br_testrelay1234",
		});

		const loaded = loadLocalBridgeConfig();
		expect(loaded.transportMode).toBe("relay");
		expect(loaded.relayUrl).toBe("wss://api.naia.land/relay");
		expect(loaded.bridgeId).toBe("br_testrelay1234");
	});

	it("pairs via WssRelayTransport when transportMode === 'relay' without calling HTTP fetch", async () => {
		const fetchSpy = vi.fn();
		const createdSockets: MockRelayWebSocket[] = [];
		const webSocketFactory = (url: string) => {
			const ws = new MockRelayWebSocket(url, (sock, frame) => {
				if (frame.type === "client_pair") {
					sock.emitMessage({
						type: "client_pair_result",
						ok: true,
						token: "relay-paired-token-xyz",
						expiresAt: Date.now() + 60_000,
					});
				}
			});
			createdSockets.push(ws);
			return ws as unknown as WebSocket;
		};

		const result = await pairLocalBridge("http://127.0.0.1:3940", "654321", {
			transportMode: "relay",
			relayUrl: "wss://api.naia.land/relay",
			bridgeId: "br_testrelay1234",
			fetchImpl: fetchSpy as unknown as typeof fetch,
			webSocketFactory,
		});

		expect(result.ok).toBe(true);
		expect(getLocalBridgeToken()).toBe("relay-paired-token-xyz");
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(createdSockets).toHaveLength(1);
		expect(createdSockets[0].url).toContain("wss://api.naia.land/relay/client?bridgeId=br_testrelay1234");
	});

	it("routes createLocalBridgeAgent chat_request and fetchLocalBridgeAdapters through WssRelayTransport", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			transportMode: "relay",
			relayUrl: "wss://api.naia.land/relay",
			bridgeId: "br_testrelay1234",
		});
		setLocalBridgeToken("relay-token-stream", false);

		const fetchSpy = vi.fn();
		const webSocketFactory = (url: string) =>
			new MockRelayWebSocket(url, (sock, frame) => {
				if (frame.type === "rpc_request" && frame.path === "/v1/adapters") {
					sock.emitMessage({
						type: "rpc_response",
						requestId: frame.requestId,
						status: 200,
						headers: { "content-type": "application/json" },
						body: {
							adapters: [{ id: "agy", available: true, displayName: "Agy" }],
						},
					});
				} else if (frame.type === "rpc_request" && frame.path === "/v1/chat/stream") {
					sock.emitMessage({
						type: "rpc_chunk",
						requestId: frame.requestId,
						event: "delta",
						data: { text: "Hello via relay" },
					});
					sock.emitMessage({
						type: "rpc_chunk",
						requestId: frame.requestId,
						event: "done",
						data: {},
					});
				}
			}) as unknown as WebSocket;

		const adaptersRes = await fetchLocalBridgeAdapters(undefined, {
			fetchImpl: fetchSpy as unknown as typeof fetch,
			webSocketFactory,
		});
		expect(adaptersRes.ok).toBe(true);
		expect(adaptersRes.adapters.map((a) => a.id)).toEqual(["agy"]);
		expect(fetchSpy).not.toHaveBeenCalled();

		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: fetchSpy as unknown as typeof fetch,
			webSocketFactory,
		});

		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-relay-1",
				prompt: "hi",
			}),
		);

		await vi.waitFor(() => {
			expect(emitted.some((e) => e.type === "finish" && e.requestId === "req-relay-1")).toBe(true);
		});
		expect(emitted).toContainEqual({
			type: "text",
			requestId: "req-relay-1",
			text: "Hello via relay",
		});
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
