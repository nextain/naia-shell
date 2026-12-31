export const OPFS_SYNC_PROTOCOL_VERSION = "opfs-sync/v1" as const;
export const OPFS_HARD_CAP_BYTES = 10 * 1024 ** 3;
export const OPFS_WARN_RATIO = 0.8;
export const OPFS_CHUNK_BYTES = 64 * 1024;
export const OPFS_MAX_FILES_PER_MANIFEST = 50_000;
export const OPFS_READER_LEASE_TTL_MS = 120_000;
export const OPFS_MAX_READER_LEASES_PER_DEVICE = 8;
export interface OpfsQuotaInput { workspaceSizeBytes: number; currentOpfsUsage: number; deltaBytes: number; quota: number; usage: number }
export function formatGiB(bytes: number): string { return String(Number((bytes / 1024 ** 3).toFixed(2))); }
export function checkOpfsPreFlightQuota(input: OpfsQuotaInput) {
 const { workspaceSizeBytes, currentOpfsUsage, deltaBytes, quota, usage } = input;
 if ([workspaceSizeBytes, currentOpfsUsage, deltaBytes, quota, usage].some(n => !Number.isFinite(n) || n < 0)) return { ok: false as const, reason: "invalid_quota_input" as const };
 const remainingBytes = Math.max(0, quota - usage);
 const reserveBytes = Math.max  (256 * 1024 ** 2, Math.floor(quota * 0.15));
 const effectiveCap = Math.min(OPFS_HARD_CAP_BYTES, Math.max(0, Math.floor(quota * 0.85)));
 const total = currentOpfsUsage + deltaBytes;
 const softWarn = Math.max(workspaceSizeBytes, total) >= OPFS_WARN_RATIO * Math.min(OPFS_HARD_CAP_BYTES, quota);
 const ok = workspaceSizeBytes <= OPFS_HARD_CAP_BYTES && total <= OPFS_HARD_CAP_BYTES && total <= effectiveCap && remainingBytes >= deltaBytes + reserveBytes;
 const warningMessage = ok ? (softWarn ? "Workspace usage is approaching the quota limit." : "") : `Workspace size ${formatGiB(workspaceSizeBytes)} GiB; remaining browser quota ${formatGiB(remainingBytes)} GiB.`;
 const details = { workspaceSizeBytes, deltaBytes, quotaBytes: quota, usageBytes: usage, remainingBytes, reserveBytes, effectiveCap, softWarn, warningMessage };
 return ok ? { ok: true as const, ...details } : { ok: false as const, reason: "insufficient_remaining_quota" as const, ...details };
}
