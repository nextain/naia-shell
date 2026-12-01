import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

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

interface StoredTokenRecord {
	tokenId: string;
	tokenHashHex: string;
	createdAt: number;
	expiresAt: number;
}

interface PersistedPairingFile {
	version: 1;
	hashAlg: "sha256";
	tokens: StoredTokenRecord[];
}

const DEFAULT_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_MAX_FAILED_ATTEMPTS = 5;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const DEFAULT_RATE_LIMIT_MAX_PER_IP = 5;

function sha256Buffer(value: string): Buffer {
	return crypto.createHash("sha256").update(value, "utf8").digest();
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
			const parsed = JSON.parse(raw) as Partial<PersistedPairingFile>;
			if (parsed && parsed.version === 1 && Array.isArray(parsed.tokens)) {
				const now = nowFn();
				loaded = parsed.tokens.filter(
					(item): item is StoredTokenRecord =>
						typeof item === "object" &&
						item !== null &&
						typeof item.tokenId === "string" &&
						typeof item.tokenHashHex === "string" &&
						/^[0-9a-f]{64}$/i.test(item.tokenHashHex) &&
						typeof item.createdAt === "number" &&
						typeof item.expiresAt === "number" &&
						item.expiresAt > now,
				);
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
			codeHash: sha256Buffer(code),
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

	async exchangeCode(code: string, clientIp: string): Promise<ExchangeResult> {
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
		const candidateHash = sha256Buffer(normalized);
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
		const tokenHashHex = sha256Buffer(token).toString("hex");
		const expiresAt = now + this.tokenTtlMs;

		this.pruneExpiredTokens();
		this.tokens.push({
			tokenId,
			tokenHashHex,
			createdAt: now,
			expiresAt,
		});
		await this.persist();

		return {
			ok: true,
			token,
			tokenId,
			expiresAt,
		};
	}

	verifyToken(token: string): { valid: boolean; tokenId?: string } {
		if (!token || typeof token !== "string") {
			return { valid: false };
		}
		this.pruneExpiredTokens();
		const candidateHash = sha256Buffer(token);
		let matchedId: string | undefined;
		for (const rec of this.tokens) {
			const storedHash = Buffer.from(rec.tokenHashHex, "hex");
			if (constantTimeEqualBuffers(candidateHash, storedHash)) {
				matchedId = rec.tokenId;
			}
		}
		return matchedId ? { valid: true, tokenId: matchedId } : { valid: false };
	}

	async revokeToken(token: string): Promise<boolean> {
		if (!token || typeof token !== "string") return false;
		const candidateHash = sha256Buffer(token);
		let foundIndex = -1;
		for (let i = 0; i < this.tokens.length; i++) {
			const storedHash = Buffer.from(this.tokens[i].tokenHashHex, "hex");
			if (constantTimeEqualBuffers(candidateHash, storedHash)) {
				foundIndex = i;
			}
		}
		if (foundIndex === -1) return false;
		this.tokens.splice(foundIndex, 1);
		await this.persist();
		return true;
	}

	private async persist(): Promise<void> {
		await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
		const payload: PersistedPairingFile = {
			version: 1,
			hashAlg: "sha256",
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
