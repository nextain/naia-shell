/**
 * Dependency-free platform adapter, validators, and account-scoped draft store
 * for `naia-ext-bridge:v1` (v1.2).
 *
 * Kept strictly free of `@capacitor/*` and `node:*` imports so desktop Tauri,
 * web, and Capacitor WebView builds share a single browser-safe bundle.
 */

import { isCapacitorNativeRuntime } from "./mobile/capacitor-runtime";
import { isTauriDesktopHost, isWebMode } from "./web-runtime/web-assets";
import { getWebAuthenticatedUserId } from "./web-runtime/web-auth";

export const EXT_BRIDGE_CHANNEL = "naia-ext-bridge:v1" as const;
export const EXT_BRIDGE_MAX_BYTES = 26_214_400; // 25 MiB
export const EXT_BRIDGE_DEFAULT_MAX_SNAPSHOTS = 5;
export const EXT_BRIDGE_DEFAULT_TTL_DAYS = 7;
export const EXT_BRIDGE_DEFAULT_APP_QUOTA_BYTES = 128 * 1024 * 1024; // 128 MiB

export const EXT_BRIDGE_DRAFT_DB_NAME = "naia-ext-draft-sync-v1";
export const EXT_BRIDGE_DRAFT_STORE_NAME = "drafts";

export const DOC_KEY_REGEX =
	/^(host:[a-f0-9]{64}:[a-f0-9]{64}|local:[a-f0-9]{64}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|new:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;

export const KEY_PREFIX_REGEX =
	/^(host:[a-f0-9]{64}:|local:[a-f0-9]{64}:|local:|new:)$/;

export type ExtBridgeAction =
	| "openFile"
	| "saveCopy"
	| "shareFile"
	| "draftSync";

export type ExtBridgeControlAction = "cancel" | "commitSave" | "commitPresent";

export type ExtBridgeSaveCommitMode =
	| "two_phase"
	| "atomic_export"
	| "unsupported";

export type ExtBridgeErrorCode =
	| "UNSUPPORTED_HOST"
	| "TIMEOUT"
	| "PERMISSION_DENIED"
	| "CANCELLED"
	| "USER_CANCELLED"
	| "IO_ERROR"
	| "INVALID_REVISION"
	| "STALE_REVISION"
	| "FILE_TOO_LARGE"
	| "INVALID_NAME"
	| "INVALID_FORMAT"
	| "ALREADY_PRESENTING"
	| "INVALID_KEY"
	| "PAYLOAD_TOO_LARGE"
	| "QUOTA_EXCEEDED"
	| "RATE_LIMITED";

export interface TempRecoveryMetadata {
	docKey: string;
	fileName: string;
	format: string;
	source: string;
	sourcePath: string | null;
	baseSha256: string;
	snapshotSha256: string;
	docRevision: number;
	savedAtMs: number;
	activePage: number;
	byteLength: number;
	previewSnippet?: string;
}

export interface ExtBridgeDraftProbeResult {
	available: boolean;
	maxBytesPerSnapshot: number;
	maxSnapshots: number;
	ttlDays: number;
}

export interface ExtBridgeDraftGetResult {
	record: TempRecoveryMetadata | null;
	bytes?: Uint8Array;
}

export interface ExtBridgeDraftListResult {
	records: TempRecoveryMetadata[];
}

export interface ExtBridgeDraftPutResult {
	savedAtMs: number;
}

export interface ExtBridgeDraftDiscardResult {
	discarded: boolean;
}

export interface ExtBridgeDraftStore {
	probe(
		accountScopeHash: string,
		appId: string,
	): Promise<ExtBridgeDraftProbeResult>;
	get(
		accountScopeHash: string,
		appId: string,
		docKey: string,
	): Promise<ExtBridgeDraftGetResult>;
	list(
		accountScopeHash: string,
		appId: string,
		keyPrefix?: string,
	): Promise<ExtBridgeDraftListResult>;
	put(
		accountScopeHash: string,
		appId: string,
		record: TempRecoveryMetadata,
		bytes: Uint8Array,
	): Promise<ExtBridgeDraftPutResult>;
	discard(
		accountScopeHash: string,
		appId: string,
		docKey: string,
	): Promise<ExtBridgeDraftDiscardResult>;
	purgeApp(accountScopeHash: string, appId: string): Promise<number>;
	purgeAccount(accountScopeHash: string): Promise<number>;
}

export interface ExtBridgeDraftStoreOptions {
	maxBytesPerSnapshot?: number;
	maxSnapshots?: number;
	ttlDays?: number;
	quotaBytes?: number;
	now?: () => number;
}

export class ExtBridgeDraftStoreError extends Error {
	readonly code: ExtBridgeErrorCode;

	constructor(code: ExtBridgeErrorCode, message: string) {
		super(message);
		this.name = "ExtBridgeDraftStoreError";
		this.code = code;
	}
}

export interface ExtBridgeOpenFileRequest {
	accept?: readonly string[];
	allowMultiple?: false;
}

export type ExtBridgeOpenFileAdapterResult =
	| {
			ok: true;
			fileName: string;
			bytes: Uint8Array;
			source?: "host-file" | "local-file";
			sourcePath?: string | null;
	  }
	| {
			ok: false;
			errorCode: ExtBridgeErrorCode;
			error: string;
	  };

export interface ExtBridgeSaveCopyRequest {
	fileName: string;
	mimeType: string;
	bytes: Uint8Array;
	suggestedPath?: string;
	docRevision?: number;
}

export type ExtBridgeSaveCopyCommitResult =
	| {
			ok: true;
			confirmed: boolean;
			savedPath?: string;
			docRevision?: number;
	  }
	| {
			ok: false;
			errorCode: ExtBridgeErrorCode;
			error: string;
	  };

export type ExtBridgeTwoPhasePrepareResult =
	| {
			ok: true;
			commitWrite(): Promise<ExtBridgeSaveCopyCommitResult>;
			abort(): Promise<void>;
	  }
	| {
			ok: false;
			errorCode: ExtBridgeErrorCode;
			error: string;
	  };

export type ExtBridgeAtomicExportStageResult =
	| {
			ok: true;
			present(): Promise<ExtBridgeSaveCopyCommitResult>;
			cleanup(): Promise<void>;
	  }
	| {
			ok: false;
			errorCode: ExtBridgeErrorCode;
			error: string;
	  };

export interface ExtBridgeShareFileRequest {
	fileName: string;
	mimeType: string;
	bytes: Uint8Array;
	title?: string;
}

export type ExtBridgeShareFileAdapterResult =
	| {
			ok: true;
			shared: boolean;
			launched?: boolean;
			completionStatus?: "completed" | "launched";
	  }
	| {
			ok: false;
			errorCode: ExtBridgeErrorCode;
			error: string;
	  };

export interface ExtBridgePlatformAdapter {
	readonly saveCommitMode: ExtBridgeSaveCommitMode;
	readonly draftStore: ExtBridgeDraftStore;
	openFile(
		req: ExtBridgeOpenFileRequest,
	): Promise<ExtBridgeOpenFileAdapterResult>;
	prepareTwoPhaseSave?(
		req: ExtBridgeSaveCopyRequest,
	): Promise<ExtBridgeTwoPhasePrepareResult>;
	stageAtomicExport?(
		req: ExtBridgeSaveCopyRequest,
	): Promise<ExtBridgeAtomicExportStageResult>;
	shareFile(
		req: ExtBridgeShareFileRequest,
	): Promise<ExtBridgeShareFileAdapterResult>;
	purgeApp(accountScopeHash: string, appId: string): Promise<number>;
	purgeAccount(accountScopeHash: string): Promise<number>;
}

// ---------------------------------------------------------------------------
// Strict Validators (ZERO .normalize() / .trim() on raw UTF-8 paths/keys)
// ---------------------------------------------------------------------------

export function isValidDocKey(value: unknown): value is string {
	return typeof value === "string" && DOC_KEY_REGEX.test(value);
}

export function isValidKeyPrefix(value: unknown): value is string {
	return typeof value === "string" && KEY_PREFIX_REGEX.test(value);
}

export function isValidDocRevision(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= 0
	);
}

