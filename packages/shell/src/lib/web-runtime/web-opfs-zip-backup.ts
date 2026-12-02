import { type Zippable, strToU8, unzipSync, zipSync } from "fflate";
import { WEB_ADK_OPFS_DIR, webAdkOpfsPath } from "./web-adk-path";
import { type WebFs, getWebFs } from "./web-fs";
import { WEB_KB_UPDATED_EVENT, compileWorkspaceKb } from "./web-kb-bridge";
import { isSensitiveMemoryPath } from "./web-memory-store";

/** Max files allowed in a local OPFS workspace ZIP archive (zip-bomb defense). */
export const OPFS_ZIP_BACKUP_MAX_FILES = 500;
/** Max total uncompressed bytes allowed in a local OPFS workspace ZIP archive (50 MiB). */
export const OPFS_ZIP_BACKUP_MAX_BYTES = 50 * 1024 * 1024;
/** Metadata manifest stored at root of exported ZIP archives. */
export const OPFS_ZIP_BACKUP_MANIFEST_NAME = "naia-backup-manifest.json";

/**
 * Default seed boilerplate created in `naia-adk/work/index.md` by `ensureAxSeedData`.
 * Kept in sync so `hasUserOpfsFiles()` treats an untouched seed file as empty.
 */
export const DEFAULT_SEED_WORK_INDEX_CONTENT = `# 개인 로컬 AX 대시보드 시작하기

이 공간은 브라우저 로컬 워크스페이스(\`opfs://naia-adk/\`)에 저장됩니다.
별도 서버 없이 단일 나이아 에이전트와 함께 일정·문서·웹 미리보기를 관리할 수 있습니다.

## 주요 흐름
1. **일정·알림**: 반복 업무와 일정을 등록하고 알림이 울리는지 확인합니다.
2. **문서·지식**: 파일을 원본 파일명 그대로 업로드하고, 정리·보강한 뒤 \`AGENTS.md\`에 반영합니다.
3. **웹 미리보기**: 승인된 문서를 인터랙티브 HTML 페이지로 변환해 바로 미리보고 수정합니다.
`;

export interface OpfsZipBackupExportResult {
	blob: Blob;
	filename: string;
	fileCount: number;
	totalBytes: number;
}

export interface OpfsZipBackupImportResult {
	restoredCount: number;
	skippedCount: number;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * Validates and normalizes a relative path inside the OPFS backup allowlist.
 * Returns normalized relative path (without `naia-adk/` prefix) or `null` if disallowed.
 */
export function normalizeAllowedBackupRelPath(rawPath: string): string | null {
	if (!rawPath || typeof rawPath !== "string") return null;
	if (
		rawPath.startsWith("/") ||
		rawPath.endsWith("/") ||
		rawPath.includes("\\") ||
		CONTROL_CHAR_RE.test(rawPath)
	) {
		return null;
	}
	const segs = rawPath.split("/");
	for (const seg of segs) {
		if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
			return null;
		}
	}
	const relPath = segs.join("/");
	if (isSensitiveMemoryPath(relPath)) return null;

	if (relPath === "memory-personal.json") {
		return relPath;
	}
	if (segs.length >= 2 && (segs[0] === "work" || segs[0] === "knowledge")) {
		return relPath;
	}
	if (
		segs.length >= 3 &&
		segs[0] === "naia-settings" &&
		segs[1] === "memory"
	) {
		return relPath;
	}
	return null;
}

function isUntouchedSeedWorkIndex(relPath: string, bytes: Uint8Array): boolean {
	if (relPath !== "work/index.md") return false;
	try {
		const text = new TextDecoder().decode(bytes);
		return text.trim() === DEFAULT_SEED_WORK_INDEX_CONTENT.trim();
	} catch {
		return false;
	}
}

async function readFileBytes(fs: WebFs, path: string): Promise<Uint8Array | null> {
	if (fs.readBytes) {
		return fs.readBytes(path);
	}
	const text = await fs.readText(path);
	if (text === null) return null;
	return strToU8(text);
}

interface CollectedOpfsFile {
	relPath: string;
	bytes: Uint8Array;
}

