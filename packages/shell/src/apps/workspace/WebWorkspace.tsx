import {
	type CSSProperties,
	type ChangeEvent,
	type DragEvent as ReactDragEvent,
	type FormEvent,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { t } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import {
	isLocalBridgeWebFsActive,
	subscribeLocalBridgeWebFs,
} from "../../lib/web-runtime/web-fs";
import { getWebChatEngine } from "../../lib/web-runtime/web-engine-select";
import { getLocalBridgeToken } from "../../lib/web-runtime/local-bridge-client";
import { Logger } from "../../lib/logger";
import { getStoredLayoutOrientation } from "../../lib/ui-preferences";
import {
	seedKioskAdkWorkspace,
	seedKioskKnowledge,
} from "../../lib/kiosk-demo/knowledge";
import { seedKioskSlidesWorkspace } from "../../lib/kiosk-demo/slides";
import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";
import {
	KIOSK_ADK_ROOT_ORDER,
	isKioskEditableWebAdkPath,
	isKioskVisibleEntry,
} from "../../lib/web-runtime/web-adk-policy";
import {
	ensureKioskAdkBundle,
	revertKioskAdkFile,
} from "../../lib/web-runtime/web-adk-edit";
import { getWebFs } from "../../lib/web-runtime/web-fs";
import { notifyWorkspaceKbMutation } from "../../lib/web-runtime/web-kb-bridge";
import {
	WEB_BGM_MUSIC_CHANGED_EVENT,
	WEB_BGM_MUSIC_DIR,
	readWebBgmMusicBlob,
	webBgmFileName,
} from "../../lib/web-runtime/web-bgm-music";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../../lib/web-runtime/web-nva-archive";
import {
	isWebBundledSettingsDirectory,
	mergeWebBundledSettingsEntries,
	webSettingsImportExtensions,
	type WebWorkspaceEntry,
} from "../../lib/web-runtime/web-settings-catalog";
import {
	getWebWorkspaceFile,
	importWebWorkspaceFile,
	isWebWorkspaceImportDirectory,
	openWebWorkspaceImportRoot,
	type WebWorkspaceImportTarget,
} from "../../lib/web-runtime/web-workspace-files";
import {
	getWebAdkStatus,
	subscribeWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import { subscribeAxWorkspaceChanges } from "../ax-dashboard/ax-store";
import { resolveWorkspaceViewer } from "./viewer-registry";
import {
	StaticPagesPublishModal,
	type StaticPagesDeploySourceFile,
} from "./StaticPagesPublishModal";
import {
	WorkspaceOfficePreview,
	isWebOfficeDocument,
} from "./WebOfficePreview";
import {
	WorkspaceHtmlPreview,
	isWebHtmlDocument,
} from "./WorkspaceHtmlPreview";
import { WebVivariTerminalPanel } from "./WebVivariTerminalPanel";
import {
	WEB_WORKSPACE_OPEN_FILE_EVENT,
	clearPendingWebWorkspaceOpenFile,
	consumePendingWebWorkspaceOpenFile,
	normalizeKioskWorkspaceFilePath,
	resolveBridgeAutoOpenRelPath,
} from "./workspace-open-event";
export {
	WEB_WORKSPACE_OPEN_FILE_EVENT,
	normalizeKioskWorkspaceFilePath,
	openWebWorkspaceFile,
} from "./workspace-open-event";

const Editor = lazy(() =>
	import("./Editor").then((m) => ({ default: m.Editor })),
);
export type { WebWorkspaceEntry } from "../../lib/web-runtime/web-settings-catalog";
type EntriesDirectory = FileSystemDirectoryHandle & {
	values(): AsyncIterable<FileSystemHandle>;
};

export const NAIA_INSERT_CHAT_PATH_EVENT = "naia:insert-chat-path";
export const WEB_WORKSPACE_SIDEBAR_WIDTH_KEY = "naia-web-workspace-sidebar-width";
export const WEB_WORKSPACE_LAST_FILE_KEY = "naia-web-workspace-last-file";
export const WEB_WORKSPACE_DEFAULT_FILE = `${WEB_ADK_PATH}/work/index.md`;
const DEFAULT_WORK_INDEX_CONTENT = `# 워크스페이스 시작하기

이 공간은 로컬 워크스페이스(\`work/\`)입니다.
마크다운 문서 편집·미리보기(Mermaid 포함), HTML 미리보기, 파일/폴더 생성·이동·삭제·드래그앤드롭 업로드를 사용할 수 있습니다.
`;
const WEB_WORKSPACE_SIDEBAR_MIN_WIDTH = 140;
const WEB_WORKSPACE_SIDEBAR_MAX_WIDTH = 640;

function readStoredLastWorkspaceFile(): string | null {
	try {
		if (typeof window === "undefined" || !window.localStorage) return null;
		const raw = window.localStorage.getItem(WEB_WORKSPACE_LAST_FILE_KEY);
		const trimmed = raw?.trim() ?? "";
		return trimmed ? trimmed : null;
	} catch {
		return null;
	}
}

function writeStoredLastWorkspaceFile(fullPath: string): void {
	try {
		if (typeof window === "undefined" || !window.localStorage) return;
		const rel = toWebWorkspaceRelPath(fullPath);
		if (!rel) return;
		window.localStorage.setItem(WEB_WORKSPACE_LAST_FILE_KEY, rel);
	} catch {
		// Ignore storage access/quota errors.
	}
}

async function opfsFileExists(
	root: FileSystemDirectoryHandle,
	relPath: string,
): Promise<boolean> {
	const parts = relPath.split("/").filter(Boolean);
	if (parts.length === 0) return false;
	const leaf = parts.pop()!;
	try {
		let dir = root;
		for (const seg of parts) {
			dir = await dir.getDirectoryHandle(seg);
		}
		await dir.getFileHandle(leaf);
		return true;
	} catch {
		return false;
	}
}

async function ensureDefaultWorkIndexFile(
	root: FileSystemDirectoryHandle,
): Promise<boolean> {
	if (await opfsFileExists(root, "work/index.md")) return false;
	try {
		const workDir = await root.getDirectoryHandle("work", { create: true });
		const indexHandle = await workDir.getFileHandle("index.md", { create: true });
		const writable = await indexHandle.createWritable();
		await writable.write(DEFAULT_WORK_INDEX_CONTENT);
		await writable.close();
		notifyWorkspaceKbMutation("naia-adk/work/index.md");
		return true;
	} catch {
		return false;
	}
}

async function collectOpfsDeployDirFiles(
	dir: FileSystemDirectoryHandle,
	prefix: string,
	out: StaticPagesDeploySourceFile[],
): Promise<void> {
	for await (const entry of (dir as EntriesDirectory).values()) {
		if (!entry.name || entry.name.startsWith(".")) continue;
		const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.kind === "file") {
			const fileObj = await (entry as FileSystemFileHandle).getFile();
			const bytes = new Uint8Array(await fileObj.arrayBuffer());
			out.push({ path: relPath, bytes });
		} else if (entry.kind === "directory") {
			const subDir = await dir.getDirectoryHandle(entry.name);
			await collectOpfsDeployDirFiles(subDir, relPath, out);
		}
	}
}

async function readOpfsDeployFilesFromRoot(
	rootDir: FileSystemDirectoryHandle,
	sourcePath: string,
): Promise<StaticPagesDeploySourceFile[]> {
	const cleaned = sourcePath
		.trim()
		.replace(/^opfs:\/\/naia-adk\/?/i, "")
		.replace(/^\/+|\/+$/g, "");
	const segments = cleaned ? cleaned.split("/").filter(Boolean) : [];
	if (segments.length === 0) {
		const out: StaticPagesDeploySourceFile[] = [];
		await collectOpfsDeployDirFiles(rootDir, "", out);
		return out;
	}
	let parentDir = rootDir;
	for (let i = 0; i < segments.length - 1; i += 1) {
		parentDir = await parentDir.getDirectoryHandle(segments[i]);
	}
	const leaf = segments[segments.length - 1];
	try {
		const fileHandle = await parentDir.getFileHandle(leaf);
		const fileObj = await fileHandle.getFile();
		const bytes = new Uint8Array(await fileObj.arrayBuffer());
		const deployPath = /\.html?$/i.test(leaf) ? "index.html" : leaf;
		return [{ path: deployPath, bytes }];
	} catch {
		const targetDir = await parentDir.getDirectoryHandle(leaf);
		const out: StaticPagesDeploySourceFile[] = [];
		await collectOpfsDeployDirFiles(targetDir, "", out);
		return out;
	}
}

async function copyDirectoryRecursive(
	srcDir: FileSystemDirectoryHandle,
	destDir: FileSystemDirectoryHandle,
): Promise<void> {
	for await (const entry of (srcDir as EntriesDirectory).values()) {
		if (entry.kind === "file") {
			const srcFile = await (entry as FileSystemFileHandle).getFile();
			const bytes = await srcFile.arrayBuffer();
			const dstHandle = await destDir.getFileHandle(entry.name, { create: true });
			const writable = await dstHandle.createWritable();
			await writable.write(bytes);
			await writable.close();
		} else if (entry.kind === "directory") {
			const subSrc = await srcDir.getDirectoryHandle(entry.name);
			const subDest = await destDir.getDirectoryHandle(entry.name, { create: true });
			await copyDirectoryRecursive(subSrc, subDest);
		}
	}
}

function validateNewFolderName(rawName: string): string | null {
	const name = rawName.trim();
	if (
		!name ||
		name === "." ||
		name === ".." ||
		name.startsWith(".") ||
		name === "ax" ||
		name.includes("/") ||
		name.includes("\\") ||
		name.includes("\0")
	) {
		return null;
	}
	return name;
}

function validateNewFileName(rawName: string): string | null {
	const name = rawName.trim();
	if (
		!name ||
		name === "." ||
		name === ".." ||
		name.startsWith(".") ||
		name.includes("/") ||
		name.includes("\\") ||
		name.includes("\0")
	) {
		return null;
	}
	return name;
}

function validateRenameEntryName(rawName: string, atRoot: boolean): string | null {
	const name = rawName.trim();
	if (
		!name ||
		name === "." ||
		name === ".." ||
		name.startsWith(".") ||
		name.includes("/") ||
		name.includes("\\") ||
		name.includes("\0") ||
		(atRoot && (name === "ax" || PROTECTED_WORKSPACE_ROOT_FILES.has(name)))
	) {
		return null;
	}
	return name;
}

async function opfsChildExists(
	parentDir: FileSystemDirectoryHandle,
	name: string,
): Promise<boolean> {
	try {
		await parentDir.getFileHandle(name);
		return true;
	} catch {
		// not a file
	}
	try {
		await parentDir.getDirectoryHandle(name);
		return true;
	} catch {
		return false;
	}
}

function normalizeTargetFolderRelPath(rawPath: string): string | null {
	const cleaned = rawPath.trim().replace(/^\/+|\/+$/g, "");
	if (!cleaned) return "";
	if (cleaned.includes("\\") || cleaned.includes("\0")) return null;
	const segments = cleaned.split("/");
	for (const seg of segments) {
		if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
			return null;
		}
	}
	if (segments[0] === "ax") return null;
	return segments.join("/");
}