/**
 * Validates a raw UTF-8 relative source path without ANY `.normalize()` or
 * `.trim()` transformation (preserving exact NFC vs NFD byte distinctions).
 */
export function isValidRawSourcePath(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 512) {
		return false;
	}
	if (value.startsWith("/") || value.includes("\\")) {
		return false;
	}
	// Reject NUL and all ASCII control chars (0x00..0x1f, 0x7f).
	if (/[\x00-\x1f\x7f]/.test(value)) {
		return false;
	}
	if (value.split("/").some((segment) => segment === "..")) {
		return false;
	}
	return true;
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

function startsWithMagic(
	bytes: Uint8Array,
	magic: readonly number[],
): boolean {
	if (bytes.byteLength < magic.length) return false;
	for (let i = 0; i < magic.length; i++) {
		if (bytes[i] !== magic[i]) return false;
	}
	return true;
}

/**
 * Checks document magic bytes:
 * - ZIP (`50 4B 03 04`) for `.docx` / `.hwpx`
 * - OLE2 (`D0 CF 11 E0 A1 B1 1A E1`) for `.hwp`
 */
export function hasValidDocumentMagic(
	bytes: Uint8Array,
	accept?: readonly string[],
): boolean {
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) {
		return false;
	}
	const isZip = startsWithMagic(bytes, ZIP_MAGIC);
	const isOle2 = startsWithMagic(bytes, OLE2_MAGIC);
	if (!accept || accept.length === 0) {
		return isZip || isOle2;
	}
	const normalizedAccept = accept.map((ext) => ext.toLowerCase());
	const allowsZip =
		normalizedAccept.includes(".docx") || normalizedAccept.includes(".hwpx");
	const allowsOle2 = normalizedAccept.includes(".hwp");
	if (allowsZip && isZip) return true;
	if (allowsOle2 && isOle2) return true;
	return false;
}

// ---------------------------------------------------------------------------
// Pure-JS SHA-256 fallback + Web Crypto SHA-256
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
	0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
	0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
	0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256PureJs(bytes: Uint8Array): string {
	const bitLen = bytes.length * 8;
	const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
	const padded = new Uint8Array(paddedLen);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
	view.setUint32(paddedLen - 4, bitLen >>> 0, false);

	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;

	const w = new Uint32Array(64);
	for (let offset = 0; offset < paddedLen; offset += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = view.getUint32(offset + i * 4, false);
		}
		for (let i = 16; i < 64; i++) {
			const w15 = w[i - 15];
			const w2 = w[i - 2];
			const s0 =
				((w15 >>> 7) | (w15 << 25)) ^
				((w15 >>> 18) | (w15 << 14)) ^
				(w15 >>> 3);
			const s1 =
				((w2 >>> 17) | (w2 << 15)) ^
				((w2 >>> 19) | (w2 << 13)) ^
				(w2 >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}

		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		let f = h5;
		let g = h6;
		let h = h7;

		for (let i = 0; i < 64; i++) {
			const s1 =
				((e >>> 6) | (e << 26)) ^
				((e >>> 11) | (e << 21)) ^
				((e >>> 25) | (e << 7));
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
			const s0 =
				((a >>> 2) | (a << 30)) ^
				((a >>> 13) | (a << 19)) ^
				((a >>> 22) | (a << 10));
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (s0 + maj) >>> 0;

			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}

		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}

	const words = [h0, h1, h2, h3, h4, h5, h6, h7];
	return words.map((word) => word.toString(16).padStart(8, "0")).join("");
}

/**
 * Computes lowercase 64-hex SHA-256 of raw UTF-8 bytes without ANY Unicode
 * normalization (preserves NFC vs NFD byte differences).
 */
export async function sha256HexUtf8(input: string): Promise<string> {
	const encoded = new TextEncoder().encode(input);
	if (
		typeof globalThis.crypto !== "undefined" &&
		globalThis.crypto.subtle &&
		typeof globalThis.crypto.subtle.digest === "function"
	) {
		try {
			const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
			const view = new Uint8Array(digest);
			let hex = "";
			for (let i = 0; i < view.length; i++) {
				hex += view[i].toString(16).padStart(2, "0");
			}
			return hex;
		} catch {
			// Fall back to pure-JS SHA-256 when subtle.digest is unavailable.
		}
	}
	return sha256PureJs(encoded);
}

/**
 * Computes the account-scope hash (`<accountScopeHash>`) used to prefix all
 * `draftSync` storage roots and keys.
 *
 * Returns `"local-anon"` ONLY when `accountId` is empty or null.
 */
export async function computeAccountScopeHash(
	accountId?: string | null,
	tenantScope?: string,
): Promise<string> {
	const trimmed = typeof accountId === "string" ? accountId.trim() : "";
	if (!trimmed) {
		return "local-anon";
	}
	const scope =
		typeof tenantScope === "string" && tenantScope.trim().length > 0
			? tenantScope.trim()
			: "default";
	return sha256HexUtf8(`${scope}:${trimmed}`);
}

// ---------------------------------------------------------------------------
// Stack-Safe Base64 Helpers (zero `node:*` imports; browser/WebView/jsdom)
// ---------------------------------------------------------------------------

const BASE64_CHUNK_SIZE = 32 * 1024;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
	if (bytes.byteLength === 0) return "";
	const chunks: string[] = [];
	for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
		const end = Math.min(offset + BASE64_CHUNK_SIZE, bytes.byteLength);
		let binary = "";
		for (let i = offset; i < end; i++) {
			binary += String.fromCharCode(bytes[i]);
		}
		chunks.push(binary);
	}
	return btoa(chunks.join(""));
}

