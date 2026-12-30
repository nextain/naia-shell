/**
 * Master Bridge State Sync Client (Slice B2).
 *
 * Transport-agnostic client speaking the `/v1/master-state/*` contract over
 * PC HTTP fetch or Mobile `WssRelayTransport`. Enforces fail-closed secret
 * stripping, offline-first local caching, protocol/schema compatibility checks,
 * master-lease fencing (`503 master_lease_expired`), optimistic concurrency
 * conflict handling (`409`), and revoked-device detection (`403`).
 */

import { writeNaiaConfigPreservingUiPreferences } from "../adk-store";
import { type AppConfig, loadConfig, saveConfig } from "../config";
import type { MobileBridgeTransportPolicy } from "../mobile/capacitor-runtime";
import {
	isSecretKey,
	RETIRED_VOICE_SECRET_KEYS,
} from "../secure-store";
import {
	applyMasterBrainRoutingToBridgeConfig,
	applyMasterPersonaToConfig,
	applyMasterPersonaToLocalConfig,
	extractMasterBrainRouting,
	extractMasterPersonaSettings,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenGeneration,
	loadLocalBridgeConfig,
	type LocalBridgeConfig,
	type MasterBrainRouting,
	type MasterPersonaFields,
	type MasterPersonaSettings,
	MobileLoopbackBlockedError,
	resolveBridgeFetch,
	saveLocalBridgeConfig,
} from "./local-bridge-client";
import { isWebMode } from "./web-assets";
import { getWebFs } from "./web-fs";

export {
	applyMasterBrainRoutingToBridgeConfig,
	applyMasterPersonaToConfig,
	applyMasterPersonaToLocalConfig,
	extractMasterBrainRouting,
	extractMasterPersonaSettings,
	type MasterBrainRouting,
	type MasterPersonaFields,
	type MasterPersonaSettings,
};

export const SUPPORTED_STATE_PROTOCOL_VERSION = 1 as const;
export const SUPPORTED_STATE_SCHEMA_VERSION = 1 as const;

export const MASTER_STATE_DOMAINS = [
	"settings",
	"memory",
	"conversations",
	"apps",
] as const;

export type MasterStateDomain = (typeof MASTER_STATE_DOMAINS)[number];

export type MasterSyncStatus =
	| "idle"
	| "synced"
	| "offline_cached"
	| "master_fenced"
	| "version_mismatch"
	| "conflict";

export type MasterConflictPolicy = "reject" | "conflict_copy";

export type MasterSyncErrorCode =
	| "version_mismatch"
	| "master_lease_expired"
	| "stale_master_epoch"
	| "canonical_bridge_changed"
	| "state_conflict"
	| "device_revoked"
	| "secret_field_forbidden"
	| "mobile_loopback_blocked"
	| "unpaired"
	| "transport_error"
	| "http_error";

export class MasterSyncError extends Error {
	readonly code: MasterSyncErrorCode;
	readonly status?: number;
	readonly retryable: boolean;
	readonly details?: Record<string, unknown>;

	constructor(
		code: MasterSyncErrorCode,
		message: string,
		opts?: {
			status?: number;
			retryable?: boolean;
			details?: Record<string, unknown>;
			cause?: unknown;
		},
	) {
		super(message);
		this.name = "MasterSyncError";
		this.code = code;
		this.status = opts?.status;
		this.retryable = opts?.retryable === true;
		this.details = opts?.details;
		if (opts?.cause !== undefined) {
			(this as { cause?: unknown }).cause = opts.cause;
		}
	}
}

export function isMasterSyncDeviceRevokedError(
	err: unknown,
): err is MasterSyncError {
	return err instanceof MasterSyncError && err.code === "device_revoked";
}

export interface MasterBridgeRpcRequest {
	method: "GET" | "POST" | "DELETE";
	path: string;
	headers?: Record<string, string>;
	body?: unknown;
	signal?: AbortSignal;
}

export interface MasterBridgeRpcResponse {
	status: number;
	body?: unknown;
}

export interface MasterBridgeRpcTransport {
	readonly targetKey?: string;
	request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse>;
}

export interface MasterStateDomainMeta {
	rev: number;
	updatedAt: string;
}

export interface MasterStateMeta {
	protocolVersion: number;
	schemaVersion: number;
	bridgeId: string;
	role: string;
	masterEpoch: number;
	stateRev: number;
	domains: Partial<Record<MasterStateDomain, MasterStateDomainMeta>>;
	updatedAt: string;
}

export interface MasterStateCompatibilityResult {
	compatible: boolean;
	protocolVersion: number;
	schemaVersion: number;
	expectedProtocolVersion: number;
	expectedSchemaVersion: number;
	reason?: string;
	meta: MasterStateMeta;
}

export interface MasterStateCacheRecord {
	bridgeId: string;
	masterEpoch: number;
	stateRev: number;
	domains: Partial<Record<MasterStateDomain, unknown>>;
	updatedAt: string;
	cachedAt: string;
}

export interface MasterStateSnapshotResult {
	status: "synced" | "offline_cached" | "idle";
	unchanged: boolean;
	fromCache: boolean;
	bridgeId: string;
	masterEpoch: number;
	stateRev: number;
	domains: Partial<Record<MasterStateDomain, unknown>>;
	updatedAt: string;
	cachedAt?: string;
}

export interface MasterConflictInfo {
	domain: MasterStateDomain;
	errorCode: "state_conflict" | "stale_master_epoch";
	localPayload: unknown;
	currentRev?: number;
	currentMasterEpoch?: number;
	currentPayload?: unknown;
	detectedAt: string;
}

export interface MasterStatePatchResult {
	ok: boolean;
	status: MasterSyncStatus;
	domain: MasterStateDomain;
	stateRev?: number;
	masterEpoch?: number;
	updatedAt?: string;
	conflictBackupPath?: string;
	currentRev?: number;
	currentMasterEpoch?: number;
	currentPayload?: unknown;
	errorCode?: MasterSyncErrorCode;
	retryable?: boolean;
}

export interface PairedDeviceInfo {
	tokenId: string;
	deviceName?: string;
	platform?: string;
	scopes?: string[];
	createdAt?: string | number;
	lastSeenAt?: string | number;
	revoked?: boolean;
}

export interface RevokePairedDeviceResult {
	ok: boolean;
	tokenId: string;
	revoked: boolean;
}

export interface KeyValueStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

// ---------------------------------------------------------------------------
// Fail-Closed Client Secret Stripper
// ---------------------------------------------------------------------------

const RETIRED_VOICE_KEY_SET = new Set<string>(RETIRED_VOICE_SECRET_KEYS);

const EXACT_SECRET_KEY_NORMALIZED = new Set<string>([
	"apikey",
	"secret",
	"token",
	"password",
	"passwd",
	"privatekey",
	"refreshtoken",
	"accesstoken",
	"clientsecret",
	"authorization",
	"cookie",
	"cookies",
	"credential",
	"credentials",
	"oauthsecret",
	"idtoken",
	"sessiontoken",
	"bearertoken",
	"gatewaytoken",
	"streamkey",
]);

const SECRET_KEY_SUFFIXES_NORMALIZED = [
	"apikey",
	"secret",
	"privatekey",
	"password",
	"passwd",
	"token",
	"authorization",
	"cookie",
	"cookies",
	"credential",
	"credentials",
] as const;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
	/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}/,
	/\bAIza[0-9A-Za-z_-]{16,}/,
	/\bgh[pousr]_[A-Za-z0-9]{16,}/,
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
	/^\s*Bearer\s+\S+/i,
];

function normalizeKeyForSecretCheck(key: string): string {
	return key.trim().toLowerCase().replace(/[-_\s]+/g, "");
}

/**
 * Returns true if a property key name represents a secret/credential that must
 * never leave the device in Master Bridge sync payloads.
 */
export function isMasterSyncSecretKey(key: string): boolean {
	if (!key || typeof key !== "string") return false;
	if (isSecretKey(key) || RETIRED_VOICE_KEY_SET.has(key)) {
		return true;
	}
	const normalized = normalizeKeyForSecretCheck(key);
	if (!normalized) return false;
	if (EXACT_SECRET_KEY_NORMALIZED.has(normalized)) {
		return true;
	}
	for (const suffix of SECRET_KEY_SUFFIXES_NORMALIZED) {
		if (normalized.endsWith(suffix)) {
			return true;
		}
	}
	return false;
}

/**
 * Returns true if a string value looks like a raw credential (API key, OAuth
 * token, PEM private key, Bearer header, etc.).
 */
export function isMasterSyncSecretValue(value: unknown): boolean {
	if (typeof value !== "string") return false;
	for (const pattern of SECRET_VALUE_PATTERNS) {
		if (pattern.test(value)) {
			return true;
		}
	}
	return false;
}

function stripSecretsInternal(
	value: unknown,
	seen: WeakSet<object>,
): unknown {
	if (value === null || value === undefined) {
		return value;
	}
	if (typeof value === "string") {
		return isMasterSyncSecretValue(value) ? undefined : value;
	}
	if (typeof value !== "object") {
		return value;
	}
	if (seen.has(value)) {
		return undefined;
	}
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			const out: unknown[] = [];
			for (const item of value) {
				if (isMasterSyncSecretValue(item)) continue;
				const cleaned = stripSecretsInternal(item, seen);
				if (cleaned !== undefined) {
					out.push(cleaned);
				}
			}
			return out;
		}
		const out: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(
			value as Record<string, unknown>,
		)) {
			if (isMasterSyncSecretKey(key)) continue;
			if (isMasterSyncSecretValue(entry)) continue;
			const cleaned = stripSecretsInternal(entry, seen);
			if (cleaned !== undefined) {
				out[key] = cleaned;
			}
		}
		return out;
	} finally {
		seen.delete(value);
	}
}