export function clampWorkspaceSidebarWidth(
	width: number,
	maxWidth: number = WEB_WORKSPACE_SIDEBAR_MAX_WIDTH,
): number {
	const upper = Math.max(
		WEB_WORKSPACE_SIDEBAR_MIN_WIDTH,
		Math.min(WEB_WORKSPACE_SIDEBAR_MAX_WIDTH, maxWidth),
	);
	return Math.min(
		upper,
		Math.max(WEB_WORKSPACE_SIDEBAR_MIN_WIDTH, Math.round(width)),
	);
}

function readStoredWorkspaceSidebarWidth(fallback: number): number {
	try {
		if (typeof window === "undefined" || !window.localStorage) return fallback;
		const raw = window.localStorage.getItem(WEB_WORKSPACE_SIDEBAR_WIDTH_KEY);
		if (raw == null || raw.trim() === "") return fallback;
		const parsed = Number(raw);
		if (!Number.isFinite(parsed)) return fallback;
		return clampWorkspaceSidebarWidth(parsed);
	} catch {
		return fallback;
	}
}

function writeStoredWorkspaceSidebarWidth(width: number): void {
	try {
		if (typeof window === "undefined" || !window.localStorage) return;
		window.localStorage.setItem(
			WEB_WORKSPACE_SIDEBAR_WIDTH_KEY,
			String(clampWorkspaceSidebarWidth(width)),
		);
	} catch {
		// Ignore storage access/quota errors in restricted or test environments.
	}
}

export function toWebWorkspaceRelPath(rawPath: string): string {
	const trimmed = rawPath.trim().replace(/^\/+/, "");
	if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) {
		return trimmed.slice(WEB_ADK_PATH.length + 1);
	}
	if (trimmed.startsWith("naia-adk/")) {
		return trimmed.slice("naia-adk/".length);
	}
	return trimmed;
}

const NAIA_PATH_MIME = "application/x-naia-path";

function setNaiaPathDragData(
	event: React.DragEvent,
	fullPath: string,
): void {
	const relPath = toWebWorkspaceRelPath(fullPath);
	if (!relPath) return;
	event.dataTransfer.setData(NAIA_PATH_MIME, relPath);
	event.dataTransfer.setData("text/plain", `@${relPath}`);
	event.dataTransfer.effectAllowed = "copyMove";
}

function hasInternalNaiaDragType(dataTransfer: DataTransfer | null): boolean {
	if (!dataTransfer) return false;
	const types = Array.from(dataTransfer.types ?? []);
	if (types.includes(NAIA_PATH_MIME)) return true;
	return !types.includes("Files") && types.includes("text/plain");
}

function extractInternalNaiaDragRelPath(
	dataTransfer: DataTransfer | null,
): string | null {
	if (!dataTransfer) return null;
	const fromMime = dataTransfer.getData(NAIA_PATH_MIME)?.trim();
	if (fromMime) {
		return toWebWorkspaceRelPath(fromMime) || null;
	}
	const fromText = dataTransfer.getData("text/plain")?.trim();
	if (!fromText) return null;
	if (fromText.startsWith("@")) {
		return toWebWorkspaceRelPath(fromText.slice(1)) || null;
	}
	if (
		fromText.startsWith("naia-adk/") ||
		fromText.startsWith(`${WEB_ADK_PATH}/`)
	) {
		return toWebWorkspaceRelPath(fromText) || null;
	}
	return null;
}

// 지나가 실제로 읽는 AGENTS.md 가 탐색기 맨 위·기본 선택이다.
const KIOSK_ROOT_ORDER = KIOSK_ADK_ROOT_ORDER;
const KIOSK_DEFAULT_FILE = `${WEB_ADK_PATH}/AGENTS.md`;
const PROTECTED_WORKSPACE_ROOT_FILES = new Set(["AGENTS.md", "adk.json"]);
const WORK_NOTE_NAME = "NEXT-STEP.md";
const WORK_NOTE_MAX_LENGTH = 100_000;

export function isVisibleWebWorkspaceEntry(
	name: string,
	parentPath: string,
	kiosk: boolean = isKioskDemo(),
): boolean {
	if (!kiosk) {
		if (parentPath === WEB_ADK_PATH && (name === "ax" || name === ".ax")) {
			return false;
		}
		return true;
	}
	return isKioskVisibleEntry(name, parentPath);
}

export function sortWebWorkspaceEntries(
	entries: readonly WebWorkspaceEntry[],
	parentPath: string,
	kiosk: boolean = isKioskDemo(),
): WebWorkspaceEntry[] {
	const copy = [...entries];
	if (kiosk && parentPath === WEB_ADK_PATH) {
		const rank = (name: string): number => {
			const idx = (KIOSK_ROOT_ORDER as readonly string[]).indexOf(name);
			return idx === -1 ? KIOSK_ROOT_ORDER.length : idx;
		};
		return copy.sort((a, b) => {
			const ra = rank(a.name);
			const rb = rank(b.name);
			if (ra !== rb) return ra - rb;
			return a.name.localeCompare(b.name);
		});
	}
	return copy.sort((a, b) =>
		a.kind === b.kind
			? a.name.localeCompare(b.name)
			: a.kind === "directory"
				? -1
				: 1,
	);
}

type ImportDirectoryProps = {
	importTargetPath?: string;
	onSelectImportTarget?: (target: WebWorkspaceImportTarget) => void;
	onEntryContextMenu?: (
		event: ReactMouseEvent,
		relPath: string,
		isDir: boolean,
	) => void;
	onDropInternalEntry?: (
		sourceRelPath: string,
		targetFolderRelPath: string,
	) => void;
	forceExpandTarget?: { path: string; seq: number } | null;
	treeRevision: number;
};

export function Directory({
	dir,
	path,
	onOpen,
	activeFile,
	...importProps
}: {
	/** null 이면 OPFS 에 없는 앱 기본 폴더(R32). */
	dir: FileSystemDirectoryHandle | null;
	path: string;
	onOpen: (path: string) => void;
	activeFile?: string;
} & ImportDirectoryProps) {
	const { treeRevision } = importProps;
	const [entries, setEntries] = useState<WebWorkspaceEntry[] | null>(null);
	const [error, setError] = useState(false);
	// 실패 화면에 머무르지 않게 다시 읽기 횟수를 둔다. 목록 읽기는
	// dir·path·treeRevision 이 바뀌어야 다시 도므로, 재시도 전용 키로 돌린다.
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		let active = true;
		(async () => {
			try {
				const found: WebWorkspaceEntry[] = [];
				if (isLocalBridgeWebFsActive()) {
					const items = await getWebFs().listItems?.(toWebWorkspaceRelPath(path));
					for (const item of items ?? []) {
						if (isVisibleWebWorkspaceEntry(item.name, path)) found.push(item);
					}
				} else if (dir) {
					for await (const entry of (dir as EntriesDirectory).values()) {
						if (!isVisibleWebWorkspaceEntry(entry.name, path)) continue;
						found.push({ name: entry.name, kind: entry.kind });
					}
				}
				// Bridge mode lists the real PC workspace: never inject OPFS bundle entries.
				const merged =
					isKioskDemo() || isLocalBridgeWebFsActive()
						? found
						: mergeWebBundledSettingsEntries(path, found);
				const sorted = sortWebWorkspaceEntries(merged, path);
				if (active) {
					setEntries(sorted);
					setError(false);
				}
			} catch (cause) {
				Logger.debug("WebWorkspace", "Could not list directory", {
					error: cause instanceof Error ? cause.name : "UnknownError",
				});
				if (active) setError(true);
			}
		})();
		return () => {
			active = false;
		};
	}, [dir, path, treeRevision, attempt]);
	if (error)
		return (
			<>
				<p role="alert">{t("webExplorer.readFailed")}</p>
				<button type="button" onClick={() => setAttempt((n) => n + 1)}>
					{t("common.retry")}
				</button>
			</>
		);
	if (path === WEB_BGM_MUSIC_DIR) {
		if (!entries) {
			return <p className="web-workspace-edit-hint" role="status">{t("bgm.loading")}</p>;
		}
		if (entries.length === 0) {
			return <p className="web-workspace-edit-hint">{t("bgm.webNoTracks")}</p>;
		}
	}
	return (
		<ul className="web-workspace-list">
			{entries?.map((entry) =>
				entry.kind === "directory" ? (
					<Folder
						key={entry.name}
						parent={dir}
						name={entry.name}
						path={`${path}/${entry.name}`}
						onOpen={onOpen}
						activeFile={activeFile}
						{...importProps}
					/>
				) : (
					<li key={entry.name}>
						<button
							type="button"
							draggable
							title={toWebWorkspaceRelPath(`${path}/${entry.name}`)}
							aria-pressed={activeFile === `${path}/${entry.name}`}
							onClick={() => onOpen(`${path}/${entry.name}`)}
							onDragStart={(event) =>
								setNaiaPathDragData(event, `${path}/${entry.name}`)
							}
							onContextMenu={(event) => {
								event.preventDefault();
								importProps.onEntryContextMenu?.(
									event,
									toWebWorkspaceRelPath(`${path}/${entry.name}`),
									false,
								);
							}}
						>
							📄 {entry.name}{" "}
							{entry.bundled && (
								<span className="web-workspace-bundled">
									{t("webExplorer.bundled")}
								</span>
							)}
						</button>
					</li>
				),
			)}
		</ul>
	);
}

