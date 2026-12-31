import { t as trUi } from "../../lib/i18n";
import {
	type CSSProperties,
	type ChangeEvent,
	type DragEvent as ReactDragEvent,
	type FormEvent,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	useLayoutEffect,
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
import { Logger } from "../../lib/logger";
import { getStoredLayoutOrientation } from "../../lib/ui-preferences";
import {
	seedKioskAdkWorkspace,
	seedKioskKnowledge,
} from "../../lib/kiosk-demo/knowledge";
import { seedKioskSlidesWorkspace } from "../../lib/kiosk-demo/slides";
import { WEB_ADK_PATH, webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import {
	KIOSK_ADK_ROOT_ORDER,
	isKioskEditableWebAdkPath,
	isKioskVisibleEntry,
} from "../../lib/web-runtime/web-adk-policy";
import {
	ensureKioskAdkBundle,
	revertKioskAdkFile,
} from "../../lib/web-runtime/web-adk-edit";
import { getWebFs, type WebFs } from "../../lib/web-runtime/web-fs";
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
import { WorkspaceSubLaunch } from "./WorkspaceSubLaunch";
import "./WorkspaceApps.css";
import {
	createClipboardEntry,
	pasteWorkspaceClipboard,
	type WorkspaceClipboardEntry,
	type WorkspaceClipboardScope,
} from "./workspaceClipboard";
import { ShellIcon } from "../../components/ShellIcon";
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

export const NAIA_INSERT_CHAT_PATH_EVENT = "naia:insert-chat-path";
export const WEB_WORKSPACE_SIDEBAR_WIDTH_KEY = "naia-web-workspace-sidebar-width";
export const WEB_WORKSPACE_LAST_FILE_KEY = "naia-web-workspace-last-file";
export const WEB_WORKSPACE_DEFAULT_FILE = `${WEB_ADK_PATH}/work/index.md`;
const getInitialWorkspaceDocument = () => trUi("shellUi.workDoc");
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

async function webFsFileExists(relPath: string): Promise<boolean> {
	const fsRel = toWebFsRelPath(relPath);
	try {
		const bytes = await getWebFs().readBytes?.(fsRel);
		if (bytes) return true;
	} catch {
		return false;
	}
	try {
		const parentRel = fsRel.split("/").slice(0, -1).join("/");
		const items = await getWebFs().listItems?.(parentRel === "" ? fsRel : parentRel);
		const leaf = fsRel.split("/").filter(Boolean).pop();
		return (items ?? []).some((item) => item.name === leaf);
	} catch {
		return false;
	}
}

async function ensureDefaultWorkIndexFile(): Promise<boolean> {
	const fs = getWebFs();
	try {
		if (await fs.readBytes?.("naia-adk/work/index.md")) return false;
	} catch {
		return false;
	}
	try {
		await fs.ensureDir("naia-adk/work");
		await fs.writeBytes("naia-adk/work/index.md", getInitialWorkspaceDocument());
		notifyWorkspaceKbMutation("naia-adk/work/index.md");
		return true;
	} catch {
		return false;
	}
}

async function collectWebFsDeployDirFiles(
	fs: WebFs,
	relDir: string,
	prefix: string,
	out: StaticPagesDeploySourceFile[],
): Promise<void> {
	const fsDir = webAdkOpfsPath(relDir);
	const items = (await fs.listItems?.(fsDir)) ?? [];
	for (const item of items) {
		if (!item.name || item.name.startsWith(".")) continue;
		const relPath = prefix ? `${prefix}/${item.name}` : item.name;
		const fullRel = `${fsDir}/${item.name}`;
		if (item.kind === "file") {
			const bytes = await fs.readBytes?.(fullRel);
			if (bytes) out.push({ path: relPath, bytes });
		} else if (item.kind === "directory") {
			await collectWebFsDeployDirFiles(fs, fullRel, relPath, out);
		}
	}
}

async function readWebFsDeployFiles(sourcePath: string, folder: boolean): Promise<StaticPagesDeploySourceFile[]> {
	if (isLocalBridgeWebFsActive()) {
		throw new Error("web_workspace_publish_unavailable");
	}
	const fs = getWebFs();
	const stripped = toWebWorkspaceRelPath(sourcePath).replace(/^\/+|\/+$/g, "");
	const cleaned = webAdkOpfsPath(stripped);
	const segments = stripped ? stripped.split("/").filter(Boolean) : [];
	if (!segments.length || segments.some((part) => part === "." || part === "..")) return [];
	if (!folder) {
		// A missing file must never widen the selection to a directory.
		const bytes = await fs.readBytes?.(cleaned);
		if (!bytes) return [];
		if (!/\.html?$/i.test(stripped)) return [];
		return [{ path: "index.html", bytes }];
	}
	const out: StaticPagesDeploySourceFile[] = [];
	await collectWebFsDeployDirFiles(fs, cleaned, "", out);
	return out;
}

async function copyWebFsDirectoryRecursive(
	fs: WebFs,
	srcRel: string,
	destRel: string,
): Promise<void> {
	const fsSrc = webAdkOpfsPath(srcRel);
	const fsDest = webAdkOpfsPath(destRel);
	await fs.ensureDir(fsDest, { userInitiated: true });
	const items = (await fs.listItems?.(fsSrc)) ?? [];
	for (const item of items) {
		const src = `${fsSrc}/${item.name}`;
		const dest = `${fsDest}/${item.name}`;
		if (item.kind === "file") {
			const bytes = await fs.readBytes?.(src);
			if (bytes) await fs.writeBytes(dest, bytes, { userInitiated: true });
		} else if (item.kind === "directory") {
			await copyWebFsDirectoryRecursive(fs, src, dest);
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

async function webFsChildExists(parentRel: string, name: string): Promise<boolean> {
	const rel = parentRel ? `${parentRel}/${name}` : name;
	return webFsFileExists(toWebFsRelPath(rel));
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

/** WebFs-relative `naia-adk/...` path for any workspace path shape. */
export function toWebFsRelPath(rawPath: string): string {
	return webAdkOpfsPath(toWebWorkspaceRelPath(rawPath));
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
	path,
	onOpen,
	activeFile,
	...importProps
}: {
	path: string;
	onOpen: (path: string) => void;
	activeFile?: string;
} & ImportDirectoryProps) {
	const { treeRevision } = importProps;
	const [entries, setEntries] = useState<WebWorkspaceEntry[] | null>(null);
	const [error, setError] = useState(false);
	// 실패 화면에 머무르지 않게 다시 읽기 횟수를 둔다. 목록 읽기는
	// path·treeRevision 이 바뀌어야 다시 도므로, 재시도 전용 키로 돌린다.
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		let active = true;
		(async () => {
			try {
				const found: WebWorkspaceEntry[] = [];
				const items = await getWebFs().listItems?.(toWebFsRelPath(path));
				for (const item of items ?? []) {
					if (isVisibleWebWorkspaceEntry(item.name, path)) found.push(item);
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
	}, [path, treeRevision, attempt]);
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
							<ShellIcon name="document" size={18} /> {entry.name}{" "}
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
	name,
	path,
	onOpen,
	activeFile,
	...importProps
}: {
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
	const summaryRef = useRef<HTMLElement>(null);
	const [open, setOpen] = useState(shouldAutoOpen || forceExpandMatch);
	const [isDropTarget, setIsDropTarget] = useState(false);
	// undefined: 아직 안 읽음. null: 저장된 파일이 없는 기본 폴더.
	const [dir, setDir] = useState<true | null>();
	const [error, setError] = useState(false);
	useEffect(() => {
		if (shouldAutoOpen) setOpen(true);
	}, [shouldAutoOpen, activeFile, importTargetPath]);
	useEffect(() => {
		if (forceExpandMatch) setOpen(true);
		if (forceExpandTarget?.path !== path) return;
		const id = requestAnimationFrame(() => {
			summaryRef.current?.focus();
			summaryRef.current?.scrollIntoView?.({ block: "nearest" });
		});
		return () => cancelAnimationFrame(id);
	}, [forceExpandMatch, forceExpandTarget, path]);
	useEffect(() => {
		if (!open) return;
		let active = true;
		void (async () => {
			try {
				const relPath = toWebFsRelPath(path);
				const items = await getWebFs().listItems?.(
					relPath.split("/").slice(0, -1).join("/"),
				);
				const match = (items ?? []).find((item) => item.name === name);
				if (match?.kind === "directory") {
					if (active) {
						setDir(true);
						setError(false);
					}
					return;
				}
				if (match?.kind !== "file" && !isKioskDemo() && isWebBundledSettingsDirectory(path)) {
					if (active) {
						setDir(null);
						setError(false);
					}
					return;
				}
				if (active) {
					setDir(match ? true : null);
					setError(match ? false : true);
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
	}, [open, name, path, treeRevision]);
	return (
		<li>
			<details
				open={open}
				onToggle={(event) => setOpen(event.currentTarget.open)}
			>
				<summary
					ref={summaryRef}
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
					<ShellIcon name="folder" size={18} /> {name}
				</summary>
				{error && <p role="alert">{t("webExplorer.readFailed")}</p>}
				{!error && dir !== undefined && (
					<>
						{onSelectImportTarget && isWebWorkspaceImportDirectory(path) && (
							<button
								type="button"
								aria-pressed={importTargetPath === path}
								onClick={() => onSelectImportTarget({ path })}
							>
								{t("webExplorer.importPickFolder", { folder: name })}
							</button>
						)}
						<Directory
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

function WorkspaceDialog({ heading, id, close, children }: {
	heading: string;
	id: string;
	close: () => void;
	children: ReactNode;
}) {
	useLayoutEffect(() => {
		const trigger = document.activeElement;
		return () => { if (trigger instanceof HTMLElement) trigger.focus(); };
	}, []);
	return createPortal(
		<div className="ws-dialog-overlay" onClick={close} onKeyDown={(event) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				close();
			} else if (event.key === "Tab") {
				const controls = event.currentTarget.querySelectorAll<HTMLElement>("input:enabled, button:enabled");
				const first = controls[0], last = controls[controls.length - 1];
				if (event.shiftKey && document.activeElement === first) {
					event.preventDefault();
					last?.focus();
				} else if (!event.shiftKey && document.activeElement === last) {
					event.preventDefault();
					first?.focus();
				}
			}
		}}>
			<section className="pages-card ws-dialog" role="dialog" aria-modal="true"
				aria-labelledby={id + "-title"} data-testid={id} data-clarity-mask="true"
				onClick={(event) => event.stopPropagation()}>
				<h2 id={id + "-title"}>{heading}</h2>
				{children}
			</section>
		</div>,
		document.body,
	);
}

export default function WebWorkspace() {
	const status = useSyncExternalStore(subscribeWebAdkStatus, getWebAdkStatus);
	const [webFsReady, setWebFsReady] = useState(false);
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
	const [clipboard, setClipboard] = useState<WorkspaceClipboardEntry | null>(null);
	const [pasting, setPasting] = useState(false);
	const clipboardEpoch = useRef(0);
	const pasteInFlight = useRef(false);
	const currentScope = useCallback((): WorkspaceClipboardScope => ({
		backend: isLocalBridgeWebFsActive() ? "bridge" : "opfs",
		workspaceId: WEB_ADK_PATH,
		epoch: clipboardEpoch.current,
	}), []);
	useEffect(() => {
		const clearSelection = () => {
			clipboardEpoch.current++;
			setClipboard(null);
			setContextMenu(null);
		};
		const unsubscribe = subscribeLocalBridgeWebFs(clearSelection);
		window.addEventListener("naia-web-auth-changed", clearSelection);
		return () => {
			clipboardEpoch.current++;
			unsubscribe();
			window.removeEventListener("naia-web-auth-changed", clearSelection);
		};
	}, []);
	const contextMenuRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const menu = contextMenuRef.current;
		if (!contextMenu || !menu) return;
		menu.style.top = Math.max(8, Math.min(contextMenu.y, window.innerHeight - (menu.offsetHeight || 44 * menu.childElementCount + 14) - 8)) + "px";
		menu.querySelector<HTMLElement>("button:enabled")?.focus({ preventScroll: true });
	}, [contextMenu]);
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
		const MENU_WIDTH = 224;
		const MARGIN = 8;
		const vw = typeof window !== "undefined" ? window.innerWidth : 0;
		const maxX = vw > 0 ? Math.max(MARGIN, vw - MENU_WIDTH - MARGIN) : event.clientX;
		const x = Math.max(MARGIN, Math.min(event.clientX, maxX));
		const y = Math.max(MARGIN, event.clientY);
		setContextMenu({ x, y, relPath, isDir });
	};
	const showImport = !isKioskDemo();
	const [myPagesOpen, setMyPagesOpen] = useState(false);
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
	const selectedRelPath = file ? toWebWorkspaceRelPath(file) : "";
	const fileSegments = selectedRelPath.split("/").filter(Boolean);
	const pathBar = useRef<HTMLElement>(null);
	useEffect(() => {
		const nav = pathBar.current;
		if (nav && file) nav.scrollLeft = nav.scrollWidth;
	}, [file]);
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
		setPublishOpen(false);
		setPublishSourcePathOverride(null);
		setPublishSourceIsDir(false);
		hasAutoOpenedRef.current = false;
		setTreeRevision((previous) => previous + 1);
	}, [bridgeActive]);
	const readWebFsDeployFilesCallback = useCallback(
		async (sourcePath: string): Promise<StaticPagesDeploySourceFile[]> =>
			readWebFsDeployFiles(sourcePath, publishSourceIsDir),
		[publishSourceIsDir],
	);
	const importAvailable = bridgeActive || webFsReady;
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
			const dot = renameEntry.isDir ? -1 : input.value.lastIndexOf(".");
			try {
				input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
			} catch {
				input.select();
			}
		}
	}, [renameEntry]);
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
				if ((workspaceRef.current?.clientWidth ?? 0) <= 820 || isMobileWorkspaceViewport()) setExplorerOpen(false);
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
			// Bridge mode lists the PC workspace through `getWebFs()`.
			// Tree reloads are driven by the bridge-transition effect above.
			setWebFsReady(true);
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
				// Single-path readiness probe: list the ADK root through the
				// active backend (bridge/OPFS/MAS) instead of touching
				// `navigator.storage` directly.
				await getWebFs().listItems?.("naia-adk");
			})
			.then(() => {
				if (active) {
					setWebFsReady(true);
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
		if (isKioskDemo() || hasAutoOpenedRef.current || isMobileWorkspaceViewport()) return;
		// Wait for the readiness probe: it flips `webFsReady` (synchronously
		// in bridge mode), whose cleanup would otherwise abandon the async
		// auto-open below before its `exists` resolves.
		if (!webFsReady) return;
		if (bridgeActive) {
			hasAutoOpenedRef.current = true;
			if (file) return;
			let active = true;
			void (async () => {
				// Never force a `work/` prefix or corrupt `opfs://...` stored
				// values: resolve the stored last file against the PC workspace.
				const rel = resolveBridgeAutoOpenRelPath(
					readStoredLastWorkspaceFile(),
				);
				if (!rel) return;
				try {
					if (await getWebFs().exists(toWebFsRelPath(rel))) {
						if (active) setFile(`${WEB_ADK_PATH}/${rel}`);
					}
				} catch {
					// A missing or unreadable PC file leaves the explorer open.
				}
			})();
			return () => { active = false; };
		}
		if (!webFsReady) return;
		hasAutoOpenedRef.current = true;
		if (file) return;
		let active = true;
		void (async () => {
			const stored = readStoredLastWorkspaceFile();
			if (stored) {
				const normalizedStored = normalizeKioskWorkspaceFilePath(stored);
				const storedRel = toWebWorkspaceRelPath(normalizedStored);
				if (storedRel && (await webFsFileExists(storedRel))) {
					if (active) setFile(normalizedStored);
					return;
				}
			}
			const created = await ensureDefaultWorkIndexFile();
			if (!active) return;
			if (created) {
				setTreeRevision((previous) => previous + 1);
			}
			if (await webFsFileExists("work/index.md")) {
				setFile(WEB_WORKSPACE_DEFAULT_FILE);
			}
		})();
		return () => {
			active = false;
		};
	}, [webFsReady, file, bridgeActive]);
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
		if (isKioskDemo() || (!webFsReady && !bridgeActive) || newFileParent === null) return;
		const validName = validateNewFileName(newFileName);
		if (!validName) {
			setWorkspaceActionError(trUi("shellUi.invalidFile"));
			return;
		}
		if (newFileParent === "" && PROTECTED_WORKSPACE_ROOT_FILES.has(validName)) {
			setWorkspaceActionError(trUi("shellUi.protectedName"));
			return;
		}
		const newRelPath = newFileParent ? `${newFileParent}/${validName}` : validName;
		try {
			if (await webFsFileExists(newRelPath)) {
				setWorkspaceActionError(trUi("shellUi.exists"));
				return;
			}
			await getWebFs().writeBytes(toWebFsRelPath(newRelPath), new Uint8Array(), {
				userInitiated: true,
			});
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
			setWorkspaceActionError(trUi("shellUi.createError"));
		}
	}

	async function createWorkspaceFolder(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (isKioskDemo() || (!webFsReady && !bridgeActive) || newFolderParent === null) return;
		const validName = validateNewFolderName(newFolderName);
		if (!validName) {
			setWorkspaceActionError(trUi("shellUi.invalidFolder"));
			return;
		}
		try {
			await getWebFs().ensureDir(
				toWebFsRelPath([newFolderParent, validName].filter(Boolean).join("/")),
				{ userInitiated: true },
			);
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
			setWorkspaceActionError(trUi("shellUi.createFolderError"));
		}
	}

	async function pasteIntoFolder(targetFolderRel: string) {
		if (!clipboard || pasteInFlight.current || isKioskDemo() || !importAvailable) return;
		pasteInFlight.current = true;
		setPasting(true);
		setWorkspaceActionError(null);
		const fs = getWebFs();
		try {
			const result = await pasteWorkspaceClipboard({
				entry: clipboard, fs, targetFolderRel, currentScope: currentScope(),
				getCurrentScope: () => getWebFs() === fs ? currentScope() : { ...currentScope(), epoch: -1 },
				toFsPath: webAdkOpfsPath,
				isProtectedRootPath: (path) => PROTECTED_WORKSPACE_ROOT_FILES.has(path),
				verifyReadback: true,
			});
			if (!result.ok) {
				if (result.code === "scope_changed") setClipboard(null);
				if (result.code === "source_delete_failed") setTreeRevision((n) => n + 1);
				setWorkspaceActionError(trUi(
					result.code === "dest_exists" ? "shellUi.exists"
					: result.code === "cycle_forbidden" ? "shellUi.moveChild"
					: result.code === "invalid_path" ? "shellUi.invalidPath"
					: result.code === "scope_changed" ? "webExplorer.importFolderChanged"
					: result.code === "source_delete_failed" ? "shellUi.removeFailed"
					: "webExplorer.importFailed",
				));
				return;
			}
			if (clipboard.mode === "cut") setClipboard(null);
			if (result.noop) return;
			const { relPath, isDir } = clipboard;
			if (result.sourceDeleted) {
				notifyWorkspaceKbMutation(webAdkOpfsPath(relPath), { isDir });
				const original = WEB_ADK_PATH + "/" + relPath;
				setFile((active) => active === original || (isDir && active.startsWith(original + "/"))
					? WEB_ADK_PATH + "/" + result.destRelPath + active.slice(original.length) : active);
			}
			notifyWorkspaceKbMutation(webAdkOpfsPath(result.destRelPath), { isDir });
			requestExpandFolder(targetFolderRel);
			setTreeRevision((n) => n + 1);
		} catch {
			setWorkspaceActionError(t("webExplorer.importFailed"));
		} finally {
			pasteInFlight.current = false;
			setPasting(false);
		}
	}

	async function moveWorkspaceEntryByRelPath(
		rawSourceRelPath: string,
		rawTargetFolderRel: string,
		knownIsDir?: boolean,
	): Promise<boolean> {
		if (isKioskDemo() || (!webFsReady && !bridgeActive)) return false;
		const sourceRelPath = toWebWorkspaceRelPath(rawSourceRelPath);
		if (!sourceRelPath) return false;
		if (PROTECTED_WORKSPACE_ROOT_FILES.has(sourceRelPath)) {
			setWorkspaceActionError(trUi("shellUi.moveProtected"));
			return false;
		}
		const targetFolderRel = normalizeTargetFolderRelPath(rawTargetFolderRel);
		if (targetFolderRel === null) {
			setWorkspaceActionError(trUi("shellUi.invalidPath"));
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
		const fs = getWebFs();
		let isDir = knownIsDir;
		try {
			if (isDir === undefined) {
				const siblings = await fs.listItems?.(toWebFsRelPath(sourceParts.join("/"))) ?? [];
				const match = siblings.find((entry) => entry.name === leafName);
				if (!match) {
					setWorkspaceActionError(trUi("shellUi.moveFailed"));
					return false;
				}
				isDir = match.kind === "directory";
			}
			if (
				isDir &&
				(targetFolderRel === sourceRelPath ||
					targetFolderRel.startsWith(`${sourceRelPath}/`))
			) {
				setWorkspaceActionError(
					trUi("shellUi.moveChild"),
				);
				return false;
			}
			if (await webFsChildExists(targetFolderRel, leafName)) {
				setWorkspaceActionError(trUi("shellUi.exists"));
				return false;
			}
			if (targetFolderRel) {
				await fs.ensureDir(toWebFsRelPath(targetFolderRel), { userInitiated: true });
			}
			if (isDir) {
				await copyWebFsDirectoryRecursive(fs, sourceRelPath, destRelPath);
				await fs.removeDir?.(toWebFsRelPath(sourceRelPath), { userInitiated: true });
			} else {
				const source = await fs.readBytes?.(toWebFsRelPath(sourceRelPath));
				if (source == null) {
					setWorkspaceActionError(trUi("shellUi.moveFailed"));
					return false;
				}
				await fs.writeBytes(toWebFsRelPath(destRelPath), source, {
					userInitiated: true,
				});
				await fs.removeFile?.(toWebFsRelPath(sourceRelPath), {
					userInitiated: true,
				});
			}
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
			setWorkspaceActionError(trUi("shellUi.moveFailed"));
			return false;
		}
	}

	async function submitMoveWorkspaceEntry(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (isKioskDemo() || (!webFsReady && !bridgeActive) || !moveEntry) return;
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
		if (isKioskDemo() || (!webFsReady && !bridgeActive) || !renameEntry) return;
		const { relPath: sourceRelPath, isDir } = renameEntry;
		if (PROTECTED_WORKSPACE_ROOT_FILES.has(sourceRelPath)) {
			setWorkspaceActionError(trUi("shellUi.protectedRename"));
			return;
		}
		const sourceParts = sourceRelPath.split("/").filter(Boolean);
		const oldLeaf = sourceParts.pop();
		if (!oldLeaf) return;
		const atRoot = sourceParts.length === 0;
		const validName = validateRenameEntryName(renameTargetName, atRoot);
		if (!validName) {
			setWorkspaceActionError(trUi("shellUi.invalidEntry"));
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
			const fs = getWebFs();
			if (await webFsChildExists(sourceParts.join("/"), validName)) {
				setWorkspaceActionError(trUi("shellUi.exists"));
				return;
			}
			if (isDir) {
				await copyWebFsDirectoryRecursive(fs, sourceRelPath, destRelPath);
				await fs.removeDir?.(toWebFsRelPath(sourceRelPath), { userInitiated: true });
			} else {
				const bytes = await fs.readBytes?.(toWebFsRelPath(sourceRelPath));
				if (bytes == null) {
					setWorkspaceActionError(trUi("shellUi.renameFailed"));
					return;
				}
				await fs.writeBytes(toWebFsRelPath(destRelPath), bytes, {
					userInitiated: true,
				});
				await fs.removeFile?.(toWebFsRelPath(sourceRelPath), {
					userInitiated: true,
				});
			}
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
			setWorkspaceActionError(trUi("shellUi.renameFailed"));
		}
	}

	async function deleteWorkspaceEntry(relPath: string, isDir: boolean) {
		if (isKioskDemo() || (!webFsReady && !bridgeActive) || PROTECTED_WORKSPACE_ROOT_FILES.has(relPath)) {
			return;
		}
		const confirmed = window.confirm(trUi("shellUi.deleteConfirm", {path: relPath}));
		if (!confirmed) return;
		if (!relPath.split("/").filter(Boolean).length) return;
		try {
			if (isDir) await getWebFs().removeDir?.(toWebFsRelPath(relPath), { userInitiated: true });
			else await getWebFs().removeFile?.(toWebFsRelPath(relPath), { userInitiated: true });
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
			importTarget ?? (webFsReady || bridgeActive ? { path: WEB_ADK_PATH } : null);
		if (target) {
			void saveWorkspaceFiles(target, droppedFiles);
		}
	}
	const showExplorer = noteOpen || explorerOpen || !file;
	return (
		<div className="web-workspace-shell" data-focus={noteOpen || !showExplorer ? "editor" : "files"}>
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
						<span data-testid="web-workspace-tab-offline">
							<ShellIcon name={bridgeActive ? "desktop" : "folder"} size={18} />
							{bridgeActive ? trUi("shellUi.bridgePc") : "OPFS"}
						</span>
						{showImport && !isKioskDemo() && (
							<button type="button" data-testid="web-workspace-my-pages"
								aria-haspopup="dialog" title={trUi("shellUi.myPages")} onClick={() => setMyPagesOpen(true)}>
								<ShellIcon name="globe" size={18} />{trUi("shellUi.myPages")}
							</button>
						)}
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
								<button data-track-id="web.web-workspace.web-workspace-new-file"
									type="button"
									data-testid="web-workspace-new-file"
									title={trUi("shellUi.newFile")}
									aria-label={trUi("shellUi.newFile")}
									disabled={(!webFsReady && !bridgeActive) || saving || noteOpen}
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
									<span className="web-sr-only">{trUi("shellUi.newFile")}</span>
								</button>
								<button data-track-id="web.web-workspace.web-workspace-new-folder"
									type="button"
									data-testid="web-workspace-new-folder"
									title={trUi("shellUi.newFolder")}
									aria-label={trUi("shellUi.newFolder")}
									disabled={(!webFsReady && !bridgeActive) || saving || noteOpen}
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
									<span className="web-sr-only">{trUi("shellUi.addFolder")}</span>
								</button>
								{bridgeActive && (
									<button
										type="button"
										data-testid="web-workspace-sync-coming-soon"
										data-track-id="workspace.local-bridge.sync-coming-soon"
										title={t("localBridge.syncComingSoonDesc")}
										aria-label={`${t("localBridge.syncButton")} ${t("localBridge.syncComingSoon")}`}
										disabled
									>
										<span className="web-sr-only">
											{t("localBridge.syncButton")} {t("localBridge.syncComingSoon")}
										</span>
										<span aria-hidden="true">⇅</span>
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
							{!noteOpen && saving && <p role="status">{t("webExplorer.importSaving")}</p>}
							{!noteOpen && importError && <p role="alert">{t(importError, importTypes)}</p>}
						</div>
					)}
					{showPath && (
						<code data-testid="web-workspace-path">{WEB_ADK_PATH}</code>
					)}
					{error && <p role="alert">{t("webExplorer.readFailed")}</p>}
					{(webFsReady || bridgeActive) && (
						<Directory
							key={status.phase}
							path={WEB_ADK_PATH}
							onOpen={(next) => {
								setRevertNotice("");
								setFile(next);
								if ((workspaceRef.current?.clientWidth ?? 0) <= 820 || isMobileWorkspaceViewport()) setExplorerOpen(false);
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
								showImport && (webFsReady || bridgeActive)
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
									aria-label={t("webExplorer.title")} title={t("webExplorer.title")}
									data-testid="web-workspace-tree-toggle"
									aria-expanded={false}
									aria-pressed={false}
									onClick={() => setExplorerOpen(true)}
								>
									<ShellIcon name="chevronLeft" />
								</button>
							)}
							<nav className="ws-path" ref={pathBar} aria-label={t("webExplorer.title")}>
								{fileSegments.slice(0, -1).map((name, index) => {
									const folder = fileSegments.slice(0, index + 1).join("/");
									return (
										<span key={folder}>
											<button type="button" onClick={() => {
												setExplorerOpen(true);
												requestExpandFolder(folder);
											}}>{name}</button>
											<ShellIcon name="chevronRight" size={14} />
										</span>
									);
								})}
								<code title={file} aria-current="location" draggable
									onDragStart={(event) => setNaiaPathDragData(event, file)}>
									{fileSegments.at(-1) ?? file}
								</code>
							</nav>
							{kioskEditable && (
								<button
									type="button"
									data-testid="web-workspace-revert" aria-label={t("g1b.webwsRevert")} title={t("g1b.webwsRevert")}
									onClick={() => void revertToOriginal()}
								>
									<ShellIcon name="reset" />
								</button>
							)}
							{showImport &&
								file &&
								!PROTECTED_WORKSPACE_ROOT_FILES.has(toWebWorkspaceRelPath(file)) && (
									<button
										type="button"
										data-testid="web-workspace-viewer-rename" aria-label={trUi("shellUi.rename")} title={trUi("shellUi.rename")}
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
										<ShellIcon name="edit" />
									</button>
								)}
							{!isHtmlDoc && (
								<button type="button" aria-label={t("webExplorer.download")} title={t("webExplorer.download")} onClick={() => void download()}>
									<ShellIcon name="download" />
								</button>
							)}
							<button
								type="button"
								className="web-workspace-file-close"
								onClick={() => setFile("")}
								title={t("webExplorer.close")} aria-label={t("webExplorer.close")}
							>
								<ShellIcon name="close" size={18} />
							</button>
						</div>
						{kioskEditable && (
							<p className="web-workspace-edit-hint" role="status">
								{revertNotice || t("g1b.webwsEditHint")}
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
									showImport && !bridgeActive
										? (targetPath) => {
												setPublishSourceIsDir(false);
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
			{!isKioskDemo() && <WorkspaceSubLaunch />}
			{showImport && (
				<StaticPagesPublishModal
					open={publishOpen || myPagesOpen}
					manageOnly={myPagesOpen}
					onClose={() => {
						setMyPagesOpen(false);
						setPublishOpen(false);
						setPublishSourcePathOverride(null);
						setPublishSourceIsDir(false);
					}}
					initialSourcePath={myPagesOpen ? undefined : publishSourcePathOverride ?? selectedRelPath}
					initialSourceIsDir={publishSourceIsDir}
					readDeployFiles={readWebFsDeployFilesCallback}
				/>
			)}
			{contextMenu &&
				typeof document !== "undefined" &&
				createPortal(
					<div
						ref={contextMenuRef}
						role="menu"
						className="web-workspace-context-menu"
						onKeyDown={(event) => {
							if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
							event.preventDefault();
							const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
							const index = items.findIndex((item) => item === document.activeElement);
							const step = event.key === "ArrowDown" ? 1 : -1;
							const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + step + items.length) % items.length;
							items[next]?.focus();
						}}
						data-testid="web-workspace-context-menu"
						data-clarity-mask="true"
						style={{ left: contextMenu.x, top: contextMenu.y }}
					>
						{showImport && <>
							{(["cut", "copy"] as const).map((mode) => (
								<button key={mode} type="button" role="menuitem"
									data-testid={"web-workspace-context-" + mode}
									disabled={pasting || !importAvailable || (mode === "cut" && PROTECTED_WORKSPACE_ROOT_FILES.has(contextMenu.relPath))}
									onClick={() => {
										setClipboard(createClipboardEntry(mode, contextMenu.relPath, contextMenu.isDir, currentScope()));
										setWorkspaceActionError(null);
										setContextMenu(null);
									}}>
									<ShellIcon name={mode === "cut" ? "cut" : "copy"} size={18} />
									{trUi(mode === "cut" ? "shellUi.cutEntry" : "shellUi.copyEntry")}
								</button>
							))}
							<button type="button" role="menuitem" data-testid="web-workspace-context-paste"
								disabled={!clipboard || pasting || !importAvailable}
								onClick={() => {
									const target = contextMenu.relPath;
									setContextMenu(null);
									void pasteIntoFolder(contextMenu.isDir ? target : target.split("/").slice(0, -1).join("/"));
								}}>
								<ShellIcon name="paste" size={18} />
								{trUi("shellUi.pasteEntry")}
							</button>
						</>}
						<button
							type="button"
							role="menuitem"
							onClick={() => {
								void navigator.clipboard?.writeText(contextMenu.relPath);
								setContextMenu(null);
							}}
						>
							{trUi("shellUi.copyPath")}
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
							{trUi("shellUi.insertChat")}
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
									{trUi("shellUi.newFile")}
								</button>
								<button
									type="button"
									role="menuitem"
									data-testid="web-workspace-context-publish-folder"
									disabled={bridgeActive || saving || !webFsReady}
									onClick={() => {
										const target = contextMenu;
										setContextMenu(null);
										setPublishSourcePathOverride(target.relPath);
										setPublishSourceIsDir(true);
										setPublishOpen(true);
									}}
								>
									{trUi("shellUi.publishFolder")}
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
									{trUi("shellUi.newFolder")}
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
									{trUi("shellUi.rename")}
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
									{trUi("shellUi.move")}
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
									{trUi("shellUi.remove")}
								</button>
							)}
					</div>,
					document.body,
				)}
			{newFileParent !== null && (
				<WorkspaceDialog id="web-workspace-new-file-dialog" heading={trUi("shellUi.newFile")} close={closeWorkspaceDialogs}>
					<form data-testid="web-workspace-new-file-form" onSubmit={(event) => void createWorkspaceFile(event)}>
						<small>{newFileParent ? `${newFileParent}/` : "/"}</small>
						<input ref={newFileInputRef} type="text" data-testid="web-workspace-new-file-input" aria-label={trUi("shellUi.fileExample")} placeholder={trUi("shellUi.fileExample")} value={newFileName} onChange={(event) => setNewFileName(event.currentTarget.value)} />
						<div className="ws-dialog-buttons">
							<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
							<button data-track-id="web.web-workspace.web-workspace-new-file-submit" type="submit" data-testid="web-workspace-new-file-submit">{trUi("shellUi.create")}</button>
						</div>
						{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
					</form>
				</WorkspaceDialog>
			)}
			{newFolderParent !== null && (
				<WorkspaceDialog id="web-workspace-new-folder-dialog" heading={trUi("shellUi.newFolder")} close={closeWorkspaceDialogs}>
					<form data-testid="web-workspace-new-folder-form" onSubmit={(event) => void createWorkspaceFolder(event)}>
						<small>{newFolderParent ? `${newFolderParent}/` : "/"}</small>
						<input ref={newFolderInputRef} type="text" data-testid="web-workspace-new-folder-input" aria-label={trUi("shellUi.newFolderName")} placeholder={trUi("shellUi.newFolderName")} value={newFolderName} onChange={(event) => setNewFolderName(event.currentTarget.value)} />
						<div className="ws-dialog-buttons">
							<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
							<button data-track-id="web.web-workspace.web-workspace-new-folder-submit" type="submit" data-testid="web-workspace-new-folder-submit">{trUi("shellUi.create")}</button>
						</div>
						{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
					</form>
				</WorkspaceDialog>
			)}
			{moveEntry && (
				<WorkspaceDialog id="web-workspace-move-dialog" heading={trUi("shellUi.move")} close={closeWorkspaceDialogs}>
					<form data-testid="web-workspace-move-form" onSubmit={(event) => void submitMoveWorkspaceEntry(event)}>
						<small><ShellIcon name={moveEntry.isDir ? "folder" : "document"} size={18} /> {moveEntry.relPath.split("/").pop()}</small>
						<input ref={moveDestInputRef} type="text" data-testid="web-workspace-move-dest-input" aria-label={trUi("shellUi.moveDest")} placeholder={trUi("shellUi.moveDest")} value={moveDestFolder} onChange={(event) => setMoveDestFolder(event.currentTarget.value)} />
						<div className="ws-dialog-buttons">
							<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
							<button data-track-id="web.web-workspace.web-workspace-move-submit" type="submit" data-testid="web-workspace-move-submit">{trUi("shellUi.confirmMove")}</button>
						</div>
						{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
					</form>
				</WorkspaceDialog>
			)}
			{renameEntry && (
				<WorkspaceDialog id="web-workspace-rename-dialog" heading={trUi("shellUi.rename")} close={closeWorkspaceDialogs}>
					<form data-testid="web-workspace-rename-form" onSubmit={(event) => void submitRenameWorkspaceEntry(event)}>
						<input ref={renameInputRef} type="text" data-testid="web-workspace-rename-input" aria-label={trUi("shellUi.newName")} placeholder={trUi("shellUi.newName")} value={renameTargetName} onChange={(event) => setRenameTargetName(event.currentTarget.value)} />
						<div className="ws-dialog-buttons">
							<button type="button" onClick={closeWorkspaceDialogs}>{t("settings.cancel")}</button>
							<button data-track-id="web.web-workspace.web-workspace-rename-submit" type="submit" data-testid="web-workspace-rename-submit">{trUi("shellUi.confirmRename")}</button>
						</div>
						{workspaceActionError && <p role="alert">{workspaceActionError}</p>}
					</form>
				</WorkspaceDialog>
			)}
		</div>
	);
}