/**
 * Fail-closed deep secret stripper for Master Bridge sync payloads.
 * Removes all `SECRET_KEYS`, nested secret-named fields, and credential-shaped
 * string values without mutating the input.
 */
export function stripSecretsForMasterSync<T>(payload: T): T {
	return stripSecretsInternal(payload, new WeakSet<object>()) as T;
}

// ---------------------------------------------------------------------------
// Offline-First Local Cache
// ---------------------------------------------------------------------------

export const MASTER_STATE_CACHE_KEY_PREFIX = "naia-master-state-cache-v1:";

const PLACEHOLDER_MASTER_BRIDGE_IDS = new Set([
	"default",
	"local-master-bridge",
	"local",
]);

export function isPlaceholderMasterBridgeId(bridgeId: string): boolean {
	return PLACEHOLDER_MASTER_BRIDGE_IDS.has(bridgeId.trim());
}

let nextMasterCacheWriteSeq = 0;
const lastWriteSeqByStorageAndKey = new WeakMap<
	KeyValueStorage,
	Map<string, number>
>();

interface SharedCanonicalAliasEntry {
	bridgeId: string;
	generation: number;
	hasCommitted: boolean;
	persistedSnapshot: string | null;
	listeners: Set<(bridgeId: string, source?: symbol) => void>;
}

const sharedCanonicalAliasesByStorage = new WeakMap<
	KeyValueStorage,
	Map<string, SharedCanonicalAliasEntry>
>();
const fallbackSharedCanonicalAliases = new Map<
	string,
	SharedCanonicalAliasEntry
>();

function getSharedCanonicalAliasEntry(
	storage: KeyValueStorage | null,
	aliasKey: string,
	createInitial: () => {
		bridgeId: string;
		persistedSnapshot: string | null;
	},
): SharedCanonicalAliasEntry {
	let byKey: Map<string, SharedCanonicalAliasEntry>;
	if (storage) {
		let existingMap = sharedCanonicalAliasesByStorage.get(storage);
		if (!existingMap) {
			existingMap = new Map<string, SharedCanonicalAliasEntry>();
			sharedCanonicalAliasesByStorage.set(storage, existingMap);
		}
		byKey = existingMap;
	} else {
		byKey = fallbackSharedCanonicalAliases;
	}
	let entry = byKey.get(aliasKey);
	if (!entry) {
		const initial = createInitial();
		entry = {
			bridgeId: initial.bridgeId,
			generation: 0,
			hasCommitted: false,
			persistedSnapshot: initial.persistedSnapshot,
			listeners: new Set(),
		};
		byKey.set(aliasKey, entry);
	}
	return entry;
}

function areCacheRecordVersionsEqual(
	a: MasterStateCacheRecord | null,
	b: MasterStateCacheRecord | null,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.bridgeId === b.bridgeId &&
		a.masterEpoch === b.masterEpoch &&
		a.stateRev === b.stateRev &&
		a.updatedAt === b.updatedAt &&
		a.cachedAt === b.cachedAt
	);
}

