import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionManager } from "../src/adapters.js";
import { PairingStore } from "../src/pairing.js";
import { createRelayBridgeClient, type RelayBridgeClientHandle } from "../src/relay-client.js";
import { createRelayServer, type RelayServerHandle } from "../src/relay-server.js";
import { hashPairingCode, parseRelayFrame, signBridgeChallenge } from "../src/relay-protocol.js";
import { BRIDGE_CAPABILITIES } from "../src/server.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()?.(); });
async function setup() {
	let now = 0;
	const dir = await mkdtemp(join(tmpdir(), "lease-e2e-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const relay = await createRelayServer({ host: "127.0.0.1", port: 0, nowMonoMs: () => now });
	cleanup.push(() => relay.close());
	let n = 0;
	async function bridge(options: { role?: "master" | "standby"; takeover?: boolean; heartbeatIntervalMs?: number; reconnectDelayMs?: number; rpcHandler?: Parameters<typeof createRelayBridgeClient>[0]["rpcHandler"]; executionManager?: ExecutionManager } = {}) {
		const store = await PairingStore.create({ stateDir: join(dir, String(n++)) });
		const { code } = store.generateCode();
		const client = createRelayBridgeClient({ relayUrl: relay.url, pairingStore: store, executionManager: new ExecutionManager(), pairingCode: code, accountId: "account", reconnectDelayMs: 60_000, heartbeatIntervalMs: 15, nowMonoMs: () => now, nowWallMs: () => now, rpcHandler: async () => ({ status: 200, body: { ok: true } }), ...options });
		void client.ready.catch(() => {});
		cleanup.push(() => client.close());
		return { client, code };
	}
	return { relay, bridge, advance: (value: number) => { now = value; } };
}
async function until(fn: () => boolean) {
	for (let i = 0; i < 200 && !fn(); i++) await new Promise(resolve => setTimeout(resolve, 5));
	expect(fn()).toBe(true);
}
async function rpc(relay: RelayServerHandle, bridge: RelayBridgeClientHandle, code: string) {
	const ws = new WebSocket(`${relay.url}/relay/client?bridgeId=${bridge.bridgeId}`);
	cleanup.push(async () => { ws.close(); });
	const messages: unknown[] = [];
	ws.addEventListener("message", ev => messages.push(JSON.parse(String(ev.data))));
	await new Promise<void>((resolve, reject) => { ws.addEventListener("open", () => resolve(), { once: true }); ws.addEventListener("error", reject, { once: true }); });
	ws.send(JSON.stringify({ type: "client_pair", bridgeId: bridge.bridgeId, code }));
	await until(() => messages.length > 0);
	const pair = messages.shift() as { token: string };
	ws.send(JSON.stringify({ type: "rpc_request", requestId: "test", method: "POST", path: "/v1/test", token: pair.token }));
	await until(() => messages.length > 0);
	return messages.shift();
}
async function chat(relay: RelayServerHandle, bridge: RelayBridgeClientHandle, code: string) {
	const ws = new WebSocket(`${relay.url}/relay/client?bridgeId=${bridge.bridgeId}`);
	cleanup.push(async () => { ws.close(); });
	const messages: Array<Record<string, unknown>> = [];
	ws.addEventListener("message", ev => messages.push(JSON.parse(String(ev.data))));
	await new Promise<void>((resolve, reject) => { ws.addEventListener("open", () => resolve(), { once: true }); ws.addEventListener("error", reject, { once: true }); });
	ws.send(JSON.stringify({ type: "client_pair", bridgeId: bridge.bridgeId, code }));
	await until(() => messages.length > 0);
	const token = messages.shift()!.token;
	ws.send(JSON.stringify({ type: "chat_stream_request", requestId: "chat-test", bearerToken: token, adapter: "local-openai", prompt: "hello" }));
	await until(() => messages.length > 0);
	return messages.shift();
}

describe("master lease over loopback relay", () => {
	it("round trips all lease frames and rejects missing or invalid fields", () => {
		const frames = [
			{ type: "master_heartbeat", accountId: "a", bridgeId: "bridge1", heartbeatSeq: 0, masterEpoch: 1 },
			{ type: "heartbeat_ack", heartbeatSeq: 0, masterEpoch: 1, leaseTtlMs: 30000, serverRemainingMs: 29000 },
			{ type: "master_fenced", currentEpoch: 2, reason: "higher_epoch_active" },
			{ type: "master_changed", accountId: "a", bridgeId: "bridge1", masterEpoch: 1 },
			{ type: "master_release", accountId: "a", bridgeId: "bridge1", masterEpoch: 1 },
			{ type: "master_release_ack", masterEpoch: 1 },
		];
		for (const frame of frames) {
			expect(parseRelayFrame(JSON.stringify(frame))).toEqual({ ok: true, frame });
			for (const key of Object.keys(frame).filter(k => k !== "type")) {
				const malformed = { ...frame, [key]: null };
				expect(parseRelayFrame(JSON.stringify(malformed))).toMatchObject({ ok: false, code: "invalid_frame" });
			}
		}
		const register = { type: "bridge_register", bridgeId: "bridge1", pairingCodeHash: "a".repeat(64), protocolVersion: 1, accountId: "a", role: "master", takeover: true, takeoverProof: "proof", lastEpoch: 1, heartbeatSeq: 2 };
		const registered = { type: "bridge_registered", bridgeId: "bridge1", sessionId: "session", accountId: "a", role: "master", masterEpoch: 1, heartbeatSeq: 2, leaseTtlMs: 30000, serverRemainingMs: 30000 };
		for (const frame of [register, registered]) {
			expect(parseRelayFrame(JSON.stringify(frame))).toEqual({ ok: true, frame });
			expect(parseRelayFrame(JSON.stringify({ ...frame, role: "invalid" }))).toMatchObject({ ok: false, code: "invalid_frame" });
			expect(parseRelayFrame(JSON.stringify({ ...frame, heartbeatSeq: -1 }))).toMatchObject({ ok: false, code: "invalid_frame" });
		}
	});
	it("registers and renews a master, keeps standby read only, and rejects competing masters", async () => {
		const { relay, bridge, advance } = await setup();
		const a = await bridge(); await a.client.ready;
		expect(a.client.getMasterLeaseStatus()).toMatchObject({ state: "active_master", masterEpoch: 1 });
		advance(5000);
		await until(() => (a.client.getMasterLeaseStatus()?.leaseExpiresInMs ?? 0) === 28000);
		expect(a.client.getMasterLeaseStatus()).toMatchObject({ state: "active_master", masterEpoch: 1 });
		const standby = await bridge({ role: "standby" }); await standby.client.ready;
		expect(standby.client.getMasterLeaseStatus()).toMatchObject({ state: "standby", masterEpoch: 1 });
		expect(await rpc(relay, standby.client, standby.code)).toMatchObject({ type: "rpc_response", status: 409, body: { error: "standby_bridge_read_only" } });
		const b = await bridge();
		await until(() => b.client.getState() === "reconnecting");
		expect(a.client.getMasterLeaseStatus()).toMatchObject({ state: "active_master", masterEpoch: 1 });
		expect(await rpc(relay, a.client, a.code)).toMatchObject({ type: "rpc_response", status: 200 });
	});
	it("rejects chat on standby and on an expired master", async () => {
		const { relay, bridge, advance } = await setup();
		const a = await bridge({ heartbeatIntervalMs: 0, reconnectDelayMs: 20 }); await a.client.ready;
		const standby = await bridge({ role: "standby" }); await standby.client.ready;
		expect(await chat(relay, standby.client, standby.code)).toMatchObject({ type: "chat_error", code: "standby_bridge_read_only" });
		advance(28000);
		expect(await chat(relay, a.client, a.code)).toMatchObject({ type: "chat_error", code: "master_lease_expired" });
	});
	it("updates standby epoch on takeover and does not reconnect a fenced master", async () => {
		const { bridge, advance } = await setup();
		const a = await bridge({ heartbeatIntervalMs: 0, reconnectDelayMs: 20 }); await a.client.ready;
		const standby = await bridge({ role: "standby" }); await standby.client.ready;
		advance(30001);
		const b = await bridge({ takeover: true }); await b.client.ready;
		await until(() => standby.client.getMasterLeaseStatus()?.masterEpoch === 2);
		await until(() => a.client.getMasterLeaseStatus()?.state === "lease_expired_fenced");
		await b.client.close();
		await new Promise(resolve => setTimeout(resolve, 150));
		expect(a.client.getMasterLeaseStatus()).toMatchObject({ state: "lease_expired_fenced", masterEpoch: 2 });
	});
	it("fences an expired master on takeover", async () => {
		const { relay, bridge, advance } = await setup();
		const a = await bridge({ heartbeatIntervalMs: 0 }); await a.client.ready;
		advance(30001);
		const b = await bridge({ takeover: true }); await b.client.ready;
		expect(b.client.getMasterLeaseStatus()).toMatchObject({ state: "active_master", masterEpoch: 2 });
		await until(() => a.client.getMasterLeaseStatus()?.state === "lease_expired_fenced");
		expect(a.client.getMasterLeaseStatus()).toMatchObject({ masterEpoch: 2, fenceReason: "higher_epoch_active" });
		const ws = new WebSocket(`${relay.url}/relay/bridge?bridgeId=${a.client.bridgeId}`);
		cleanup.push(async () => { ws.close(); });
		const frames: Array<Record<string, unknown>> = [];
		ws.addEventListener("message", event => frames.push(JSON.parse(String(event.data))));
		await until(() => frames.length > 0);
		const challenge = frames.shift() as { nonce: string; ts: number };
		const identity = a.client.identity;
		ws.send(JSON.stringify({ type: "bridge_register", bridgeId: a.client.bridgeId, pairingCodeHash: hashPairingCode(a.code), protocolVersion: 1, publicKey: identity.publicKey, signatureAlg: identity.alg, nonce: challenge.nonce, ts: challenge.ts, signature: signBridgeChallenge(identity.privateKeyPem, a.client.bridgeId, challenge.nonce, challenge.ts), accountId: "account", role: "master", lastEpoch: 1 }));
		await until(() => frames.length > 0);
		expect(frames.shift()).toMatchObject({ type: "master_fenced", currentEpoch: 2, reason: "higher_epoch_active" });
	});
	it("rejects an RPC once the local lease deadline passes", async () => {
		const { bridge, relay, advance } = await setup();
		const a = await bridge({ heartbeatIntervalMs: 0 }); await a.client.ready;
		advance(28000);
		expect(await rpc(relay, a.client, a.code)).toMatchObject({ type: "rpc_response", status: 503, body: { error: "master_lease_expired", retryable: true } });
		expect(a.client.getMasterLeaseStatus()).toMatchObject({ state: "lease_expired_fenced" });
	});
	it("aborts an in-flight RPC and returns 503 on local lease expiry", async () => {
		const { bridge, relay, advance } = await setup();
		let signal: AbortSignal | undefined;
		const a = await bridge({ heartbeatIntervalMs: 15, rpcHandler: async req => {
			signal = req.signal;
			await new Promise<void>(resolve => req.signal.addEventListener("abort", () => resolve(), { once: true }));
			return { status: 200, body: {} };
		} });
		await a.client.ready;
		const response = rpc(relay, a.client, a.code);
		await until(() => signal !== undefined);
		advance(28000);
		expect(await response).toMatchObject({ type: "rpc_response", status: 503, body: { error: "master_lease_expired", retryable: true } });
		expect(signal?.aborted).toBe(true);
		expect(a.client.getState()).toBe("connected");
	});
	it("aborts in-flight work and closes the old master on server takeover", async () => {
		const { bridge, relay, advance } = await setup();
		let signal: AbortSignal | undefined;
		const manager = new ExecutionManager();
		const abortAll = vi.spyOn(manager, "abortAll");
		const a = await bridge({ heartbeatIntervalMs: 0, executionManager: manager, rpcHandler: async req => {
			signal = req.signal;
			await new Promise<void>(resolve => req.signal.addEventListener("abort", () => resolve(), { once: true }));
			return { status: 200, body: {} };
		} });
		await a.client.ready;
		// The server closes the old bridge socket, so no RPC response is guaranteed.
		void rpc(relay, a.client, a.code).catch(() => {});
		await until(() => signal !== undefined);
		advance(30001);
		const b = await bridge({ takeover: true }); await b.client.ready;
		await until(() => signal?.aborted === true && a.client.getState() === "closed");
		expect(abortAll).toHaveBeenCalled();
		expect(a.client.getMasterLeaseStatus()?.state).toBe("lease_expired_fenced");
	});
	it("releases on close and immediately grants the next epoch", async () => {
		const { bridge } = await setup();
		const a = await bridge(); await a.client.ready; await a.client.close();
		const b = await bridge(); await b.client.ready;
		expect(b.client.getMasterLeaseStatus()).toMatchObject({ state: "active_master", masterEpoch: 2 });
	});
	it("advertises master_bridge", () => { expect(BRIDGE_CAPABILITIES).toContain("master_bridge"); });
});
