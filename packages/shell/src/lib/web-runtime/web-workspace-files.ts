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
import { getWebFs, isLocalBridgeWebFsActive, type WebFs } from "./web-fs";

export const WEB_WORKSPACE_IMPORT_ROOT = `${WEB_ADK_PATH}/work`;
const IMPORT_LOCK = "naia-web-workspace-file-import";

export interface WebWorkspaceImportTarget {
	path: string;
}

/** In-process fallback chain when Web Locks is unavailable (bridge/jsdom/old WebView). */
let importQueue: Promise<unknown> = Promise.resolve();

function withImportLock<T>(task: () => Promise<T>): Promise<T> {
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

export async function importWebWorkspaceFile(
	target: WebWorkspaceImportTarget,
	file: File,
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

	return withImportLock(async () => {
		const fs = getWebFs();
		const relDir = webAdkOpfsPath(parts.join("/"));
		await fs.ensureDir(relDir);
		const destination = await availableFsName(fs, relDir, name);
		const destRel = `${relDir}/${destination}`;
		const bytes = new Uint8Array(await file.arrayBuffer());
		const existed = await fs.exists(destRel);
		try {
			await fs.writeBytes(destRel, bytes);
		} catch (error) {
			if (!existed) {
				await fs.removeFile?.(destRel).catch(() => {});
			}
			throw error;
		}
		if (extensions) {
			Logger.debug("WebWorkspace", "Saved settings asset", { folder: parts[1] });
			globalThis.window?.dispatchEvent(
				new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT),
			);
		}
		return `${target.path}/${destination}`;
	});
}
