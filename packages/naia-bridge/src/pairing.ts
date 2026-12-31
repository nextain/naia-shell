import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { sanitizeOptionalDisplayName } from "./display-name-sanitizer.js";
import { ALL_PAIRING_SCOPES, DEFAULT_LEGACY_PAIRING_SCOPES, type PairingTokenScope } from "./shell-tools-contract.js";

export function hasPairingScope(scopes: readonly PairingTokenScope[] | undefined, requiredScope: PairingTokenScope): boolean {
	return (scopes ?? DEFAULT_LEGACY_PAIRING_SCOPES).includes(requiredScope);
}

export interface PairingStoreOptions {
	stateDir: string;
	now?: () => number;
	codeTtlMs?: number;
	tokenTtlMs?: number;
	maxFailedAttempts?: number;
	rateLimitWindowMs?: number;
	rateLimitMaxPerIp?: number;
}

export type ExchangeErrorCode =
	| "invalid_code"
	| "code_expired"
	| "code_locked_out"
	| "rate_limited"
	| "no_active_code";

export type ExchangeResult =
	| {
			ok: true;
			token: string;
			tokenId: string;
			expiresAt: number;
	  }
	| {
			ok: false;
			status: number;
			code: ExchangeErrorCode;
			message: string;
	  };

interface ActivePairingCode {
	codeHash: Buffer;
	expiresAt: number;
	failedAttempts: number;
}

export const SUPPORTED_PAIRING_HASH_ALGS = ["sha512", "sha256"] as const;
export type PairingHashAlgorithm = (typeof SUPPORTED_PAIRING_HASH_ALGS)[number];
export const DEFAULT_PAIRING_HASH_ALG: PairingHashAlgorithm = "sha512";

export type PairingDevicePlatform = "pc" | "mobile" | "web" | "edge";

export interface PairingDeviceMetadata {
	deviceName?: string;
	platform?: PairingDevicePlatform;
}

export interface PairedDeviceInfo {
	tokenId: string;
	createdAt: number;
	expiresAt: number;
	scopes?: PairingTokenScope[];
	deviceName?: string;
	platform?: PairingDevicePlatform;
	lastSeenAt?: number;
}

const PAIRING_DEVICE_PLATFORMS = new Set<PairingDevicePlatform>(["pc", "mobile", "web", "edge"]);

function sanitizeDeviceName(value: unknown, identifier?: string): string | undefined {
	return sanitizeOptionalDisplayName(value, identifier);
}

function sanitizeDevicePlatform(value: unknown): PairingDevicePlatform | undefined {
	if (typeof value !== "string") return undefined;
	return PAIRING_DEVICE_PLATFORMS.has(value as PairingDevicePlatform)
		? (value as PairingDevicePlatform)
		: undefined;
}

const PAIRING_HASH_HEX_RE: Record<PairingHashAlgorithm, RegExp> = {
	sha512: /^[0-9a-f]{128}$/i,
	sha256: /^[0-9a-f]{64}$/i,
};

export function isSupportedPairingHashAlg(
	value: unknown,
): value is PairingHashAlgorithm {
	return value === "sha512" || value === "sha256";
}

interface StoredTokenRecord {
	tokenId: string;
	tokenHashHex: string;
	hashAlg: PairingHashAlgorithm;
	createdAt: number;
	expiresAt: number;
	scopes?: PairingTokenScope[];
	deviceName?: string;
	platform?: PairingDevicePlatform;
	lastSeenAt?: number;
}

interface PersistedTokenRecord {
	tokenId?: unknown;
	tokenHashHex?: unknown;
	hashAlg?: unknown;
	createdAt?: unknown;
	expiresAt?: unknown;
	scopes?: unknown;
	deviceName?: unknown;
	platform?: unknown;
	lastSeenAt?: unknown;
}

interface PersistedPairingFile {
	version: 1 | 2 | 3;
	hashAlg: PairingHashAlgorithm;
	tokens: StoredTokenRecord[];
}

