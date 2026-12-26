import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const DEFAULT_MASTER_LEASE_TTL_MS = 30_000;
export const MASTER_LEASE_RENEW_INTERVAL_MS = 10_000;
export const MASTER_LEASE_SAFETY_MARGIN_MS = 2_000;
export const SUSPEND_JUMP_THRESHOLD_MS = 1_000;

export class MasterLeaseExpiredError extends Error {
 readonly code = "master_lease_expired"; readonly statusCode = 503; readonly retryable = true;
 constructor() { super("Master lease expired"); }
}
export class StaleMasterEpochError extends Error {
 readonly code = "stale_master_epoch"; readonly statusCode = 409;
 constructor() { super("Stale master epoch"); }
}
export type MasterLeaseClientState = "disconnected" | "standby" | "active_master" | "lease_expired_fenced";
export interface AccountMasterLease { accountId: string; activeBridgeId: string; masterEpoch: number; lastHeartbeatAt: number; leaseTtlMs: number }
export interface AccountMasterLeaseSummary { activeBridgeId: string; masterEpoch: number; remainingMs: number; leaseTtlMs: number }
export interface MasterPromoteRequest { accountId: string; bridgeId: string; heartbeatSeq?: number }
export interface MasterPromoteResult {
 ok: true;
 lease: AccountMasterLease;
 previousBridgeId: string | undefined;
 fencedFrame?: MasterFencedFrame;
 changedFrame: MasterChangedFrame;
 registeredFrame: {
  type: "bridge_registered";
  role: "master";
  masterEpoch: number;
  heartbeatSeq: number;
  leaseTtlMs: number;
  serverRemainingMs: number;
 };
}
export interface MasterHeartbeatRequest { accountId: string; bridgeId: string; heartbeatSeq: number; masterEpoch: number }
export interface MasterHeartbeatAck { type: "heartbeat_ack"; heartbeatSeq: number; masterEpoch: number; serverRemainingMs: number; leaseTtlMs: number }
export interface MasterFencedFrame { type: "master_fenced"; currentEpoch: number; reason: string }
export interface MasterChangedFrame { type: "master_changed"; accountId: string; bridgeId: string; masterEpoch: number }
export interface MasterReleaseFrame { type: "master_release"; accountId: string; bridgeId: string; masterEpoch: number }
export interface MasterReleaseAckFrame { type: "master_release_ack"; masterEpoch: number }
export interface MasterEpochStore { getEpoch(accountId: string): number; saveEpoch(accountId: string, epoch: number): void }