export function base64ToUint8Array(b64: string): Uint8Array {
	if (typeof b64 !== "string") {
		throw new Error("Invalid base64 payload: expected string");
	}
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

// ---------------------------------------------------------------------------
// In-Memory Draft Store (deterministic test & fallback implementation)
// ---------------------------------------------------------------------------

interface StoredDraftEntry {
	accountScopeHash: string;
	appId: string;
	docKey: string;
	record: TempRecoveryMetadata;
	bytes: Uint8Array;
	savedAtMs: number;
	lastAccessedAtMs?: number;
	lastAccessSeq?: number;
}

function compareLruAsc(a: StoredDraftEntry, b: StoredDraftEntry): number {
	return (
		(a.lastAccessedAtMs ?? a.savedAtMs) -
			(b.lastAccessedAtMs ?? b.savedAtMs) ||
		(a.lastAccessSeq ?? 0) - (b.lastAccessSeq ?? 0) ||
		a.savedAtMs - b.savedAtMs
	);
}

function cloneMetadata(record: TempRecoveryMetadata): TempRecoveryMetadata {
	return {
		docKey: record.docKey,
		fileName: record.fileName,
		format: record.format,
		source: record.source,
		sourcePath: record.sourcePath,
		baseSha256: record.baseSha256,
		snapshotSha256: record.snapshotSha256,
		docRevision: record.docRevision,
		savedAtMs: record.savedAtMs,
		activePage: record.activePage,
		byteLength: record.byteLength,
		...(record.previewSnippet !== undefined
			? { previewSnippet: record.previewSnippet }
			: {}),
	};
}

function normalizeStoreOptions(opts?: ExtBridgeDraftStoreOptions) {
	return {
		maxBytesPerSnapshot:
			opts?.maxBytesPerSnapshot ?? EXT_BRIDGE_MAX_BYTES,
		maxSnapshots:
			opts?.maxSnapshots ?? EXT_BRIDGE_DEFAULT_MAX_SNAPSHOTS,
		ttlDays: opts?.ttlDays ?? EXT_BRIDGE_DEFAULT_TTL_DAYS,
		quotaBytes:
			opts?.quotaBytes ?? EXT_BRIDGE_DEFAULT_APP_QUOTA_BYTES,
		now: opts?.now ?? Date.now,
	};
}

export function createInMemoryExtBridgeDraftStore(
	opts?: ExtBridgeDraftStoreOptions,
): ExtBridgeDraftStore {
	const cfg = normalizeStoreOptions(opts);
	const ttlMs = cfg.ttlDays * 24 * 60 * 60 * 1000;
	const entries = new Map<string, StoredDraftEntry>();
	let accessSeq = 0;
	const makeKey = (accountScopeHash: string, appId: string, docKey: string) =>
		`${accountScopeHash}\u0000${appId}\u0000${docKey}`;

	const isExpired = (entry: StoredDraftEntry, nowMs: number) =>
		nowMs - entry.savedAtMs > ttlMs;

	const pruneExpiredForApp = (
		accountScopeHash: string,
		appId: string,
		nowMs: number,
	) => {
		for (const [k, entry] of entries) {
			if (
				entry.accountScopeHash === accountScopeHash &&
				entry.appId === appId &&
				isExpired(entry, nowMs)
			) {
				entries.delete(k);
			}
		}
	};

	return {
		async probe(): Promise<ExtBridgeDraftProbeResult> {
			return {
				available: true,
				maxBytesPerSnapshot: cfg.maxBytesPerSnapshot,
				maxSnapshots: cfg.maxSnapshots,
				ttlDays: cfg.ttlDays,
			};
		},

		async get(
			accountScopeHash: string,
			appId: string,
			docKey: string,
		): Promise<ExtBridgeDraftGetResult> {
			const k = makeKey(accountScopeHash, appId, docKey);
			const entry = entries.get(k);
			if (!entry) {
				return { record: null };
			}
			const nowMs = cfg.now();
			if (isExpired(entry, nowMs)) {
				entries.delete(k);
				return { record: null };
			}
			entry.lastAccessedAtMs = nowMs;
			entry.lastAccessSeq = ++accessSeq;
			return {
				record: cloneMetadata(entry.record),
				bytes: new Uint8Array(entry.bytes),
			};
		},

		async list(
			accountScopeHash: string,
			appId: string,
			keyPrefix?: string,
		): Promise<ExtBridgeDraftListResult> {
			const nowMs = cfg.now();
			pruneExpiredForApp(accountScopeHash, appId, nowMs);
			const matched: TempRecoveryMetadata[] = [];
			for (const entry of entries.values()) {
				if (
					entry.accountScopeHash !== accountScopeHash ||
					entry.appId !== appId
				) {
					continue;
				}
				if (keyPrefix !== undefined && !entry.docKey.startsWith(keyPrefix)) {
					continue;
				}
				matched.push(cloneMetadata(entry.record));
			}
			matched.sort((a, b) => b.savedAtMs - a.savedAtMs);
			return { records: matched };
		},

		async put(
			accountScopeHash: string,
			appId: string,
			record: TempRecoveryMetadata,
			bytes: Uint8Array,
		): Promise<ExtBridgeDraftPutResult> {
			if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
				throw new ExtBridgeDraftStoreError(
					"IO_ERROR",
					"Draft snapshot bytes must be a non-empty Uint8Array",
				);
			}
			if (bytes.byteLength > cfg.maxBytesPerSnapshot) {
				throw new ExtBridgeDraftStoreError(
					"PAYLOAD_TOO_LARGE",
					`Draft snapshot exceeds ${cfg.maxBytesPerSnapshot} bytes`,
				);
			}
			const nowMs = cfg.now();
			pruneExpiredForApp(accountScopeHash, appId, nowMs);

			let existingBytes = 0;
			const appEntries: Array<[string, StoredDraftEntry]> = [];
			for (const [k, entry] of entries) {
				if (
					entry.accountScopeHash === accountScopeHash &&
					entry.appId === appId
				) {
					if (entry.docKey !== record.docKey) {
						existingBytes += entry.bytes.byteLength;
						appEntries.push([k, entry]);
					}
				}
			}

			if (existingBytes + bytes.byteLength > cfg.quotaBytes) {
				throw new ExtBridgeDraftStoreError(
					"QUOTA_EXCEEDED",
					`Draft storage quota exceeded for app ${appId} (${existingBytes + bytes.byteLength} > ${cfg.quotaBytes})`,
				);
			}

			const savedAtMs =
				typeof record.savedAtMs === "number" &&
				Number.isFinite(record.savedAtMs) &&
				record.savedAtMs > 0
					? record.savedAtMs
					: nowMs;
			const storedRecord: TempRecoveryMetadata = {
				...cloneMetadata(record),
				savedAtMs,
				byteLength: bytes.byteLength,
			};
			const copy = new Uint8Array(bytes);
			const key = makeKey(accountScopeHash, appId, record.docKey);
			entries.set(key, {
				accountScopeHash,
				appId,
				docKey: record.docKey,
				record: storedRecord,
				bytes: copy,
				savedAtMs,
				lastAccessedAtMs: nowMs,
				lastAccessSeq: ++accessSeq,
			});

			// Enforce per-(accountScopeHash, appId) LRU snapshot count cap.
			if (appEntries.length + 1 > cfg.maxSnapshots) {
				appEntries.sort((a, b) => compareLruAsc(a[1], b[1]));
				const toEvict = appEntries.length + 1 - cfg.maxSnapshots;
				for (let i = 0; i < toEvict; i++) {
					entries.delete(appEntries[i][0]);
				}
			}

			return { savedAtMs };
		},

		async discard(
			accountScopeHash: string,
			appId: string,
			docKey: string,
		): Promise<ExtBridgeDraftDiscardResult> {
			const k = makeKey(accountScopeHash, appId, docKey);
			return { discarded: entries.delete(k) };
		},

		async purgeApp(
			accountScopeHash: string,
			appId: string,
		): Promise<number> {
			let removed = 0;
			for (const [k, entry] of entries) {
				if (
					entry.accountScopeHash === accountScopeHash &&
					entry.appId === appId
				) {
					entries.delete(k);
					removed += 1;
				}
			}
			return removed;
		},

		async purgeAccount(accountScopeHash: string): Promise<number> {
			let removed = 0;
			for (const [k, entry] of entries) {
				if (entry.accountScopeHash === accountScopeHash) {
					entries.delete(k);
					removed += 1;
				}
			}
			return removed;
		},
	};
}