function defaultStorage(): KeyValueStorage | null {
	try {
		if (typeof localStorage !== "undefined") {
			return localStorage;
		}
	} catch {
		// ignore privacy/storage restriction
	}
	return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class MasterStateLocalCache {
	private readonly storage: KeyValueStorage | null;

	constructor(storage?: KeyValueStorage | null) {
		this.storage = storage === undefined ? defaultStorage() : storage;
	}

	getStorageRef(): KeyValueStorage | null {
		return this.storage;
	}

	keyFor(bridgeId: string): string {
		const id = bridgeId.trim() || "default";
		return `${MASTER_STATE_CACHE_KEY_PREFIX}${id}`;
	}

	aliasKeyFor(aliasScope: string): string {
		return `${MASTER_STATE_CACHE_KEY_PREFIX}alias:${aliasScope.trim() || "default"}`;
	}

	tryReadCanonicalBridgeId(
		aliasScope: string,
	): { ok: true; value: string | null } | { ok: false } {
		if (!this.storage) return { ok: true, value: null };
		try {
			const raw = this.storage.getItem(this.aliasKeyFor(aliasScope));
			const trimmed = typeof raw === "string" ? raw.trim() : "";
			return { ok: true, value: trimmed.length > 0 ? trimmed : null };
		} catch {
			return { ok: false };
		}
	}

	readCanonicalBridgeId(aliasScope: string): string | null {
		const r = this.tryReadCanonicalBridgeId(aliasScope);
		return r.ok ? r.value : null;
	}

	writeCanonicalBridgeId(
		aliasScope: string,
		canonicalBridgeId: string,
	): boolean {
		if (!this.storage) return false;
		const trimmed = canonicalBridgeId.trim();
		if (!trimmed) return false;
		const key = this.aliasKeyFor(aliasScope);
		try {
			this.storage.setItem(key, trimmed);
			return this.storage.getItem(key)?.trim() === trimmed;
		} catch {
			return false;
		}
	}

	clearCanonicalBridgeId(aliasScope: string): boolean {
		if (!this.storage) return false;
		const key = this.aliasKeyFor(aliasScope);
		try {
			this.storage.removeItem(key);
			return this.storage.getItem(key) === null;
		} catch {
			return false;
		}
	}

	read(bridgeId: string): MasterStateCacheRecord | null {
		if (!this.storage) return null;
		try {
			const raw = this.storage.getItem(this.keyFor(bridgeId));
			if (!raw) return null;
			const parsed = JSON.parse(raw) as unknown;
			if (!isPlainObject(parsed)) return null;
			const resolvedBridgeId =
				typeof parsed.bridgeId === "string" && parsed.bridgeId.trim()
					? parsed.bridgeId.trim()
					: bridgeId.trim() || "default";
			const masterEpoch =
				typeof parsed.masterEpoch === "number" &&
				Number.isFinite(parsed.masterEpoch)
					? parsed.masterEpoch
					: 0;
			const stateRev =
				typeof parsed.stateRev === "number" && Number.isFinite(parsed.stateRev)
					? parsed.stateRev
					: 0;
			const domains: Partial<Record<MasterStateDomain, unknown>> = {};
			if (isPlainObject(parsed.domains)) {
				for (const d of MASTER_STATE_DOMAINS) {
					if (d in parsed.domains) {
						domains[d] = parsed.domains[d];
					}
				}
			}
			return {
				bridgeId: resolvedBridgeId,
				masterEpoch,
				stateRev,
				domains,
				updatedAt:
					typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
				cachedAt: typeof parsed.cachedAt === "string" ? parsed.cachedAt : "",
			};
		} catch {
			return null;
		}
	}

	private recordWriteSeq(key: string): void {
		if (!this.storage) return;
		nextMasterCacheWriteSeq += 1;
		let byKey = lastWriteSeqByStorageAndKey.get(this.storage);
		if (!byKey) {
			byKey = new Map<string, number>();
			lastWriteSeqByStorageAndKey.set(this.storage, byKey);
		}
		byKey.set(key, nextMasterCacheWriteSeq);
	}

	getGlobalWriteSeq(): number {
		return nextMasterCacheWriteSeq;
	}

	getKeyWriteSeq(bridgeId: string): number {
		if (!this.storage) return 0;
		return (
			lastWriteSeqByStorageAndKey.get(this.storage)?.get(this.keyFor(bridgeId)) ??
			0
		);
	}

	write(record: MasterStateCacheRecord): void {
		if (!this.storage) return;
		const key = this.keyFor(record.bridgeId);
		try {
			this.storage.setItem(key, JSON.stringify(record));
			this.recordWriteSeq(key);
		} catch {
			// ignore storage quota/privacy errors
		}
	}

	clear(bridgeId: string): void {
		if (!this.storage) return;
		const key = this.keyFor(bridgeId);
		try {
			this.storage.removeItem(key);
			this.recordWriteSeq(key);
		} catch {
			// ignore
		}
	}
}

// ---------------------------------------------------------------------------
// Response Helpers
// ---------------------------------------------------------------------------

function extractErrorField(body: unknown): {
	error?: string;
	message?: string;
} {
	if (!isPlainObject(body)) return {};
	return {
		error: typeof body.error === "string" ? body.error : undefined,
		message: typeof body.message === "string" ? body.message : undefined,
	};
}

function asNumber(value: unknown, fallback = 0): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

// ---------------------------------------------------------------------------
// MasterBridgeSyncClient
// ---------------------------------------------------------------------------

export interface MasterBridgeSyncClientOptions {
	transport: MasterBridgeRpcTransport;
	bridgeId: string;
	deviceId: string;
	cache?: MasterStateLocalCache;
	storage?: KeyValueStorage | null;
	cacheAliasScope?: string;
	now?: () => Date;
	shouldCommitCache?: () => boolean;
}

export interface PullSnapshotOptions {
	signal?: AbortSignal;
	forceFull?: boolean;
	shouldCommit?: () => boolean;
	expectedBridgeId?: string;
	canonicalChangeSource?: symbol;
	expectedAliasGen?: number;
}

export class MasterBridgeSyncClient {
	readonly bridgeId: string;
	readonly deviceId: string;
	private readonly transport: MasterBridgeRpcTransport;
	private readonly cache: MasterStateLocalCache;
	private readonly cacheAliasKey: string;
	private readonly canPersistAlias: boolean;
	private readonly now: () => Date;
	private readonly shouldCommitCache?: () => boolean;

	private cacheBridgeId: string;
	private localCanonicalGeneration = 0;
	private status: MasterSyncStatus = "idle";
	private lastCompatibility: MasterStateCompatibilityResult | null = null;
	private lastConflict: MasterConflictInfo | null = null;
	private readonly canonicalBridgeIdListeners = new Set<
		(bridgeId: string, source?: symbol) => void
	>();

	constructor(options: MasterBridgeSyncClientOptions) {
		this.transport = options.transport;
		this.bridgeId = options.bridgeId.trim() || "default";
		this.deviceId = options.deviceId.trim() || "unknown-device";
		this.cache =
			options.cache ?? new MasterStateLocalCache(options.storage);
		this.cacheAliasKey =
			options.cacheAliasScope?.trim() ||
			(isPlaceholderMasterBridgeId(this.bridgeId) && options.transport.targetKey
				? `target:${options.transport.targetKey}`
				: this.bridgeId);
		this.canPersistAlias =
			Boolean(options.cacheAliasScope?.trim()) ||
			isPlaceholderMasterBridgeId(this.bridgeId);
		this.cacheBridgeId = this.cacheAliasKey;
		if (this.canPersistAlias) {
			const isTargetScoped = this.cacheAliasKey !== this.bridgeId;
			const shared = this.getSharedAliasEntry();
			if (
				shared?.bridgeId &&
				(!isTargetScoped || !isPlaceholderMasterBridgeId(shared.bridgeId))
			) {
				this.cacheBridgeId = shared.bridgeId;
			}
		}
		this.now = options.now ?? (() => new Date());
		this.shouldCommitCache = options.shouldCommitCache;
	}

	private getSharedAliasEntry(): SharedCanonicalAliasEntry | null {
		if (!this.canPersistAlias) return null;
		const isTargetScoped = this.cacheAliasKey !== this.bridgeId;
		return getSharedCanonicalAliasEntry(
			this.cache.getStorageRef(),
			this.cacheAliasKey,
			() => {
				const persistedRead = this.cache.tryReadCanonicalBridgeId(
					this.cacheAliasKey,
				);
				const persisted = persistedRead.ok ? persistedRead.value : null;
				const initialBridgeId =
					persisted &&
					(!isTargetScoped || !isPlaceholderMasterBridgeId(persisted))
						? persisted
						: this.cacheAliasKey;
				return {
					bridgeId: initialBridgeId,
					persistedSnapshot: persisted,
				};
			},
		);
	}

	getCanonicalGeneration(): number {
		if (this.canPersistAlias) {
			this.getCanonicalBridgeId();
			return (
				this.getSharedAliasEntry()?.generation ?? this.localCanonicalGeneration
			);
		}
		return this.localCanonicalGeneration;
	}

	getCanonicalBridgeId(): string {
		if (this.canPersistAlias) {
			const isTargetScoped = this.cacheAliasKey !== this.bridgeId;
			const shared = this.getSharedAliasEntry();
			const persistedRead = this.cache.tryReadCanonicalBridgeId(
				this.cacheAliasKey,
			);
			if (!persistedRead.ok) {
				if (
					shared?.bridgeId &&
					(!isTargetScoped || !isPlaceholderMasterBridgeId(shared.bridgeId))
				) {
					this.cacheBridgeId = shared.bridgeId;
				}
				return this.cacheBridgeId;
			}
			const persisted = persistedRead.value;
			if (shared) {
				if (persisted !== shared.persistedSnapshot) {
					if (
						persisted &&
						(!isTargetScoped || !isPlaceholderMasterBridgeId(persisted))
					) {
						const changed = shared.bridgeId !== persisted;
						shared.bridgeId = persisted;
						shared.persistedSnapshot = persisted;
						this.cacheBridgeId = persisted;
						if (changed) {
							shared.generation += 1;
						}
					} else if (persisted === null) {
						const changed = shared.bridgeId !== this.cacheAliasKey;
						shared.hasCommitted = false;
						shared.persistedSnapshot = null;
						shared.bridgeId = this.cacheAliasKey;
						this.cacheBridgeId = this.cacheAliasKey;
						if (changed) {
							shared.generation += 1;
						}
					} else if (
						shared.bridgeId &&
						(!isTargetScoped || !isPlaceholderMasterBridgeId(shared.bridgeId))
					) {
						this.cacheBridgeId = shared.bridgeId;
					}
				} else if (
					shared.bridgeId &&
					(!isTargetScoped || !isPlaceholderMasterBridgeId(shared.bridgeId))
				) {
					this.cacheBridgeId = shared.bridgeId;
				}
			} else if (
				persisted &&
				(!isTargetScoped || !isPlaceholderMasterBridgeId(persisted))
			) {
				this.cacheBridgeId = persisted;
			}
		}
		return this.cacheBridgeId;
	}

	subscribeCanonicalBridgeId(
		listener: (bridgeId: string, source?: symbol) => void,
	): () => void {
		const shared = this.getSharedAliasEntry();
		if (shared) {
			shared.listeners.add(listener);
			return () => {
				shared.listeners.delete(listener);
			};
		}
		this.canonicalBridgeIdListeners.add(listener);
		return () => {
			this.canonicalBridgeIdListeners.delete(listener);
		};
	}

	private adoptCanonicalBridgeId(
		rawBridgeId: unknown,
		fallbackBridgeId?: string,
	): string {
		if (typeof rawBridgeId === "string") {
			const trimmed = rawBridgeId.trim();
			if (trimmed.length > 0) {
				if (
					isPlaceholderMasterBridgeId(trimmed) &&
					this.cacheAliasKey !== this.bridgeId
				) {
					return this.cacheAliasKey;
				}
				return trimmed;
			}
		}
		return fallbackBridgeId ?? this.getCanonicalBridgeId();
	}

	private commitCanonicalBridgeId(
		canonicalBridgeId: string,
		source?: symbol,
	): void {
		const prevLocal = this.cacheBridgeId;
		this.cacheBridgeId = canonicalBridgeId;
		if (this.canPersistAlias) {
			const shared = this.getSharedAliasEntry();
			const persistedOk =
				canonicalBridgeId !== this.cacheAliasKey
					? this.cache.writeCanonicalBridgeId(
							this.cacheAliasKey,
							canonicalBridgeId,
						)
					: this.cache.clearCanonicalBridgeId(this.cacheAliasKey);
			if (shared) {
				const prevShared = shared.bridgeId;
				const changed =
					canonicalBridgeId !== prevShared || canonicalBridgeId !== prevLocal;
				shared.bridgeId = canonicalBridgeId;
				shared.hasCommitted = true;
				if (persistedOk) {
					shared.persistedSnapshot =
						canonicalBridgeId !== this.cacheAliasKey ? canonicalBridgeId : null;
				} else {
					const afterRead = this.cache.tryReadCanonicalBridgeId(
						this.cacheAliasKey,
					);
					if (afterRead.ok) {
						shared.persistedSnapshot = afterRead.value;
					}
				}
				if (changed) {
					shared.generation += 1;
					for (const listener of shared.listeners) {
						try {
							listener(canonicalBridgeId, source);
						} catch {
							// Listener errors must never break sync execution
						}
					}
				}
			}
			return;
		}
		if (canonicalBridgeId !== prevLocal) {
			this.localCanonicalGeneration += 1;
			for (const listener of this.canonicalBridgeIdListeners) {
				try {
					listener(canonicalBridgeId, source);
				} catch {
					// Listener errors must never break sync execution
				}
			}
		}
	}

	getStatus(): MasterSyncStatus {
		return this.status;
	}

	getCachedState(): MasterStateCacheRecord | null {
		return this.cache.read(this.getCanonicalBridgeId());
	}

	getLastCompatibility(): MasterStateCompatibilityResult | null {
		return this.lastCompatibility;
	}

	getLastConflict(): MasterConflictInfo | null {
		return this.lastConflict;
	}

	private didCacheChangeDuringRequest(
		bridgeId: string,
		startCached: MasterStateCacheRecord | null,
		latestCached: MasterStateCacheRecord | null,
		startWriteSeq: number,
		baselineBridgeId = this.cacheBridgeId,
	): boolean {
		if (this.cache.getKeyWriteSeq(bridgeId) > startWriteSeq) {
			return true;
		}
		return (
			this.cache.keyFor(bridgeId) === this.cache.keyFor(baselineBridgeId) &&
			!areCacheRecordVersionsEqual(startCached, latestCached)
		);
	}

	/**
	 * Queries `GET /v1/master-state/meta` and verifies that the Master Bridge
	 * protocol and schema versions match this shell build.
	 * On mismatch, transitions status to `"version_mismatch"` and blocks
	 * mutating pushes fail-closed.
	 */
	async checkCompatibility(opts?: {
		signal?: AbortSignal;
	}): Promise<MasterStateCompatibilityResult> {
		const startAliasGen = this.getCanonicalGeneration();
		const startBridgeId = this.getCanonicalBridgeId();
		const res = await this.executeRequest({
			method: "GET",
			path: "/v1/master-state/meta",
			signal: opts?.signal,
		});
		if (opts?.signal?.aborted) {
			throw new MasterSyncError(
				"transport_error",
				"Master compatibility check aborted",
				{ retryable: true },
			);
		}
		if (
			this.getCanonicalGeneration() !== startAliasGen ||
			(this.shouldCommitCache && !this.shouldCommitCache())
		) {
			throw new MasterSyncError(
				"stale_master_epoch",
				"Master bridge identity changed while checking compatibility",
				{ retryable: true },
			);
		}
		this.throwOnCommonAuthOrLeaseErrors(res);
		if (res.status < 200 || res.status >= 300) {
			const { error, message } = extractErrorField(res.body);
			throw new MasterSyncError(
				"http_error",
				message ?? error ?? `Master state meta failed with HTTP ${res.status}`,
				{ status: res.status },
			);
		}
		const raw = isPlainObject(res.body) ? res.body : {};
		const protocolVersion = asNumber(raw.protocolVersion, -1);
		const schemaVersion = asNumber(raw.schemaVersion, -1);
		const domains: Partial<Record<MasterStateDomain, MasterStateDomainMeta>> =
			{};
		if (isPlainObject(raw.domains)) {
			for (const d of MASTER_STATE_DOMAINS) {
				const entry = raw.domains[d];
				if (isPlainObject(entry)) {
					domains[d] = {
						rev: asNumber(entry.rev, 0),
						updatedAt: asString(entry.updatedAt),
					};
				}
			}
		}
		const canonicalBridgeId = this.adoptCanonicalBridgeId(
			raw.bridgeId,
			startBridgeId,
		);
		const meta: MasterStateMeta = {
			protocolVersion,
			schemaVersion,
			bridgeId: canonicalBridgeId,
			role: asString(raw.role, "master"),
			masterEpoch: asNumber(raw.masterEpoch, 0),
			stateRev: asNumber(raw.stateRev, 0),
			domains,
			updatedAt: asString(raw.updatedAt),
		};
		const canCommit =
			!opts?.signal?.aborted &&
			this.getCanonicalGeneration() === startAliasGen &&
			(!this.shouldCommitCache || this.shouldCommitCache());
		if (
			canCommit &&
			typeof raw.bridgeId === "string" &&
			raw.bridgeId.trim().length > 0
		) {
			this.commitCanonicalBridgeId(canonicalBridgeId);
		}

		const protocolMatch =
			protocolVersion === SUPPORTED_STATE_PROTOCOL_VERSION;
		const schemaMatch = schemaVersion === SUPPORTED_STATE_SCHEMA_VERSION;
		const compatible = protocolMatch && schemaMatch;

		const reasons: string[] = [];
		if (!protocolMatch) {
			reasons.push(
				`protocolVersion mismatch (bridge=${protocolVersion}, shell=${SUPPORTED_STATE_PROTOCOL_VERSION})`,
			);
		}
		if (!schemaMatch) {
			reasons.push(
				`schemaVersion mismatch (bridge=${schemaVersion}, shell=${SUPPORTED_STATE_SCHEMA_VERSION})`,
			);
		}

		const result: MasterStateCompatibilityResult = {
			compatible,
			protocolVersion,
			schemaVersion,
			expectedProtocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
			expectedSchemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
			...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
			meta,
		};
		if (canCommit) {
			this.lastCompatibility = result;

			if (!compatible) {
				this.status = "version_mismatch";
			} else if (this.status === "version_mismatch") {
				this.status = "idle";
			}
		}
		return result;
	}

	/**
	 * Pulls Master Bridge state snapshot (`GET /v1/master-state/snapshot`) using
	 * `sinceRev` from local cache. Falls back cleanly to `"offline_cached"` when
	 * the bridge is unreachable and a local cache exists.
	 */
	async pullSnapshot(
		domains?: readonly MasterStateDomain[],
		opts?: PullSnapshotOptions,
	): Promise<MasterStateSnapshotResult> {
		const startAliasGen =
			opts?.expectedAliasGen ?? this.getCanonicalGeneration();
		const canCommit = (): boolean =>
			!opts?.signal?.aborted &&
			this.getCanonicalGeneration() === startAliasGen &&
			(!opts?.shouldCommit || opts.shouldCommit()) &&
			(!this.shouldCommitCache || this.shouldCommitCache());
		const startWriteSeq = this.cache.getGlobalWriteSeq();
		const lookupBridgeId =
			opts?.expectedBridgeId?.trim() || this.getCanonicalBridgeId();
		const cached = this.cache.read(lookupBridgeId);
		const requestedDomains =
			domains && domains.length > 0 ? domains : MASTER_STATE_DOMAINS;
		const allRequestedDomainsCached = (
			rec: MasterStateCacheRecord | null,
		): boolean =>
			rec !== null &&
			requestedDomains.every((d) =>
				Object.prototype.hasOwnProperty.call(rec.domains, d),
			);
		const query = new URLSearchParams({
			domains: requestedDomains.join(","),
		});
		if (
			!opts?.forceFull &&
			(cached === null || allRequestedDomainsCached(cached))
		) {
			query.set("sinceRev", String(cached?.stateRev ?? 0));
		}

		let res: MasterBridgeRpcResponse;
		try {
			res = await this.executeRequest({
				method: "GET",
				path: `/v1/master-state/snapshot?${query.toString()}`,
				signal: opts?.signal,
			});
		} catch (err) {
			if (err instanceof MobileLoopbackBlockedError) {
				throw err;
			}
			const latestOfflineCached =
				this.cache.read(lookupBridgeId) ??
				(cached && cached.bridgeId === lookupBridgeId ? cached : null);
			if (!canCommit()) {
				return {
					status: "idle",
					unchanged: true,
					fromCache: false,
					bridgeId: latestOfflineCached?.bridgeId ?? lookupBridgeId,
					masterEpoch: latestOfflineCached?.masterEpoch ?? 0,
					stateRev: latestOfflineCached?.stateRev ?? 0,
					domains: {},
					updatedAt: latestOfflineCached?.updatedAt ?? "",
				};
			}
			if (latestOfflineCached) {
				this.status = "offline_cached";
				return {
					status: "offline_cached",
					unchanged: true,
					fromCache: true,
					bridgeId: latestOfflineCached.bridgeId,
					masterEpoch: latestOfflineCached.masterEpoch,
					stateRev: latestOfflineCached.stateRev,
					domains: { ...latestOfflineCached.domains },
					updatedAt: latestOfflineCached.updatedAt,
					cachedAt: latestOfflineCached.cachedAt,
				};
			}
			throw err;
		}

		if (!canCommit()) {
			return {
				status: "idle",
				unchanged: true,
				fromCache: false,
				bridgeId: cached?.bridgeId ?? lookupBridgeId,
				masterEpoch: cached?.masterEpoch ?? 0,
				stateRev: cached?.stateRev ?? 0,
				domains: {},
				updatedAt: cached?.updatedAt ?? "",
			};
		}

		this.throwOnCommonAuthOrLeaseErrors(res);
		if (res.status < 200 || res.status >= 300) {
			const { error, message } = extractErrorField(res.body);
			throw new MasterSyncError(
				"http_error",
				message ??
					error ??
					`Master state snapshot failed with HTTP ${res.status}`,
				{ status: res.status },
			);
		}

		const raw = isPlainObject(res.body) ? res.body : {};
		if (
			(typeof raw.protocolVersion === "number" &&
				raw.protocolVersion !== SUPPORTED_STATE_PROTOCOL_VERSION) ||
			(typeof raw.schemaVersion === "number" &&
				raw.schemaVersion !== SUPPORTED_STATE_SCHEMA_VERSION)
		) {
			this.status = "version_mismatch";
			throw new MasterSyncError(
				"version_mismatch",
				`Incompatible master-state snapshot version (protocol=${String(raw.protocolVersion)}, schema=${String(raw.schemaVersion)})`,
			);
		}

		const nowIso = this.now().toISOString();
		const bridgeId = this.adoptCanonicalBridgeId(raw.bridgeId);
		const masterEpoch = asNumber(raw.masterEpoch, cached?.masterEpoch ?? 0);
		const stateRev = asNumber(raw.stateRev, cached?.stateRev ?? 0);
		const updatedAt = asString(raw.updatedAt, cached?.updatedAt ?? nowIso);
		const unchanged = raw.unchanged === true;

		const latestCached = this.cache.read(bridgeId);
		const cacheChangedDuringRequest = this.didCacheChangeDuringRequest(
			bridgeId,
			cached,
			latestCached,
			startWriteSeq,
			lookupBridgeId,
		);
		if (
			cacheChangedDuringRequest &&
			isMasterStateSuperseded(latestCached, masterEpoch, stateRev)
		) {
			return {
				status: "idle",
				unchanged: true,
				fromCache: false,
				bridgeId: latestCached!.bridgeId,
				masterEpoch: latestCached!.masterEpoch,
				stateRev: latestCached!.stateRev,
				domains: {},
				updatedAt: latestCached!.updatedAt,
			};
		}

		const baseCached =
			latestCached ?? (cached && cached.bridgeId === bridgeId ? cached : null);
		const sameEpochAsCache =
			baseCached !== null && baseCached.masterEpoch === masterEpoch;
		if (unchanged) {
			if (
				baseCached &&
				sameEpochAsCache &&
				baseCached.stateRev === stateRev &&
				allRequestedDomainsCached(baseCached)
			) {
				if (!canCommit()) {
					return {
						status: "idle",
						unchanged: true,
						fromCache: false,
						bridgeId,
						masterEpoch,
						stateRev,
						domains: {},
						updatedAt,
					};
				}
				this.commitCanonicalBridgeId(bridgeId, opts?.canonicalChangeSource);
				const refreshed: MasterStateCacheRecord = {
					bridgeId,
					masterEpoch,
					stateRev,
					domains: { ...baseCached.domains },
					updatedAt,
					cachedAt: nowIso,
				};
				this.cache.write(refreshed);
				this.status = "synced";
				return {
					status: "synced",
					unchanged: true,
					fromCache: true,
					bridgeId: refreshed.bridgeId,
					masterEpoch: refreshed.masterEpoch,
					stateRev: refreshed.stateRev,
					domains: { ...refreshed.domains },
					updatedAt: refreshed.updatedAt,
					cachedAt: refreshed.cachedAt,
				};
			}
			if (!opts?.forceFull) {
				if (!canCommit()) {
					return {
						status: "idle",
						unchanged: true,
						fromCache: false,
						bridgeId,
						masterEpoch,
						stateRev,
						domains: {},
						updatedAt,
					};
				}
				this.commitCanonicalBridgeId(bridgeId, opts?.canonicalChangeSource);
				return this.pullSnapshot(domains, {
					...opts,
					forceFull: true,
					expectedBridgeId: bridgeId,
					expectedAliasGen: this.getCanonicalGeneration(),
				});
			}
			if (!canCommit()) {
				return {
					status: "idle",
					unchanged: true,
					fromCache: false,
					bridgeId,
					masterEpoch,
					stateRev,
					domains: {},
					updatedAt,
				};
			}
			this.commitCanonicalBridgeId(bridgeId, opts?.canonicalChangeSource);
			const emptyEpochRecord: MasterStateCacheRecord = {
				bridgeId,
				masterEpoch,
				stateRev,
				domains: {},
				updatedAt,
				cachedAt: nowIso,
			};
			this.cache.write(emptyEpochRecord);
			this.status = "synced";
			return {
				status: "synced",
				unchanged: true,
				fromCache: false,
				bridgeId: emptyEpochRecord.bridgeId,
				masterEpoch: emptyEpochRecord.masterEpoch,
				stateRev: emptyEpochRecord.stateRev,
				domains: {},
				updatedAt: emptyEpochRecord.updatedAt,
				cachedAt: emptyEpochRecord.cachedAt,
			};
		}

		const mergedDomains: Partial<Record<MasterStateDomain, unknown>> =
			sameEpochAsCache && baseCached!.stateRev === stateRev
				? { ...baseCached!.domains }
				: {};
		if (isPlainObject(raw.data)) {
			for (const d of MASTER_STATE_DOMAINS) {
				if (d in raw.data) {
					mergedDomains[d] = raw.data[d];
				}
			}
		}

		if (!canCommit()) {
			return {
				status: "idle",
				unchanged: false,
				fromCache: false,
				bridgeId,
				masterEpoch,
				stateRev,
				domains: {},
				updatedAt,
			};
		}

		this.commitCanonicalBridgeId(bridgeId, opts?.canonicalChangeSource);
		const nextRecord: MasterStateCacheRecord = {
			bridgeId,
			masterEpoch,
			stateRev,
			domains: mergedDomains,
			updatedAt,
			cachedAt: nowIso,
		};
		this.cache.write(nextRecord);
		this.status = "synced";
		this.lastConflict = null;

		return {
			status: "synced",
			unchanged: false,
			fromCache: false,
			bridgeId: nextRecord.bridgeId,
			masterEpoch: nextRecord.masterEpoch,
			stateRev: nextRecord.stateRev,
			domains: { ...nextRecord.domains },
			updatedAt: nextRecord.updatedAt,
			cachedAt: nextRecord.cachedAt,
		};
	}

	/**
	 * Pushes a secret-stripped domain patch to `POST /v1/master-state/patch`.
	 */
	async pushDomainPatch(
		domain: MasterStateDomain,
		payload: unknown,
		options?: {
			conflictPolicy?: MasterConflictPolicy;
			baseRev?: number;
			masterEpoch?: number;
			signal?: AbortSignal;
		},
	): Promise<MasterStatePatchResult> {
		if (
			this.status === "version_mismatch" ||
			(this.lastCompatibility !== null && !this.lastCompatibility.compatible)
		) {
			throw new MasterSyncError(
				"version_mismatch",
				this.lastCompatibility?.reason ??
					"Cannot push Master Bridge patch while protocol/schema version is incompatible",
			);
		}

		const sanitizedPayload = stripSecretsForMasterSync(payload);
		const startAliasGen = this.getCanonicalGeneration();
		const startBridgeId = this.getCanonicalBridgeId();
		const startWriteSeq = this.cache.getGlobalWriteSeq();
		const cached = this.cache.read(startBridgeId);
		const baseRev = options?.baseRev ?? cached?.stateRev ?? 0;
		const masterEpoch = options?.masterEpoch ?? cached?.masterEpoch ?? 0;
		const conflictPolicy: MasterConflictPolicy =
			options?.conflictPolicy ?? "reject";

		const res = await this.executeRequest({
			method: "POST",
			path: "/v1/master-state/patch",
			body: {
				baseRev,
				masterEpoch,
				deviceId: this.deviceId,
				domain,
				payload: sanitizedPayload,
				conflictPolicy,
			},
			signal: options?.signal,
		});

		if (
			options?.signal?.aborted ||
			this.getCanonicalGeneration() !== startAliasGen ||
			(this.shouldCommitCache && !this.shouldCommitCache())
		) {
			return {
				ok: false,
				status: "idle",
				domain,
				errorCode: "canonical_bridge_changed",
				retryable: false,
			};
		}

		const raw = isPlainObject(res.body) ? res.body : {};
		const { error, message } = extractErrorField(raw);

		if (res.status === 403 || error === "device_revoked") {
			throw new MasterSyncError(
				"device_revoked",
				message ?? "This device pairing has been revoked. Please re-pair.",
				{ status: 403, retryable: false, details: raw },
			);
		}

		if (res.status === 503 || error === "master_lease_expired") {
			this.status = "master_fenced";
			return {
				ok: false,
				status: "master_fenced",
				domain,
				errorCode: "master_lease_expired",
				retryable: true,
			};
		}

		if (res.status === 409) {
			const errorCode: "state_conflict" | "stale_master_epoch" =
				error === "stale_master_epoch"
					? "stale_master_epoch"
					: "state_conflict";
			const currentRev =
				typeof raw.currentRev === "number" ? raw.currentRev : undefined;
			const currentMasterEpoch =
				typeof raw.currentMasterEpoch === "number"
					? raw.currentMasterEpoch
					: undefined;
			const currentPayload =
				"currentPayload" in raw ? raw.currentPayload : undefined;
			this.status = "conflict";
			this.lastConflict = {
				domain,
				errorCode,
				localPayload: sanitizedPayload,
				currentRev,
				currentMasterEpoch,
				currentPayload,
				detectedAt: this.now().toISOString(),
			};
			// Server-reported 409 conflicts are marked retryable: false so callers
			// never blind-retry the stale payload; higher-level same-bridge helpers
			// intentionally perform at most one fresh pull + merge-retry, whereas
			// canonical_bridge_changed is never retried.
			return {
				ok: false,
				status: "conflict",
				domain,
				errorCode,
				currentRev,
				currentMasterEpoch,
				currentPayload,
				retryable: false,
			};
		}

		if (res.status === 400 && error === "secret_field_forbidden") {
			throw new MasterSyncError(
				"secret_field_forbidden",
				message ?? "Master Bridge rejected payload containing forbidden secret field",
				{ status: 400, retryable: false, details: raw },
			);
		}

		if (res.status < 200 || res.status >= 300) {
			throw new MasterSyncError(
				"http_error",
				message ?? error ?? `Master state patch failed with HTTP ${res.status}`,
				{ status: res.status, details: raw },
			);
		}

		if (error === "state_conflict" || error === "stale_master_epoch") {
			throw new MasterSyncError("http_error", message ?? error, {
				status: res.status,
				retryable: false,
				details: raw,
			});
		}

		if (
			options?.signal?.aborted ||
			this.getCanonicalGeneration() !== startAliasGen ||
			(this.shouldCommitCache && !this.shouldCommitCache())
		) {
			return {
				ok: false,
				status: "idle",
				domain,
				errorCode: "canonical_bridge_changed",
				retryable: false,
			};
		}

		const nowIso = this.now().toISOString();
		const nextRev = asNumber(raw.stateRev, baseRev + 1);
		const nextEpoch = asNumber(raw.masterEpoch, masterEpoch);
		const updatedAt = asString(raw.updatedAt, nowIso);
		const conflictBackupPath =
			typeof raw.conflictBackupPath === "string"
				? raw.conflictBackupPath
				: undefined;

		const nextBridgeId = this.adoptCanonicalBridgeId(
			raw.bridgeId,
			startBridgeId,
		);
		const latestCached = this.cache.read(nextBridgeId);
		const supersededByConcurrentWrite =
			this.didCacheChangeDuringRequest(
				nextBridgeId,
				cached,
				latestCached,
				startWriteSeq,
				startBridgeId,
			) && isMasterStateSuperseded(latestCached, nextEpoch, nextRev);
		this.commitCanonicalBridgeId(nextBridgeId);
		if (!supersededByConcurrentWrite) {
			const sameEpochCached =
				latestCached?.masterEpoch === nextEpoch
					? latestCached
					: cached?.bridgeId === nextBridgeId &&
							cached.masterEpoch === nextEpoch
						? cached
						: null;
			const canMergePriorDomains =
				sameEpochCached !== null &&
				sameEpochCached.masterEpoch === nextEpoch &&
				sameEpochCached.stateRev === baseRev &&
				nextRev === baseRev + 1;
			const nextRecord: MasterStateCacheRecord = {
				bridgeId: nextBridgeId,
				masterEpoch: nextEpoch,
				stateRev: nextRev,
				domains: {
					...(canMergePriorDomains ? sameEpochCached.domains : {}),
					[domain]: sanitizedPayload,
				},
				updatedAt,
				cachedAt: nowIso,
			};
			this.cache.write(nextRecord);
		}
		this.status = "synced";
		this.lastConflict = null;

		return {
			ok: true,
			status: "synced",
			domain,
			stateRev: nextRev,
			masterEpoch: nextEpoch,
			updatedAt,
			...(conflictBackupPath ? { conflictBackupPath } : {}),
		};
	}

	/**
	 * Resolves a pending `409` conflict by pulling the latest snapshot from the
	 * Master Bridge and optionally returning the conflicting local payload as a
	 * backup copy.
	 */
	async resolveConflictByRepull(options?: {
		domains?: readonly MasterStateDomain[];
		preserveLocalBackup?: boolean;
		signal?: AbortSignal;
	}): Promise<{
		snapshot: MasterStateSnapshotResult;
		localBackup?: {
			domain: MasterStateDomain;
			payload: unknown;
			detectedAt: string;
		};
	}> {
		const conflict = this.lastConflict;
		const snapshot = await this.pullSnapshot(options?.domains, {
			forceFull: true,
			signal: options?.signal,
		});
		const localBackup =
			options?.preserveLocalBackup && conflict
				? {
						domain: conflict.domain,
						payload: conflict.localPayload,
						detectedAt: conflict.detectedAt,
					}
				: undefined;
		return {
			snapshot,
			...(localBackup ? { localBackup } : {}),
		};
	}

	/**
	 * Lists all paired devices known to the Master Bridge (`GET /v1/master-state/devices`).
	 */
	async listPairedDevices(opts?: {
		signal?: AbortSignal;
	}): Promise<PairedDeviceInfo[]> {
		const res = await this.executeRequest({
			method: "GET",
			path: "/v1/master-state/devices",
			signal: opts?.signal,
		});
		this.throwOnCommonAuthOrLeaseErrors(res);
		if (res.status < 200 || res.status >= 300) {
			const { error, message } = extractErrorField(res.body);
			throw new MasterSyncError(
				"http_error",
				message ??
					error ??
					`Failed to list paired devices (HTTP ${res.status})`,
				{ status: res.status },
			);
		}
		const raw = isPlainObject(res.body) ? res.body : {};
		const list = Array.isArray(raw.devices) ? raw.devices : [];
		return list
			.filter((item): item is Record<string, unknown> => isPlainObject(item))
			.filter((item) => typeof item.tokenId === "string" && item.tokenId.trim().length > 0)
			.map((item) => ({
				tokenId: (item.tokenId as string).trim(),
				...(typeof item.deviceName === "string"
					? { deviceName: item.deviceName }
					: {}),
				...(typeof item.platform === "string"
					? { platform: item.platform }
					: {}),
				...(Array.isArray(item.scopes)
					? {
							scopes: item.scopes.filter(
								(s): s is string => typeof s === "string",
							),
						}
					: {}),
				...(typeof item.createdAt === "string" ||
				typeof item.createdAt === "number"
					? { createdAt: item.createdAt }
					: {}),
				...(typeof item.lastSeenAt === "string" ||
				typeof item.lastSeenAt === "number"
					? { lastSeenAt: item.lastSeenAt }
					: {}),
				...(typeof item.revoked === "boolean" ? { revoked: item.revoked } : {}),
			}));
	}

	/**
	 * Remotely revokes a paired device token (`POST /v1/master-state/devices/:tokenId/revoke`).
	 */
	async revokePairedDevice(
		tokenId: string,
		opts?: { signal?: AbortSignal; expectedCanonicalBridgeId?: string },
	): Promise<RevokePairedDeviceResult> {
		const trimmed = tokenId.trim();
		if (!trimmed) {
			throw new MasterSyncError("http_error", "tokenId is required", {
				status: 400,
			});
		}
		if (
			opts?.expectedCanonicalBridgeId &&
			this.getCanonicalBridgeId() !== opts.expectedCanonicalBridgeId
		) {
			return {
				ok: false,
				tokenId: trimmed,
				revoked: false,
			};
		}
		const res = await this.executeRequest({
			method: "POST",
			path: `/v1/master-state/devices/${encodeURIComponent(trimmed)}/revoke`,
			signal: opts?.signal,
		});
		this.throwOnCommonAuthOrLeaseErrors(res);
		if (res.status < 200 || res.status >= 300) {
			const { error, message } = extractErrorField(res.body);
			throw new MasterSyncError(
				"http_error",
				message ??
					error ??
					`Failed to revoke paired device ${trimmed} (HTTP ${res.status})`,
				{ status: res.status },
			);
		}
		const raw = isPlainObject(res.body) ? res.body : {};
		return {
			ok: raw.ok !== false,
			tokenId: asString(raw.tokenId, trimmed),
			revoked: raw.revoked !== false,
		};
	}

	private async executeRequest(
		req: MasterBridgeRpcRequest,
	): Promise<MasterBridgeRpcResponse> {
		try {
			return await this.transport.request(req);
		} catch (err) {
			if (
				err instanceof MasterSyncError ||
				err instanceof MobileLoopbackBlockedError
			) {
				throw err;
			}
			throw new MasterSyncError(
				"transport_error",
				err instanceof Error ? err.message : String(err),
				{ retryable: true, cause: err },
			);
		}
	}

	private throwOnCommonAuthOrLeaseErrors(res: MasterBridgeRpcResponse): void {
		const raw = isPlainObject(res.body) ? res.body : {};
		const { error, message } = extractErrorField(raw);
		if (res.status === 403 || error === "device_revoked") {
			throw new MasterSyncError(
				"device_revoked",
				message ?? "This device pairing has been revoked. Please re-pair.",
				{ status: 403, retryable: false, details: raw },
			);
		}
		if (res.status === 503 || error === "master_lease_expired") {
			this.status = "master_fenced";
			throw new MasterSyncError(
				"master_lease_expired",
				message ?? "Master Bridge lease expired (fenced); retry once re-elected.",
				{ status: 503, retryable: true, details: raw },
			);
		}
	}
}

// ---------------------------------------------------------------------------
// Local Bridge Transport Factory (HTTP on Desktop/Web, WSS Relay on Mobile)
// ---------------------------------------------------------------------------

export interface CreateLocalBridgeMasterSyncTransportOptions {
	config?: LocalBridgeConfig;
	token?: string | null;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	webSocketFactory?: (url: string) => WebSocket;
	mobilePolicy?: MobileBridgeTransportPolicy;
}

/**
 * Wires `local-bridge-client` (HTTP on desktop/web, `WssRelayTransport` on
 * relay/mobile) into `MasterBridgeRpcTransport` while strictly enforcing
 * `getMobileBridgeTransportPolicy()`.
 */
export function createLocalBridgeMasterSyncTransport(
	options?: CreateLocalBridgeMasterSyncTransportOptions,
): MasterBridgeRpcTransport {
	const initialCfg = options?.config ?? loadLocalBridgeConfig();
	return {
		targetKey: getLocalBridgeTargetKey(initialCfg),
		async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
			const cfg = options?.config ?? loadLocalBridgeConfig();
			const token =
				options?.token !== undefined
					? options.token
					: getLocalBridgeToken(getLocalBridgeTargetKey(cfg));
			const fetchFn = resolveBridgeFetch(options?.fetchImpl ?? fetch, {
				config: cfg,
				token,
				timeoutMs: options?.timeoutMs,
				webSocketFactory: options?.webSocketFactory,
				mobilePolicy: options?.mobilePolicy,
			});
			const baseUrl = cfg.baseUrl.trim().replace(/\/+$/, "") || "http://127.0.0.1:3940";
			const path = req.path.startsWith("/") ? req.path : `/${req.path}`;
			const headers: Record<string, string> = {
				Accept: "application/json",
				...(req.headers ?? {}),
			};
			if (token) {
				headers.Authorization = `Bearer ${token}`;
			}
			let body: BodyInit | undefined;
			if (req.body !== undefined) {
				if (req.body instanceof Uint8Array) {
					if (!headers["Content-Type"] && !headers["content-type"]) {
						headers["Content-Type"] = "application/octet-stream";
					}
					body = req.body as unknown as BodyInit;
				} else if (typeof req.body === "string") {
					body = req.body;
				} else {
					if (!headers["Content-Type"] && !headers["content-type"]) {
						headers["Content-Type"] = "application/json";
					}
					body = JSON.stringify(req.body);
				}
			}
			const res = await fetchFn(`${baseUrl}${path}`, {
				method: req.method,
				headers,
				body,
				signal: req.signal,
			});
			const parsedBody = await res.json().catch(() => undefined);
			return {
				status: res.status,
				body: parsedBody,
			};
		},
	};
}