function Folder({
	parent,
	name,
	path,
	onOpen,
	activeFile,
	...importProps
}: {
	parent: FileSystemDirectoryHandle | null;
	name: string;
	path: string;
	onOpen: (path: string) => void;
	activeFile?: string;
} & ImportDirectoryProps) {
	const {
		importTargetPath,
		onSelectImportTarget,
		onDropInternalEntry,
		forceExpandTarget,
		treeRevision,
	} = importProps;
	const shouldAutoOpen = Boolean(
		activeFile?.startsWith(`${path}/`) ||
		importTargetPath === path ||
		importTargetPath?.startsWith(`${path}/`),
	);
	const forceExpandMatch = Boolean(
		forceExpandTarget &&
			(forceExpandTarget.path === path ||
				forceExpandTarget.path.startsWith(`${path}/`)),
	);
	const [open, setOpen] = useState(shouldAutoOpen || forceExpandMatch);
	const [isDropTarget, setIsDropTarget] = useState(false);
	// undefined: 아직 안 읽음. null: 브라우저에 저장된 파일이 없는 기본 폴더.
	const [dir, setDir] = useState<FileSystemDirectoryHandle | null>();
	const [error, setError] = useState(false);
	useEffect(() => {
		if (shouldAutoOpen) setOpen(true);
	}, [shouldAutoOpen, activeFile, importTargetPath]);
	useEffect(() => {
		if (forceExpandMatch) setOpen(true);
	}, [forceExpandMatch, forceExpandTarget?.seq]);
	useEffect(() => {
		if (!open) return;
		let active = true;
		void (async () => {
			try {
				const handle = isLocalBridgeWebFsActive()
					? null
					: parent ? await parent.getDirectoryHandle(name) : null;
				if (active) {
					setDir(handle);
					setError(false);
				}
			} catch (cause) {
				if (!active) return;
				const bundled = !isKioskDemo() && isWebBundledSettingsDirectory(path);
				if (
					bundled &&
					cause instanceof DOMException &&
					cause.name === "NotFoundError"
				) {
					setDir(null);
					setError(false);
					return;
				}
				setError(true);
			}
		})();
		return () => {
			active = false;
		};
	}, [open, parent, name, path, treeRevision]);
	return (
		<li>
			<details
				open={open}
				onToggle={(event) => setOpen(event.currentTarget.open)}
			>
				<summary
					draggable
					title={toWebWorkspaceRelPath(path)}
					data-drop-target={isDropTarget ? "true" : "false"}
					onDragStart={(event) => setNaiaPathDragData(event, path)}
					onDragOver={(event) => {
						if (!onDropInternalEntry) return;
						if (!hasInternalNaiaDragType(event.dataTransfer)) return;
						event.preventDefault();
						event.stopPropagation();
						if (event.dataTransfer) {
							event.dataTransfer.dropEffect = "move";
						}
						if (!isDropTarget) setIsDropTarget(true);
					}}
					onDragLeave={() => {
						if (isDropTarget) setIsDropTarget(false);
					}}
					onDrop={(event) => {
						if (!onDropInternalEntry) return;
						const sourceRel = extractInternalNaiaDragRelPath(event.dataTransfer);
						if (!sourceRel) return;
						event.preventDefault();
						event.stopPropagation();
						setIsDropTarget(false);
						setOpen(true);
						onDropInternalEntry(sourceRel, toWebWorkspaceRelPath(path));
					}}
					onContextMenu={(event) => {
						event.preventDefault();
						importProps.onEntryContextMenu?.(
							event,
							toWebWorkspaceRelPath(path),
							true,
						);
					}}
				>
					📁 {name}
				</summary>
				{error && <p role="alert">{t("webExplorer.readFailed")}</p>}
				{!error && dir !== undefined && (
					<>
						{onSelectImportTarget && isWebWorkspaceImportDirectory(path) && (
							<button
								type="button"
								aria-pressed={importTargetPath === path}
								onClick={() => onSelectImportTarget({ path, directory: dir })}
							>
								{t("webExplorer.importPickFolder", { folder: name })}
							</button>
						)}
						<Directory
							dir={dir}
							path={path}
							onOpen={onOpen}
							activeFile={activeFile}
							{...importProps}
						/>
					</>
				)}
			</details>
		</li>
	);
}

export function isMobileWorkspaceViewport(): boolean {
	if (getStoredLayoutOrientation() === "portrait") return true;
	if (typeof window === "undefined") return false;
	if (window.innerWidth > 0 && window.innerWidth <= 600) return true;
	if (typeof window.matchMedia === "function") {
		try {
			if (
				window.matchMedia("(max-width: 600px) and (orientation: portrait)")
					.matches
			) {
				return true;
			}
		} catch {}
	}
	return (
		window.innerWidth > 0 &&
		window.innerWidth <= 600 &&
		window.innerHeight >= window.innerWidth
	);
}

function workspaceImportError(error: unknown) {
	if (error instanceof DOMException) {
		if (error.name === "DataError") return "webExplorer.importType";
		if (error.name === "QuotaExceededError") return "webExplorer.importFull";
		if (error.name === "NotFoundError" || error.name === "TypeMismatchError")
			return "webExplorer.importFolderChanged";
		if (error.name === "NotSupportedError" || error.name === "SecurityError")
			return "webExplorer.importUnavailable";
	}
	return "webExplorer.importFailed";
}

export function WorkspaceMusicPreview({
	path,
	name,
}: {
	path: string;
	name: string;
}) {
	const [url, setUrl] = useState<string>();
	const [error, setError] = useState(false);
	// 미리듣기 실패 화면에 머무르지 않게 다시 열기 횟수를 둔다.
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		let active = true;
		let objectUrl: string | undefined;
		void readWebBgmMusicBlob(path)
			.then((blob) => {
				if (!active) return;
				objectUrl = URL.createObjectURL(blob);
				setUrl(objectUrl);
				setError(false);
			})
			.catch((cause) => {
				Logger.debug("WebWorkspace", "Could not open imported audio", {
					error: cause instanceof Error ? cause.name : "UnknownError",
				});
				if (active) setError(true);
			});
		return () => {
			active = false;
			if (objectUrl) URL.revokeObjectURL(objectUrl);
		};
	}, [path, attempt]);
	return (
		<div className="workspace-editor__media-viewer">
			{error ? (
				<>
					<p className="workspace-editor__media-error" role="alert">
						{t("workspace.mediaOpenError")}
					</p>
					<button type="button" onClick={() => setAttempt((n) => n + 1)}>
						{t("common.retry")}
					</button>
				</>
			) : url ? (
				<audio
					controls
					preload="metadata"
					aria-label={name}
					src={url}
					onError={() => setError(true)}
				>
					<track kind="captions" />
				</audio>
			) : (
				<p role="status">{t("bgm.loading")}</p>
			)}
		</div>
	);
}

