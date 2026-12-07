import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_LEASE_TTL_MS = 5 * 60 * 1000; // 5 minutes (PRD §6.2 D2 A안)

export type LeaseRole = "local" | "server" | string;
export type LeaseMode = "active" | "standby";

export interface LeaseRecord {
	ownerId: string;
	role: LeaseRole;
	acquiredAt: number;
	renewedAt: number;
	expiresAt: number;
}

export interface LeaseManagerOptions {
	stateDir: string;
	fileName?: string;
	defaultTtlMs?: number;
	now?: () => number;
}

export interface AcquireLeaseResult {
	acquired: boolean;
	mode: LeaseMode;
	lease?: LeaseRecord;
	holder?: LeaseRecord;
}

export interface RenewLeaseResult {
	renewed: boolean;
	mode: LeaseMode;
	lease?: LeaseRecord;
	holder?: LeaseRecord;
}

export interface ReleaseLeaseResult {
	released: boolean;
	holder?: LeaseRecord;
}

export interface LeaseStatusResult {
	mode: LeaseMode;
	lease: LeaseRecord | null;
	expired: boolean;
}

interface PersistedLeaseFile {
	version: 1;
	lease: LeaseRecord | null;
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const tmpPath = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
	await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
	await fs.chmod(tmpPath, 0o600);
	await fs.rename(tmpPath, filePath);
}

export class LeaseManager {
	private readonly filePath: string;
	private readonly defaultTtlMs: number;
	private readonly nowFn: () => number;
	private currentLease: LeaseRecord | null;

	private constructor(options: LeaseManagerOptions, initialLease: LeaseRecord | null) {
		this.filePath = path.join(options.stateDir, options.fileName ?? "alpha-lease.json");
		this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_LEASE_TTL_MS;
		this.nowFn = options.now ?? (() => Date.now());
		this.currentLease = initialLease;
	}

	static async create(options: LeaseManagerOptions): Promise<LeaseManager> {
		await fs.mkdir(options.stateDir, { recursive: true, mode: 0o700 });
		const filePath = path.join(options.stateDir, options.fileName ?? "alpha-lease.json");
		let initialLease: LeaseRecord | null = null;
		try {
			const raw = await fs.readFile(filePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<PersistedLeaseFile>;
			if (
				parsed &&
				parsed.version === 1 &&
				parsed.lease &&
				typeof parsed.lease.ownerId === "string" &&
				typeof parsed.lease.expiresAt === "number"
			) {
				initialLease = parsed.lease;
			}
		} catch {
			initialLease = null;
		}
		return new LeaseManager(options, initialLease);
	}

	private async persist(): Promise<void> {
		const payload: PersistedLeaseFile = {
			version: 1,
			lease: this.currentLease,
		};
		await atomicWriteJson(this.filePath, payload);
	}

	private isExpired(lease: LeaseRecord | null, now: number): boolean {
		return lease === null || lease.expiresAt <= now;
	}

	async acquireLease(input: {
		ownerId: string;
		role?: LeaseRole;
		ttlMs?: number;
		now?: number;
	}): Promise<AcquireLeaseResult> {
		const ownerId = input.ownerId?.trim();
		if (!ownerId) {
			throw new Error("ownerId is required");
		}
		const now = input.now ?? this.nowFn();
		const ttlMs =
			typeof input.ttlMs === "number" && input.ttlMs > 0 ? input.ttlMs : this.defaultTtlMs;

		const existing = this.currentLease;
		if (existing && !this.isExpired(existing, now) && existing.ownerId !== ownerId) {
			return {
				acquired: false,
				mode: "standby",
				holder: { ...existing },
			};
		}

		const nextLease: LeaseRecord = {
			ownerId,
			role: input.role ?? existing?.role ?? "local",
			acquiredAt: existing && existing.ownerId === ownerId && !this.isExpired(existing, now)
				? existing.acquiredAt
				: now,
			renewedAt: now,
			expiresAt: now + ttlMs,
		};
		this.currentLease = nextLease;
		await this.persist();
		return {
			acquired: true,
			mode: "active",
			lease: { ...nextLease },
		};
	}

	async renewLease(input: {
		ownerId: string;
		ttlMs?: number;
		now?: number;
	}): Promise<RenewLeaseResult> {
		const ownerId = input.ownerId?.trim();
		if (!ownerId) {
			throw new Error("ownerId is required");
		}
		const now = input.now ?? this.nowFn();
		const ttlMs =
			typeof input.ttlMs === "number" && input.ttlMs > 0 ? input.ttlMs : this.defaultTtlMs;

		const existing = this.currentLease;
		if (!existing || this.isExpired(existing, now) || existing.ownerId !== ownerId) {
			return {
				renewed: false,
				mode: "standby",
				...(existing && !this.isExpired(existing, now) ? { holder: { ...existing } } : {}),
			};
		}

		const updated: LeaseRecord = {
			...existing,
			renewedAt: now,
			expiresAt: now + ttlMs,
		};
		this.currentLease = updated;
		await this.persist();
		return {
			renewed: true,
			mode: "active",
			lease: { ...updated },
		};
	}

	async releaseLease(input: { ownerId: string; now?: number }): Promise<ReleaseLeaseResult> {
		const ownerId = input.ownerId?.trim();
		if (!ownerId) {
			throw new Error("ownerId is required");
		}
		const now = input.now ?? this.nowFn();
		const existing = this.currentLease;

		if (!existing || this.isExpired(existing, now)) {
			this.currentLease = null;
			await this.persist();
			return { released: true };
		}

		if (existing.ownerId !== ownerId) {
			return {
				released: false,
				holder: { ...existing },
			};
		}

		this.currentLease = null;
		await this.persist();
		return { released: true };
	}

	getLeaseStatus(input: {
		selfOwnerId: string;
		now?: number;
		remoteAuthority?: boolean;
	}): LeaseStatusResult {
		const now = input.now ?? this.nowFn();
		const existing = this.currentLease;
		const expired = this.isExpired(existing, now);

		if (expired || !existing) {
			return {
				mode: input.remoteAuthority ? "standby" : "active",
				lease: existing ? { ...existing } : null,
				expired: true,
			};
		}

		const mode: LeaseMode = existing.ownerId === input.selfOwnerId ? "active" : "standby";
		return {
			mode,
			lease: { ...existing },
			expired: false,
		};
	}
}