// ---------------------------------------------------------------------------
// Shell-Origin IndexedDB Draft Store (`naia-ext-draft-sync-v1`)
// Compound key: [accountScopeHash, appId, docKey]. NEVER touches `work/docs/`.
// ---------------------------------------------------------------------------

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error("indexeddb_error"));
	});
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error ?? new Error("indexeddb_error"));
		tx.onabort = () => reject(tx.error ?? new Error("indexeddb_abort"));
	});
}

function mapIdbError(err: unknown): ExtBridgeDraftStoreError {
	if (err instanceof ExtBridgeDraftStoreError) {
		return err;
	}
	const name = (err as { name?: string })?.name;
	if (name === "QuotaExceededError") {
		return new ExtBridgeDraftStoreError(
			"QUOTA_EXCEEDED",
			"Browser IndexedDB quota exceeded",
		);
	}
	return new ExtBridgeDraftStoreError(
		"IO_ERROR",
		err instanceof Error ? err.message : String(err),
	);
}

export function createWebIndexedDbDraftStore(
	opts?: ExtBridgeDraftStoreOptions,
): ExtBridgeDraftStore {
	const cfg = normalizeStoreOptions(opts);
	const ttlMs = cfg.ttlDays * 24 * 60 * 60 * 1000;
	let dbPromise: Promise<IDBDatabase> | null = null;
	let accessSeq = 0;

	const openDb = (): Promise<IDBDatabase> => {
		if (dbPromise) return dbPromise;
		dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
			if (typeof indexedDB === "undefined") {
				reject(
					new ExtBridgeDraftStoreError(
						"UNSUPPORTED_HOST",
						"IndexedDB is unavailable in this environment",
					),
				);
				return;
			}
			const req = indexedDB.open(EXT_BRIDGE_DRAFT_DB_NAME, 1);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(EXT_BRIDGE_DRAFT_STORE_NAME)) {
					db.createObjectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				}
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () =>
				reject(
					mapIdbError(req.error ?? new Error("Failed to open draft IndexedDB")),
				);
		}).catch((err) => {
			dbPromise = null;
			throw err;
		});
		return dbPromise;
	};

	const isExpired = (entry: StoredDraftEntry, nowMs: number) =>
		nowMs - entry.savedAtMs > ttlMs;

	const readAppEntries = async (
		store: IDBObjectStore,
		accountScopeHash: string,
		appId: string,
	): Promise<Array<{ key: IDBValidKey; entry: StoredDraftEntry }>> => {
		const range = IDBKeyRange.bound(
			[accountScopeHash, appId, ""],
			[accountScopeHash, appId, "\uffff"],
		);
		const results: Array<{ key: IDBValidKey; entry: StoredDraftEntry }> = [];
		await new Promise<void>((resolve, reject) => {
			const cursorReq = store.openCursor(range);
			cursorReq.onsuccess = () => {
				const cursor = cursorReq.result;
				if (!cursor) {
					resolve();
					return;
				}
				results.push({
					key: cursor.key,
					entry: cursor.value as StoredDraftEntry,
				});
				cursor.continue();
			};
			cursorReq.onerror = () =>
				reject(cursorReq.error ?? new Error("indexeddb_cursor_error"));
		});
		return results;
	};

	return {
		async probe(): Promise<ExtBridgeDraftProbeResult> {
			if (typeof indexedDB === "undefined") {
				return {
					available: false,
					maxBytesPerSnapshot: cfg.maxBytesPerSnapshot,
					maxSnapshots: cfg.maxSnapshots,
					ttlDays: cfg.ttlDays,
				};
			}
			try {
				await openDb();
				return {
					available: true,
					maxBytesPerSnapshot: cfg.maxBytesPerSnapshot,
					maxSnapshots: cfg.maxSnapshots,
					ttlDays: cfg.ttlDays,
				};
			} catch {
				return {
					available: false,
					maxBytesPerSnapshot: cfg.maxBytesPerSnapshot,
					maxSnapshots: cfg.maxSnapshots,
					ttlDays: cfg.ttlDays,
				};
			}
		},

		async get(
			accountScopeHash: string,
			appId: string,
			docKey: string,
		): Promise<ExtBridgeDraftGetResult> {
			try {
				const db = await openDb();
				const tx = db.transaction(EXT_BRIDGE_DRAFT_STORE_NAME, "readwrite");
				const store = tx.objectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				const key = [accountScopeHash, appId, docKey];
				const entry = (await idbRequest(store.get(key))) as
					| StoredDraftEntry
					| undefined;
				if (!entry) {
					await idbTxDone(tx);
					return { record: null };
				}
				const nowMs = cfg.now();
				if (isExpired(entry, nowMs)) {
					store.delete(key);
					await idbTxDone(tx);
					return { record: null };
				}
				entry.lastAccessedAtMs = nowMs;
				entry.lastAccessSeq = ++accessSeq;
				store.put(entry, key);
				await idbTxDone(tx);
				return {
					record: cloneMetadata(entry.record),
					bytes: new Uint8Array(entry.bytes),
				};
			} catch (err) {
				throw mapIdbError(err);
			}
		},

		async list(
			accountScopeHash: string,
			appId: string,
			keyPrefix?: string,
		): Promise<ExtBridgeDraftListResult> {
			try {
				const db = await openDb();
				const tx = db.transaction(EXT_BRIDGE_DRAFT_STORE_NAME, "readwrite");
				const store = tx.objectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				const all = await readAppEntries(store, accountScopeHash, appId);
				const nowMs = cfg.now();
				const matched: TempRecoveryMetadata[] = [];
				for (const item of all) {
					if (isExpired(item.entry, nowMs)) {
						store.delete(item.key);
						continue;
					}
					if (
						keyPrefix !== undefined &&
						!item.entry.docKey.startsWith(keyPrefix)
					) {
						continue;
					}
					matched.push(cloneMetadata(item.entry.record));
				}
				await idbTxDone(tx);
				matched.sort((a, b) => b.savedAtMs - a.savedAtMs);
				return { records: matched };
			} catch (err) {
				throw mapIdbError(err);
			}
		},

		async put(
			accountScopeHash: string,
			appId: string,
			record: TempRecoveryMetadata,
			bytes: Uint8Array,
		): Promise<ExtBridgeDraftPutResult> {
			if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
				throw new ExtBridgeDraftStoreError(
					"IO_ERROR",
					"Draft snapshot bytes must be a non-empty Uint8Array",
				);
			}
			if (bytes.byteLength > cfg.maxBytesPerSnapshot) {
				throw new ExtBridgeDraftStoreError(
					"PAYLOAD_TOO_LARGE",
					`Draft snapshot exceeds ${cfg.maxBytesPerSnapshot} bytes`,
				);
			}
			try {
				const db = await openDb();
				const tx = db.transaction(EXT_BRIDGE_DRAFT_STORE_NAME, "readwrite");
				const store = tx.objectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				const all = await readAppEntries(store, accountScopeHash, appId);
				const nowMs = cfg.now();

				let existingBytes = 0;
				const survivingOther: Array<{
					key: IDBValidKey;
					entry: StoredDraftEntry;
				}> = [];
				for (const item of all) {
					if (isExpired(item.entry, nowMs)) {
						store.delete(item.key);
						continue;
					}
					if (item.entry.docKey !== record.docKey) {
						existingBytes += item.entry.bytes.byteLength;
						survivingOther.push(item);
					}
				}

				if (existingBytes + bytes.byteLength > cfg.quotaBytes) {
					tx.abort();
					throw new ExtBridgeDraftStoreError(
						"QUOTA_EXCEEDED",
						`Draft storage quota exceeded for app ${appId} (${existingBytes + bytes.byteLength} > ${cfg.quotaBytes})`,
					);
				}

				const savedAtMs =
					typeof record.savedAtMs === "number" &&
					Number.isFinite(record.savedAtMs) &&
					record.savedAtMs > 0
						? record.savedAtMs
						: nowMs;
				const storedRecord: TempRecoveryMetadata = {
					...cloneMetadata(record),
					savedAtMs,
					byteLength: bytes.byteLength,
				};
				const entry: StoredDraftEntry = {
					accountScopeHash,
					appId,
					docKey: record.docKey,
					record: storedRecord,
					bytes: new Uint8Array(bytes),
					savedAtMs,
					lastAccessedAtMs: nowMs,
					lastAccessSeq: ++accessSeq,
				};

				store.put(entry, [accountScopeHash, appId, record.docKey]);

				if (survivingOther.length + 1 > cfg.maxSnapshots) {
					survivingOther.sort((a, b) => compareLruAsc(a.entry, b.entry));
					const toEvict = survivingOther.length + 1 - cfg.maxSnapshots;
					for (let i = 0; i < toEvict; i++) {
						store.delete(survivingOther[i].key);
					}
				}

				await idbTxDone(tx);
				return { savedAtMs };
			} catch (err) {
				throw mapIdbError(err);
			}
		},

		async discard(
			accountScopeHash: string,
			appId: string,
			docKey: string,
		): Promise<ExtBridgeDraftDiscardResult> {
			try {
				const db = await openDb();
				const tx = db.transaction(EXT_BRIDGE_DRAFT_STORE_NAME, "readwrite");
				const store = tx.objectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				const key = [accountScopeHash, appId, docKey];
				const existing = await idbRequest(store.getKey(key));
				if (existing !== undefined) {
					store.delete(key);
				}
				await idbTxDone(tx);
				return { discarded: existing !== undefined };
			} catch (err) {
				throw mapIdbError(err);
			}
		},

		async purgeApp(
			accountScopeHash: string,
			appId: string,
		): Promise<number> {
			if (typeof indexedDB === "undefined") return 0;
			try {
				const db = await openDb();
				const tx = db.transaction(EXT_BRIDGE_DRAFT_STORE_NAME, "readwrite");
				const store = tx.objectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				const items = await readAppEntries(store, accountScopeHash, appId);
				for (const item of items) {
					store.delete(item.key);
				}
				await idbTxDone(tx);
				return items.length;
			} catch {
				return 0;
			}
		},

		async purgeAccount(accountScopeHash: string): Promise<number> {
			if (typeof indexedDB === "undefined") return 0;
			try {
				const db = await openDb();
				const tx = db.transaction(EXT_BRIDGE_DRAFT_STORE_NAME, "readwrite");
				const store = tx.objectStore(EXT_BRIDGE_DRAFT_STORE_NAME);
				const range = IDBKeyRange.bound(
					[accountScopeHash, "", ""],
					[accountScopeHash, "\uffff", "\uffff"],
				);
				let removed = 0;
				await new Promise<void>((resolve, reject) => {
					const cursorReq = store.openCursor(range);
					cursorReq.onsuccess = () => {
						const cursor = cursorReq.result;
						if (!cursor) {
							resolve();
							return;
						}
						cursor.delete();
						removed += 1;
						cursor.continue();
					};
					cursorReq.onerror = () =>
						reject(cursorReq.error ?? new Error("indexeddb_cursor_error"));
				});
				await idbTxDone(tx);
				return removed;
			} catch {
				return 0;
			}
		},
	};
}

