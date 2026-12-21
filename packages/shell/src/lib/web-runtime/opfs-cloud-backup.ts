import { WEB_ADK_OPFS_DIR, webAdkOpfsPath } from "./web-adk-path";
import {
	type WebFs,
	getWebFs,
	isCanonicalAxPath,
	validateAndSplitPath,
} from "./web-fs";

/** Compressed/encrypted 1-slot backup hard cap: 5 GiB (PLAN-OPFS-BLOB-SYNC-20261130 §3). */
export const OPFS_BACKUP_MAX_BYTES = 5 * 1024 * 1024 * 1024;

/** Workspace directories included in the 1-slot OPFS cloud backup. */
export const OPFS_BACKUP_ROOT_DIRS = [
	"work",
	".ax",
	"ax",
	"conversations",
	"naia-settings",
] as const;

/** Self-describing binary envelope magic: ASCII "NAIABKP1" (8 bytes). */
export const OPFS_BACKUP_MAGIC = new Uint8Array([
	0x4e, 0x41, 0x49, 0x41, 0x42, 0x4b, 0x50, 0x31,
]);

export const OPFS_BACKUP_FORMAT_VERSION = 1;
export const OPFS_BACKUP_PBKDF2_ITERATIONS = 310_000;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const HEADER_BYTES = OPFS_BACKUP_MAGIC.byteLength + 1 + 4 + SALT_BYTES + IV_BYTES; // 41 bytes
const AES_GCM_TAG_BYTES = 16;

export type OpfsBackupErrorCode =
	| "EMPTY_PASSPHRASE"
	| "SIZE_LIMIT_EXCEEDED"
	| "INVALID_ENVELOPE"
	| "DECRYPTION_FAILED"
	| "HASH_MISMATCH"
	| "UNSUPPORTED_ARCHIVE";

export class OpfsBackupError extends Error {
	readonly code: OpfsBackupErrorCode;

	constructor(code: OpfsBackupErrorCode, message: string) {
		super(message);
		this.name = "OpfsBackupError";
		this.code = code;
	}
}

export interface OpfsBackupFileEntry {
	path: string;
	data: Uint8Array;
}

interface ArchiveManifest {
	version: 1;
	createdAt: string;
	files: Array<{ path: string; size: number }>;
}

export interface EncryptedOpfsBackupResult {
	envelope: Uint8Array;
	sha256: string;
	sizeBytes: number;
	fileCount: number;
	rawBytes: number;
}

export interface RestoredOpfsBackupResult {
	fileCount: number;
	restoredBytes: number;
	createdAt: string;
}

function toExactBuffer(bytes: Uint8Array): ArrayBuffer {
	if (
		bytes.byteOffset === 0 &&
		bytes.byteLength === bytes.buffer.byteLength &&
		bytes.buffer instanceof ArrayBuffer
	) {
		return bytes.buffer;
	}
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

function normalizePassphrase(passphrase: string): string {
	if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
		throw new OpfsBackupError(
			"EMPTY_PASSPHRASE",
			"복구 패스프레이즈를 입력해 주세요. (Recovery passphrase is required)",
		);
	}
	return passphrase;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", toExactBuffer(data));
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i].toString(16).padStart(2, "0");
	}
	return hex;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const c of chunks) total += c.byteLength;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		out.set(c, offset);
		offset += c.byteLength;
	}
	return out;
}

async function readStreamToBytes(
	stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value && value.byteLength > 0) {
				chunks.push(value instanceof Uint8Array ? value : new Uint8Array(value));
			}
		}
	} finally {
		reader.releaseLock();
	}
	return concatUint8Arrays(chunks);
}

export async function gzipCompress(data: Uint8Array): Promise<Uint8Array> {
	if (typeof CompressionStream !== "undefined") {
		const cs = new CompressionStream("gzip");
		const writer = cs.writable.getWriter();
		const writePromise = writer
			.write(new Uint8Array(toExactBuffer(data)))
			.then(() => writer.close());
		const readPromise = readStreamToBytes(cs.readable);
		const [, result] = await Promise.all([writePromise, readPromise]);
		return result;
	}
	// Clean fallback for test runtimes without global CompressionStream
	const zlib = await import("node:zlib");
	return new Uint8Array(zlib.gzipSync(data));
}