const DEFAULT_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_MAX_FAILED_ATTEMPTS = 5;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const DEFAULT_RATE_LIMIT_MAX_PER_IP = 5;

function hashBuffer(
	value: string,
	alg: PairingHashAlgorithm = DEFAULT_PAIRING_HASH_ALG,
): Buffer {
	if (!isSupportedPairingHashAlg(alg)) {
		throw new Error(`Unsupported pairing hash algorithm: ${String(alg)}`);
	}
	return crypto.createHash(alg).update(value, "utf8").digest();
}

function constantTimeEqualBuffers(a: Buffer, b: Buffer): boolean {
	if (a.length !== b.length) return false;
	return crypto.timingSafeEqual(a, b);
}

export class PairingStore {
	private readonly stateDir: string;
	private readonly stateFilePath: string;
	private readonly now: () => number;
	private readonly codeTtlMs: number;
	private readonly tokenTtlMs: number;
	private readonly maxFailedAttempts: number;
	private readonly rateLimitWindowMs: number;
	private readonly rateLimitMaxPerIp: number;

	private activeCode: ActivePairingCode | null = null;
	private tokens: StoredTokenRecord[] = [];
	private readonly revokedTokens: Array<{ tokenHashHex: string; hashAlg: PairingHashAlgorithm }> = [];
	private readonly ipAttempts = new Map<string, number[]>();

	private constructor(options: PairingStoreOptions, initialTokens: StoredTokenRecord[]) {
		this.stateDir = options.stateDir;
		this.stateFilePath = path.join(options.stateDir, "pairings.json");
		this.now = options.now ?? (() => Date.now());
		this.codeTtlMs = options.codeTtlMs ?? DEFAULT_CODE_TTL_MS;
		this.tokenTtlMs = options.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS;
		this.maxFailedAttempts = options.maxFailedAttempts ?? DEFAULT_MAX_FAILED_ATTEMPTS;
		this.rateLimitWindowMs = options.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
		this.rateLimitMaxPerIp = options.rateLimitMaxPerIp ?? DEFAULT_RATE_LIMIT_MAX_PER_IP;
		this.tokens = initialTokens;
	}

	static async create(options: PairingStoreOptions): Promise<PairingStore> {
		const nowFn = options.now ?? (() => Date.now());
		const stateFilePath = path.join(options.stateDir, "pairings.json");
		let loaded: StoredTokenRecord[] = [];
		try {
			const raw = await fs.readFile(stateFilePath, "utf8");
			const parsed = JSON.parse(raw) as {
				version?: unknown;
				hashAlg?: unknown;
				tokens?: unknown;
			};
			// Fail-closed: require supported schema version (1, 2 or 3) and whitelisted file-level hashAlg
			if (
				parsed &&
				(parsed.version === 1 || parsed.version === 2 || parsed.version === 3) &&
				isSupportedPairingHashAlg(parsed.hashAlg) &&
				Array.isArray(parsed.tokens)
			) {
				const fileAlg = parsed.hashAlg;
				const now = nowFn();
				const validated: StoredTokenRecord[] = [];
				for (const rawItem of parsed.tokens) {
					if (typeof rawItem !== "object" || rawItem === null) continue;
					const item = rawItem as PersistedTokenRecord;
					if (item.scopes !== undefined && (!Array.isArray(item.scopes) || !item.scopes.every(scope => ALL_PAIRING_SCOPES.includes(scope)))) continue;
					const recordAlg = item.hashAlg === undefined ? fileAlg : item.hashAlg;
					if (!isSupportedPairingHashAlg(recordAlg)) continue;
					if (
						typeof item.tokenId === "string" &&
						typeof item.tokenHashHex === "string" &&
						PAIRING_HASH_HEX_RE[recordAlg].test(item.tokenHashHex) &&
						typeof item.createdAt === "number" &&
						typeof item.expiresAt === "number" &&
						item.expiresAt > now
					) {
						const deviceName = sanitizeDeviceName(item.deviceName, item.tokenId);
						const platform = sanitizeDevicePlatform(item.platform);
						const lastSeenAt =
							typeof item.lastSeenAt === "number" && Number.isFinite(item.lastSeenAt)
								? item.lastSeenAt
								: undefined;
						validated.push({
							tokenId: item.tokenId,
							tokenHashHex: item.tokenHashHex,
							hashAlg: recordAlg,
							createdAt: item.createdAt,
							expiresAt: item.expiresAt,
							scopes: parsed.version !== 3 || item.scopes === undefined ? [...DEFAULT_LEGACY_PAIRING_SCOPES] : [...item.scopes as PairingTokenScope[]],
							...(deviceName ? { deviceName } : {}),
							...(platform ? { platform } : {}),
							...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
						});
					}
				}
				loaded = validated;
			}
		} catch {
			loaded = [];
		}
		return new PairingStore(options, loaded);
	}