// ---------------------------------------------------------------------------
// Capacitor Native Plugin Bridge (zero `@capacitor/*` imports, 100% JSON RPC)
// ---------------------------------------------------------------------------

export interface CapacitorNaiaExtBridgePlugin {
	saveCommitMode?: ExtBridgeSaveCommitMode;
	openFile?: (
		req: ExtBridgeOpenFileRequest,
	) => Promise<
		| {
				ok: true;
				fileName: string;
				bytesBase64: string;
				source?: "host-file" | "local-file";
				sourcePath?: string | null;
		  }
		| {
				ok: false;
				errorCode: ExtBridgeErrorCode;
				error: string;
		  }
	>;
	prepareTwoPhaseSave?: (req: {
		fileName: string;
		mimeType: string;
		bytesBase64: string;
		suggestedPath?: string;
		docRevision?: number;
	}) => Promise<
		| { ok: true; sessionId: string }
		| { ok: false; errorCode: ExtBridgeErrorCode; error: string }
	>;
	commitTwoPhaseSave?: (args: {
		sessionId: string;
	}) => Promise<ExtBridgeSaveCopyCommitResult>;
	abortTwoPhaseSave?: (args: {
		sessionId: string;
	}) => Promise<{ ok?: boolean } | void>;
	stageAtomicExport?: (req: {
		fileName: string;
		mimeType: string;
		bytesBase64: string;
		suggestedPath?: string;
		docRevision?: number;
	}) => Promise<
		| { ok: true; stageId: string }
		| { ok: false; errorCode: ExtBridgeErrorCode; error: string }
	>;
	presentAtomicExport?: (args: {
		stageId: string;
	}) => Promise<ExtBridgeSaveCopyCommitResult>;
	cleanupAtomicExport?: (args: {
		stageId: string;
	}) => Promise<{ ok?: boolean } | void>;
	shareFile?: (req: {
		fileName: string;
		mimeType: string;
		bytesBase64: string;
		title?: string;
	}) => Promise<ExtBridgeShareFileAdapterResult>;
	draftProbe?: (args: {
		accountScopeHash: string;
		appId: string;
	}) => Promise<ExtBridgeDraftProbeResult>;
	draftGet?: (args: {
		accountScopeHash: string;
		appId: string;
		docKey: string;
	}) => Promise<{
		record: TempRecoveryMetadata | null;
		bytesBase64?: string;
	}>;
	draftList?: (args: {
		accountScopeHash: string;
		appId: string;
		keyPrefix?: string;
	}) => Promise<ExtBridgeDraftListResult>;
	draftPut?: (args: {
		accountScopeHash: string;
		appId: string;
		record: TempRecoveryMetadata;
		bytesBase64: string;
	}) => Promise<ExtBridgeDraftPutResult>;
	draftDiscard?: (args: {
		accountScopeHash: string;
		appId: string;
		docKey: string;
	}) => Promise<ExtBridgeDraftDiscardResult>;
	purgeApp?: (args: {
		accountScopeHash: string;
		appId: string;
	}) => Promise<{ removed?: number } | number>;
	purgeAccount?: (args: {
		accountScopeHash: string;
	}) => Promise<{ removed?: number } | number>;
}