export async function gzipDecompress(data: Uint8Array): Promise<Uint8Array> {
	if (typeof DecompressionStream !== "undefined") {
		const ds = new DecompressionStream("gzip");
		const writer = ds.writable.getWriter();
		const writePromise = writer
			.write(new Uint8Array(toExactBuffer(data)))
			.then(() => writer.close());
		const readPromise = readStreamToBytes(ds.readable);
		const [, result] = await Promise.all([writePromise, readPromise]);
		return result;
	}
	const zlib = await import("node:zlib");
	return new Uint8Array(zlib.gunzipSync(data));
}

function isAllowedBackupPath(
	path: string,
	rootDirs: readonly string[] = OPFS_BACKUP_ROOT_DIRS,
): boolean {
	try {
		const segs = validateAndSplitPath(path);
		if (segs.length < 3 || segs[0] !== WEB_ADK_OPFS_DIR) return false;
		return rootDirs.includes(segs[1]);
	} catch {
		return false;
	}
}

export async function collectOpfsWorkspaceFiles(
	fs: WebFs = getWebFs(),
	rootDirs: readonly string[] = OPFS_BACKUP_ROOT_DIRS,
): Promise<OpfsBackupFileEntry[]> {
	const files: OpfsBackupFileEntry[] = [];

	async function walkDir(dirPath: string): Promise<void> {
		if (!fs.listEntries) return;
		const entries = await fs.listEntries(dirPath);
		for (const name of [...entries].sort()) {
			const childPath = `${dirPath}/${name}`;
			let bytes: Uint8Array | null = null;
			if (fs.readBytes) {
				bytes = await fs.readBytes(childPath);
			} else {
				const text = await fs.readText(childPath);
				if (text !== null) {
					bytes = new TextEncoder().encode(text);
				}
			}
			if (bytes !== null) {
				files.push({ path: childPath, data: bytes });
			} else {
				await walkDir(childPath);
			}
		}
	}

	for (const rootDir of rootDirs) {
		const fullRoot = webAdkOpfsPath(rootDir);
		if (await fs.exists(fullRoot)) {
			await walkDir(fullRoot);
		}
	}

	files.sort((a, b) => a.path.localeCompare(b.path));
	return files;
}

export function packOpfsArchive(
	files: readonly OpfsBackupFileEntry[],
	createdAt = new Date().toISOString(),
): Uint8Array {
	const manifest: ArchiveManifest = {
		version: 1,
		createdAt,
		files: files.map((f) => ({ path: f.path, size: f.data.byteLength })),
	};
	const headerBytes = new TextEncoder().encode(JSON.stringify(manifest));
	let payloadBytes = 0;
	for (const f of files) payloadBytes += f.data.byteLength;

	const out = new Uint8Array(4 + headerBytes.byteLength + payloadBytes);
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
	view.setUint32(0, headerBytes.byteLength, false);
	out.set(headerBytes, 4);

	let offset = 4 + headerBytes.byteLength;
	for (const f of files) {
		out.set(f.data, offset);
		offset += f.data.byteLength;
	}
	return out;
}