// ---------------------------------------------------------------------------
// Multi-Device Active Brain Routing Sync (#4)
// ---------------------------------------------------------------------------

function resolveSyncDeviceId(): string {
	try {
		if (typeof localStorage !== "undefined") {
			const key = "naia-master-sync-device-id";
			const existing = localStorage.getItem(key)?.trim();
			if (existing && /^[A-Za-z0-9._-]{1,128}$/.test(existing)) {
				return existing;
			}
			const generated =
				typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
					? `web-${crypto.randomUUID().slice(0, 12)}`
					: `web-${Date.now().toString(36)}`;
			localStorage.setItem(key, generated);
			return generated;
		}
	} catch {
		// ignore storage errors
	}
	return "web-client";
}

function buildBrainRoutingPayload(cfg: LocalBridgeConfig): MasterBrainRouting {
	return {
		bridgeAdapter: cfg.adapter,
		...(cfg.model?.trim() ? { bridgeModel: cfg.model.trim() } : {}),
		...(cfg.reasoningEffort
			? { bridgeReasoningEffort: cfg.reasoningEffort }
			: {}),
		...(cfg.adapter === "local-openai" && cfg.model?.trim()
			? { bridgeLocalOpenAiModel: cfg.model.trim() }
			: {}),
		...(cfg.adapter === "local-openai" && cfg.endpoint?.trim()
			? { bridgeEndpoint: cfg.endpoint.trim() }
			: {}),
		bridgeRoutingUpdatedAt: Date.now(),
	};
}

