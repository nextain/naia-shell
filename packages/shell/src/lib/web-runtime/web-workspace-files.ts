import { isKioskDemo } from "../kiosk-demo/flag";
import { Logger } from "../logger";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { isKioskReadableParts, splitWebAdkPath } from "./web-adk-policy";
import {
	webBundledSettingsFileUrl,
	webSettingsImportExtensions,
} from "./web-settings-catalog";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "./web-nva-archive";
import { resolveWorkspaceMimeType } from "./web-mime";
import { getOpfsWebFs, getWebFs, isLocalBridgeWebFsActive, type WebFs } from "./web-fs";

export const WEB_WORKSPACE_IMPORT_ROOT = `${WEB_ADK_PATH}/work`;
const IMPORT_LOCK = "naia-web-workspace-file-import";

export interface WebWorkspaceImportTarget {
	path: string;
}

export interface ImportWebWorkspaceFileBeforeWriteInfo {
	opfsPath: string;
	relPath: string;
	existedBefore: boolean;
	prevBytes: Uint8Array | null;
	nextBytes: Uint8Array;
	fs: WebFs;
}

export interface ImportWebWorkspaceFileOptions {
	replace?: boolean;
	/**
	 * Optional captured WebFs adapter reference. When supplied, every check,
	 * backup read, write, and cleanup uses this exact adapter instead of
	 * calling `getWebFs()`.
	 */
	fs?: WebFs;
	/** Optional captured OPFS root directory name (e.g. `WEB_ADK_OPFS_DIR`). */
	adkOpfsDir?: string;
	/**
	 * Choose the final destination filename inside the cross-tab IMPORT_LOCK
	 * against a live directory existence check (`exists(name)`).
	 */
	chooseDestination?: (
		exists: (name: string) => Promise<boolean>,
	) => Promise<string>;
	/**
	 * Optional commit-time assertion tied to an import intent (account,
	 * workspace, storage namespace, original identity).
	 */
	assertBeforeCommit?: () => void;
	/**
	 * Called before `writeBytes` with the captured pre-image bytes and target
	 * bytes so the caller can persist backups and record rollback entries
	 * before any mutation happens (covers cancellation during `close()`).
	 */
	onBeforeWrite?: (
		info: ImportWebWorkspaceFileBeforeWriteInfo,
	) => Promise<void> | void;
	/**
	 * Called with `{ opfsPath, relPath, existedBefore, fs }` right after a write
	 * finishes so the caller can track committed files.
	 */
	onFileWritten?: (info: {
		opfsPath: string;
		relPath: string;
		existedBefore: boolean;
		fs: WebFs;
	}) => void;
}

/** In-process fallback chain when Web Locks is unavailable (bridge/jsdom/old WebView). */
let importQueue: Promise<unknown> = Promise.resolve();

export function withWorkspaceImportLock<T>(task: () => Promise<T>): Promise<T> {
	const run = (): Promise<T> => {
		const result = importQueue.then(task, task);
		importQueue = result.catch(() => {});
		return result;
	};
	try {
		const locks = globalThis.navigator?.locks;
		if (typeof locks?.request === "function") {
			return locks.request(IMPORT_LOCK, task).then((result) => result as T);
		}
	} catch {
		// Fall through to the in-process queue.
	}
	return run();
}

/**
 * Resolve only files inside this browser's ADK directory. R32: naia-settings 의
 * 앱 기본 파일은 WebFs 에 복사하지 않고 정적 자산을 그대로 읽는다.
 * `allowBundledFallback: false` 면 WebFs 실파일만 읽는다. 사용자 자산 복원
 * (소실 판정)은 번들 대체를 허용하지 않는다.
 */