export function unpackOpfsArchive(
	archiveBytes: Uint8Array,
	rootDirs: readonly string[] = OPFS_BACKUP_ROOT_DIRS,
): { createdAt: string; files: OpfsBackupFileEntry[] } {
	if (archiveBytes.byteLength < 4) {
		throw new OpfsBackupError(
			"UNSUPPORTED_ARCHIVE",
			"백업 아카이브 형식이 올바르지 않습니다.",
		);
	}
	const view = new DataView(
		archiveBytes.buffer,
		archiveBytes.byteOffset,
		archiveBytes.byteLength,
	);
	const headerLen = view.getUint32(0, false);
	if (headerLen === 0 || 4 + headerLen > archiveBytes.byteLength) {
		throw new OpfsBackupError(
			"UNSUPPORTED_ARCHIVE",
			"백업 아카이브 헤더가 손상되었습니다.",
		);
	}

	let manifest: ArchiveManifest;
	try {
		const headerText = new TextDecoder().decode(
			archiveBytes.subarray(4, 4 + headerLen),
		);
		manifest = JSON.parse(headerText) as ArchiveManifest;
	} catch {
		throw new OpfsBackupError(
			"UNSUPPORTED_ARCHIVE",
			"백업 아카이브 매니페스트를 해석할 수 없습니다.",
		);
	}

	if (
		!manifest ||
		manifest.version !== 1 ||
		!Array.isArray(manifest.files) ||
		typeof manifest.createdAt !== "string"
	) {
		throw new OpfsBackupError(
			"UNSUPPORTED_ARCHIVE",
			"지원하지 않는 백업 아카이브 버전입니다.",
		);
	}

	const files: OpfsBackupFileEntry[] = [];
	const seenPaths = new Set<string>();
	const seenCanonicalAxPaths = new Set<string>();
	let offset = 4 + headerLen;
	for (const item of manifest.files) {
		if (
			!item ||
			typeof item.path !== "string" ||
			typeof item.size !== "number" ||
			!Number.isInteger(item.size) ||
			item.size < 0 ||
			!isAllowedBackupPath(item.path, rootDirs)
		) {
			throw new OpfsBackupError(
				"UNSUPPORTED_ARCHIVE",
				`유효하지 않은 백업 경로입니다: ${String(item?.path)}`,
			);
		}
		if (seenPaths.has(item.path)) {
			throw new OpfsBackupError(
				"UNSUPPORTED_ARCHIVE",
				`중복된 백업 경로입니다: ${item.path}`,
			);
		}
		seenPaths.add(item.path);
		if (isCanonicalAxPath(item.path)) {
			const canonicalKey = item.path.trim().replace(/\\/g, "/").toLowerCase();
			if (seenCanonicalAxPaths.has(canonicalKey)) {
				throw new OpfsBackupError(
					"UNSUPPORTED_ARCHIVE",
					`중복된 .ax 백업 경로입니다: ${item.path}`,
				);
			}
			seenCanonicalAxPaths.add(canonicalKey);
		}
		if (offset + item.size > archiveBytes.byteLength) {
			throw new OpfsBackupError(
				"UNSUPPORTED_ARCHIVE",
				"백업 아카이브 데이터가 잘렸습니다.",
			);
		}
		files.push({
			path: item.path,
			data: archiveBytes.slice(offset, offset + item.size),
		});
		offset += item.size;
	}

	if (offset !== archiveBytes.byteLength) {
		throw new OpfsBackupError(
			"UNSUPPORTED_ARCHIVE",
			"백업 아카이브 길이가 일치하지 않습니다.",
		);
	}

	return { createdAt: manifest.createdAt, files };
}

async function deriveAesKey(
	passphrase: string,
	salt: Uint8Array,
	iterations: number,
	usages: KeyUsage[],
): Promise<CryptoKey> {
	const rawKey = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(passphrase),
		"PBKDF2",
		false,
		["deriveKey"],
	);
	return crypto.subtle.deriveKey(
		{
			name: "PBKDF2",
			hash: "SHA-256",
			salt: toExactBuffer(salt),
			iterations,
		},
		rawKey,
		{ name: "AES-GCM", length: 256 },
		false,
		usages,
	);
}