	generateCode(): { code: string; expiresAt: number } {
		const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
		const expiresAt = this.now() + this.codeTtlMs;
		this.activeCode = {
			codeHash: hashBuffer(code, DEFAULT_PAIRING_HASH_ALG),
			expiresAt,
			failedAttempts: 0,
		};
		return { code, expiresAt };
	}

	hasActiveCode(): boolean {
		if (!this.activeCode) return false;
		if (this.now() > this.activeCode.expiresAt) {
			this.activeCode = null;
			return false;
		}
		return true;
	}

	getActiveCodeHashHex(): string | null {
		if (!this.hasActiveCode() || !this.activeCode) return null;
		return this.activeCode.codeHash.toString("hex");
	}

	pairedCount(): number {
		this.pruneExpiredTokens();
		return this.tokens.length;
	}

	private pruneExpiredTokens(): void {
		const now = this.now();
		this.tokens = this.tokens.filter((t) => t.expiresAt > now);
	}

	private checkAndRecordRateLimit(clientIp: string): boolean {
		const now = this.now();
		const cutoff = now - this.rateLimitWindowMs;
		const existing = this.ipAttempts.get(clientIp) ?? [];
		const recent = existing.filter((ts) => ts > cutoff);
		if (recent.length >= this.rateLimitMaxPerIp) {
			this.ipAttempts.set(clientIp, recent);
			return false;
		}
		recent.push(now);
		this.ipAttempts.set(clientIp, recent);
		return true;
	}

	async exchangeCode(
		code: string,
		clientIp: string,
		scopes: PairingTokenScope[] = [...DEFAULT_LEGACY_PAIRING_SCOPES],
		metadata?: PairingDeviceMetadata,
	): Promise<ExchangeResult> {
		if (!Array.isArray(scopes) || !scopes.every(scope => ALL_PAIRING_SCOPES.includes(scope))) throw new Error("invalid_scopes");
		if (!this.checkAndRecordRateLimit(clientIp || "unknown")) {
			return {
				ok: false,
				status: 429,
				code: "rate_limited",
				message: "Too many pairing attempts from this IP; try again later",
			};
		}

		if (!this.activeCode) {
			return {
				ok: false,
				status: 401,
				code: "no_active_code",
				message: "No active pairing code",
			};
		}

		const now = this.now();
		if (now > this.activeCode.expiresAt) {
			this.activeCode = null;
			return {
				ok: false,
				status: 401,
				code: "code_expired",
				message: "Pairing code has expired",
			};
		}

		const normalized = typeof code === "string" ? code.trim() : "";
		const candidateHash = hashBuffer(normalized, DEFAULT_PAIRING_HASH_ALG);
		const matches =
			/^\d{6}$/.test(normalized) &&
			constantTimeEqualBuffers(candidateHash, this.activeCode.codeHash);

		if (!matches) {
			this.activeCode.failedAttempts += 1;
			if (this.activeCode.failedAttempts >= this.maxFailedAttempts) {
				this.activeCode = null;
				return {
					ok: false,
					status: 403,
					code: "code_locked_out",
					message: "Pairing code invalidated after maximum failed attempts",
				};
			}
			return {
				ok: false,
				status: 401,
				code: "invalid_code",
				message: "Invalid pairing code",
			};
		}

		// Single-use: consume immediately
		this.activeCode = null;

		const token = crypto.randomBytes(32).toString("hex");
		const tokenId = crypto.randomUUID();
		const tokenHashHex = hashBuffer(token, DEFAULT_PAIRING_HASH_ALG).toString("hex");
		const expiresAt = now + this.tokenTtlMs;

		const deviceName = sanitizeDeviceName(metadata?.deviceName, tokenId);
		const platform = sanitizeDevicePlatform(metadata?.platform);

		this.pruneExpiredTokens();
		this.tokens.push({
			tokenId,
			tokenHashHex,
			hashAlg: DEFAULT_PAIRING_HASH_ALG,
			createdAt: now,
			expiresAt,
			scopes: [...scopes],
			...(deviceName ? { deviceName } : {}),
			...(platform ? { platform } : {}),
			lastSeenAt: now,
		});
		await this.persist();

		return {
			ok: true,
			token,
			tokenId,
			expiresAt,
		};
	}

