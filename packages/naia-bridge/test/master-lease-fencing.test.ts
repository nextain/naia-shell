import { describe, expect, it, vi } from "vitest";
import { executeLocalHttpRpc, type RelayRpcInvocation } from "../src/relay-client.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountMasterLeaseManager, FileMasterEpochStore, MasterLeaseClientTracker, MasterLeaseExpiredError, StaleMasterEpochError } from "../src/master-lease.js";

describe("master lease fencing", () => {
 it("anchors delayed ACKs to send time and rejects expired arrivals", () => {
  let time = 0; const tracker = new MasterLeaseClientTracker({ nowMonoMs: () => time, nowWallMs: () => time });
  const seq = tracker.beginHeartbeat(1); time = 5000;
  tracker.handleAck({ heartbeatSeq: seq, masterEpoch: 1, leaseTtlMs: 30000, serverRemainingMs: 30000 });
  expect(tracker.monoDeadlineMs).toBe(28000); expect(tracker.wallDeadlineMs).toBe(28000);
  const seq2 = tracker.beginHeartbeat(1); time += 29000;
  tracker.handleAck({ heartbeatSeq: seq2, masterEpoch: 1, leaseTtlMs: 30000, serverRemainingMs: 30000 });
  expect(() => tracker.assertActiveMasterLease()).toThrow(MasterLeaseExpiredError);
 });
 it.each([1500, -1500])("fences inline on wall clock jump %s", jump => {
  let wall = 0; const tracker = new MasterLeaseClientTracker({ nowMonoMs: () => 0, nowWallMs: () => wall });
  tracker.handleAck({ heartbeatSeq: tracker.beginHeartbeat(1), masterEpoch: 1, leaseTtlMs: 30000, serverRemainingMs: 30000 }); wall += jump;
  expect(() => tracker.assertActiveMasterLease()).toThrow(MasterLeaseExpiredError);
 });
 it("replaces the wall deadline after a backward jump and fresh heartbeat", () => {
  let wall = 0; const tracker = new MasterLeaseClientTracker({ nowMonoMs: () => 0, nowWallMs: () => wall });
  const ack = (heartbeatSeq: number) => tracker.handleAck({ heartbeatSeq, masterEpoch: 1, leaseTtlMs: 30000, serverRemainingMs: 30000 });
  ack(tracker.beginHeartbeat(1)); wall = -60000; expect(() => tracker.assertActiveMasterLease()).toThrow();
  ack(tracker.beginHeartbeat(1)); expect(tracker.wallDeadlineMs).toBe(-32000); wall += 45000;
  expect(() => tracker.assertActiveMasterLease()).toThrow(MasterLeaseExpiredError);
 });
 it("persists epochs, blocks overlap, and permits release and expiry", () => {
  const dir = mkdtempSync(join(tmpdir(), "lease-test-"));
  try {
   let now = 0; const file = join(dir, "epochs.json"); const manager = new AccountMasterLeaseManager({ nowMonoMs: () => now, epochStore: new FileMasterEpochStore(file) });
   const first = manager.register({ accountId: "a", bridgeId: "one", role: "master" }); expect(first.ok).toBe(true);
   expect(manager.register({ accountId: "a", bridgeId: "two", role: "master", takeover: true })).toMatchObject({ ok: false, code: "master_lease_unexpired" });
   expect(() => manager.assertMutationEpoch("a", "one", 0)).toThrow(StaleMasterEpochError);
   expect(manager.release({ accountId: "a", bridgeId: "one", masterEpoch: 1 }).ok).toBe(true);
   expect(manager.register({ accountId: "a", bridgeId: "two", role: "master", takeover: true })).toMatchObject({ ok: true, lease: { masterEpoch: 2 } });
   now = 30000; expect(manager.register({ accountId: "a", bridgeId: "three", role: "master", takeover: true })).toMatchObject({ ok: true, lease: { masterEpoch: 3 } });
   const restarted = new AccountMasterLeaseManager({ epochStore: new FileMasterEpochStore(file) });
   expect(restarted.register({ accountId: "a", bridgeId: "old", role: "master", lastEpoch: 2 })).toMatchObject({ ok: false, code: "higher_epoch_active" });
   expect(restarted.register({ accountId: "a", bridgeId: "new", role: "master", takeover: true })).toMatchObject({ ok: true, lease: { masterEpoch: 4 } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
 });
 it("fences a stale reconnect while the successor lease is active", () => {
  let now = 0; const manager = new AccountMasterLeaseManager({ nowMonoMs: () => now });
  expect(manager.register({ accountId: "a", bridgeId: "PC-1", role: "master" })).toMatchObject({ ok: true, registeredFrame: { role: "master", masterEpoch: 1 } });
  now = 30000;
  expect(manager.register({ accountId: "a", bridgeId: "PC-2", role: "master", takeover: true })).toMatchObject({ ok: true, lease: { masterEpoch: 2 } });
  expect(manager.register({ accountId: "a", bridgeId: "PC-1", role: "master", lastEpoch: 1 })).toEqual({ ok: false, code: "higher_epoch_active", fenced: { type: "master_fenced", currentEpoch: 2, reason: "higher_epoch_active" } });
 });
 it("registers standby without changing the master or epoch and rejects invalid roles", () => {
  const manager = new AccountMasterLeaseManager({ nowMonoMs: () => 0 });
  expect(manager.register({ accountId: "a", bridgeId: "standby", role: "standby" })).toEqual({ ok: true, role: "standby", currentEpoch: 0, registeredFrame: { type: "bridge_registered", accountId: "a", role: "standby", masterEpoch: 0 } });
  expect(manager.register({ accountId: "a", bridgeId: "bad", role: "unknown" })).toEqual({ ok: false, code: "invalid_role" });
  expect(manager.register({ accountId: "a", bridgeId: "master", role: "master" })).toMatchObject({ ok: true, lease: { masterEpoch: 1 } });
  expect(manager.register({ accountId: "a", bridgeId: "standby", role: "standby", heartbeatSeq: 0 })).toEqual({ ok: true, role: "standby", currentEpoch: 1, registeredFrame: { type: "bridge_registered", accountId: "a", role: "standby", masterEpoch: 1, heartbeatSeq: 0 } });
  expect(manager.register({ accountId: "a", bridgeId: "bad", role: "unknown" })).toEqual({ ok: false, code: "invalid_role" });
  expect(() => manager.assertMutationEpoch("a", "master", 1)).not.toThrow();
  expect(manager.register({ accountId: "a", bridgeId: "other", role: "master" })).toEqual({ ok: false, code: "master_already_active" });
  expect(manager.release({ accountId: "a", bridgeId: "master", masterEpoch: 1 }).ok).toBe(true);
  expect(manager.register({ accountId: "a", bridgeId: "next", role: "master" })).toMatchObject({ ok: true, lease: { masterEpoch: 2 } });
 });
 it("rejects bad takeover proof and renews only the current epoch", () => {
  let now = 0; const manager = new AccountMasterLeaseManager({ nowMonoMs: () => now, verifyTakeoverProof: () => false });
  expect(manager.register({ accountId: "a", bridgeId: "one", role: "master" })).toMatchObject({ ok: true });
  expect(manager.register({ accountId: "a", bridgeId: "two", role: "master", takeover: true })).toEqual({ ok: false, code: "invalid_takeover_proof" });
  now = 29000;
  expect(manager.heartbeat({ accountId: "a", bridgeId: "one", masterEpoch: 1, heartbeatSeq: 7 })).toMatchObject({ ok: true, ack: { heartbeatSeq: 7, masterEpoch: 1 } });
  now = 31000;
  expect(() => manager.assertMutationEpoch("a", "one", 1)).not.toThrow();
  expect(manager.heartbeat({ accountId: "a", bridgeId: "one", masterEpoch: 0, heartbeatSeq: 8 })).toEqual({ ok: false, fenced: { type: "master_fenced", currentEpoch: 1, reason: "stale_master_epoch" } });
  expect(new MasterLeaseExpiredError().statusCode).toBe(503);
  expect(new StaleMasterEpochError().statusCode).toBe(409);
 });
 it("prunes acknowledged and older heartbeats while ignoring invalid and reordered ACKs", () => {
  let time = 0; const tracker = new MasterLeaseClientTracker({ nowMonoMs: () => time, nowWallMs: () => time });
  const ack = (heartbeatSeq: number, masterEpoch = 1) => tracker.handleAck({ heartbeatSeq, masterEpoch, leaseTtlMs: 30000, serverRemainingMs: 30000 });
  const first = tracker.beginHeartbeat(1); time = 10;
  const second = tracker.beginHeartbeat(1); time = 20;
  const third = tracker.beginHeartbeat(1);
  ack(second, 2); expect(tracker.state).toBe("disconnected"); expect(tracker["pending"].size).toBe(3);
  ack(second); expect([...tracker["pending"].keys()]).toEqual([third]); expect(tracker.monoDeadlineMs).toBe(28010);
  ack(first); ack(second); ack(third, 2); expect(tracker.monoDeadlineMs).toBe(28010); expect([...tracker["pending"].keys()]).toEqual([third]);
  ack(third); expect(tracker["pending"].size).toBe(0); expect(tracker.monoDeadlineMs).toBe(28020);
  time = 28020; expect(() => tracker.assertActiveMasterLease()).toThrow(MasterLeaseExpiredError); expect(tracker.state).toBe("lease_expired_fenced");
 });
});

function invocation(path: string, headers: Record<string, string> = {}): RelayRpcInvocation {
	return {
		requestId: "test",
		method: "GET",
		path,
		headers,
		token: "verified-token",
		signal: new AbortController().signal,
		emitStreamEvent: () => {},
	};
}

describe("relay loopback security boundary", () => {
	it.each([
		"/v1/control/status",
		"/v1/../v1/control/status",
		"/ui",
		"/v1/internal/x",
		"/v1/%252e%252e/v1/control/status",
	])("rejects protected path %s", async (route) => {
		const fetchImpl = vi.fn<typeof fetch>();
		const result = await executeLocalHttpRpc(invocation(route), "http://127.0.0.1:1234", fetchImpl);
		expect(result).toMatchObject({ status: 403, body: { error: "control_api_relay_forbidden" } });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("strips untrusted credentials and forwards only the verified bearer token", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", {
			headers: { "content-type": "application/json" },
		}));
		await executeLocalHttpRpc(invocation("/v1/health", {
			Authorization: "Bearer attacker",
			Cookie: "session=attacker",
			"X-Naia-Control-Token": "control",
			"X-Naia-Csrf-Token": "csrf",
			"X-Naia-Turn-Token": "turn",
			"Sec-Fetch-Site": "same-origin",
			"X-Custom": "kept",
		}), "http://127.0.0.1:1234", fetchImpl);
		const headers = new Headers(fetchImpl.mock.calls[0][1]?.headers);
		expect(headers.get("authorization")).toBe("Bearer verified-token");
		for (const name of ["cookie", "x-naia-control-token", "x-naia-csrf-token", "x-naia-turn-token", "sec-fetch-site"]) {
			expect(headers.has(name)).toBe(false);
		}
		expect(headers.get("x-custom")).toBe("kept");
	});
});