export class InMemoryMasterEpochStore implements MasterEpochStore {
 private epochs = new Map<string, number>();
 getEpoch(id: string) { return this.epochs.get(id) ?? 0; }
 saveEpoch(id: string, epoch: number) { if (!Number.isSafeInteger(epoch) || epoch <= this.getEpoch(id)) throw new Error("Invalid epoch"); this.epochs.set(id, epoch); }
}
export class FileMasterEpochStore implements MasterEpochStore {
 constructor(private readonly filePath: string) {}
 private read(): Record<string, number> {
  try { const data: unknown = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
   if (!data || typeof data !== "object" || Array.isArray(data) || Object.values(data).some(v => !Number.isSafeInteger(v) || (v as number) < 0)) throw new Error("Invalid epoch store");
   return data as Record<string, number>;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return {}; throw e; }
 }
 getEpoch(id: string) { const data = this.read(); return Object.hasOwn(data, id) ? data[id] : 0; }
 saveEpoch(id: string, epoch: number) {
  const data = this.read(); if (!Number.isSafeInteger(epoch) || epoch <= (Object.hasOwn(data, id) ? data[id] : 0)) throw new Error("Invalid epoch");
  Object.defineProperty(data, id, { value: epoch, enumerable: true, configurable: true, writable: true });
  fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
  const tmp = `${this.filePath}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  try {
   const fd = fs.openSync(tmp, "wx", 0o600);
   try { fs.writeSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
   fs.renameSync(tmp, this.filePath);
  } finally { fs.rmSync(tmp, { force: true }); }
 }
}
type Register = { accountId: string; bridgeId: string; role: string; takeover?: boolean; takeoverProof?: string; lastEpoch?: number; heartbeatSeq?: number };
export class AccountMasterLeaseManager {
 private leases = new Map<string, AccountMasterLease>();
 private now: () => number; private ttl: number; private store: MasterEpochStore; private verify?: (request: Register) => boolean;
 constructor(options: { nowMonoMs?: () => number; leaseTtlMs?: number; epochStore?: MasterEpochStore; verifyTakeoverProof?: (request: Register) => boolean } = {}) {
  this.now = options.nowMonoMs ?? (() => performance.now()); this.ttl = options.leaseTtlMs ?? DEFAULT_MASTER_LEASE_TTL_MS; this.store = options.epochStore ?? new InMemoryMasterEpochStore(); this.verify = options.verifyTakeoverProof;
 }
 register(req: Register) {
  const old = this.leases.get(req.accountId); const epoch = this.store.getEpoch(req.accountId); const now = this.now();
  if (req.role === "standby") return { ok: true as const, role: "standby" as const, currentEpoch: epoch, registeredFrame: { type: "bridge_registered" as const, accountId: req.accountId, role: "standby" as const, masterEpoch: epoch, ...(req.heartbeatSeq !== undefined ? { heartbeatSeq: req.heartbeatSeq } : {}) } };
  if (req.role !== "master") return { ok: false as const, code: "invalid_role" };
  if (req.takeover && this.verify && !this.verify(req)) return { ok: false as const, code: "invalid_takeover_proof" };
  if (req.lastEpoch !== undefined && req.lastEpoch < epoch && !req.takeover) return { ok: false as const, code: "higher_epoch_active", fenced: { type: "master_fenced" as const, currentEpoch: epoch, reason: "higher_epoch_active" } };
  if (old && old.activeBridgeId !== req.bridgeId && now < old.lastHeartbeatAt + old.leaseTtlMs) return { ok: false as const, code: req.takeover ? "master_lease_unexpired" : "master_already_active" };
  const masterEpoch = epoch + 1; this.store.saveEpoch(req.accountId, masterEpoch);
  const lease: AccountMasterLease = { accountId: req.accountId, activeBridgeId: req.bridgeId, masterEpoch, lastHeartbeatAt: now, leaseTtlMs: this.ttl }; this.leases.set(req.accountId, lease);
  return { ok: true as const, lease, previousBridgeId: old?.activeBridgeId, registeredFrame: { type: "bridge_registered" as const, role: "master" as const, masterEpoch, heartbeatSeq: req.heartbeatSeq ?? 0, leaseTtlMs: this.ttl, serverRemainingMs: this.ttl }, fencedFrame: old && old.activeBridgeId !== req.bridgeId ? { type: "master_fenced" as const, currentEpoch: masterEpoch, reason: "higher_epoch_active" } : undefined, changedFrame: { type: "master_changed" as const, accountId: req.accountId, bridgeId: req.bridgeId, masterEpoch } };
 }
 heartbeat(req: MasterHeartbeatRequest) {
  const lease = this.leases.get(req.accountId); const now = this.now();
  if (!lease || lease.activeBridgeId !== req.bridgeId || lease.masterEpoch !== req.masterEpoch || now >= lease.lastHeartbeatAt + lease.leaseTtlMs) return { ok: false as const, fenced: { type: "master_fenced" as const, currentEpoch: this.store.getEpoch(req.accountId), reason: "stale_master_epoch" } };
  lease.lastHeartbeatAt = now; return { ok: true as const, ack: { type: "heartbeat_ack" as const, heartbeatSeq: req.heartbeatSeq, masterEpoch: lease.masterEpoch, serverRemainingMs: lease.leaseTtlMs, leaseTtlMs: lease.leaseTtlMs } };
 }
 release(req: { accountId: string; bridgeId: string; masterEpoch: number }) {
  try { this.assertMutationEpoch(req.accountId, req.bridgeId, req.masterEpoch); } catch { return { ok: false as const }; }
  this.leases.delete(req.accountId); return { ok: true as const, ack: { type: "master_release_ack" as const, masterEpoch: req.masterEpoch } };
 }
 promote(req: MasterPromoteRequest): MasterPromoteResult {
  const old = this.leases.get(req.accountId);
  const now = this.now();
  const masterEpoch = this.store.getEpoch(req.accountId) + 1;
  this.store.saveEpoch(req.accountId, masterEpoch);
  const lease: AccountMasterLease = {
   accountId: req.accountId,
   activeBridgeId: req.bridgeId,
   masterEpoch,
   lastHeartbeatAt: now,
   leaseTtlMs: this.ttl,
  };
  this.leases.set(req.accountId, lease);
  const previousBridgeId = old?.activeBridgeId;
  return {
   ok: true as const,
   lease,
   previousBridgeId,
   fencedFrame:
    previousBridgeId && previousBridgeId !== req.bridgeId
     ? { type: "master_fenced" as const, currentEpoch: masterEpoch, reason: "promoted_other_master" }
     : undefined,
   changedFrame: {
    type: "master_changed" as const,
    accountId: req.accountId,
    bridgeId: req.bridgeId,
    masterEpoch,
   },
   registeredFrame: {
    type: "bridge_registered" as const,
    role: "master" as const,
    masterEpoch,
    heartbeatSeq: req.heartbeatSeq ?? 0,
    leaseTtlMs: this.ttl,
    serverRemainingMs: this.ttl,
   },
  };
 }
 getLease(accountId: string): AccountMasterLeaseSummary | null {
  const lease = this.leases.get(accountId);
  if (!lease) return null;
  const remainingMs = lease.lastHeartbeatAt + lease.leaseTtlMs - this.now();
  if (remainingMs <= 0) return null;
  return {
   activeBridgeId: lease.activeBridgeId,
   masterEpoch: lease.masterEpoch,
   remainingMs,
   leaseTtlMs: lease.leaseTtlMs,
  };
 }
 getEpoch(accountId: string): number {
  return this.store.getEpoch(accountId);
 }
 assertMutationEpoch(accountId: string, bridgeId: string, masterEpoch: number) { const l = this.leases.get(accountId); if (!l || l.activeBridgeId !== bridgeId || l.masterEpoch !== masterEpoch || this.now() >= l.lastHeartbeatAt + l.leaseTtlMs) throw new StaleMasterEpochError(); }
}

export class MasterLeaseClientTracker {
 state: MasterLeaseClientState = "disconnected"; masterEpoch = 0; monoDeadlineMs = 0; wallDeadlineMs = 0;
 private seq = -1; private lastAck = -1; private pending = new Map<number, { epoch: number; mono: number; wall: number }>();
 private lastMono = 0; private lastWall = 0; private fenceReason: string | undefined;
 private mono: () => number; private wall: () => number; private onFenced?: (reason: string) => void;
 private role: string; private accountId: string;
 constructor(options: { nowMonoMs?: () => number; nowWallMs?: () => number; onFenced?: (reason: string) => void; role?: string; accountId?: string } = {}) { this.mono = options.nowMonoMs ?? (() => performance.now()); this.wall = options.nowWallMs ?? Date.now; this.onFenced = options.onFenced; this.role = options.role ?? "master"; this.accountId = options.accountId ?? ""; }
 beginHeartbeat(masterEpoch: number, explicitSeq?: number) {
  const seq = explicitSeq ?? this.seq + 1; if (!Number.isSafeInteger(seq) || seq <= this.seq) throw new Error("Heartbeat sequence must increase");
  this.seq = seq; this.masterEpoch = masterEpoch; this.pending.set(seq, { epoch: masterEpoch, mono: this.mono(), wall: this.wall() }); return seq;
 }
 handleAck(ack: { heartbeatSeq: number; masterEpoch: number; serverRemainingMs: number; leaseTtlMs: number }) {
  const p = this.pending.get(ack.heartbeatSeq); if (!p || ack.heartbeatSeq <= this.lastAck || p.epoch !== ack.masterEpoch || ack.masterEpoch !== this.masterEpoch) return;
  for (const seq of this.pending.keys()) if (seq <= ack.heartbeatSeq) this.pending.delete(seq);
  const grant = Math.max(0, Math.min(ack.leaseTtlMs, ack.serverRemainingMs) - MASTER_LEASE_SAFETY_MARGIN_MS); const mono = this.mono(); const wall = this.wall();
  if (!Number.isFinite(grant) || p.mono + grant <= mono || p.wall + grant <= wall) { this.enterFenced("heartbeat_ack_expired_in_flight"); return; }
  this.monoDeadlineMs = p.mono + grant; this.wallDeadlineMs = p.wall + grant; if (this.state !== "active_master") { this.lastMono = mono; this.lastWall = wall; } this.state = "active_master"; this.fenceReason = undefined; this.lastAck = ack.heartbeatSeq;
 }
 private enterFenced(reason: string) { this.state = "lease_expired_fenced"; this.fenceReason = reason; this.pending.clear(); this.onFenced?.(reason); }
 checkLeaseClockAndDeadline() { if (this.state !== "active_master") return; const mono = this.mono(); const wall = this.wall(); const dm = mono - this.lastMono; const dw = wall - this.lastWall; this.lastMono = mono; this.lastWall = wall;
  if (dw - dm > SUSPEND_JUMP_THRESHOLD_MS) this.enterFenced("system_suspend_detected"); else if (dw < -SUSPEND_JUMP_THRESHOLD_MS) this.enterFenced("wall_clock_backward_jump_detected"); else if (mono >= this.monoDeadlineMs || wall >= this.wallDeadlineMs) this.enterFenced("master_lease_expired");
 }
 assertActiveMasterLease() { this.checkLeaseClockAndDeadline(); if (this.state !== "active_master") throw new MasterLeaseExpiredError(); }
 setRole(role: string) { this.role = role; }
 handleServerFenced(currentEpoch: number, reason: string) { this.masterEpoch = currentEpoch; this.enterFenced(reason); }
 getStatusSnapshot() { return { state: this.state, role: this.role, accountId: this.accountId, masterEpoch: this.masterEpoch, leaseExpiresInMs: this.state === "active_master" ? Math.max(0, Math.min(this.monoDeadlineMs - this.mono(), this.wallDeadlineMs - this.wall())) : 0, fenceReason: this.fenceReason }; }
}