export function isMasterStateSuperseded(
	current: MasterStateCacheRecord | null,
	incomingEpoch: number,
	incomingRev: number,
): boolean {
	if (!current) return false;
	if (incomingEpoch < current.masterEpoch) return true;
	if (
		incomingEpoch === current.masterEpoch &&
		incomingRev < current.stateRev
	) {
		return true;
	}
	return false;
}

let settingsPushQueue: Promise<unknown> = Promise.resolve();

/**
 * Pushes the active non-secret brain routing tuple (`bridgeAdapter`,
 * `bridgeModel`, `bridgeReasoningEffort`, `bridgeLocalOpenAiModel`) to the
 * Master Bridge `settings` domain so all paired devices converge immediately.
 * Serialized via a module-level queue shared with `pushMasterPersonaSettings`
 * so rapid UI changes never race on `baseRev` with 409 conflicts.
 */
export function pushMasterBrainRouting(
	cfg: LocalBridgeConfig,
	opts?: {
		fetchImpl?: typeof fetch;
		token?: string | null;
		deviceId?: string;
		webSocketFactory?: (url: string) => WebSocket;
	},
): Promise<boolean> {
	const originBridgeCfg: LocalBridgeConfig = { ...cfg };
	const startTargetKey = getLocalBridgeTargetKey(originBridgeCfg);
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startStoredToken = getLocalBridgeToken(startTargetKey);
	const effectiveToken =
		opts?.token !== undefined ? opts.token : startStoredToken;
	if (!effectiveToken) return Promise.resolve(false);
	const isOriginStillCurrent = (): boolean =>
		getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
		getLocalBridgeTokenGeneration() === startTokenGen &&
		(startStoredToken === null ||
			getLocalBridgeToken(startTargetKey) === startStoredToken);

	const run = (): Promise<boolean> =>
		pushMasterBrainRoutingOnce(
			originBridgeCfg,
			effectiveToken,
			isOriginStillCurrent,
			opts,
		);
	const next = settingsPushQueue.then(run, run);
	settingsPushQueue = next.catch(() => false);
	return next;
}

