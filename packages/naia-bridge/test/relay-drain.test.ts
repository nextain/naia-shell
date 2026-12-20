import { afterEach, describe, expect, it, vi } from "vitest";
import { createRelayBridgeClient, type RelayBridgeClientOptions } from "../src/relay-client.js";
import { parseRelayFrame } from "../src/relay-protocol.js";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => { resolve = r; });
	return { promise, resolve };
}

class MockSocket extends EventTarget {
	readyState = WebSocket.OPEN;
	frames: any[] = [];
	send(raw: string) { this.frames.push(JSON.parse(raw)); }
	close() { this.readyState = WebSocket.CLOSED; this.dispatchEvent(new Event("close")); }
	receive(frame: object) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })); }
}

const clients: ReturnType<typeof createRelayBridgeClient>[] = [];
afterEach(async () => {
	for (const client of clients.splice(0)) await client.close();
	vi.useRealTimers();
});

function setup(overrides: Partial<RelayBridgeClientOptions> = {}) {
	const sockets: MockSocket[] = [];
	const manager = { abortAll: vi.fn(), abort: vi.fn(), activeCount: () => 0, runChatTurn: vi.fn(async () => {}), isCliAdapterAvailable: vi.fn(async () => true) };
	const client = createRelayBridgeClient({
		relayUrl: "ws://localhost:1234",
		pairingStore: { getActiveCodeHashHex: () => null, verifyToken: () => ({ valid: true }) } as any,
		executionManager: manager as any,
		heartbeatMs: 0,
		webSocketFactory: () => { const socket = new MockSocket(); sockets.push(socket); return socket as unknown as WebSocket; },
		...overrides,
	});
	clients.push(client);
	const socket = sockets[0];
	socket.receive({ type: "bridge_registered", bridgeId: client.bridgeId, sessionId: "session" });
	return { client, socket, sockets, manager };
}

const chat = (requestId: string, extra = {}) => ({ type: "chat_stream_request", requestId, bearerToken: "token", adapter: "local-openai", prompt: "hello", ...extra });
const rpc = (requestId: string) => ({ type: "rpc_request", requestId, token: "token", method: "GET", path: "/v1/test" });
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("chat_error retryable", () => {
	const base = { type: "chat_error", requestId: "r", code: "error", message: "message" };
	it.each([true, false])("preserves %s", (retryable) => {
		expect(parseRelayFrame(JSON.stringify({ ...base, retryable }))).toEqual({ ok: true, frame: { ...base, retryable } });
	});
	it("omits an absent value", () => expect(parseRelayFrame(JSON.stringify(base))).toEqual({ ok: true, frame: base }));
	it.each(["yes", 1, null])("rejects %s", (retryable) => {
		expect(parseRelayFrame(JSON.stringify({ ...base, retryable }))).toMatchObject({ ok: false, code: "invalid_frame" });
	});
});