	async issueAccountDeviceToken(
		metadata?: PairingDeviceMetadata & { accountId?: string },
		scopes: PairingTokenScope[] = [...DEFAULT_LEGACY_PAIRING_SCOPES],
	): Promise<{ ok: true; token: string; tokenId: string; expiresAt: number }> {
		if (!Array.isArray(scopes) || !scopes.every((scope) => ALL_PAIRING_SCOPES.includes(scope))) {
			throw new Error("invalid_scopes");
		}
		const now = this.now();
		const token = crypto.randomBytes(32).toString("hex");
		const tokenId = crypto.randomUUID();
		const tokenHashHex = hashBuffer(token, DEFAULT_PAIRING_HASH_ALG).toString("hex");
		const expiresAt = now + this.tokenTtlMs;

		const deviceName = sanitizeDeviceName(metadata?.deviceName, tokenId) ?? "Account Device";
		const platform = sanitizeDevicePlatform(metadata?.platform);

		this.pruneExpiredTokens();
		this.tokens.push({
			tokenId,
			tokenHashHex,
			hashAlg: DEFAULT_PAIRING_HASH_ALG,
			createdAt: now,
			expiresAt,
			scopes: [...scopes],
			deviceName,
			...(platform ? { platform } : {}),
			lastSeenAt: now,
		});
		await this.persist();

		return {
			ok: true,
			token,
			tokenId,
			expiresAt,
		};
	}

	verifyToken(token: string): {
		valid: boolean;
		tokenId?: string;
		scopes?: PairingTokenScope[];
		platform?: PairingDevicePlatform;
	} {
		if (!token || typeof token !== "string") {
			return { valid: false };
		}
		this.pruneExpiredTokens();
		const candidateHashes: Partial<Record<PairingHashAlgorithm, Buffer>> = {};
		let matchedId: string | undefined;
		let matchedScopes: PairingTokenScope[] | undefined;
		let matchedPlatform: PairingDevicePlatform | undefined;
		for (const rec of this.tokens) {
			if (!isSupportedPairingHashAlg(rec.hashAlg)) continue;
			let candidateHash = candidateHashes[rec.hashAlg];
			if (!candidateHash) {
				candidateHash = hashBuffer(token, rec.hashAlg);
				candidateHashes[rec.hashAlg] = candidateHash;
			}
			const storedHash = Buffer.from(rec.tokenHashHex, "hex");
			if (constantTimeEqualBuffers(candidateHash, storedHash)) {
				matchedId = rec.tokenId;
				matchedScopes = [...(rec.scopes ?? DEFAULT_LEGACY_PAIRING_SCOPES)];
				matchedPlatform = rec.platform;
				rec.lastSeenAt = this.now();
			}
		}
		return matchedId
			? {
					valid: true,
					tokenId: matchedId,
					scopes: matchedScopes,
					...(matchedPlatform ? { platform: matchedPlatform } : {}),
				}
			: { valid: false };
	}