export function resolveActiveMasterBridgeId(
	cfg: Pick<LocalBridgeConfig, "transportMode" | "bridgeId" | "embeddedSidecar">,
	fallback = "default",
): string {
	if (cfg.transportMode === "relay") {
		return cfg.bridgeId?.trim() || fallback;
	}
	if (cfg.embeddedSidecar === false) {
		return fallback;
	}
	return cfg.bridgeId?.trim() || fallback;
}

async function pushMasterBrainRoutingOnce(
	cfg: LocalBridgeConfig,
	token: string,
	isOriginStillCurrent: () => boolean,
	opts?: {
		fetchImpl?: typeof fetch;
		token?: string | null;
		deviceId?: string;
		webSocketFactory?: (url: string) => WebSocket;
	},
): Promise<boolean> {
	if (!isOriginStillCurrent()) return false;
	const bridgeId = resolveActiveMasterBridgeId(cfg);
	const transport = createLocalBridgeMasterSyncTransport({
		config: cfg,
		token,
		fetchImpl: opts?.fetchImpl,
		timeoutMs: 5000,
		webSocketFactory: opts?.webSocketFactory,
	});
	const client = new MasterBridgeSyncClient({
		transport,
		bridgeId,
		deviceId: opts?.deviceId ?? resolveSyncDeviceId(),
		shouldCommitCache: isOriginStillCurrent,
	});

	const routingPatch = buildBrainRoutingPayload(cfg);
	const applyMergedSettings = (existing: unknown): Record<string, unknown> => {
		const base = isPlainObject(existing) ? { ...existing } : {};
		delete base.bridgeModel;
		delete base.bridgeReasoningEffort;
		delete base.bridgeEndpoint;
		if (cfg.adapter === "local-openai") {
			delete base.bridgeLocalOpenAiModel;
		}
		return {
			...base,
			...routingPatch,
		};
	};

	try {
		if (!isOriginStillCurrent()) return false;
		const snap = await client.pullSnapshot(["settings"], {
			forceFull: true,
			shouldCommit: isOriginStillCurrent,
		});
		if (!isOriginStillCurrent()) return false;
		if (snap.status !== "synced") return false;
		const originBridgeId = snap.bridgeId;
		const originAliasGen = client.getCanonicalGeneration();
		const payload = applyMergedSettings(snap.domains.settings);
		const first = await client.pushDomainPatch("settings", payload, {
			baseRev: snap.stateRev,
			masterEpoch: snap.masterEpoch,
		});
		if (first.ok) return true;
		// Intentionally perform a single fresh pull + merge-retry ONLY on a
		// server-reported 409 (state_conflict / stale_master_epoch) against the
		// same canonical bridge; never retry canonical_bridge_changed or across
		// a canonical bridge switch.
		if (
			first.errorCode !== "canonical_bridge_changed" &&
			(first.errorCode === "state_conflict" ||
				first.errorCode === "stale_master_epoch") &&
			client.getCanonicalBridgeId() === originBridgeId &&
			client.getCanonicalGeneration() === originAliasGen
		) {
			if (!isOriginStillCurrent()) return false;
			const retrySnap = await client.pullSnapshot(["settings"], {
				forceFull: true,
				shouldCommit: isOriginStillCurrent,
			});
			if (!isOriginStillCurrent()) return false;
			if (retrySnap.status !== "synced") return false;
			if (
				retrySnap.bridgeId !== originBridgeId ||
				client.getCanonicalGeneration() !== originAliasGen
			) {
				return false;
			}
			const retryPayload = applyMergedSettings(retrySnap.domains.settings);
			const retry = await client.pushDomainPatch("settings", retryPayload, {
				baseRev: retrySnap.stateRev,
				masterEpoch: retrySnap.masterEpoch,
			});
			return retry.ok;
		}
		return false;
	} catch {
		return false;
	}
}