function getCapacitorExtBridgePlugin(): CapacitorNaiaExtBridgePlugin | null {
	if (!isCapacitorNativeRuntime()) return null;
	if (typeof window === "undefined") return null;
	const cap = (
		window as unknown as {
			Capacitor?: {
				Plugins?: {
					NaiaExtBridge?: CapacitorNaiaExtBridgePlugin;
				};
			};
		}
	).Capacitor;
	return cap?.Plugins?.NaiaExtBridge ?? null;
}

// ---------------------------------------------------------------------------
// Default Draft Store Registry & Lifecycle Purge Hooks
// ---------------------------------------------------------------------------

const defaultWebDraftStore: ExtBridgeDraftStore =
	createWebIndexedDbDraftStore();

let activeDraftStoreOverride: ExtBridgeDraftStore | null = null;

export function getDefaultExtBridgeDraftStore(): ExtBridgeDraftStore {
	return activeDraftStoreOverride ?? defaultWebDraftStore;
}

export function setExtBridgeDraftStoreForTests(
	store: ExtBridgeDraftStore | null,
): void {
	activeDraftStoreOverride = store;
}

function createCapacitorPlatformAdapter(
	plugin: CapacitorNaiaExtBridgePlugin,
	fallbackStore: ExtBridgeDraftStore,
): ExtBridgePlatformAdapter {
	const hasCompleteNativeDraftStore =
		typeof plugin.draftProbe === "function" &&
		typeof plugin.draftGet === "function" &&
		typeof plugin.draftList === "function" &&
		typeof plugin.draftPut === "function" &&
		typeof plugin.draftDiscard === "function" &&
		typeof plugin.purgeApp === "function" &&
		typeof plugin.purgeAccount === "function";

	const draftStore: ExtBridgeDraftStore = hasCompleteNativeDraftStore
		? {
				probe: (accountScopeHash, appId) =>
					plugin.draftProbe!({ accountScopeHash, appId }),
				get: async (accountScopeHash, appId, docKey) => {
					const res = await plugin.draftGet!({
						accountScopeHash,
						appId,
						docKey,
					});
					if (!res.record) {
						return { record: null };
					}
					if (res.bytesBase64 === undefined) {
						return { record: res.record };
					}
					try {
						return {
							record: res.record,
							bytes: base64ToUint8Array(res.bytesBase64),
						};
					} catch (err) {
						throw new ExtBridgeDraftStoreError(
							"IO_ERROR",
							`Invalid base64 payload from native draftGet: ${err instanceof Error ? err.message : String(err)}`,
						);
					}
				},
				list: (accountScopeHash, appId, keyPrefix) =>
					plugin.draftList!({ accountScopeHash, appId, keyPrefix }),
				put: (accountScopeHash, appId, record, bytes) =>
					plugin.draftPut!({
						accountScopeHash,
						appId,
						record,
						bytesBase64: uint8ArrayToBase64(bytes),
					}),
				discard: (accountScopeHash, appId, docKey) =>
					plugin.draftDiscard!({ accountScopeHash, appId, docKey }),
				purgeApp: async (accountScopeHash, appId) => {
					const res = await plugin.purgeApp!({ accountScopeHash, appId });
					return typeof res === "number" ? res : (res?.removed ?? 0);
				},
				purgeAccount: async (accountScopeHash) => {
					const res = await plugin.purgeAccount!({ accountScopeHash });
					return typeof res === "number" ? res : (res?.removed ?? 0);
				},
			}
		: fallbackStore;

	const hasTwoPhase =
		typeof plugin.prepareTwoPhaseSave === "function" &&
		typeof plugin.commitTwoPhaseSave === "function" &&
		typeof plugin.abortTwoPhaseSave === "function";
	const hasAtomicExport =
		typeof plugin.stageAtomicExport === "function" &&
		typeof plugin.presentAtomicExport === "function" &&
		typeof plugin.cleanupAtomicExport === "function";

	let saveCommitMode: ExtBridgeSaveCommitMode;
	if (plugin.saveCommitMode === "atomic_export") {
		saveCommitMode = hasAtomicExport ? "atomic_export" : "unsupported";
	} else if (plugin.saveCommitMode === "two_phase") {
		saveCommitMode = hasTwoPhase ? "two_phase" : "unsupported";
	} else if (plugin.saveCommitMode === "unsupported") {
		saveCommitMode = "unsupported";
	} else {
		saveCommitMode = hasAtomicExport
			? "atomic_export"
			: hasTwoPhase
				? "two_phase"
				: "unsupported";
	}

	return {
		saveCommitMode,
		draftStore,
		openFile: async (req) => {
			if (typeof plugin.openFile !== "function") {
				return {
					ok: false,
					errorCode: "UNSUPPORTED_HOST",
					error: "Native openFile is not available on this host",
				};
			}
			const res = await plugin.openFile(req);
			if (!res.ok) {
				return res;
			}
			try {
				const bytes = base64ToUint8Array(res.bytesBase64);
				return {
					ok: true,
					fileName: res.fileName,
					bytes,
					...(res.source !== undefined ? { source: res.source } : {}),
					...(res.sourcePath !== undefined
						? { sourcePath: res.sourcePath }
						: {}),
				};
			} catch (err) {
				return {
					ok: false,
					errorCode: "IO_ERROR",
					error: `Invalid base64 payload from native openFile: ${err instanceof Error ? err.message : String(err)}`,
				};
			}
		},
		...(hasTwoPhase
			? {
					prepareTwoPhaseSave: async (
						req: ExtBridgeSaveCopyRequest,
					): Promise<ExtBridgeTwoPhasePrepareResult> => {
						const res = await plugin.prepareTwoPhaseSave!({
							fileName: req.fileName,
							mimeType: req.mimeType,
							bytesBase64: uint8ArrayToBase64(req.bytes),
							...(req.suggestedPath !== undefined
								? { suggestedPath: req.suggestedPath }
								: {}),
							...(req.docRevision !== undefined
								? { docRevision: req.docRevision }
								: {}),
						});
						if (!res.ok) {
							return res;
						}
						if (
							typeof res.sessionId !== "string" ||
							res.sessionId.trim().length === 0
						) {
							return {
								ok: false,
								errorCode: "IO_ERROR",
								error: "Native prepareTwoPhaseSave returned empty sessionId",
							};
						}
						const sessionId = res.sessionId;
						return {
							ok: true,
							commitWrite: () => plugin.commitTwoPhaseSave!({ sessionId }),
							abort: async () => {
								await plugin.abortTwoPhaseSave!({ sessionId });
							},
						};
					},
				}
			: {}),
		...(hasAtomicExport
			? {
					stageAtomicExport: async (
						req: ExtBridgeSaveCopyRequest,
					): Promise<ExtBridgeAtomicExportStageResult> => {
						const res = await plugin.stageAtomicExport!({
							fileName: req.fileName,
							mimeType: req.mimeType,
							bytesBase64: uint8ArrayToBase64(req.bytes),
							...(req.suggestedPath !== undefined
								? { suggestedPath: req.suggestedPath }
								: {}),
							...(req.docRevision !== undefined
								? { docRevision: req.docRevision }
								: {}),
						});
						if (!res.ok) {
							return res;
						}
						if (
							typeof res.stageId !== "string" ||
							res.stageId.trim().length === 0
						) {
							return {
								ok: false,
								errorCode: "IO_ERROR",
								error: "Native stageAtomicExport returned empty stageId",
							};
						}
						const stageId = res.stageId;
						return {
							ok: true,
							present: () => plugin.presentAtomicExport!({ stageId }),
							cleanup: async () => {
								await plugin.cleanupAtomicExport!({ stageId });
							},
						};
					},
				}
			: {}),
		shareFile: (req) =>
			typeof plugin.shareFile === "function"
				? plugin.shareFile({
						fileName: req.fileName,
						mimeType: req.mimeType,
						bytesBase64: uint8ArrayToBase64(req.bytes),
						...(req.title !== undefined ? { title: req.title } : {}),
					})
				: Promise.resolve({
						ok: false,
						errorCode: "UNSUPPORTED_HOST",
						error: "Native shareFile is not available on this host",
					}),
		purgeApp: (accountScopeHash, appId) =>
			draftStore.purgeApp(accountScopeHash, appId),
		purgeAccount: (accountScopeHash) =>
			draftStore.purgeAccount(accountScopeHash),
	};
}