export default function WebWorkspace() {
	const status = useSyncExternalStore(subscribeWebAdkStatus, getWebAdkStatus);
	const [root, setRoot] = useState<FileSystemDirectoryHandle | null>(null);
	const [error, setError] = useState(false);
	const [showPath, setShowPath] = useState(false);
	const [explorerOpen, setExplorerOpen] = useState(
		() => !isMobileWorkspaceViewport(),
	);
	const [file, setFile] = useState(() => {
		const next = consumePendingWebWorkspaceOpenFile();
		if (next) {
			return next;
		}
		return isKioskDemo() ? KIOSK_DEFAULT_FILE : "";
	});
	const [editorRevision, setEditorRevision] = useState(0);
	const [revertNotice, setRevertNotice] = useState("");
	const hasAutoOpenedRef = useRef(false);
	const isOfficeDoc = Boolean(file) && isWebOfficeDocument(file);
	const isHtmlDoc = Boolean(file) && isWebHtmlDocument(file);
	const isSettingsModel = /\.(vrm|nva)$/i.test(file);
	const musicName =
		resolveWorkspaceViewer(file) === "audio" ? null : webBgmFileName(file);
	const kioskEditable =
		Boolean(file) && isKioskDemo() && isKioskEditableWebAdkPath(file);
	const editable =
		Boolean(file) &&
		!isOfficeDoc &&
		!isHtmlDoc &&
		!isSettingsModel &&
		!musicName &&
		(isKioskDemo() ? isKioskEditableWebAdkPath(file) : true);
	const [treeWidth, setTreeWidth] = useState(() =>
		readStoredWorkspaceSidebarWidth(isKioskDemo() ? 236 : 180),
	);
	const workspaceRef = useRef<HTMLDivElement>(null);
	const pointerResizeActiveRef = useRef(false);
	const importInput = useRef<HTMLInputElement>(null);
	const pickedTarget = useRef<WebWorkspaceImportTarget | null>(null);
	const writingFile = useRef(false);
	const [note, setNote] = useState<string | null>(null);
	const noteInput = useRef<HTMLTextAreaElement>(null);
	const writeNextStepButton = useRef<HTMLButtonElement>(null);
	const [importTarget, setImportTarget] = useState<WebWorkspaceImportTarget | null>(null);
	const importExtensions = importTarget
		? webSettingsImportExtensions(importTarget.path)
		: undefined;
	const importTypes = { types: importExtensions?.join(", ") ?? "" };
	const [importStatus, setImportStatus] = useState<"idle" | "saving" | "done">("idle");
	const [importError, setImportError] = useState<
		ReturnType<typeof workspaceImportError> | "webExplorer.noteSaveFailed" | null
	>(null);
	const [importedPath, setImportedPath] = useState("");
	const [treeRevision, setTreeRevision] = useState(0);
	const [isDragOver, setIsDragOver] = useState(false);
	const [newFolderParent, setNewFolderParent] = useState<string | null>(null);
	const [newFolderName, setNewFolderName] = useState("");
	const [newFileParent, setNewFileParent] = useState<string | null>(null);
	const [newFileName, setNewFileName] = useState("");
	const newFileInputRef = useRef<HTMLInputElement>(null);
	const newFolderInputRef = useRef<HTMLInputElement>(null);
	const moveDestInputRef = useRef<HTMLInputElement>(null);
	const renameInputRef = useRef<HTMLInputElement>(null);
	const [moveEntry, setMoveEntry] = useState<{
		relPath: string;
		isDir: boolean;
	} | null>(null);
	const [moveDestFolder, setMoveDestFolder] = useState("");
	const [renameEntry, setRenameEntry] = useState<{
		relPath: string;
		isDir: boolean;
	} | null>(null);
	const [renameTargetName, setRenameTargetName] = useState("");
	const [workspaceActionError, setWorkspaceActionError] = useState<string | null>(null);
	const [contextMenu, setContextMenu] = useState<{
		x: number;
		y: number;
		relPath: string;
		isDir: boolean;
	} | null>(null);
	const contextMenuRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!contextMenu) return;
		const onMouseDown = (event: MouseEvent) => {
			if (
				contextMenuRef.current &&
				!contextMenuRef.current.contains(event.target as Node)
			) {
				setContextMenu(null);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setContextMenu(null);
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [contextMenu]);
	const handleEntryContextMenu = (
		event: ReactMouseEvent,
		relPath: string,
		isDir: boolean,
	) => {
		if (!relPath) return;
		const MENU_WIDTH = 200;
		const MENU_HEIGHT = 240;
		const MARGIN = 8;
		const vw = typeof window !== "undefined" ? window.innerWidth : 0;
		const vh = typeof window !== "undefined" ? window.innerHeight : 0;
		const maxX = vw > 0 ? Math.max(MARGIN, vw - MENU_WIDTH - MARGIN) : event.clientX;
		const maxY = vh > 0 ? Math.max(MARGIN, vh - MENU_HEIGHT - MARGIN) : event.clientY;
		const x = Math.max(MARGIN, Math.min(event.clientX, maxX));
		const y = Math.max(MARGIN, Math.min(event.clientY, maxY));
		setContextMenu({ x, y, relPath, isDir });
	};
	const showImport = !isKioskDemo();
	const [publishOpen, setPublishOpen] = useState(false);
	const [publishSourcePathOverride, setPublishSourcePathOverride] = useState<string | null>(null);
	const [publishSourceIsDir, setPublishSourceIsDir] = useState(false);
	const [forceExpandTarget, setForceExpandTarget] = useState<{
		path: string;
		seq: number;
	} | null>(null);
	const requestExpandFolder = useCallback((relFolderPath: string) => {
		const cleaned = relFolderPath.trim().replace(/^\/+|\/+$/g, "");
		if (!cleaned) return;
		setForceExpandTarget((prev) => ({
			path: `${WEB_ADK_PATH}/${cleaned}`,
			seq: (prev?.seq ?? 0) + 1,
		}));
	}, []);
	const selectedRelPath = file
		? toWebWorkspaceRelPath(file)
		: importTarget
			? toWebWorkspaceRelPath(importTarget.path)
			: "work";
	// Reactively follow bridge connect/disconnect so the explorer switches
	// between the Bridge FS and OPFS without remounting.
	const bridgeActive = useSyncExternalStore(
		subscribeLocalBridgeWebFs,
		isLocalBridgeWebFsActive,
		isLocalBridgeWebFsActive,
	);
	const prevBridgeActiveRef = useRef(bridgeActive);
	useEffect(() => {
		if (prevBridgeActiveRef.current === bridgeActive) return;
		// A connect/disconnect transition re-arms auto-open (each mode
		// restores its own last file) and forces the whole tree to reload
		// so nested folders drop the other mode's handles.
		prevBridgeActiveRef.current = bridgeActive;
		hasAutoOpenedRef.current = false;
		setTreeRevision((previous) => previous + 1);
	}, [bridgeActive]);
	const readOpfsDeployFiles = useCallback(
		async (sourcePath: string): Promise<StaticPagesDeploySourceFile[]> => {
		let baseRoot = root;
		if (isLocalBridgeWebFsActive()) {
			throw new Error("web_workspace_publish_unavailable");
		}
			if (!baseRoot) {
				const storageRoot = await navigator.storage.getDirectory();
				baseRoot = await storageRoot.getDirectoryHandle("naia-adk", {
					create: true,
				});
			}
			return readOpfsDeployFilesFromRoot(baseRoot, sourcePath);
		},
		[root],
	);
	const importAvailable = !bridgeActive && Boolean(root && navigator.locks?.request);
	const canWriteNote = showImport && importAvailable && !!importTarget && !importExtensions;
	const noteOpen = note !== null;
	const saving = importStatus === "saving";
	const canChooseFolder = importAvailable && !saving && (!noteOpen || !importTarget);
	const saveDestination = importTarget
		? t("webExplorer.importDestination", {
				folder: importTarget.path.slice(WEB_ADK_PATH.length + 1),
			})
		: null;
	useEffect(() => {
		if (!showImport || !importAvailable || importTarget) return;
		let active = true;
		void openWebWorkspaceImportRoot()
			.then((target) => {
				if (!active) return;
				setImportTarget((current) => current ?? target);
				setImportError(null);
				setTreeRevision((previous) => previous + 1);
			})
			.catch((cause) => {
				if (active) setImportError(workspaceImportError(cause));
			});
		return () => {
			active = false;
		};
	}, [showImport, importAvailable, importTarget]);
	useEffect(() => {
		if (noteOpen) noteInput.current?.focus();
	}, [noteOpen]);
	useEffect(() => {
		if (newFileParent !== null) newFileInputRef.current?.focus();
	}, [newFileParent]);
	useEffect(() => {
		if (newFolderParent !== null) newFolderInputRef.current?.focus();
	}, [newFolderParent]);
	useEffect(() => {
		if (moveEntry) moveDestInputRef.current?.focus();
	}, [moveEntry]);
	useEffect(() => {
		if (!renameEntry) return;
		const input = renameInputRef.current;
		if (input) {
			input.focus();
			const dot = renameTargetName.lastIndexOf(".");
			try {
				input.setSelectionRange(0, dot > 0 ? dot : renameTargetName.length);
			} catch {
				input.select();
			}
		}
	}, [renameEntry, renameTargetName]);
	const closeWorkspaceDialogs = useCallback(() => {
		setNewFileParent(null);
		setNewFileName("");
		setNewFolderParent(null);
		setNewFolderName("");
		setMoveEntry(null);
		setMoveDestFolder("");
		setRenameEntry(null);
		setRenameTargetName("");
		setWorkspaceActionError(null);
	}, []);
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onOpenFile = (event: Event) => {
			const detail = (event as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) {
				clearPendingWebWorkspaceOpenFile();
				setFile(detail.path);
				setTreeRevision((previous) => previous + 1);
			}
		};
		const syncExplorerForViewport = (event: Event) => {
			const detail = (event as CustomEvent<string | undefined>).detail;
			if (detail === "portrait" || isMobileWorkspaceViewport()) {
				setExplorerOpen(false);
			}
		};
		const refreshTree = () => setTreeRevision((previous) => previous + 1);
		const unsubAx = subscribeAxWorkspaceChanges(refreshTree);
		window.addEventListener(WEB_BGM_MUSIC_CHANGED_EVENT, refreshTree);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, refreshTree);
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenFile);
		window.addEventListener(
			"naia:layout-orientation-change",
			syncExplorerForViewport,
		);
		return () => {
			unsubAx();
			window.removeEventListener(WEB_BGM_MUSIC_CHANGED_EVENT, refreshTree);
			window.removeEventListener(
				WEB_SETTINGS_ASSETS_CHANGED_EVENT,
				refreshTree,
			);
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenFile);
			window.removeEventListener(
				"naia:layout-orientation-change",
				syncExplorerForViewport,
			);
		};
	}, []);
	useEffect(() => {
		let active = true;
		if (bridgeActive) {
			// Bridge mode lists the PC workspace through `getWebFs()`; there
			// is no OPFS root. Clearing here (instead of leaving the previous
			// OPFS handle) keeps connect/disconnect transitions consistent.
			// Tree reloads are driven by the bridge-transition effect above.
			setRoot(null);
			setError(false);
			return () => {
				active = false;
			};
		}
		void Promise.resolve()
			.then(async () => {
				if (isKioskDemo()) {
					const fs = getWebFs();
					await seedKioskKnowledge(fs).catch(() => {});
					await seedKioskAdkWorkspace(fs).catch(() => {});
					await ensureKioskAdkBundle(fs).catch(() => {});
					await seedKioskSlidesWorkspace(fs).catch(() => {});
				}
				return navigator.storage.getDirectory();
			})
			.then((dir) => dir ? dir.getDirectoryHandle("naia-adk", { create: true }) : null)
			.then((dir) => {
				if (active) {
					setRoot(dir);
					setError(false);
				}
			})
			.catch(() => {
				if (active && status.phase === "ready") setError(true);
			});
		return () => {
			active = false;
		};
	}, [status.phase, bridgeActive]);
	useEffect(() => {
		if (!isKioskDemo() && file) {
			writeStoredLastWorkspaceFile(file);
		}
	}, [file]);
	useEffect(() => {
		if (isKioskDemo() || hasAutoOpenedRef.current) return;
		if (bridgeActive) {
			hasAutoOpenedRef.current = true;
			if (file) return;
			let active = true;
			void (async () => {
				// Never force a `work/` prefix or corrupt `opfs://...` stored
				// values: resolve the stored last file against the PC root.
				const rel = resolveBridgeAutoOpenRelPath(
					readStoredLastWorkspaceFile(),
				);
				if (!rel) return;
				try {
					if (await getWebFs().exists(rel)) {
						if (active) setFile(`${WEB_ADK_PATH}/${rel}`);
					}
				} catch {
					// A missing or unreadable PC file leaves the explorer open.
				}
			})();
			return () => { active = false; };
		}
		if (!root) return;
		hasAutoOpenedRef.current = true;
		if (file) return;
		let active = true;
		void (async () => {
			const stored = readStoredLastWorkspaceFile();
			if (stored) {
				const normalizedStored = normalizeKioskWorkspaceFilePath(stored);
				const storedRel = toWebWorkspaceRelPath(normalizedStored);
				if (storedRel && (await opfsFileExists(root, storedRel))) {
					if (active) setFile(normalizedStored);
					return;
				}
			}
			const created = await ensureDefaultWorkIndexFile(root);
			if (!active) return;
			if (created) {
				setTreeRevision((previous) => previous + 1);
			}
			if (await opfsFileExists(root, "work/index.md")) {
				setFile(WEB_WORKSPACE_DEFAULT_FILE);
			}
		})();
		return () => {
			active = false;
		};
	}, [root, file, bridgeActive]);
	function handleResizerPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
		event.preventDefault();
		const container = workspaceRef.current;
		if (!container) return;
		pointerResizeActiveRef.current = true;
		const rect = container.getBoundingClientRect();
		let latestWidth: number | null = null;
		const onMove = (moveEvent: PointerEvent) => {
			const nextWidth = Math.round(moveEvent.clientX - rect.left);
			const maxWidth = Math.max(420, Math.floor(rect.width * 0.45));
			const clamped = clampWorkspaceSidebarWidth(nextWidth, maxWidth);
			latestWidth = clamped;
			setTreeWidth(clamped);
		};
		const onUp = () => {
			pointerResizeActiveRef.current = false;
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			if (latestWidth !== null) {
				writeStoredWorkspaceSidebarWidth(latestWidth);
			}
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	}
	function handleResizerMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
		if (pointerResizeActiveRef.current) return;
		event.preventDefault();
		const container = workspaceRef.current;
		if (!container) return;
		const rect = container.getBoundingClientRect();
		let latestWidth: number | null = null;
		const onMove = (moveEvent: MouseEvent) => {
			const nextWidth = Math.round(moveEvent.clientX - rect.left);
			const maxWidth = Math.max(420, Math.floor(rect.width * 0.45));
			const clamped = clampWorkspaceSidebarWidth(nextWidth, maxWidth);
			latestWidth = clamped;
			setTreeWidth(clamped);
		};
		const onUp = () => {
			window.removeEventListener("mousemove", onMove);
			window.removeEventListener("mouseup", onUp);
			if (latestWidth !== null) {
				writeStoredWorkspaceSidebarWidth(latestWidth);
			}
		};
		window.addEventListener("mousemove", onMove);
		window.addEventListener("mouseup", onUp);
	}
	async function revertToOriginal() {
		setRevertNotice("");
		try {
			await revertKioskAdkFile(file);
			setEditorRevision((n) => n + 1);
			setRevertNotice(t("g1b.webwsReverted"));
		} catch {
			setRevertNotice(t("g1b.webwsRevertFailed"));
		}
	}
	async function download() {
		try {
			const blob = await getWebWorkspaceFile(file);
			const url = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = url;
			link.download = blob.name;
			link.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch {
			setError(true);
		}
	}

	function selectImportTarget(next: WebWorkspaceImportTarget) {
		if (writingFile.current) return;
		setImportTarget(next);
		setImportError(null);
		setImportStatus("idle");
		if (importAvailable && !noteOpen) {
			pickedTarget.current = next;
			importInput.current?.click();
		}
	}

	async function saveWorkspaceFiles(
		target: WebWorkspaceImportTarget,
		selectedFiles: File[],
		opensNote = false,
	) {
		if (writingFile.current || selectedFiles.length === 0) return;
		writingFile.current = true;
		setImportStatus("saving");
		setImportError(null);
		try {
			let lastSavedPath = "";
			for (const selected of selectedFiles) {
				lastSavedPath = await importWebWorkspaceFile(target, selected);
				notifyWorkspaceKbMutation(lastSavedPath);
			}
			setImportedPath(lastSavedPath.slice(WEB_ADK_PATH.length + 1));
			setTreeRevision((previous) => previous + 1);
			if (opensNote && lastSavedPath) {
				setNote(null);
				setFile(lastSavedPath);
			}
			setImportStatus("done");
		} catch (cause) {
			const error = workspaceImportError(cause);
			setImportStatus("idle");
			setImportError(
				opensNote && error === "webExplorer.importFailed"
					? "webExplorer.noteSaveFailed"
					: error,
			);
			if (error === "webExplorer.importFolderChanged") {
				setImportTarget((current) => current === target ? null : current);
			}
		} finally {
			writingFile.current = false;
		}
	}

	function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
		const selectedFiles = Array.from(event.currentTarget.files ?? []);
		const target = pickedTarget.current ?? importTarget;
		event.currentTarget.value = "";
		pickedTarget.current = null;
		if (selectedFiles.length > 0 && target) {
			void saveWorkspaceFiles(target, selectedFiles);
		}
	}

	function handleSaveNote(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!canWriteNote || !importTarget || !note?.trim() || note.length > WORK_NOTE_MAX_LENGTH) {
			return;
		}
		void saveWorkspaceFiles(importTarget, [new File([note], WORK_NOTE_NAME)], true);
	}

	async function createWorkspaceFile(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (isKioskDemo() || (!root && !isLocalBridgeWebFsActive()) || newFileParent === null) return;
		const validName = validateNewFileName(newFileName);
		if (!validName) {
			setWorkspaceActionError("올바른 파일 이름을 입력해 주세요.");
			return;
		}
		if (newFileParent === "" && PROTECTED_WORKSPACE_ROOT_FILES.has(validName)) {
			setWorkspaceActionError("보호된 파일 이름은 사용할 수 없습니다.");
			return;
		}
		const newRelPath = newFileParent ? `${newFileParent}/${validName}` : validName;
		try {
			if (isLocalBridgeWebFsActive()) {
				const existing = await getWebFs().readBytes?.(newRelPath);
				if (existing !== null && existing !== undefined) {
					setWorkspaceActionError("같은 이름의 파일 또는 폴더가 이미 있습니다.");
					return;
				}
				await getWebFs().writeBytes(newRelPath, new Uint8Array());
			} else {
				let parentDir: FileSystemDirectoryHandle = root!;
				const parentSegments = newFileParent.split("/").filter(Boolean);
				for (const segment of parentSegments) parentDir = await parentDir.getDirectoryHandle(segment, { create: true });
				if (await opfsChildExists(parentDir, validName)) {
					setWorkspaceActionError("같은 이름의 파일 또는 폴더가 이미 있습니다.");
					return;
				}
				const fileHandle = await parentDir.getFileHandle(validName, { create: true });
				const writable = await fileHandle.createWritable();
				await writable.write("");
				await writable.close();
			}
			notifyWorkspaceKbMutation(`naia-adk/${newRelPath}`);
			const createdParentRel = newFileParent;
			setNewFileParent(null);
			setNewFileName("");
			setWorkspaceActionError(null);
			if (createdParentRel) {
				requestExpandFolder(createdParentRel);
			}
			setTreeRevision((previous) => previous + 1);
			setFile(`${WEB_ADK_PATH}/${newRelPath}`);
		} catch (cause) {
			Logger.warn("WebWorkspace", "create file failed", {
				parent: newFileParent,
				name: validName,
				error: String(cause),
			});
			setWorkspaceActionError("파일을 생성하지 못했습니다.");
		}
	}

	async function createWorkspaceFolder(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (isKioskDemo() || (!root && !isLocalBridgeWebFsActive()) || newFolderParent === null) return;
		const validName = validateNewFolderName(newFolderName);
		if (!validName) {
			setWorkspaceActionError("올바른 폴더 이름을 입력해 주세요.");
			return;
		}
		try {
			if (isLocalBridgeWebFsActive()) {
				await getWebFs().ensureDir([newFolderParent, validName].filter(Boolean).join("/"));
			} else {
				let parentDir: FileSystemDirectoryHandle = root!;
				const parentSegments = newFolderParent.split("/").filter(Boolean);
				for (const segment of parentSegments) parentDir = await parentDir.getDirectoryHandle(segment, { create: true });
				await parentDir.getDirectoryHandle(validName, { create: true });
			}
			const createdParentRel = newFolderParent;
			setNewFolderParent(null);
			setNewFolderName("");
			setWorkspaceActionError(null);
			if (createdParentRel) {
				requestExpandFolder(createdParentRel);
			}
			setTreeRevision((previous) => previous + 1);
		} catch (cause) {
			Logger.warn("WebWorkspace", "create folder failed", {
				parent: newFolderParent,
				name: validName,
				error: String(cause),
			});
			setWorkspaceActionError("폴더를 생성하지 못했습니다.");
		}
	}

	async function moveWorkspaceEntryByRelPath(
		rawSourceRelPath: string,
		rawTargetFolderRel: string,
		knownIsDir?: boolean,
	): Promise<boolean> {
		if (isKioskDemo() || (!root && !isLocalBridgeWebFsActive())) return false;
		const sourceRelPath = toWebWorkspaceRelPath(rawSourceRelPath);
		if (!sourceRelPath) return false;
		if (PROTECTED_WORKSPACE_ROOT_FILES.has(sourceRelPath)) {
			setWorkspaceActionError("보호된 파일은 이동할 수 없습니다.");
			return false;
		}
		const targetFolderRel = normalizeTargetFolderRelPath(rawTargetFolderRel);
		if (targetFolderRel === null) {
			setWorkspaceActionError("대상 폴더 경로가 올바르지 않습니다.");
			return false;
		}
		const sourceParts = sourceRelPath.split("/").filter(Boolean);
		const leafName = sourceParts.pop();
		if (!leafName) return false;
		const destRelPath = targetFolderRel
			? `${targetFolderRel}/${leafName}`
			: leafName;
		if (destRelPath === sourceRelPath) {
			setWorkspaceActionError(null);
			return true;
		}
		let isDir = knownIsDir;
		try {
			if (isLocalBridgeWebFsActive()) {
				if (isDir === undefined) isDir = !(await getWebFs().readBytes?.(sourceRelPath));
				if (isDir) return false;
				const source = await getWebFs().readBytes?.(sourceRelPath);
				if (!source) return false;
				if (targetFolderRel) await getWebFs().ensureDir(targetFolderRel);
				await getWebFs().writeBytes(destRelPath, source);
				await getWebFs().removeFile?.(sourceRelPath);
				setTreeRevision((previous) => previous + 1);
				return true;
			}
			let srcParentDir: FileSystemDirectoryHandle = root!;
			for (const seg of sourceParts) {
				srcParentDir = await srcParentDir.getDirectoryHandle(seg);
			}
			if (isDir === undefined) {
				try {
					await srcParentDir.getDirectoryHandle(leafName);
					isDir = true;
				} catch {
					isDir = false;
				}
			}
			if (
				isDir &&
				(targetFolderRel === sourceRelPath ||
					targetFolderRel.startsWith(`${sourceRelPath}/`))
			) {
				setWorkspaceActionError(
					"폴더를 자기 자신이나 하위 폴더로 이동할 수 없습니다.",
				);
				return false;
			}
			let destParentDir: FileSystemDirectoryHandle = root!;
			if (targetFolderRel) {
				for (const seg of targetFolderRel.split("/")) {
					destParentDir = await destParentDir.getDirectoryHandle(seg, {
						create: true,
					});
				}
			}
			if (isDir) {
				const srcDirHandle = await srcParentDir.getDirectoryHandle(leafName);
				const dstDirHandle = await destParentDir.getDirectoryHandle(leafName, {
					create: true,
				});
				await copyDirectoryRecursive(srcDirHandle, dstDirHandle);
			} else {
				const srcFileHandle = await srcParentDir.getFileHandle(leafName);
				const srcFile = await srcFileHandle.getFile();
				const bytes = await srcFile.arrayBuffer();
				const dstFileHandle = await destParentDir.getFileHandle(leafName, {
					create: true,
				});
				const writable = await dstFileHandle.createWritable();
				await writable.write(bytes);
				await writable.close();
			}
			await srcParentDir.removeEntry(leafName, { recursive: isDir });
			notifyWorkspaceKbMutation(`naia-adk/${sourceRelPath}`, { isDir });
			notifyWorkspaceKbMutation(`naia-adk/${destRelPath}`, { isDir });
			const oldFullPath = `${WEB_ADK_PATH}/${sourceRelPath}`;
			const newFullPath = `${WEB_ADK_PATH}/${destRelPath}`;
			if (file === oldFullPath) {
				setFile(newFullPath);
			} else if (isDir && file.startsWith(`${oldFullPath}/`)) {
				setFile(`${newFullPath}${file.slice(oldFullPath.length)}`);
			}
			if (targetFolderRel) {
				requestExpandFolder(targetFolderRel);
			}
			setWorkspaceActionError(null);
			setTreeRevision((previous) => previous + 1);
			return true;
		} catch (cause) {
			Logger.warn("WebWorkspace", "move entry failed", {
				sourceRelPath,
				targetFolderRel,
				isDir: knownIsDir,
				error: String(cause),
			});
			setWorkspaceActionError("항목을 이동하지 못했습니다.");
			return false;
		}
	}

	async function submitMoveWorkspaceEntry(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (isKioskDemo() || (!root && !isLocalBridgeWebFsActive()) || !moveEntry) return;
		const ok = await moveWorkspaceEntryByRelPath(
			moveEntry.relPath,
			moveDestFolder,
			moveEntry.isDir,
		);
		if (ok) {
			setMoveEntry(null);
			setMoveDestFolder("");
		}
	}

	async function submitRenameWorkspaceEntry(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (isKioskDemo() || (!root && !isLocalBridgeWebFsActive()) || !renameEntry) return;
		const { relPath: sourceRelPath, isDir } = renameEntry;
		if (PROTECTED_WORKSPACE_ROOT_FILES.has(sourceRelPath)) {
			setWorkspaceActionError("보호된 파일은 이름을 변경할 수 없습니다.");
			return;
		}
		const sourceParts = sourceRelPath.split("/").filter(Boolean);
		const oldLeaf = sourceParts.pop();
		if (!oldLeaf) return;
		const atRoot = sourceParts.length === 0;
		const validName = validateRenameEntryName(renameTargetName, atRoot);
		if (!validName) {
			setWorkspaceActionError("올바른 파일/폴더 이름을 입력해 주세요.");
			return;
		}
		if (validName === oldLeaf) {
			setRenameEntry(null);
			setRenameTargetName("");
			setWorkspaceActionError(null);
			return;
		}
		const destRelPath =
			sourceParts.length > 0 ? `${sourceParts.join("/")}/${validName}` : validName;
		try {
			if (isLocalBridgeWebFsActive()) {
				const bytes = isDir ? null : await getWebFs().readBytes?.(sourceRelPath);
				if (!bytes || isDir) return;
				await getWebFs().writeBytes(destRelPath, bytes);
				await getWebFs().removeFile?.(sourceRelPath);
				setRenameEntry(null); setTreeRevision((previous) => previous + 1); return;
			}
			let parentDir: FileSystemDirectoryHandle = root!;
			for (const seg of sourceParts) {
				parentDir = await parentDir.getDirectoryHandle(seg);
			}
			if (await opfsChildExists(parentDir, validName)) {
				setWorkspaceActionError("같은 이름의 파일 또는 폴더가 이미 있습니다.");
				return;
			}
			if (isDir) {
				const srcDirHandle = await parentDir.getDirectoryHandle(oldLeaf);
				const dstDirHandle = await parentDir.getDirectoryHandle(validName, {
					create: true,
				});
				await copyDirectoryRecursive(srcDirHandle, dstDirHandle);
			} else {
				const srcFileHandle = await parentDir.getFileHandle(oldLeaf);
				const srcFile = await srcFileHandle.getFile();
				const bytes = await srcFile.arrayBuffer();
				const dstFileHandle = await parentDir.getFileHandle(validName, {
					create: true,
				});
				const writable = await dstFileHandle.createWritable();
				await writable.write(bytes);
				await writable.close();
			}
			await parentDir.removeEntry(oldLeaf, { recursive: isDir });
			notifyWorkspaceKbMutation(`naia-adk/${sourceRelPath}`, { isDir });
			notifyWorkspaceKbMutation(`naia-adk/${destRelPath}`, { isDir });
			const oldFullPath = `${WEB_ADK_PATH}/${sourceRelPath}`;
			const newFullPath = `${WEB_ADK_PATH}/${destRelPath}`;
			if (file === oldFullPath) {
				setFile(newFullPath);
			} else if (isDir && file.startsWith(`${oldFullPath}/`)) {
				setFile(`${newFullPath}${file.slice(oldFullPath.length)}`);
			}
			setRenameEntry(null);
			setRenameTargetName("");
			setWorkspaceActionError(null);
			setTreeRevision((previous) => previous + 1);
		} catch (cause) {
			Logger.warn("WebWorkspace", "rename entry failed", {
				sourceRelPath,
				validName,
				isDir,
				error: String(cause),
			});
			setWorkspaceActionError("이름을 변경하지 못했습니다.");
		}
	}

	async function deleteWorkspaceEntry(relPath: string, isDir: boolean) {
		if (isKioskDemo() || (!root && !isLocalBridgeWebFsActive()) || PROTECTED_WORKSPACE_ROOT_FILES.has(relPath)) {
			return;
		}
		const confirmed = window.confirm(`${relPath}을(를) 삭제하시겠습니까?`);
		if (!confirmed) return;
		const parts = relPath.split("/").filter(Boolean);
		if (parts.length === 0) return;
		const leafName = parts.pop();
		if (!leafName) return;
		try {
			if (isLocalBridgeWebFsActive()) {
				if (isDir) await getWebFs().removeDir?.(relPath); else await getWebFs().removeFile?.(relPath);
				if (file === `${WEB_ADK_PATH}/${relPath}`) setFile("");
				setTreeRevision((previous) => previous + 1); return;
			}
			let parentDir: FileSystemDirectoryHandle = root!;
			for (const segment of parts) {
				parentDir = await parentDir.getDirectoryHandle(segment);
			}
			await parentDir.removeEntry(leafName, { recursive: isDir });
			notifyWorkspaceKbMutation(`naia-adk/${relPath}`, { isDir });
			const fullPath = `${WEB_ADK_PATH}/${relPath}`;
			if (file === fullPath || (isDir && file.startsWith(`${fullPath}/`))) {
				setFile("");
			}
			setTreeRevision((previous) => previous + 1);
		} catch (cause) {
			Logger.warn("WebWorkspace", "delete entry failed", {
				relPath,
				isDir,
				error: String(cause),
			});
			setError(true);
		}
	}

	function handleExplorerDragOver(event: ReactDragEvent<HTMLElement>) {
		if (!showImport || !importAvailable || saving || noteOpen) return;
		const types = Array.from(event.dataTransfer?.types ?? []);
		if (!types.includes("Files")) return;
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = "copy";
		}
		if (!isDragOver) setIsDragOver(true);
	}

	function handleExplorerDragLeave(event: ReactDragEvent<HTMLElement>) {
		if (!isDragOver) return;
		if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
		setIsDragOver(false);
	}

	function handleExplorerDrop(event: ReactDragEvent<HTMLElement>) {
		if (!showImport || !importAvailable || saving || noteOpen) return;
		const droppedFiles = Array.from(event.dataTransfer?.files ?? []);
		if (droppedFiles.length === 0) {
			setIsDragOver(false);
			return;
		}
		event.preventDefault();
		setIsDragOver(false);
		const target =
			importTarget ?? (root ? { path: WEB_ADK_PATH, directory: root } : null);
		if (target) {
			void saveWorkspaceFiles(target, droppedFiles);
		}
	}
	const showExplorer = noteOpen || explorerOpen || !file;
	return (
		<div className="web-workspace-shell">
			<div
				ref={workspaceRef}
				className={`web-workspace${showExplorer ? " web-workspace--tree-open" : " web-workspace--tree-closed"}`}
				style={{ "--web-tree-width": `${treeWidth}px` } as CSSProperties}
			>
			{showExplorer && (
				<aside
					className={`herdr-workspace__files web-workspace-tree${isDragOver ? " web-workspace-tree--drag-over" : ""}`}
					data-testid="web-workspace-tree"
					data-clarity-mask="true"
					data-drag-over={isDragOver ? "true" : "false"}
					onDragOver={handleExplorerDragOver}
					onDragLeave={handleExplorerDragLeave}
					onDrop={handleExplorerDrop}
				>
					<header className="herdr-workspace__section-title">
						<button
							type="button"
							className="herdr-workspace__toggle-btn"
							aria-expanded={showPath}
							onClick={() => setShowPath(!showPath)}
						>
							{t("webExplorer.title")}
						</button>
						{file && !noteOpen && (
							<button
								type="button"
								className="web-workspace-tree-collapse"
								data-testid="web-workspace-tree-collapse"
								aria-label={t("g1b.webwsCloseExplorer")}
								onClick={() => setExplorerOpen(false)}
							>
								{t("g1b.webwsCollapse")}
							</button>
						)}
					</header>
					<div className="web-workspace-tabs">
						<button
							type="button"
							data-testid="web-workspace-tab-offline"
							aria-pressed
						>
							{isLocalBridgeWebFsActive() ||
							(getWebChatEngine() === "local-bridge" &&
								Boolean(getLocalBridgeToken()))
								? "로컬 브릿지 공간 (PC)"
								: t("webExplorer.offline")}
						</button>
					</div>
					{showImport && (
						<div className="web-workspace-import">
							{importTarget ? (
								<code data-testid="web-workspace-import-destination">
									{saveDestination}
								</code>
							) : (
								<p>
									{t(importAvailable ? "webExplorer.importChoose" : "webExplorer.importUnavailable")}
								</p>
							)}
							<div
								className="web-workspace-import-actions"
								data-testid="web-workspace-import-actions"
							>
								<button
									type="button"
									data-testid="web-workspace-import-file"
									title={t("webExplorer.importFile")}
									aria-label={t("webExplorer.importFile")}
									disabled={!importAvailable || !importTarget || saving || noteOpen}
									onClick={() => {
										pickedTarget.current = importTarget;
										importInput.current?.click();
									}}
								>
									<svg
										width="16"
										height="16"
										viewBox="0 0 16 16"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.5"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										<path d="M8 10.5V2.5" />
										<path d="M4.75 5.75L8 2.5L11.25 5.75" />
										<path d="M2.5 10.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H12.5C13.05 13.5 13.5 13.05 13.5 12.5V10.5" />
									</svg>
									<span className="web-sr-only">{t("webExplorer.importFile")}</span>
								</button>
								<button
									type="button"
									data-testid="web-workspace-new-file"
									title="새 파일"
									aria-label="새 파일"
									disabled={!root || saving || noteOpen}
									onClick={() => {
										const defaultParent = importTarget
											? toWebWorkspaceRelPath(importTarget.path)
											: "work";
										setNewFolderParent(null);
										setNewFolderName("");
										setMoveEntry(null);
										setMoveDestFolder("");
										setRenameEntry(null);
										setRenameTargetName("");
										setWorkspaceActionError(null);
										setNewFileParent(defaultParent);
										setNewFileName("");
									}}
								>
									<svg
										width="16"
										height="16"
										viewBox="0 0 16 16"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.5"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										<path d="M4 1.5h5.5L13 5v10.5H4V1.5Z" />
										<path d="M9.5 1.5V5H13" />
										<path d="M8 8v4" />
										<path d="M6 10h4" />
									</svg>
									<span className="web-sr-only">새 파일</span>
								</button>
								<button
									type="button"
									data-testid="web-workspace-new-folder"
									title="새 폴더"
									aria-label="새 폴더"
									disabled={!root || saving || noteOpen}
									onClick={() => {
										const defaultParent = importTarget
											? toWebWorkspaceRelPath(importTarget.path)
											: "work";
										setNewFileParent(null);
										setNewFileName("");
										setMoveEntry(null);
										setMoveDestFolder("");
										setRenameEntry(null);
										setRenameTargetName("");
										setWorkspaceActionError(null);
										setNewFolderParent(defaultParent);
										setNewFolderName("");
									}}
								>
									<svg
										width="16"
										height="16"
										viewBox="0 0 16 16"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.5"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										<path d="M2 4C2 3.45 2.45 3 3 3H6.2L7.7 4.75H13C13.55 4.75 14 5.2 14 5.75V12C14 12.55 13.55 13 13 13H3C2.45 13 2 12.55 2 12V4Z" />
										<path d="M8 7V11" />
										<path d="M6 9H10" />
									</svg>
									<span className="web-sr-only">+ 새 폴더</span>
								</button>
								{!noteOpen && (
									<button
										type="button"
										data-testid="web-workspace-publish-page"
										title="페이지 게시"
										aria-label="페이지 게시"
										disabled={!root || saving}
										onClick={() => {
											setPublishSourcePathOverride(null);
											setPublishSourceIsDir(false);
											setPublishOpen(true);
										}}
									>
										<svg
											width="16"
											height="16"
											viewBox="0 0 16 16"
											fill="none"
											stroke="currentColor"
											strokeWidth="1.5"
											strokeLinecap="round"
											strokeLinejoin="round"
											aria-hidden="true"
										>
											<circle cx="8" cy="8" r="5.75" />
											<path d="M2.5 8H13.5" />
											<path d="M8 2.25C9.6 3.9 10.5 5.85 10.5 8C10.5 10.15 9.6 12.1 8 13.75C6.4 12.1 5.5 10.15 5.5 8C5.5 5.85 6.4 3.9 8 2.25Z" />
										</svg>
										<span className="web-sr-only">페이지 게시</span>
									</button>
								)}
							</div>
							{workspaceActionError &&
								newFileParent === null &&
								newFolderParent === null &&
								!moveEntry &&
								!renameEntry && (
									<p role="alert">{workspaceActionError}</p>
								)}
							{importExtensions && !importError && (
								<p>{t("webExplorer.importType", importTypes)}</p>
							)}
							<input
								ref={importInput}
								type="file"
								multiple
								hidden
								accept={importExtensions?.join(",")}
								onChange={handleImportFile}
							/>
							{!noteOpen && importStatus !== "idle" && (
								<p role="status">
									{importStatus === "saving"
										? t("webExplorer.importSaving")
										: t("webExplorer.importDone", { path: importedPath })}
								</p>
							)}
							{!noteOpen && importError && <p role="alert">{t(importError, importTypes)}</p>}
						</div>
					)}
					{showPath && (
						<code data-testid="web-workspace-path">{WEB_ADK_PATH}</code>
					)}
					{error && <p role="alert">{t("webExplorer.readFailed")}</p>}
					{(root || bridgeActive) && (
						<Directory
							key={status.phase}
							dir={root}
							path={WEB_ADK_PATH}
							onOpen={(next) => {
								setRevertNotice("");
								setFile(next);
							}}
							activeFile={file}
							treeRevision={treeRevision}
							importTargetPath={importTarget?.path}
							onSelectImportTarget={
								showImport && canChooseFolder
									? selectImportTarget
									: undefined
							}
							onEntryContextMenu={handleEntryContextMenu}
							onDropInternalEntry={
								showImport && (root || bridgeActive)
									? (sourceRelPath, targetFolderRelPath) => {
											void moveWorkspaceEntryByRelPath(
												sourceRelPath,
												targetFolderRelPath,
											);
										}
									: undefined
							}
							forceExpandTarget={forceExpandTarget}
						/>
					)}
				</aside>
			)}
			{(file || noteOpen) && (
				<>
					{showExplorer && (
						<div
							role="separator"
							aria-orientation="vertical"
							aria-label={t("g1b.webwsResizeExplorer")}
							className="web-workspace-resizer"
							data-testid="web-workspace-resizer"
							onPointerDown={handleResizerPointerDown}
							onMouseDown={handleResizerMouseDown}
						/>
					)}
					<main
					className="web-workspace-viewer"
					data-testid="web-workspace-viewer"
					data-clarity-mask="true"
				>
						{note !== null ? (
							<form className="web-workspace-note" onSubmit={handleSaveNote}>
								<label>
									{t("webExplorer.noteText")}
									<textarea
										ref={noteInput}
										value={note}
										maxLength={WORK_NOTE_MAX_LENGTH}
										readOnly={saving}
										onChange={(event) => setNote(event.currentTarget.value)}
									/>
								</label>
								{saveDestination && <p>{saveDestination}</p>}
								{saving && <p role="status">{t("webExplorer.importSaving")}</p>}
								{importError && <p role="alert">{t(importError, importTypes)}</p>}
								<div>
									<button
										type="submit"
										disabled={!canWriteNote || !note.trim() || saving}
									>
										{t("webExplorer.noteSave")}
									</button>
									<button
										type="button"
										disabled={saving}
										onClick={() => {
											setNote(null);
											setImportError(null);
											requestAnimationFrame(() => writeNextStepButton.current?.focus());
										}}
									>
										{t("settings.cancel")}
									</button>
								</div>
							</form>
						) : (
						<>
						<div className="web-workspace-viewer-bar">
							{!showExplorer && (
								<button
									type="button"
									className="web-workspace-tree-toggle"
									data-testid="web-workspace-tree-toggle"
									aria-expanded={false}
									aria-pressed={false}
									onClick={() => setExplorerOpen(true)}
								>
									📁 {t("webExplorer.title")}
								</button>
							)}
							<code
								title={file}
								draggable
								onDragStart={(event) => setNaiaPathDragData(event, file)}
							>
								{file.split("/").filter(Boolean).pop() ?? file}
							</code>
							{kioskEditable && (
								<button
									type="button"
									data-testid="web-workspace-revert"
									onClick={() => void revertToOriginal()}
								>
									{t("g1b.webwsRevert")}
								</button>
							)}
							{showImport && (
								<button
									type="button"
									data-testid="web-workspace-viewer-publish-page"
									onClick={() => {
										setPublishSourcePathOverride(null);
										setPublishSourceIsDir(false);
										setPublishOpen(true);
									}}
								>
									페이지 게시
								</button>
							)}
							{showImport &&
								file &&
								!PROTECTED_WORKSPACE_ROOT_FILES.has(toWebWorkspaceRelPath(file)) && (
									<button
										type="button"
										data-testid="web-workspace-viewer-rename"
										onClick={() => {
											const rel = toWebWorkspaceRelPath(file);
											const leaf = rel.split("/").filter(Boolean).pop() ?? "";
											setExplorerOpen(true);
											setNewFileParent(null);
											setNewFileName("");
											setNewFolderParent(null);
											setMoveEntry(null);
											setMoveDestFolder("");
											setWorkspaceActionError(null);
											setRenameEntry({ relPath: rel, isDir: false });
											setRenameTargetName(leaf);
										}}
									>
										이름 변경
									</button>
								)}
							<button type="button" onClick={() => void download()}>
								{t("webExplorer.download")}
							</button>
							<button
								type="button"
								className="web-workspace-file-close"
								onClick={() => setFile("")}
								aria-label={t("webExplorer.close")}
							>
								✕
							</button>
						</div>
						{kioskEditable && (
							<p className="web-workspace-edit-hint" role="status">
								{revertNotice || t("g1b.webwsEditHint")}
							</p>
						)}
						{!showExplorer && importStatus === "done" && importedPath === file.slice(WEB_ADK_PATH.length + 1) && (
							<p className="web-workspace-edit-hint" role="status">
								{t("webExplorer.importDone", { path: importedPath })}
							</p>
						)}
						{isSettingsModel ? (
							<p className="web-workspace-edit-hint" role="status">
								{t("webExplorer.binaryPreview")}
							</p>
						) : isHtmlDoc ? (
							<WorkspaceHtmlPreview
								key={file}
								path={file}
								onPublishPage={
									showImport
										? (targetPath) => {
												setPublishSourcePathOverride(
													toWebWorkspaceRelPath(targetPath),
												);
												setPublishOpen(true);
											}
										: undefined
								}
							/>
						) : isOfficeDoc ? (
							<WorkspaceOfficePreview key={file} path={file} />
						) : musicName ? (
							<WorkspaceMusicPreview key={file} path={file} name={musicName} />
						) : (
							<Suspense fallback={null}>
								<Editor
									key={`${file}#${editorRevision}`}
									filePath={file}
									readOnly={!editable}
									workspaceRoot={WEB_ADK_PATH}
								/>
							</Suspense>
						)}
						</>
						)}
					</main>
				</>
			)}
			</div>
			{!isKioskDemo() && <WebVivariTerminalPanel />}
			{showImport && (
				<StaticPagesPublishModal
					open={publishOpen}
					onClose={() => {
						setPublishOpen(false);
						setPublishSourcePathOverride(null);
						setPublishSourceIsDir(false);
					}}
					initialSourcePath={publishSourcePathOverride ?? selectedRelPath}
					initialSourceIsDir={publishSourceIsDir}
					readDeployFiles={readOpfsDeployFiles}
				/>
			)}
			{contextMenu &&
				typeof document !== "undefined" &&
				createPortal(
					<div
						ref={contextMenuRef}
						role="menu"
						className="web-workspace-context-menu"
						data-testid="web-workspace-context-menu"
						style={{
							position: "fixed",
							left: contextMenu.x,
							top: contextMenu.y,
							zIndex: 1000,
							background: "var(--bg-elevated, #1e1e2e)",
							border: "1px solid var(--border-color, rgba(255,255,255,0.16))",
							borderRadius: 6,
							padding: "4px",
							display: "flex",
							flexDirection: "column",
							gap: 2,
							boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
						}}
					>
						<button
							type="button"
							role="menuitem"
							onClick={() => {
								void navigator.clipboard?.writeText(contextMenu.relPath);
								setContextMenu(null);
							}}
						>
							상대 경로 복사
						</button>
						<button
							type="button"
							role="menuitem"
							onClick={() => {
								window.dispatchEvent(
									new CustomEvent(NAIA_INSERT_CHAT_PATH_EVENT, {
										detail: {
											path: contextMenu.relPath,
											isDir: contextMenu.isDir,
										},
									}),
								);
								setContextMenu(null);
							}}
						>
							대화에 넣기
						</button>
						{!isKioskDemo() && contextMenu.isDir && (
							<>
								<button
									type="button"
									role="menuitem"
									data-testid="web-workspace-context-new-file"
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										setNewFolderParent(null);
										setNewFolderName("");
										setMoveEntry(null);
										setMoveDestFolder("");
										setRenameEntry(null);
										setRenameTargetName("");
										setWorkspaceActionError(null);
										setNewFileParent(target.relPath);
										setNewFileName("");
									}}
								>
									새 파일
								</button>
								<button
									type="button"
									role="menuitem"
									data-testid="web-workspace-context-publish-folder"
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										setPublishSourcePathOverride(target.relPath);
										setPublishSourceIsDir(true);
										setPublishOpen(true);
									}}
								>
									이 폴더 페이지 게시
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										setNewFileParent(null);
										setNewFileName("");
										setMoveEntry(null);
										setMoveDestFolder("");
										setRenameEntry(null);
										setRenameTargetName("");
										setWorkspaceActionError(null);
										setNewFolderParent(target.relPath);
										setNewFolderName("");
									}}
								>
									새 폴더
								</button>
							</>
						)}
						{!isKioskDemo() &&
							!PROTECTED_WORKSPACE_ROOT_FILES.has(contextMenu.relPath) && (
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										setNewFileParent(null);
										setNewFileName("");
										setNewFolderParent(null);
										setMoveEntry(null);
										setMoveDestFolder("");
										setWorkspaceActionError(null);
										const leaf = target.relPath.split("/").filter(Boolean).pop() ?? "";
										setRenameEntry({ relPath: target.relPath, isDir: target.isDir });
										setRenameTargetName(leaf);
									}}
								>
									이름 변경
								</button>
							)}
						{!isKioskDemo() &&
							!PROTECTED_WORKSPACE_ROOT_FILES.has(contextMenu.relPath) && (
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										setNewFileParent(null);
										setNewFileName("");
										setNewFolderParent(null);
										setRenameEntry(null);
										setRenameTargetName("");
										setWorkspaceActionError(null);
										const parentRel = target.relPath.includes("/")
											? target.relPath.slice(0, target.relPath.lastIndexOf("/"))
											: "";
										setMoveEntry({ relPath: target.relPath, isDir: target.isDir });
										setMoveDestFolder(parentRel);
									}}
								>
									이동
								</button>
							)}
						{!isKioskDemo() &&
							!PROTECTED_WORKSPACE_ROOT_FILES.has(contextMenu.relPath) && (
								<button
									type="button"
									role="menuitem"
									style={{ color: "var(--color-danger, #f87171)" }}
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										void deleteWorkspaceEntry(target.relPath, target.isDir);
									}}
								>
									삭제
								</button>
							)}
					</div>,
					document.body,
				)}
			{newFileParent !== null && typeof document !== "undefined" && createPortal(
				<div onClick={closeWorkspaceDialogs} onKeyDown={(event) => { if (event.key === "Escape") closeWorkspaceDialogs(); }} style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 0, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: "16px" }}>
					<div role="dialog" aria-modal="true" aria-label="새 파일" data-testid="web-workspace-new-file-dialog" onClick={(event) => event.stopPropagation()} style={{ width: "min(420px, 100%)", background: "var(--bg-elevated, #1e1e2e)", border: "1px solid var(--border-color, rgba(255,255,255,0.16))", borderRadius: 12, padding: "16px", display: "flex", flexDirection: "column", gap: "10px", boxShadow: "0 8px 32px rgba(0,0,0,0.45)" }}>
						<h2 style={{ margin: 0, fontSize: "15px" }}>새 파일</h2>
						<form data-testid="web-workspace-new-file-form" onSubmit={(event) => void createWorkspaceFile(event)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
							<small>{newFileParent ? `${newFileParent}/` : "/"}</small>
							<input ref={newFileInputRef} type="text" data-testid="web-workspace-new-file-input" placeholder="파일 이름 (예: memo.md)" value={newFileName} onChange={(event) => setNewFileName(event.currentTarget.value)} />
							<div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
								<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
								<button type="submit" data-testid="web-workspace-new-file-submit">생성</button>
							</div>
							{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
						</form>
					</div>
				</div>,
				document.body,
			)}
			{newFolderParent !== null && typeof document !== "undefined" && createPortal(
				<div onClick={closeWorkspaceDialogs} onKeyDown={(event) => { if (event.key === "Escape") closeWorkspaceDialogs(); }} style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 0, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: "16px" }}>
					<div role="dialog" aria-modal="true" aria-label="새 폴더" data-testid="web-workspace-new-folder-dialog" onClick={(event) => event.stopPropagation()} style={{ width: "min(420px, 100%)", background: "var(--bg-elevated, #1e1e2e)", border: "1px solid var(--border-color, rgba(255,255,255,0.16))", borderRadius: 12, padding: "16px", display: "flex", flexDirection: "column", gap: "10px", boxShadow: "0 8px 32px rgba(0,0,0,0.45)" }}>
						<h2 style={{ margin: 0, fontSize: "15px" }}>새 폴더</h2>
						<form data-testid="web-workspace-new-folder-form" onSubmit={(event) => void createWorkspaceFolder(event)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
							<small>{newFolderParent ? `${newFolderParent}/` : "/"}</small>
							<input ref={newFolderInputRef} type="text" data-testid="web-workspace-new-folder-input" placeholder="새 폴더 이름" value={newFolderName} onChange={(event) => setNewFolderName(event.currentTarget.value)} />
							<div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
								<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
								<button type="submit" data-testid="web-workspace-new-folder-submit">생성</button>
							</div>
							{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
						</form>
					</div>
				</div>,
				document.body,
			)}
			{moveEntry && typeof document !== "undefined" && createPortal(
				<div onClick={closeWorkspaceDialogs} onKeyDown={(event) => { if (event.key === "Escape") closeWorkspaceDialogs(); }} style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 0, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: "16px" }}>
					<div role="dialog" aria-modal="true" aria-label="이동" data-testid="web-workspace-move-dialog" onClick={(event) => event.stopPropagation()} style={{ width: "min(420px, 100%)", background: "var(--bg-elevated, #1e1e2e)", border: "1px solid var(--border-color, rgba(255,255,255,0.16))", borderRadius: 12, padding: "16px", display: "flex", flexDirection: "column", gap: "10px", boxShadow: "0 8px 32px rgba(0,0,0,0.45)" }}>
						<h2 style={{ margin: 0, fontSize: "15px" }}>이동</h2>
						<form data-testid="web-workspace-move-form" onSubmit={(event) => void submitMoveWorkspaceEntry(event)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
							<small>이동: {moveEntry.relPath}</small>
							<input ref={moveDestInputRef} type="text" data-testid="web-workspace-move-dest-input" placeholder="대상 폴더 (예: work/docs, 빈 칸=루트)" value={moveDestFolder} onChange={(event) => setMoveDestFolder(event.currentTarget.value)} />
							<div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
								<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
								<button type="submit" data-testid="web-workspace-move-submit">이동 확인</button>
							</div>
							{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
						</form>
					</div>
				</div>,
				document.body,
			)}
			{renameEntry && typeof document !== "undefined" && createPortal(
				<div onClick={closeWorkspaceDialogs} onKeyDown={(event) => { if (event.key === "Escape") closeWorkspaceDialogs(); }} style={{ position: "fixed", inset: 0, background: "rgba(0, 0, 0, 0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1100, padding: "16px" }}>
					<div role="dialog" aria-modal="true" aria-label="이름 변경" data-testid="web-workspace-rename-dialog" onClick={(event) => event.stopPropagation()} style={{ width: "min(420px, 100%)", background: "var(--bg-elevated, #1e1e2e)", border: "1px solid var(--border-color, rgba(255,255,255,0.16))", borderRadius: 12, padding: "16px", display: "flex", flexDirection: "column", gap: "10px", boxShadow: "0 8px 32px rgba(0,0,0,0.45)" }}>
						<h2 style={{ margin: 0, fontSize: "15px" }}>이름 변경</h2>
						<form data-testid="web-workspace-rename-form" onSubmit={(event) => void submitRenameWorkspaceEntry(event)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
							<small>이름 변경: {renameEntry.relPath}</small>
							<input ref={renameInputRef} type="text" data-testid="web-workspace-rename-input" placeholder="새 이름" value={renameTargetName} onChange={(event) => setRenameTargetName(event.currentTarget.value)} />
							<div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
								<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
								<button type="submit" data-testid="web-workspace-rename-submit">변경 확인</button>
							</div>
							{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
						</form>
					</div>
				</div>,
				document.body,
			)}
		</div>
	);
}