export async function getWebWorkspaceFile(
	path: string,
	options?: { allowBundledFallback?: boolean },
): Promise<File> {
	if (isLocalBridgeWebFsActive()) {
		// Bridge readers live outside the boot entry chunk: load them lazily.
		const { readBridgeWorkspaceFile } = await import("./local-bridge-fs");
		try {
			return await readBridgeWorkspaceFile(path);
		} catch (error) {
			// Fallback to local browser OPFS for large settings assets (e.g. >16MB
			// .nva/.vrm/background uploaded over WSS relay).
			if (path.startsWith(`${WEB_ADK_PATH}/`)) {
				const opfsParts = splitWebAdkPath(path);
				if (opfsParts && (!isKioskDemo() || isKioskReadableParts(opfsParts))) {
					try {
						const opfsRel = webAdkOpfsPath(opfsParts.join("/"));
						const opfsBytes = await getOpfsWebFs().readBytes?.(opfsRel);
						if (opfsBytes) {
							const leaf = opfsParts[opfsParts.length - 1];
							const buffer = new ArrayBuffer(opfsBytes.byteLength);
							new Uint8Array(buffer).set(opfsBytes);
							return new File([buffer], leaf, {
								type: resolveWorkspaceMimeType(leaf),
							});
						}
					} catch {
						// Local OPFS missing/unavailable; fall through to bundled fallback or original error.
					}
				}
			}
			if (options?.allowBundledFallback === false || isKioskDemo()) throw error;
			const url = webBundledSettingsFileUrl(path);
			if (!url || !(error instanceof DOMException) || error.name !== "NotFoundError") {
				throw error;
			}
			Logger.debug("WebWorkspace", "Reading bundled settings asset", { url });
			const response = await fetch(url);
			if (!response.ok) throw new Error(`web_workspace_bundled_${response.status}`);
			const blob = await response.blob();
			const leaf = path.split("/").filter(Boolean).pop() ?? path;
			return new File([blob], leaf, { type: blob.type });
		}
	}
	if (!path.startsWith(`${WEB_ADK_PATH}/`))
		throw new Error("web_workspace_invalid_path");
	const parts = splitWebAdkPath(path);
	if (!parts || (isKioskDemo() && !isKioskReadableParts(parts))) {
		throw new Error("web_workspace_invalid_path");
	}
	const relPath = webAdkOpfsPath(parts.join("/"));
	try {
		const bytes = await getWebFs().readBytes?.(relPath);
		if (!bytes) throw new DOMException("Missing file", "NotFoundError");
		const leaf = parts[parts.length - 1];
		const buffer = new ArrayBuffer(bytes.byteLength);
		new Uint8Array(buffer).set(bytes);
		return new File([buffer], leaf, {
			type: resolveWorkspaceMimeType(leaf),
		});
	} catch (error) {
		const url =
			options?.allowBundledFallback === false || isKioskDemo()
				? null
				: webBundledSettingsFileUrl(path);
		if (!url || !(error instanceof DOMException) || error.name !== "NotFoundError")
			throw error;
		Logger.debug("WebWorkspace", "Reading bundled settings asset", { url });
		const response = await fetch(url);
		if (!response.ok) throw new Error(`web_workspace_bundled_${response.status}`);
		const blob = await response.blob();
		return new File([blob], parts[parts.length - 1], { type: blob.type });
	}
}

export function isWebWorkspaceImportDirectory(path: string): boolean {
	if (webSettingsImportExtensions(path)) return true;
	const parts = splitWebAdkPath(path);
	return (
		(parts?.[0] === "projects" || parts?.[0] === "work") &&
		parts.every((part) => !part.startsWith("."))
	);
}

export async function openWebWorkspaceImportRoot(): Promise<WebWorkspaceImportTarget> {
	if (isKioskDemo()) {
		throw new DOMException("Workspace import unavailable", "NotSupportedError");
	}
	await getWebFs().ensureDir(webAdkOpfsPath("work"));
	return { path: WEB_WORKSPACE_IMPORT_ROOT };
}

async function availableFsName(fs: WebFs, relDir: string, name: string): Promise<string> {
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const suffix = dot > 0 ? name.slice(dot) : "";
	for (let i = 1; ; i += 1) {
		const candidate = i === 1 ? name : `${stem} (${i})${suffix}`;
		const candidateRel = relDir ? `${relDir}/${candidate}` : candidate;
		if (!(await fs.exists(candidateRel))) return candidate;
	}
}

function equalBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
	if (a === b) return true;
	if (!a || !b || a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export async function importWebWorkspaceFile(
	target: WebWorkspaceImportTarget,
	file: File,
	options?: ImportWebWorkspaceFileOptions,
): Promise<string> {
	if (isKioskDemo()) {
		throw new DOMException("Workspace import unavailable", "NotSupportedError");
	}
	const parts = splitWebAdkPath(target.path);
	const extensions = webSettingsImportExtensions(target.path);
	const name = file.name;
	if (
		!parts ||
		!isWebWorkspaceImportDirectory(target.path) ||
		!name ||
		name === "." ||
		name === ".." ||
		name.includes("/") ||
		name.includes("\\") ||
		name.includes("\0")
	) {
		throw new DOMException("Invalid workspace import path", "InvalidCharacterError");
	}
	if (
		extensions &&
		!extensions.some((extension) => name.toLowerCase().endsWith(extension))
	) {
		Logger.debug("WebWorkspace", "Rejected settings file type", {
			folder: parts[1],
		});
		throw new DOMException("Unsupported settings file type", "DataError");
	}

	const bytes = new Uint8Array(await file.arrayBuffer());
	return withWorkspaceImportLock(async () => {
		options?.assertBeforeCommit?.();
		const fs = options?.fs ?? getWebFs();
		const subPath = parts.join("/");
		const relDir = options?.adkOpfsDir
			? `${options.adkOpfsDir}/${subPath}`
			: webAdkOpfsPath(subPath);
		await fs.ensureDir(relDir, { userInitiated: true });
		options?.assertBeforeCommit?.();
		let destination: string;
		if (options?.chooseDestination) {
			let listedNames: Set<string> | null = null;
			try {
				if (typeof fs.listItems === "function") {
					const items = await fs.listItems(relDir);
					listedNames = new Set(items.map((item) => item.name.toLowerCase()));
				} else if (typeof fs.listEntries === "function") {
					const entries = await fs.listEntries(relDir);
					listedNames = new Set(entries.map((entry) => entry.toLowerCase()));
				}
			} catch {
				listedNames = null;
			}
			const liveExists = async (candidate: string): Promise<boolean> => {
				if (listedNames !== null) {
					return listedNames.has(candidate.toLowerCase());
				}
				return fs.exists(`${relDir}/${candidate}`);
			};
			destination = await options.chooseDestination(liveExists);
			if (
				!destination ||
				destination === "." ||
				destination === ".." ||
				destination.includes("/") ||
				destination.includes("\\") ||
				destination.includes("\0") ||
				(extensions &&
					!extensions.some((extension) =>
						destination.toLowerCase().endsWith(extension),
					))
			) {
				throw new DOMException(
					"Invalid workspace import destination",
					"InvalidCharacterError",
				);
			}
		} else {
			destination = options?.replace
				? name
				: await availableFsName(fs, relDir, name);
		}
		options?.assertBeforeCommit?.();
		const destRel = `${relDir}/${destination}`;
		const opfsPath = `${target.path}/${destination}`;
		const existed = await fs.exists(destRel);
		let prevBytes: Uint8Array | null = null;
		if (existed && options?.onBeforeWrite && typeof fs.readBytes === "function") {
			try {
				prevBytes = await fs.readBytes(destRel);
			} catch (err) {
				throw new Error(
					`handoff_backup_failed:${err instanceof Error ? err.message : String(err)}`,
				);
			}
			if (prevBytes === null) {
				throw new Error("handoff_backup_failed:unreadable_existing_file");
			}
		}
		if (options?.onBeforeWrite) {
			await options.onBeforeWrite({
				opfsPath,
				relPath: destRel,
				existedBefore: existed,
				prevBytes,
				nextBytes: bytes,
				fs,
			});
			options?.assertBeforeCommit?.();
		}
		try {
			await fs.writeBytes(destRel, bytes, {
				assertBeforeCommit: options?.assertBeforeCommit,
				userInitiated: true,
			});
		} catch (error) {
			if (!existed && !options?.onBeforeWrite) {
				const currentBytes = (await fs.readBytes?.(destRel).catch(() => null)) ?? null;
				if (currentBytes === null || equalBytes(currentBytes, bytes)) {
					await fs.removeFile?.(destRel, { userInitiated: true }).catch(() => {});
				}
			}
			throw error;
		}
		options?.onFileWritten?.({
			opfsPath,
			relPath: destRel,
			existedBefore: existed,
			fs,
		});
		options?.assertBeforeCommit?.();
		if (extensions) {
			Logger.debug("WebWorkspace", "Saved settings asset", { folder: parts[1] });
			globalThis.window?.dispatchEvent(
				new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT),
			);
		}
		return opfsPath;
	});
}