export async function encryptOpfsArchive(
	compressed: Uint8Array,
	passphrase: string,
	opts?: { maxBytes?: number; pbkdf2Iterations?: number },
): Promise<{ envelope: Uint8Array; sha256: string; sizeBytes: number }> {
	const normalized = normalizePassphrase(passphrase);
	const maxBytes = opts?.maxBytes ?? OPFS_BACKUP_MAX_BYTES;
	const iterations = opts?.pbkdf2Iterations ?? OPFS_BACKUP_PBKDF2_ITERATIONS;

	if (compressed.byteLength + HEADER_BYTES + AES_GCM_TAG_BYTES > maxBytes) {
		throw new OpfsBackupError(
			"SIZE_LIMIT_EXCEEDED",
			`암호화 백업 크기가 최대 한도(${Math.round(maxBytes / (1024 * 1024 * 1024))} GiB)를 초과했습니다.`,
		);
	}

	const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const key = await deriveAesKey(normalized, salt, iterations, ["encrypt"]);
	const cipherBuf = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv: toExactBuffer(iv) },
		key,
		toExactBuffer(compressed),
	);
	const ciphertext = new Uint8Array(cipherBuf);

	const envelope = new Uint8Array(HEADER_BYTES + ciphertext.byteLength);
	const view = new DataView(
		envelope.buffer,
		envelope.byteOffset,
		envelope.byteLength,
	);
	envelope.set(OPFS_BACKUP_MAGIC, 0);
	envelope[8] = OPFS_BACKUP_FORMAT_VERSION;
	view.setUint32(9, iterations, false);
	envelope.set(salt, 13);
	envelope.set(iv, 29);
	envelope.set(ciphertext, HEADER_BYTES);

	if (envelope.byteLength > maxBytes) {
		throw new OpfsBackupError(
			"SIZE_LIMIT_EXCEEDED",
			`암호화 백업 크기가 최대 한도(${Math.round(maxBytes / (1024 * 1024 * 1024))} GiB)를 초과했습니다.`,
		);
	}

	const sha256 = await sha256Hex(envelope);
	return { envelope, sha256, sizeBytes: envelope.byteLength };
}

export async function decryptOpfsArchive(
	envelope: Uint8Array,
	passphrase: string,
	opts?: { expectedSha256?: string },
): Promise<Uint8Array> {
	const normalized = normalizePassphrase(passphrase);

	if (opts?.expectedSha256) {
		const actual = await sha256Hex(envelope);
		if (actual.toLowerCase() !== opts.expectedSha256.trim().toLowerCase()) {
			throw new OpfsBackupError(
				"HASH_MISMATCH",
				"다운로드된 백업 파일의 무결성(SHA-256) 검증에 실패했습니다.",
			);
		}
	}

	if (envelope.byteLength < HEADER_BYTES + AES_GCM_TAG_BYTES) {
		throw new OpfsBackupError(
			"INVALID_ENVELOPE",
			"암호화 백업 파일 헤더가 손상되었습니다.",
		);
	}

	for (let i = 0; i < OPFS_BACKUP_MAGIC.length; i++) {
		if (envelope[i] !== OPFS_BACKUP_MAGIC[i]) {
			throw new OpfsBackupError(
				"INVALID_ENVELOPE",
				"지원하지 않는 백업 파일 형식입니다.",
			);
		}
	}

	const version = envelope[8];
	if (version !== OPFS_BACKUP_FORMAT_VERSION) {
		throw new OpfsBackupError(
			"INVALID_ENVELOPE",
			`지원하지 않는 암호화 백업 버전입니다: ${version}`,
		);
	}

	const view = new DataView(
		envelope.buffer,
		envelope.byteOffset,
		envelope.byteLength,
	);
	const iterations = view.getUint32(9, false);
	if (iterations < 1) {
		throw new OpfsBackupError(
			"INVALID_ENVELOPE",
			"암호화 키 파생 파라미터가 올바르지 않습니다.",
		);
	}

	const salt = envelope.subarray(13, 29);
	const iv = envelope.subarray(29, 41);
	const ciphertext = envelope.subarray(HEADER_BYTES);

	const key = await deriveAesKey(normalized, salt, iterations, ["decrypt"]);
	try {
		const plainBuf = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: toExactBuffer(iv) },
			key,
			toExactBuffer(ciphertext),
		);
		return new Uint8Array(plainBuf);
	} catch {
		throw new OpfsBackupError(
			"DECRYPTION_FAILED",
			"복구 패스프레이즈가 올바르지 않거나 백업 파일이 손상되었습니다. (Wrong passphrase or corrupted backup)",
		);
	}
}