/**
 * Pulls the latest Master Bridge `settings` brain routing and merges it into
 * local `LocalBridgeConfig` (persisting to `localStorage`) so remote devices
 * stay in sync with the Master's active adapter, model, and reasoning effort.
 */
export async function pullAndApplyMasterBrainRouting(opts?: {
	config?: LocalBridgeConfig;
	fetchImpl?: typeof fetch;
	token?: string | null;
	deviceId?: string;
	webSocketFactory?: (url: string) => WebSocket;
	signal?: AbortSignal;
	shouldCommit?: () => boolean;
}): Promise<LocalBridgeConfig | null> {
	if (opts?.signal?.aborted || (opts?.shouldCommit && !opts.shouldCommit())) {
		return null;
	}
	const cfg = opts?.config ?? loadLocalBridgeConfig();
	const startTargetKey = getLocalBridgeTargetKey(cfg);
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startStoredToken = getLocalBridgeToken(startTargetKey);
	const token =
		opts?.token !== undefined ? opts.token : startStoredToken;
	if (!token) return null;
	const isStillCurrent = (): boolean =>
		!opts?.signal?.aborted &&
		(!opts?.shouldCommit || opts.shouldCommit()) &&
		getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
		getLocalBridgeTokenGeneration() === startTokenGen &&
		(startStoredToken === null ||
			getLocalBridgeToken(startTargetKey) === startStoredToken);
	const bridgeId = resolveActiveMasterBridgeId(cfg);
	const transport = createLocalBridgeMasterSyncTransport({
		config: cfg,
		token,
		fetchImpl: opts?.fetchImpl,
		timeoutMs: 4000,
		webSocketFactory: opts?.webSocketFactory,
	});
	const client = new MasterBridgeSyncClient({
		transport,
		bridgeId,
		deviceId: opts?.deviceId ?? resolveSyncDeviceId(),
		shouldCommitCache: isStillCurrent,
	});
	try {
		const snap = await client.pullSnapshot(["settings"], {
			forceFull: true,
			signal: opts?.signal,
			shouldCommit: isStillCurrent,
		});
		if (!isStillCurrent()) {
			return null;
		}
		if (snap.status !== "synced") return null;
		const routing = extractMasterBrainRouting(snap.domains.settings);
		if (!routing?.bridgeAdapter) return null;
		const freshCfg = loadLocalBridgeConfig();
		if (!isStillCurrent() || getLocalBridgeTargetKey(freshCfg) !== startTargetKey) {
			return null;
		}
		const nextCfg = applyMasterBrainRoutingToBridgeConfig(freshCfg, routing);
		if (!isStillCurrent()) {
			return null;
		}
		saveLocalBridgeConfig(nextCfg);
		return nextCfg;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Multi-Device Master Persona Sync
// ---------------------------------------------------------------------------

function buildPersonaSyncPayload(cfg: AppConfig): MasterPersonaSettings {
	const prefs = isPlainObject(cfg.uiPreferences) ? cfg.uiPreferences : {};
	const rawFields = isPlainObject(prefs.b2cPersonaFields)
		? prefs.b2cPersonaFields
		: null;
	const personaFields: MasterPersonaFields | undefined = rawFields
		? {
				personality:
					typeof rawFields.personality === "string"
						? rawFields.personality
						: "",
				tone: typeof rawFields.tone === "string" ? rawFields.tone : "",
				rules: typeof rawFields.rules === "string" ? rawFields.rules : "",
				greeting:
					typeof rawFields.greeting === "string" ? rawFields.greeting : "",
				direct: typeof rawFields.direct === "string" ? rawFields.direct : "",
			}
		: undefined;
	const updatedAt =
		typeof prefs.b2cPersonaUpdatedAt === "number" &&
		Number.isFinite(prefs.b2cPersonaUpdatedAt) &&
		prefs.b2cPersonaUpdatedAt > 0
			? prefs.b2cPersonaUpdatedAt
			: Date.now();
	const activeCardId =
		typeof prefs.b2cActiveCardId === "string" &&
		prefs.b2cActiveCardId.trim().length > 0
			? prefs.b2cActiveCardId.trim()
			: null;

	return {
		agentName: cfg.agentName?.trim() ?? "",
		userName: cfg.userName?.trim() ?? "",
		honorific: cfg.honorific?.trim() ?? "",
		...(cfg.speechStyle?.trim()
			? { speechStyle: cfg.speechStyle.trim() }
			: {}),
		persona: cfg.persona ?? "",
		personaDisabled: cfg.personaDisabled === true,
		...(personaFields ? { personaFields } : {}),
		...(typeof prefs.b2cUserPersona === "string"
			? { userPersona: prefs.b2cUserPersona }
			: {}),
		activeCardId,
		personaUpdatedAt: updatedAt,
	};
}

/**
 * Pushes non-secret persona settings under `personaSync` in the Master Bridge
 * `settings` domain, serialized on the same queue as `pushMasterBrainRouting`
 * while preserving existing brain routing keys.
 */
export function pushMasterPersonaSettings(
	cfg: AppConfig,
	opts?: {
		bridgeConfig?: LocalBridgeConfig;
		fetchImpl?: typeof fetch;
		token?: string | null;
		deviceId?: string;
		webSocketFactory?: (url: string) => WebSocket;
	},
): Promise<boolean> {
	const originBridgeCfg: LocalBridgeConfig = {
		...(opts?.bridgeConfig ?? loadLocalBridgeConfig()),
	};
	const startTargetKey = getLocalBridgeTargetKey(originBridgeCfg);
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startStoredToken = getLocalBridgeToken(startTargetKey);
	const effectiveToken =
		opts?.token !== undefined ? opts.token : startStoredToken;
	if (!effectiveToken) return Promise.resolve(false);
	const isOriginStillCurrent = (): boolean =>
		getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
		getLocalBridgeTokenGeneration() === startTokenGen &&
		(startStoredToken === null ||
			getLocalBridgeToken(startTargetKey) === startStoredToken);

	const run = (): Promise<boolean> =>
		pushMasterPersonaSettingsOnce(
			cfg,
			originBridgeCfg,
			effectiveToken,
			isOriginStillCurrent,
			opts,
		);
	const next = settingsPushQueue.then(run, run);
	settingsPushQueue = next.catch(() => false);
	return next;
}

async function pushMasterPersonaSettingsOnce(
	cfg: AppConfig,
	bridgeCfg: LocalBridgeConfig,
	token: string,
	isOriginStillCurrent: () => boolean,
	opts?: {
		bridgeConfig?: LocalBridgeConfig;
		fetchImpl?: typeof fetch;
		token?: string | null;
		deviceId?: string;
		webSocketFactory?: (url: string) => WebSocket;
	},
): Promise<boolean> {
	if (!isOriginStillCurrent()) return false;
	const bridgeId = resolveActiveMasterBridgeId(bridgeCfg);
	const transport = createLocalBridgeMasterSyncTransport({
		config: bridgeCfg,
		token,
		fetchImpl: opts?.fetchImpl,
		timeoutMs: 5000,
		webSocketFactory: opts?.webSocketFactory,
	});
	const client = new MasterBridgeSyncClient({
		transport,
		bridgeId,
		deviceId: opts?.deviceId ?? resolveSyncDeviceId(),
		shouldCommitCache: isOriginStillCurrent,
	});

	const personaSync = stripSecretsForMasterSync(buildPersonaSyncPayload(cfg));
	const applyMergedSettings = (existing: unknown): Record<string, unknown> => {
		const base = isPlainObject(existing) ? { ...existing } : {};
		return {
			...base,
			personaSync,
		};
	};

	try {
		if (!isOriginStillCurrent()) return false;
		const snap = await client.pullSnapshot(["settings"], {
			forceFull: true,
			shouldCommit: isOriginStillCurrent,
		});
		if (!isOriginStillCurrent()) return false;
		if (snap.status !== "synced") return false;
		const originBridgeId = snap.bridgeId;
		const originAliasGen = client.getCanonicalGeneration();
		const payload = applyMergedSettings(snap.domains.settings);
		const first = await client.pushDomainPatch("settings", payload, {
			baseRev: snap.stateRev,
			masterEpoch: snap.masterEpoch,
		});
		if (first.ok) return true;
		// Intentionally perform a single fresh pull + merge-retry ONLY on a
		// server-reported 409 (state_conflict / stale_master_epoch) against the
		// same canonical bridge; never retry canonical_bridge_changed or across
		// a canonical bridge switch.
		if (
			first.errorCode !== "canonical_bridge_changed" &&
			(first.errorCode === "state_conflict" ||
				first.errorCode === "stale_master_epoch") &&
			client.getCanonicalBridgeId() === originBridgeId &&
			client.getCanonicalGeneration() === originAliasGen
		) {
			if (!isOriginStillCurrent()) return false;
			const retrySnap = await client.pullSnapshot(["settings"], {
				forceFull: true,
				shouldCommit: isOriginStillCurrent,
			});
			if (!isOriginStillCurrent()) return false;
			if (retrySnap.status !== "synced") return false;
			if (
				retrySnap.bridgeId !== originBridgeId ||
				client.getCanonicalGeneration() !== originAliasGen
			) {
				return false;
			}
			const retryPayload = applyMergedSettings(retrySnap.domains.settings);
			const retry = await client.pushDomainPatch("settings", retryPayload, {
				baseRev: retrySnap.stateRev,
				masterEpoch: retrySnap.masterEpoch,
			});
			return retry.ok;
		}
		return false;
	} catch {
		return false;
	}
}

/**
 * Pulls the latest Master Bridge `settings` persona and merges it into local
 * `AppConfig` when Master is newer (or `force: true`). Persists via
 * `saveConfig(next)` and best-effort `writeNaiaConfigPreservingUiPreferences`
 * in web mode when hydrated.
 */
export async function pullAndApplyMasterPersonaSettings(opts?: {
	config?: LocalBridgeConfig;
	fetchImpl?: typeof fetch;
	token?: string | null;
	deviceId?: string;
	webSocketFactory?: (url: string) => WebSocket;
	force?: boolean;
	signal?: AbortSignal;
	shouldCommit?: () => boolean;
}): Promise<{ applied: boolean; config: AppConfig | null }> {
	if (opts?.signal?.aborted || (opts?.shouldCommit && !opts.shouldCommit())) {
		return { applied: false, config: null };
	}
	const bridgeCfg = opts?.config ?? loadLocalBridgeConfig();
	const originFs = getWebFs();
	const startTargetKey = getLocalBridgeTargetKey(bridgeCfg);
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startStoredToken = getLocalBridgeToken(startTargetKey);
	const token =
		opts?.token !== undefined ? opts.token : startStoredToken;
	if (!token) return { applied: false, config: null };
	const isStillCurrent = (): boolean =>
		!opts?.signal?.aborted &&
		(!opts?.shouldCommit || opts.shouldCommit()) &&
		getWebFs() === originFs &&
		getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
		getLocalBridgeTokenGeneration() === startTokenGen &&
		(startStoredToken === null ||
			getLocalBridgeToken(startTargetKey) === startStoredToken);
	const bridgeId = resolveActiveMasterBridgeId(bridgeCfg);
	const transport = createLocalBridgeMasterSyncTransport({
		config: bridgeCfg,
		token,
		fetchImpl: opts?.fetchImpl,
		timeoutMs: 4000,
		webSocketFactory: opts?.webSocketFactory,
	});
	const client = new MasterBridgeSyncClient({
		transport,
		bridgeId,
		deviceId: opts?.deviceId ?? resolveSyncDeviceId(),
		shouldCommitCache: isStillCurrent,
	});
	try {
		const snap = await client.pullSnapshot(["settings"], {
			forceFull: true,
			signal: opts?.signal,
			shouldCommit: isStillCurrent,
		});
		if (!isStillCurrent()) return { applied: false, config: null };
		if (snap.status !== "synced") return { applied: false, config: null };
		const synced = extractMasterPersonaSettings(snap.domains.settings);
		if (!synced) return { applied: false, config: null };
		const current = loadConfig();
		if (!current) return { applied: false, config: null };
		const { next, changed } = applyMasterPersonaToConfig(current, synced, {
			force: opts?.force,
		});
		if (!changed) return { applied: false, config: current };
		if (!isStillCurrent()) return { applied: false, config: null };
		saveConfig(next);
		if (isWebMode() && isStillCurrent() && getWebFs() === originFs) {
			void writeNaiaConfigPreservingUiPreferences(
				() =>
					isStillCurrent() && getWebFs() === originFs
						? (next as unknown as Record<string, unknown>)
						: null,
				undefined,
				{
					fs: originFs,
					assertBeforeCommit: () => {
						if (!isStillCurrent() || getWebFs() !== originFs) {
							throw new Error("master_persona_writeback_aborted");
						}
					},
				},
			).catch(() => {});
		}
		return { applied: true, config: next };
	} catch {
		return { applied: false, config: null };
	}
}