describe("relay drain", () => {
	it("flushes admitted turns and closes without aborting", async () => {
		const done = deferred<void>();
		const { client, socket, manager } = setup();
		manager.runChatTurn.mockImplementation(async (_request: any, callbacks: any) => { await done.promise; callbacks.onDelta("hello"); callbacks.onDone(); });
		socket.receive(chat("one"));
		client.stopAccepting();
		expect(client.getState()).toBe("draining");
		expect(client.inFlightCount()).toBe(1);
		done.resolve(); await tick();
		expect(socket.frames).toEqual(expect.arrayContaining([expect.objectContaining({ type: "chat_delta", text: "hello" }), expect.objectContaining({ type: "chat_done" })]));
		expect(client.inFlightCount()).toBe(0);
		await client.close({ abortActive: false });
		expect(manager.abortAll).not.toHaveBeenCalled();
	});

	it("counts RPCs independently of active turns", async () => {
		const result = deferred<any>();
		const { client, socket, manager } = setup({ rpcHandler: () => result.promise });
		socket.receive(rpc("rpc"));
		expect(manager.activeCount()).toBe(0);
		expect(client.inFlightCount()).toBe(1);
		client.stopAccepting();
		result.resolve({ status: 200, body: { ok: true } }); await tick();
		expect(client.inFlightCount()).toBe(0);
		expect(socket.frames).toContainEqual(expect.objectContaining({ type: "rpc_response", requestId: "rpc", status: 200 }));
	});

	it("tracks slow hooks through turn completion and rejects new work", async () => {
		const hook = deferred<any>(); const turn = deferred<void>();
		const { client, socket, manager } = setup({ turnHooks: { beforeTurn: () => hook.promise } as any });
		manager.runChatTurn.mockImplementation(() => turn.promise);
		socket.receive(chat("first"));
		expect(manager.activeCount()).toBe(0); expect(client.inFlightCount()).toBe(1);
		client.stopAccepting(); socket.receive(chat("new")); socket.receive(rpc("new-rpc"));
		expect(socket.frames).toContainEqual(expect.objectContaining({ type: "chat_error", requestId: "new", code: "bridge_draining", retryable: true }));
		expect(socket.frames).toContainEqual(expect.objectContaining({ type: "rpc_response", requestId: "new-rpc", status: 503, body: expect.objectContaining({ error: "bridge_draining" }) }));
		hook.resolve({ prompt: "hello" }); await tick();
		expect(manager.runChatTurn).toHaveBeenCalledOnce(); expect(client.inFlightCount()).toBe(1);
		turn.resolve(); await tick(); expect(client.inFlightCount()).toBe(0);
	});

	it.each(["hook", "precheck"])("force abort stops a late turn after %s and aborts RPC", async (kind) => {
		const gate = deferred<any>(); let signal: AbortSignal | undefined;
		const options: Partial<RelayBridgeClientOptions> = { rpcHandler: async (req) => { signal = req.signal; await new Promise<void>((resolve) => req.signal.addEventListener("abort", () => resolve())); throw new Error("aborted"); } };
		if (kind === "hook") options.turnHooks = { beforeTurn: () => gate.promise } as any;
		else options.validateEndpoint = () => gate.promise;
		const { client, socket, manager } = setup(options);
		socket.receive(chat("slow", kind === "precheck" ? { endpoint: "http://localhost:1234" } : {})); socket.receive(rpc("rpc"));
		expect(client.inFlightCount()).toBe(2); client.stopAccepting(); client.abortInFlight();
		expect(signal?.aborted).toBe(true);
		gate.resolve(kind === "hook" ? { prompt: "hello" } : { ok: true }); await tick();
		expect(manager.runChatTurn).not.toHaveBeenCalled();
		expect(socket.frames).toContainEqual(expect.objectContaining({ type: "chat_error", requestId: "slow", code: "bridge_draining", retryable: true }));
		expect(client.inFlightCount()).toBe(0);
	});

	it("preserves legacy close abortAll", async () => {
		const { client, manager } = setup(); await client.close(); expect(manager.abortAll).toHaveBeenCalledOnce();
	});

	it("honors abort frames and rejects chunks during drain", async () => {
		let signal: AbortSignal | undefined;
		const result = deferred<any>();
		const { client, socket, manager } = setup({ rpcHandler: (req) => { signal = req.signal; return result.promise; } });
		socket.receive(rpc("active"));
		client.stopAccepting();
		socket.receive({ type: "rpc_request_chunk", requestId: "chunk", chunk_index: 0, chunk_total: 1, dataBase64: "" });
		expect(socket.frames).toContainEqual(expect.objectContaining({ type: "rpc_response", requestId: "chunk", status: 503 }));
		socket.receive({ type: "chat_abort", requestId: "turn", bearerToken: "token" });
		socket.receive({ type: "rpc_abort", requestId: "active", token: "token" });
		expect(manager.abort).toHaveBeenCalledWith("turn");
		expect(signal?.aborted).toBe(true);
		result.resolve({ status: 200 }); await tick();
	});

	it("reconnects immediately and ignores events from the old socket", async () => {
		const { client, socket, sockets } = setup();
		client.reconnectNow();
		expect(sockets).toHaveLength(2);
		sockets[1].receive({ type: "bridge_registered", bridgeId: client.bridgeId, sessionId: "new" });
		socket.receive({ type: "bridge_registered", bridgeId: client.bridgeId, sessionId: "stale" });
		expect(client.getState()).toBe("connected");
		client.stopAccepting(); client.reconnectNow();
		expect(sockets).toHaveLength(2);
	});

	it("does not reconnect when the socket drops during drain", async () => {
		vi.useFakeTimers();
		const { client, socket, sockets } = setup({ reconnectDelayMs: 1 });
		client.stopAccepting(); socket.close(); await vi.advanceTimersByTimeAsync(100);
		expect(sockets).toHaveLength(1); expect(client.getState()).toBe("draining");
	});
});