export async function createEncryptedOpfsBackup(
	passphrase: string,
	opts?: {
		fs?: WebFs;
		rootDirs?: readonly string[];
		maxBytes?: number;
		pbkdf2Iterations?: number;
	},
): Promise<EncryptedOpfsBackupResult> {
	const normalized = normalizePassphrase(passphrase);
	const fs = opts?.fs ?? getWebFs();
	const rootDirs = opts?.rootDirs ?? OPFS_BACKUP_ROOT_DIRS;
	const maxBytes = opts?.maxBytes ?? OPFS_BACKUP_MAX_BYTES;

	const files = await collectOpfsWorkspaceFiles(fs, rootDirs);
	let rawBytes = 0;
	for (const f of files) rawBytes += f.data.byteLength;

	const packed = packOpfsArchive(files);
	const compressed = await gzipCompress(packed);
	if (compressed.byteLength > maxBytes) {
		throw new OpfsBackupError(
			"SIZE_LIMIT_EXCEEDED",
			`압축 백업 크기가 최대 한도(${Math.round(maxBytes / (1024 * 1024 * 1024))} GiB)를 초과했습니다.`,
		);
	}

	const { envelope, sha256, sizeBytes } = await encryptOpfsArchive(
		compressed,
		normalized,
		{ maxBytes, pbkdf2Iterations: opts?.pbkdf2Iterations },
	);

	return {
		envelope,
		sha256,
		sizeBytes,
		fileCount: files.length,
		rawBytes,
	};
}

export async function restoreEncryptedOpfsBackup(
	envelope: Uint8Array,
	passphrase: string,
	opts?: {
		fs?: WebFs;
		rootDirs?: readonly string[];
		expectedSha256?: string;
		clearBeforeRestore?: boolean;
	},
): Promise<RestoredOpfsBackupResult> {
	const fs = opts?.fs ?? getWebFs();
	const rootDirs = opts?.rootDirs ?? OPFS_BACKUP_ROOT_DIRS;
	const clearBeforeRestore = opts?.clearBeforeRestore ?? true;

	// Decrypt, decompress, and validate all archive entries BEFORE mutating OPFS.
	const compressed = await decryptOpfsArchive(envelope, passphrase, {
		expectedSha256: opts?.expectedSha256,
	});
	const packed = await gzipDecompress(compressed);
	const { createdAt, files } = unpackOpfsArchive(packed, rootDirs);

	const clearedAxDir = Boolean(
		clearBeforeRestore && fs.removeDir && rootDirs.includes(".ax"),
	);
	if (clearBeforeRestore && fs.removeDir) {
		for (const rootDir of rootDirs) {
			await fs.removeDir(webAdkOpfsPath(rootDir));
		}
	}

	let restoredBytes = 0;
	for (const entry of files) {
		if (isCanonicalAxPath(entry.path)) {
			if (clearedAxDir) {
				await fs.writeBytes(entry.path, entry.data, { ifNoneMatch: "*" });
			} else if (typeof fs.readTextWithEtag === "function") {
				const { etag } = await fs.readTextWithEtag(entry.path);
				await fs.writeBytes(
					entry.path,
					entry.data,
					!etag || etag === "absent"
						? { ifNoneMatch: "*" }
						: { expectedEtag: etag },
				);
			} else {
				await fs.writeBytes(entry.path, entry.data);
			}
		} else {
			await fs.writeBytes(entry.path, entry.data);
		}
		restoredBytes += entry.data.byteLength;
	}

	return {
		fileCount: files.length,
		restoredBytes,
		createdAt,
	};
}