// ---------------------------------------------------------------------------
// Desktop Tauri Native Platform Adapter (zero `@capacitor/*` / `node:*` imports)
// ---------------------------------------------------------------------------

export type TauriInvokeFn = <T>(
	cmd: string,
	args?: Record<string, unknown>,
) => Promise<T>;

interface TauriErrorEnvelope {
	ok: false;
	errorCode?: ExtBridgeErrorCode;
	error?: string;
}

type TauriOpenFileEnvelope =
	| {
			ok: true;
			fileName: string;
			bytesBase64: string;
			source?: "host-file" | "local-file";
			sourcePath?: string | null;
	  }
	| TauriErrorEnvelope;

type TauriPrepareSaveEnvelope =
	| { ok: true; sessionId: string }
	| TauriErrorEnvelope;

type TauriCommitSaveEnvelope =
	| {
			ok: true;
			confirmed?: boolean;
			savedPath?: string;
			docRevision?: number;
	  }
	| TauriErrorEnvelope;

type TauriAbortSaveEnvelope =
	| { ok: true; aborted?: boolean }
	| TauriErrorEnvelope;

type TauriDraftProbeEnvelope =
	| ({ ok: true } & ExtBridgeDraftProbeResult)
	| TauriErrorEnvelope;

type TauriDraftGetEnvelope =
	| {
			ok: true;
			record: TempRecoveryMetadata | null;
			bytesBase64?: string;
	  }
	| TauriErrorEnvelope;

type TauriDraftListEnvelope =
	| ({ ok: true } & ExtBridgeDraftListResult)
	| TauriErrorEnvelope;

type TauriDraftPutEnvelope =
	| ({ ok: true } & ExtBridgeDraftPutResult)
	| TauriErrorEnvelope;

type TauriDraftDiscardEnvelope =
	| ({ ok: true } & ExtBridgeDraftDiscardResult)
	| TauriErrorEnvelope;

type TauriDraftPurgeEnvelope =
	| { ok: true; removed?: number }
	| TauriErrorEnvelope;

async function defaultTauriInvoke<T>(
	cmd: string,
	args?: Record<string, unknown>,
): Promise<T> {
	const { invoke } = await import("@tauri-apps/api/core");
	return invoke<T>(cmd, args);
}

function throwTauriDraftError(
	res: TauriErrorEnvelope,
	fallbackMessage: string,
): never {
	throw new ExtBridgeDraftStoreError(
		res.errorCode ?? "IO_ERROR",
		res.error ?? fallbackMessage,
	);
}