async function collectAllowedUserOpfsFiles(
	fs: WebFs,
	options: { ignoreUntouchedSeed?: boolean } = {},
): Promise<CollectedOpfsFile[]> {
	const collected: CollectedOpfsFile[] = [];
	const ignoreUntouchedSeed = options.ignoreUntouchedSeed ?? false;

	async function walkDir(relDir: string): Promise<void> {
		if (!fs.listEntries) return;
		const fullDir = webAdkOpfsPath(relDir);
		const entries = await fs.listEntries(fullDir);
		for (const name of [...entries].sort()) {
			if (!name || name.startsWith(".") || name.includes("/") || name.includes("\\")) {
				continue;
			}
			const childRel = `${relDir}/${name}`;
			if (isSensitiveMemoryPath(childRel)) continue;

			const fullChild = webAdkOpfsPath(childRel);
			const bytes = await readFileBytes(fs, fullChild);
			if (bytes !== null) {
				const allowed = normalizeAllowedBackupRelPath(childRel);
				if (!allowed) continue;
				if (ignoreUntouchedSeed && isUntouchedSeedWorkIndex(allowed, bytes)) {
					continue;
				}
				collected.push({ relPath: allowed, bytes });
			} else {
				await walkDir(childRel);
			}
		}
	}

	const rootDirs = ["work", "knowledge", "naia-settings/memory"] as const;
	for (const relDir of rootDirs) {
		if (await fs.exists(webAdkOpfsPath(relDir))) {
			await walkDir(relDir);
		}
	}

	const memoryPersonalFull = webAdkOpfsPath("memory-personal.json");
	if (await fs.exists(memoryPersonalFull)) {
		const bytes = await readFileBytes(fs, memoryPersonalFull);
		if (bytes !== null) {
			collected.push({ relPath: "memory-personal.json", bytes });
		}
	}

	collected.sort((a, b) => a.relPath.localeCompare(b.relPath));
	return collected;
}

/**
 * Checks whether user-created or modified files exist under OPFS workspace paths
 * (`work/`, `knowledge/`, `memory-personal.json`, `naia-settings/memory/`),
 * ignoring untouched default seed `work/index.md`.
 */
export async function hasUserOpfsFiles(fs: WebFs = getWebFs()): Promise<boolean> {
	const files = await collectAllowedUserOpfsFiles(fs, {
		ignoreUntouchedSeed: true,
	});
	return files.length > 0;
}

function formatBackupFilename(now: Date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const yyyy = now.getFullYear();
	const mm = pad(now.getMonth() + 1);
	const dd = pad(now.getDate());
	const hh = pad(now.getHours());
	const mi = pad(now.getMinutes());
	const ss = pad(now.getSeconds());
	return `naia-workspace-backup-${yyyy}${mm}${dd}-${hh}${mi}${ss}.zip`;
}

/**
 * Collects user OPFS workspace files, bundles them into a standard ZIP archive
 * with `naia-backup-manifest.json` using `fflate.zipSync`, and returns a Blob.
 */
export async function exportOpfsWorkspaceZip(
	fs: WebFs = getWebFs(),
): Promise<OpfsZipBackupExportResult> {
	const files = await collectAllowedUserOpfsFiles(fs, {
		ignoreUntouchedSeed: true,
	});

	if (files.length > OPFS_ZIP_BACKUP_MAX_FILES) {
		throw new Error(
			`opfs_zip_backup_file_limit_exceeded:${files.length}/${OPFS_ZIP_BACKUP_MAX_FILES}`,
		);
	}

	let totalBytes = 0;
	const zippable: Zippable = {};
	for (const file of files) {
		totalBytes += file.bytes.byteLength;
		if (totalBytes > OPFS_ZIP_BACKUP_MAX_BYTES) {
			throw new Error(
				`opfs_zip_backup_size_limit_exceeded:${totalBytes}/${OPFS_ZIP_BACKUP_MAX_BYTES}`,
			);
		}
		zippable[file.relPath] = file.bytes;
	}

	const manifest = {
		version: 1,
		exportedAt: new Date().toISOString(),
		fileCount: files.length,
	};
	zippable[OPFS_ZIP_BACKUP_MANIFEST_NAME] = strToU8(
		`${JSON.stringify(manifest, null, 2)}\n`,
	);

	const zipped = zipSync(zippable, { level: 6 });
	const copy = new Uint8Array(zipped.byteLength);
	copy.set(zipped);
	const blob = new Blob([copy], { type: "application/zip" });

	return {
		blob,
		filename: formatBackupFilename(),
		fileCount: files.length,
		totalBytes,
	};
}