	isRevokedToken(token: string): boolean {
		if (!token || typeof token !== "string" || this.revokedTokens.length === 0) {
			return false;
		}
		const candidateHashes: Partial<Record<PairingHashAlgorithm, Buffer>> = {};
		let matched = false;
		for (const rec of this.revokedTokens) {
			let candidateHash = candidateHashes[rec.hashAlg];
			if (!candidateHash) {
				candidateHash = hashBuffer(token, rec.hashAlg);
				candidateHashes[rec.hashAlg] = candidateHash;
			}
			const storedHash = Buffer.from(rec.tokenHashHex, "hex");
			if (constantTimeEqualBuffers(candidateHash, storedHash)) {
				matched = true;
			}
		}
		return matched;
	}

	private recordRevokedToken(rec: StoredTokenRecord): void {
		this.revokedTokens.push({ tokenHashHex: rec.tokenHashHex, hashAlg: rec.hashAlg });
		if (this.revokedTokens.length > 512) {
			this.revokedTokens.splice(0, this.revokedTokens.length - 512);
		}
	}

	async revokeToken(token: string): Promise<boolean> {
		if (!token || typeof token !== "string") return false;
		const candidateHashes: Partial<Record<PairingHashAlgorithm, Buffer>> = {};
		let foundIndex = -1;
		for (let i = 0; i < this.tokens.length; i++) {
			const rec = this.tokens[i];
			if (!isSupportedPairingHashAlg(rec.hashAlg)) continue;
			let candidateHash = candidateHashes[rec.hashAlg];
			if (!candidateHash) {
				candidateHash = hashBuffer(token, rec.hashAlg);
				candidateHashes[rec.hashAlg] = candidateHash;
			}
			const storedHash = Buffer.from(rec.tokenHashHex, "hex");
			if (constantTimeEqualBuffers(candidateHash, storedHash)) {
				foundIndex = i;
			}
		}
		if (foundIndex === -1) return false;
		const [removed] = this.tokens.splice(foundIndex, 1);
		if (removed) this.recordRevokedToken(removed);
		await this.persist();
		return true;
	}

	async revokeTokenId(tokenId: string): Promise<boolean> {
		const index = this.tokens.findIndex(token => token.tokenId === tokenId);
		if (index < 0) return false;
		const [removed] = this.tokens.splice(index, 1);
		if (removed) this.recordRevokedToken(removed);
		await this.persist();
		return true;
	}

	async revokeDevice(tokenId: string): Promise<boolean> {
		return this.revokeTokenId(tokenId);
	}

	listDevices(): PairedDeviceInfo[] {
		this.pruneExpiredTokens();
		return this.tokens.map(({ tokenId, createdAt, expiresAt, scopes, deviceName, platform, lastSeenAt }) => {
			const safeDeviceName = sanitizeDeviceName(deviceName, tokenId);
			return {
				tokenId,
				createdAt,
				expiresAt,
				...(scopes ? { scopes: [...scopes] } : {}),
				...(safeDeviceName ? { deviceName: safeDeviceName } : {}),
				...(platform ? { platform } : {}),
				...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
			};
		});
	}

	private async persist(): Promise<void> {
		await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
		const payload: PersistedPairingFile = {
			version: 3,
			hashAlg: DEFAULT_PAIRING_HASH_ALG,
			tokens: this.tokens,
		};
		const tmpPath = path.join(
			this.stateDir,
			`.pairings-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`,
		);
		await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
			encoding: "utf8",
			mode: 0o600,
		});
		await fs.chmod(tmpPath, 0o600);
		await fs.rename(tmpPath, this.stateFilePath);
	}
}