export function createTauriPlatformAdapter(
	invokeFn?: TauriInvokeFn,
	draftStoreOverride?: ExtBridgeDraftStore,
): ExtBridgePlatformAdapter {
	const invoke: TauriInvokeFn = invokeFn ?? defaultTauriInvoke;

	const draftStore: ExtBridgeDraftStore = draftStoreOverride ?? {
		async probe(
			accountScopeHash: string,
			appId: string,
		): Promise<ExtBridgeDraftProbeResult> {
			const res = await invoke<TauriDraftProbeEnvelope>(
				"ext_bridge_draft_probe",
				{ accountScopeHash, appId },
			);
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_probe failed");
			}
			return {
				available: res.available === true,
				maxBytesPerSnapshot: res.maxBytesPerSnapshot,
				maxSnapshots: res.maxSnapshots,
				ttlDays: res.ttlDays,
			};
		},

		async get(
			accountScopeHash: string,
			appId: string,
			docKey: string,
		): Promise<ExtBridgeDraftGetResult> {
			const res = await invoke<TauriDraftGetEnvelope>("ext_bridge_draft_get", {
				accountScopeHash,
				appId,
				docKey,
			});
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_get failed");
			}
			if (!res.record) {
				return { record: null };
			}
			if (res.bytesBase64 === undefined) {
				return { record: res.record };
			}
			try {
				return {
					record: res.record,
					bytes: base64ToUint8Array(res.bytesBase64),
				};
			} catch (err) {
				throw new ExtBridgeDraftStoreError(
					"IO_ERROR",
					`Invalid base64 payload from ext_bridge_draft_get: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		},

		async list(
			accountScopeHash: string,
			appId: string,
			keyPrefix?: string,
		): Promise<ExtBridgeDraftListResult> {
			const res = await invoke<TauriDraftListEnvelope>(
				"ext_bridge_draft_list",
				{
					accountScopeHash,
					appId,
					...(keyPrefix !== undefined ? { keyPrefix } : {}),
				},
			);
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_list failed");
			}
			return { records: res.records ?? [] };
		},

		async put(
			accountScopeHash: string,
			appId: string,
			record: TempRecoveryMetadata,
			bytes: Uint8Array,
		): Promise<ExtBridgeDraftPutResult> {
			const res = await invoke<TauriDraftPutEnvelope>("ext_bridge_draft_put", {
				accountScopeHash,
				appId,
				record,
				bytesBase64: uint8ArrayToBase64(bytes),
			});
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_put failed");
			}
			return { savedAtMs: res.savedAtMs };
		},

		async discard(
			accountScopeHash: string,
			appId: string,
			docKey: string,
		): Promise<ExtBridgeDraftDiscardResult> {
			const res = await invoke<TauriDraftDiscardEnvelope>(
				"ext_bridge_draft_discard",
				{ accountScopeHash, appId, docKey },
			);
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_discard failed");
			}
			return { discarded: res.discarded === true };
		},

		async purgeApp(
			accountScopeHash: string,
			appId: string,
		): Promise<number> {
			const res = await invoke<TauriDraftPurgeEnvelope>(
				"ext_bridge_draft_purge_app",
				{ accountScopeHash, appId },
			);
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_purge_app failed");
			}
			return res.removed ?? 0;
		},

		async purgeAccount(accountScopeHash: string): Promise<number> {
			const res = await invoke<TauriDraftPurgeEnvelope>(
				"ext_bridge_draft_purge_account",
				{ accountScopeHash },
			);
			if (!res.ok) {
				throwTauriDraftError(res, "ext_bridge_draft_purge_account failed");
			}
			return res.removed ?? 0;
		},
	};

	return {
		saveCommitMode: "two_phase",
		draftStore,
		async openFile(
			req: ExtBridgeOpenFileRequest,
		): Promise<ExtBridgeOpenFileAdapterResult> {
			try {
				const res = await invoke<TauriOpenFileEnvelope>(
					"ext_bridge_open_file",
					req.accept !== undefined ? { accept: [...req.accept] } : {},
				);
				if (!res.ok) {
					return {
						ok: false,
						errorCode: res.errorCode ?? "IO_ERROR",
						error: res.error ?? "Native openFile failed",
					};
				}
				try {
					const bytes = base64ToUint8Array(res.bytesBase64);
					return {
						ok: true,
						fileName: res.fileName,
						bytes,
						...(res.source !== undefined ? { source: res.source } : {}),
						sourcePath: res.sourcePath ?? null,
					};
				} catch (err) {
					return {
						ok: false,
						errorCode: "IO_ERROR",
						error: `Invalid base64 payload from ext_bridge_open_file: ${err instanceof Error ? err.message : String(err)}`,
					};
				}
			} catch (err) {
				return {
					ok: false,
					errorCode: "IO_ERROR",
					error: err instanceof Error ? err.message : String(err),
				};
			}
		},

		async prepareTwoPhaseSave(
			req: ExtBridgeSaveCopyRequest,
		): Promise<ExtBridgeTwoPhasePrepareResult> {
			try {
				const res = await invoke<TauriPrepareSaveEnvelope>(
					"ext_bridge_prepare_save_copy",
					{
						fileName: req.fileName,
						mimeType: req.mimeType,
						bytesBase64: uint8ArrayToBase64(req.bytes),
						...(req.suggestedPath !== undefined
							? { suggestedPath: req.suggestedPath }
							: {}),
						...(req.docRevision !== undefined
							? { docRevision: req.docRevision }
							: {}),
					},
				);
				if (!res.ok) {
					return {
						ok: false,
						errorCode: res.errorCode ?? "IO_ERROR",
						error: res.error ?? "Native prepare_save_copy failed",
					};
				}
				if (
					typeof res.sessionId !== "string" ||
					res.sessionId.trim().length === 0
				) {
					return {
						ok: false,
						errorCode: "IO_ERROR",
						error: "Native prepare_save_copy returned empty sessionId",
					};
				}
				const sessionId = res.sessionId;
				return {
					ok: true,
					commitWrite: async (): Promise<ExtBridgeSaveCopyCommitResult> => {
						try {
							const commitRes = await invoke<TauriCommitSaveEnvelope>(
								"ext_bridge_commit_save_copy",
								{ sessionId },
							);
							if (!commitRes.ok) {
								return {
									ok: false,
									errorCode: commitRes.errorCode ?? "IO_ERROR",
									error: commitRes.error ?? "Native commit_save_copy failed",
								};
							}
							return {
								ok: true,
								confirmed: commitRes.confirmed === true,
								...(commitRes.savedPath !== undefined
									? { savedPath: commitRes.savedPath }
									: {}),
								...(commitRes.docRevision !== undefined
									? { docRevision: commitRes.docRevision }
									: {}),
							};
						} catch (err) {
							return {
								ok: false,
								errorCode: "IO_ERROR",
								error: err instanceof Error ? err.message : String(err),
							};
						}
					},
					abort: async (): Promise<void> => {
						await invoke<TauriAbortSaveEnvelope>("ext_bridge_abort_save_copy", {
							sessionId,
						}).catch(() => {});
					},
				};
			} catch (err) {
				return {
					ok: false,
					errorCode: "IO_ERROR",
					error: err instanceof Error ? err.message : String(err),
				};
			}
		},

		async shareFile(): Promise<ExtBridgeShareFileAdapterResult> {
			return {
				ok: false,
				errorCode: "UNSUPPORTED_HOST",
				error: "shareFile is not supported on desktop host",
			};
		},

		purgeApp: (accountScopeHash, appId) =>
			draftStore.purgeApp(accountScopeHash, appId),
		purgeAccount: (accountScopeHash) =>
			draftStore.purgeAccount(accountScopeHash),
	};
}

export function createDefaultExtBridgePlatformAdapter(
	draftStoreOverride?: ExtBridgeDraftStore,
): ExtBridgePlatformAdapter {
	const store = draftStoreOverride ?? getDefaultExtBridgeDraftStore();

	// 1. Capacitor native runtime (zero @capacitor/* imports)
	const capPlugin = getCapacitorExtBridgePlugin();
	if (capPlugin) {
		return createCapacitorPlatformAdapter(capPlugin, store);
	}

	// 2. Desktop Tauri native runtime
	if (isTauriDesktopHost()) {
		return createTauriPlatformAdapter(
			undefined,
			draftStoreOverride ?? activeDraftStoreOverride ?? undefined,
		);
	}

	// 3. Web fallback
	const runtimeLabel = isWebMode() ? "web" : "desktop";
	return {
		saveCommitMode: "unsupported",
		draftStore: store,
		async openFile(): Promise<ExtBridgeOpenFileAdapterResult> {
			return {
				ok: false,
				errorCode: "UNSUPPORTED_HOST",
				error: `openFile is not supported on ${runtimeLabel} host`,
			};
		},
		async shareFile(): Promise<ExtBridgeShareFileAdapterResult> {
			return {
				ok: false,
				errorCode: "UNSUPPORTED_HOST",
				error: `shareFile is not supported on ${runtimeLabel} host`,
			};
		},
		purgeApp: (accountScopeHash, appId) =>
			store.purgeApp(accountScopeHash, appId),
		purgeAccount: (accountScopeHash) => store.purgeAccount(accountScopeHash),
	};
}

/**
 * Purges all `draftSync` snapshots belonging to `appId` for the given (or
 * currently authenticated) account scope. Invoked on app uninstall.
 */
export async function purgeExtBridgeDraftsForApp(
	appId: string,
	accountId?: string | null,
	tenantScope?: string,
): Promise<number> {
	const resolvedAccountId =
		accountId !== undefined ? accountId : getWebAuthenticatedUserId();
	const accountScopeHash = await computeAccountScopeHash(
		resolvedAccountId,
		tenantScope,
	);
	const adapter = createDefaultExtBridgePlatformAdapter();
	let removed = await adapter.purgeApp(accountScopeHash, appId);
	if (accountId === undefined && accountScopeHash !== "local-anon") {
		// Best-effort cleanup of any anonymous-scope drafts for the same app.
		removed += await adapter.purgeApp("local-anon", appId).catch(() => 0);
	}
	return removed;
}

/**
 * Purges all `draftSync` snapshots belonging to `accountId` across all apps.
 * Invoked on logout, token revocation, or account switch.
 */
export async function purgeExtBridgeDraftsForAccount(
	accountId: string | null | undefined,
	tenantScope?: string,
): Promise<number> {
	const accountScopeHash = await computeAccountScopeHash(
		accountId,
		tenantScope,
	);
	const adapter = createDefaultExtBridgePlatformAdapter();
	return adapter.purgeAccount(accountScopeHash);
}