function dispatchKbUpdated(detail: {
	scope: string;
	sources: number;
	cards: number;
}): void {
	if (
		typeof window !== "undefined" &&
		typeof window.dispatchEvent === "function"
	) {
		window.dispatchEvent(new CustomEvent(WEB_KB_UPDATED_EVENT, { detail }));
	}
}

/**
 * Restores a local OPFS workspace ZIP archive with Zip-Slip, allowlist,
 * sensitive-path, and zip-bomb defenses, then recompiles workspace KB.
 */
export async function importOpfsWorkspaceZip(
	zipBytes: Uint8Array,
	fs: WebFs = getWebFs(),
): Promise<OpfsZipBackupImportResult> {
	if (!(zipBytes instanceof Uint8Array) || zipBytes.byteLength === 0) {
		throw new Error("opfs_zip_backup_empty_archive");
	}
	if (zipBytes.byteLength > OPFS_ZIP_BACKUP_MAX_BYTES) {
		throw new Error("opfs_zip_backup_archive_too_large");
	}

	let unzipped: Record<string, Uint8Array>;
	try {
		unzipped = unzipSync(zipBytes);
	} catch (err) {
		throw new Error(
			`opfs_zip_backup_invalid_zip:${err instanceof Error ? err.message : String(err)}`,
		);
	}

	// Phase 1: Validate every entry atomically before writing anything to OPFS.
	const validated: CollectedOpfsFile[] = [];
	let totalBytes = 0;
	let skippedCount = 0;

	for (const [rawName, data] of Object.entries(unzipped)) {
		// Directory entries in ZIP archives end with "/"
		if (rawName.endsWith("/")) {
			continue;
		}
		if (rawName === OPFS_ZIP_BACKUP_MANIFEST_NAME) {
			continue;
		}

		const relPath = normalizeAllowedBackupRelPath(rawName);
		if (!relPath) {
			throw new Error(`opfs_zip_backup_disallowed_path:${rawName}`);
		}

		if (validated.length >= OPFS_ZIP_BACKUP_MAX_FILES) {
			throw new Error(
				`opfs_zip_backup_file_limit_exceeded:${OPFS_ZIP_BACKUP_MAX_FILES}`,
			);
		}
		totalBytes += data.byteLength;
		if (totalBytes > OPFS_ZIP_BACKUP_MAX_BYTES) {
			throw new Error(
				`opfs_zip_backup_size_limit_exceeded:${OPFS_ZIP_BACKUP_MAX_BYTES}`,
			);
		}

		validated.push({ relPath, bytes: data });
	}

	// Phase 2: Write validated files to OPFS.
	for (const item of validated) {
		await fs.writeBytes(`${WEB_ADK_OPFS_DIR}/${item.relPath}`, item.bytes);
	}

	// Phase 3: Recompile workspace KB so restored docs appear in Knowledge immediately.
	const compiled = await compileWorkspaceKb(undefined, fs);
	dispatchKbUpdated(compiled);

	return {
		restoredCount: validated.length,
		skippedCount,
	};
}

/**
 * Clears user OPFS workspace directories/files after logout and notifies KB listeners.
 */
export async function clearOpfsWorkspaceAfterLogout(
	fs: WebFs = getWebFs(),
): Promise<void> {
	const dirsToRemove = [
		webAdkOpfsPath("work"),
		webAdkOpfsPath("knowledge"),
		webAdkOpfsPath("naia-settings/memory"),
		webAdkOpfsPath("naia-settings/knowledge"),
	];
	const filesToRemove = [webAdkOpfsPath("memory-personal.json")];

	if (fs.removeDir || fs.removeFile) {
		for (const dir of dirsToRemove) {
			if (fs.removeDir) {
				await fs.removeDir(dir);
			}
		}
		for (const file of filesToRemove) {
			if (fs.removeFile) {
				await fs.removeFile(file);
			}
		}
	} else if (fs.clearRoot) {
		await fs.clearRoot();
	}

	dispatchKbUpdated({ scope: "workspace", sources: 0, cards: 0 });
}

/**
 * Triggers a standard browser file download for a ZIP Blob.
 */
export function triggerZipDownload(blob: Blob, filename: string): void {
	if (typeof document === "undefined" || typeof URL === "undefined") {
		throw new Error("browser_download_unavailable");
	}
	const url = URL.createObjectURL(blob);
	try {
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = filename;
		anchor.style.display = "none";
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
	} finally {
		URL.revokeObjectURL(url);
	}
}
