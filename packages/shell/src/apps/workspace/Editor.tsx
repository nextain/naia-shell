import { ShellIcon } from "../../components/ShellIcon";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { EditorState, Transaction } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import AnsiToHtml from "ansi-to-html";
import DOMPurify from "dompurify";
import Papa from "papaparse";
import {
	forwardRef,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { Document, Page as PdfPage, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { MermaidBlock } from "../../components/MarkdownCodeBlock";
import { t } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
import {
	UI_PREFERENCE_KEYS,
	patchUiPreferences,
	useUiPreference,
} from "../../lib/ui-preferences";
import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";
import { isLocalBridgeWebFsActive } from "../../lib/web-runtime/web-fs";
import { getWebFs } from "../../lib/web-runtime/web-fs";
import {
	getWebAdkStatus,
	subscribeWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import { isNarrowPortraitScreen } from "../../lib/web-runtime/web-assets";
import { MarkdownPreview } from "./MarkdownPreview";
import { AUTOSAVE_DEBOUNCE_MS } from "./constants";
import { printMarkdownElement } from "./print-markdown";
import {
	isWorkspaceMediaFile,
	resolveWorkspaceViewer,
	workspaceMediaMime,
} from "./viewer-registry";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type ViewMode =
	| "editor"
	| "preview"
	| "split"
	| "image"
	| "csv"
	| "log"
	| "pdf"
	| "hwp"
	| "audio"
	| "video";

interface EditorProps {
	/** Absolute path of the file being edited. Empty = no file open. */
	filePath: string;
	/** Badge text shown above editor (e.g. "#79 · Build") */
	badge?: string;
	/** If true, editing is disabled (reference repos) */
	readOnly?: boolean;
	workspaceRoot?: string;
	onOpenFile?: (path: string) => void;
}

export interface CursorLocation {
	line: number;
	column: number;
	selectedText?: string;
}

/** Methods exposed to parent via ref */
export interface EditorHandle {
	reloadFile: () => void;
	revealLocation: (line: number, column?: number, filePath?: string) => void;
	getCursorLocation: () => CursorLocation | null;
	getText: () => string | null;
	getFilePath: () => string;
	flushPendingSave: () => boolean;
}

function getLanguageExtension(filePath: string) {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	if (ext === "ts" || ext === "tsx" || ext === "js" || ext === "jsx") {
		return javascript({
			typescript: ext === "ts" || ext === "tsx",
			jsx: ext === "tsx" || ext === "jsx",
		});
	}
	if (ext === "md" || ext === "mdx") return markdown();
	if (ext === "py") return python();
	if (ext === "rs") return rust();
	if (ext === "yaml" || ext === "yml") return yaml();
	if (ext === "json") return json();
	if (ext === "css" || ext === "scss" || ext === "less") return css();
	if (ext === "sh" || ext === "bash" || ext === "zsh")
		return StreamLanguage.define(shell);
	return null;
}

function isMarkdownFile(filePath: string): boolean {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	return ext === "md" || ext === "markdown" || ext === "mdx";
}

function isImageFile(filePath: string): boolean {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	// SVG is intentionally treated as image-only (viewer via <img>); text editing is not supported.
	return ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext);
}

function isCsvFile(filePath: string): boolean {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	return ext === "csv";
}

function isLogFile(filePath: string): boolean {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	return ext === "log";
}

function isPdfFile(filePath: string): boolean {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	return ext === "pdf";
}

function isHwpFile(filePath: string): boolean {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	return ext === "hwp" || ext === "hwpx";
}

function detectViewMode(filePath: string): ViewMode {
	return resolveWorkspaceViewer(filePath);
}

function normalizeEditorZoom(value: unknown): number {
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return 100;
	return Math.max(50, Math.min(200, numeric));
}

const ansiConverter = new AnsiToHtml({ escapeXML: true });

/** Custom code block renderer — intercepts ```mermaid blocks */
function CodeBlock({
	className,
	children,
}: { className?: string; children?: React.ReactNode }) {
	const match = /language-mermaid/.exec(className ?? "");
	if (match) {
		const code = String(children).replace(/\n$/, "");
		return <MermaidBlock code={code} />;
	}
	return <code className={className}>{children}</code>;
}

export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(
	{ filePath, badge, readOnly = false, workspaceRoot = "", onOpenFile },
	ref,
) {
	const editorRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const pendingLocationRef = useRef<{
		line: number;
		column?: number;
		filePath?: string;
	} | null>(null);
	const viewFilePathRef = useRef("");
	/** Content state — used for MD preview and initial doc load */
	const [content, setContent] = useState("");
	const [viewMode, setViewMode] = useState<ViewMode>(() =>
		filePath ? detectViewMode(filePath) : "editor",
	);
	const [hwpSidecar, setHwpSidecar] = useState<string | null>(null);
	const [hwpLoading, setHwpLoading] = useState(false);
	// ── Zoom (Ctrl+Scroll) — persisted, not applied during print ─────
	const persistedZoom = useUiPreference<unknown>(
		UI_PREFERENCE_KEYS.editorZoom,
		100,
	);
	const [zoom, setZoom] = useState(() => normalizeEditorZoom(persistedZoom));
	useEffect(() => {
		setZoom(normalizeEditorZoom(persistedZoom));
	}, [persistedZoom]);
	const zoomRef = useRef(zoom);
	zoomRef.current = zoom;
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState("");
	const [reloading, setReloading] = useState(false);
	/** Error message from a failed file load; null = no error. Shown in UI instead of editor. */
	const [loadError, setLoadError] = useState<string | null>(null);
	/** Ref mirror of loadError for synchronous updateListener access */
	const loadErrorRef = useRef(false);
	const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const filePathRef = useRef(filePath);
	filePathRef.current = filePath;
	/** Track whether the editor was just loaded so we don't trigger double-sync */
	const justLoadedRef = useRef(false);

	/** CSV sort state */
	const [sortCol, setSortCol] = useState<number | null>(null);
	const [sortAsc, setSortAsc] = useState(true);

	/** PDF state */
	const [pdfNumPages, setPdfNumPages] = useState(0);

	/** Image viewer state */
	const [imageZoom, setImageZoom] = useState<"fit" | "original" | number>(
		"fit",
	);
	const [imageInfo, setImageInfo] = useState<{
		width: number;
		height: number;
		fileSize: string;
		format: string;
	} | null>(null);
	const [imageBlobUrl, setImageBlobUrl] = useState<string | null>(null);
	const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
	const [mediaBlobUrl, setMediaBlobUrl] = useState<string | null>(null);
	const [mediaError, setMediaError] = useState("");
	const [playbackRate, setPlaybackRate] = useState(1);
	const mediaRef = useRef<HTMLMediaElement | null>(null);

	const isMd = filePath ? isMarkdownFile(filePath) : false;

	// ── Reset viewMode (and sort/pdf/image state) when file changes ─────
	useEffect(() => {
		setViewMode(filePath ? detectViewMode(filePath) : "editor");
		setSortCol(null);
		setSortAsc(true);
		setPdfNumPages(0);
		setImageZoom("fit");
		setImageInfo(null);
		setMediaError("");
		setPlaybackRate(1);
		// Revoke previous blob URLs to free memory
		setImageBlobUrl((prev) => {
			if (prev) URL.revokeObjectURL(prev);
			return null;
		});
		setPdfBlobUrl((prev) => {
			if (prev) URL.revokeObjectURL(prev);
			return null;
		});
		setMediaBlobUrl((prev) => {
			if (prev) URL.revokeObjectURL(prev);
			return null;
		});
	}, [filePath]);

	// Load media as bytes instead of asking the text command to decode it as UTF-8.
	// A blob URL also works consistently in both Tauri and browser E2E runs.
	useEffect(() => {
		if (!filePath || !isWorkspaceMediaFile(filePath)) return;
		const thisPath = filePath;
		let cancelled = false;
		invoke<number[]>("workspace_read_file_bytes", { path: thisPath })
			.then((bytes) => {
				if (cancelled || filePathRef.current !== thisPath) return;
				const blob = new Blob([new Uint8Array(bytes)], {
					type: workspaceMediaMime(thisPath),
				});
				const url = URL.createObjectURL(blob);
				setMediaBlobUrl((prev) => {
					if (prev) URL.revokeObjectURL(prev);
					return url;
				});
			})
			.catch((error) => {
				if (cancelled || filePathRef.current !== thisPath) return;
				setMediaError(`${t("workspace.mediaOpenError")}: ${String(error)}`);
			});
		return () => {
			cancelled = true;
			setMediaBlobUrl((prev) => {
				if (prev) URL.revokeObjectURL(prev);
				return null;
			});
		};
	}, [filePath]);

	// ── Load image as blob URL (asset protocol unreliable on Linux) ─────
	useEffect(() => {
		if (!filePath || !isImageFile(filePath)) return;
		const thisPath = filePath;
		invoke<number[]>("workspace_read_file_bytes", { path: thisPath })
			.then((bytes) => {
				if (filePathRef.current !== thisPath) return;
				const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
				const mimeMap: Record<string, string> = {
					png: "image/png",
					jpg: "image/jpeg",
					jpeg: "image/jpeg",
					gif: "image/gif",
					webp: "image/webp",
					svg: "image/svg+xml",
					bmp: "image/bmp",
				};
				const mime = mimeMap[ext] ?? "image/png";
				const blob = new Blob([new Uint8Array(bytes)], { type: mime });
				const url = URL.createObjectURL(blob);
				setImageBlobUrl((prev) => {
					if (prev) URL.revokeObjectURL(prev);
					return url;
				});
				// File size from byte length
				const kb = bytes.length / 1024;
				const sizeStr =
					kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
				setImageInfo((prev) =>
					prev
						? { ...prev, fileSize: sizeStr }
						: {
								width: 0,
								height: 0,
								format: ext.toUpperCase(),
								fileSize: sizeStr,
							},
				);
			})
			.catch((e) => {
				if (filePathRef.current !== thisPath) return;
				Logger.error("Editor", "Failed to load image bytes", {
					path: thisPath,
					error: String(e),
				});
			});
		return () => {
			setImageBlobUrl((prev) => {
				if (prev) URL.revokeObjectURL(prev);
				return null;
			});
		};
	}, [filePath]);

	// ── Load PDF as blob URL (asset protocol unreliable on Linux) ────────
	useEffect(() => {
		if (!filePath || !isPdfFile(filePath)) return;
		const thisPath = filePath;
		invoke<number[]>("workspace_read_file_bytes", { path: thisPath })
			.then((bytes) => {
				if (filePathRef.current !== thisPath) return;
				const blob = new Blob([new Uint8Array(bytes)], {
					type: "application/pdf",
				});
				const url = URL.createObjectURL(blob);
				setPdfBlobUrl((prev) => {
					if (prev) URL.revokeObjectURL(prev);
					return url;
				});
			})
			.catch((e) => {
				if (filePathRef.current !== thisPath) return;
				loadErrorRef.current = true;
				setLoadError(t("g1b.editorPdfLoadFailed", { error: String(e) }));
			});
		return () => {
			setPdfBlobUrl((prev) => {
				if (prev) URL.revokeObjectURL(prev);
				return null;
			});
		};
	}, [filePath]);

	// ── Load HWP/HWPX sidecar .txt ────────────────────────────────────
	useEffect(() => {
		if (!filePath || !isHwpFile(filePath)) {
			setHwpSidecar(null);
			setHwpLoading(false);
			return;
		}
		const sidecarPath = `${filePath}.txt`;
		let cancelled = false;
		setHwpLoading(true);
		invoke<string>("workspace_read_file", { path: sidecarPath })
			.then((text) => {
				if (!cancelled) {
					setHwpSidecar(text);
					setHwpLoading(false);
				}
			})
			.catch(() => {
				if (!cancelled) {
					setHwpSidecar(null);
					setHwpLoading(false);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [filePath]);

	// ── Load file ─────────────────────────────────────────────────────────
	useEffect(() => {
		if (!filePath) {
			setContent("");
			setLoadError(null);
			loadErrorRef.current = false;
			return;
		}
		// Images and PDFs are rendered via blob URL — no text read needed
		if (
			isImageFile(filePath) ||
			isPdfFile(filePath) ||
			isHwpFile(filePath) ||
			isWorkspaceMediaFile(filePath)
		) {
			setContent("");
			setLoadError(null);
			loadErrorRef.current = false;
			return;
		}
		const thisPath = filePath;
		const startedBeforeWorkspaceReady =
			import.meta.env.MODE === "web" &&
			thisPath.startsWith(`${WEB_ADK_PATH}/`) &&
			getWebAdkStatus().phase !== "ready";
		let cancelled = false;
		let unsubscribe: (() => void) | undefined;
		const isCurrent = () => !cancelled && filePathRef.current === thisPath;
		// Reset error state at load start (ref first — read synchronously by updateListener)
		loadErrorRef.current = false;
		setLoadError(null);
		const load = async () => {
			if (isMarkdownFile(thisPath)) {
				if (isLocalBridgeWebFsActive()) {
					const relative = thisPath.replace(/^opfs:\/\/naia-adk\//, "");
					const text = await getWebFs().readText(relative);
					if (text === null) throw new Error("web_workspace_file_not_found");
					if (new TextEncoder().encode(text).byteLength > 5 * 1024 * 1024) {
						throw new Error(t("g1b.editorMarkdownLimit"));
					}
					return text;
				}
				const size = await invoke<number>("workspace_file_size", { path: thisPath });
				if (typeof size === "number" && size > 5 * 1024 * 1024) {
					throw new Error(t("g1b.editorMarkdownLimit"));
				}
				return invoke<string>("workspace_read_file", { path: thisPath });
			}
			return invoke<string>("workspace_read_file", { path: thisPath });
		};
		const readFile = async (isRetry: boolean) => {
			try {
				const text = await load();
				if (!isCurrent() || (isRetry && !loadErrorRef.current)) return;
				justLoadedRef.current = true;
				loadErrorRef.current = false;
				setLoadError(null);
				setContent(text);
				Logger.info("Editor", "File loaded", {
					path: thisPath,
					length: text.length,
				});
			} catch (error) {
				if (!isCurrent() || (isRetry && !loadErrorRef.current)) return;
				// Keep autosave disabled until the file has been read.
				loadErrorRef.current = true;
				setLoadError(String(error));
				Logger.error("Editor", "Failed to load file", {
					path: thisPath,
					error: String(error),
				});
				if (
					isRetry ||
					!startedBeforeWorkspaceReady ||
					!(error instanceof DOMException) ||
					error.name !== "NotFoundError"
				)
					return;

				const retryWhenReady = () => {
					if (getWebAdkStatus().phase !== "ready") return;
					unsubscribe?.();
					unsubscribe = undefined;
					if (isCurrent() && loadErrorRef.current) void readFile(true);
				};
				unsubscribe = subscribeWebAdkStatus(retryWhenReady);
				// The first read can fail after installation has already reached ready.
				retryWhenReady();
			}
		};
		void readFile(false);
		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	}, [filePath]);

	// ── Save ──────────────────────────────────────────────────────────────
	const saveFile = useCallback(
		async (text: string) => {
			if (!filePath || readOnly) return;
			setSaving(true);
			setSaveError("");
			try {
				if (isLocalBridgeWebFsActive()) {
					await getWebFs().writeBytes(
						filePath.replace(/^opfs:\/\/naia-adk\//, ""),
						text,
						{ userInitiated: true },
					);
				} else {
					await invoke("workspace_write_file", { path: filePath, content: text });
				}
				Logger.info("Editor", "File saved", { path: filePath });
			} catch (e) {
				setSaveError(String(e));
				Logger.error("Editor", "Save failed", {
					path: filePath,
					error: String(e),
				});
			} finally {
				setSaving(false);
			}
		},
		[filePath, readOnly],
	);

	// ── Reload from disk ──────────────────────────────────────────────────
	const reloadFile = useCallback(async () => {
		if (!filePath) return;
		// Images and PDFs use blob URLs — no text reload needed
		if (
			isImageFile(filePath) ||
			isPdfFile(filePath) ||
			isWorkspaceMediaFile(filePath)
		)
			return;
		setReloading(true);
		try {
			const text = await invoke<string>("workspace_read_file", {
				path: filePath,
			});
			justLoadedRef.current = true;
			loadErrorRef.current = false;
			setLoadError(null);
			setContent(text);
			Logger.info("Editor", "File reloaded", {
				path: filePath,
				length: text.length,
			});
		} catch (e) {
			loadErrorRef.current = true;
			setLoadError(String(e));
			Logger.error("Editor", "Reload failed", {
				path: filePath,
				error: String(e),
			});
		} finally {
			setReloading(false);
		}
	}, [filePath]);

	const revealLocation = useCallback(
		(line: number, column?: number, targetFilePath?: string) => {
			const view = viewRef.current;
			if (
				!view ||
				(targetFilePath && viewFilePathRef.current !== targetFilePath)
			) {
				pendingLocationRef.current = { line, column, filePath: targetFilePath };
				return;
			}
			const contentPending = line > view.state.doc.lines;
			const safeLine = Math.max(1, Math.min(line, view.state.doc.lines));
			const docLine = view.state.doc.line(safeLine);
			const offset = Math.max(0, Math.min((column ?? 1) - 1, docLine.length));
			const anchor = docLine.from + offset;
			view.dispatch({
				selection: { anchor },
				effects: EditorView.scrollIntoView(anchor, { y: "center" }),
			});
			view.focus();
			pendingLocationRef.current = contentPending
				? { line, column, filePath: targetFilePath }
				: null;
		},
		[],
	);

	const getCursorLocation = useCallback((): CursorLocation | null => {
		const view = viewRef.current;
		if (!view) return null;
		const sel = view.state.selection.main;
		const line = view.state.doc.lineAt(sel.head);
		const selectedText = sel.empty ? "" : view.state.sliceDoc(sel.from, sel.to);
		return {
			line: line.number,
			column: sel.head - line.from + 1,
			selectedText,
		};
	}, []);

	const getText = useCallback((): string | null => {
		const view = viewRef.current;
		if (!view) return null;
		return view.state.doc.toString();
	}, []);

	const getFilePath = useCallback((): string => {
		return filePathRef.current;
	}, []);

	const flushPendingSave = useCallback((): boolean => {
		return autosaveTimerRef.current !== null;
	}, []);

	useImperativeHandle(
		ref,
		() => ({
			reloadFile,
			revealLocation,
			getCursorLocation,
			getText,
			getFilePath,
			flushPendingSave,
		}),
		[
			reloadFile,
			revealLocation,
			getCursorLocation,
			getText,
			getFilePath,
			flushPendingSave,
		],
	);

	// ── Ctrl+Scroll zoom ─────────────────────────────────────────────────
	const wrapperRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = wrapperRef.current;
		if (!el) return;
		const handler = (e: WheelEvent) => {
			if (!(e.ctrlKey || e.metaKey)) return;
			e.preventDefault();
			const delta = e.deltaY > 0 ? -10 : 10;
			const next = Math.max(50, Math.min(200, zoomRef.current + delta));
			if (next !== zoomRef.current) {
				setZoom(next);
				void patchUiPreferences({
					[UI_PREFERENCE_KEYS.editorZoom]: next,
				});
			}
		};
		el.addEventListener("wheel", handler, { passive: false });
		return () => el.removeEventListener("wheel", handler);
	}, []);

	// ── Setup CodeMirror ──────────────────────────────────────────────────
	// biome-ignore lint/correctness/useExhaustiveDependencies: content intentionally excluded (synced via dispatch)
	useEffect(() => {
		if (
			!editorRef.current ||
			viewMode === "preview" ||
			viewMode === "image" ||
			viewMode === "pdf" ||
			viewMode === "csv" ||
			viewMode === "log" ||
			viewMode === "hwp"
		)
			return;

		const langExt = filePath ? getLanguageExtension(filePath) : null;

		const saveKeymap = keymap.of([
			{
				key: "Ctrl-s",
				preventDefault: true,
				run: (view) => {
					const text = view.state.doc.toString();
					void saveFile(text);
					return true;
				},
			},
		]);

		const extensions = [
			history(),
			keymap.of([...defaultKeymap, ...historyKeymap]),
			saveKeymap,
			lineNumbers(),
			oneDark,
			EditorView.lineWrapping,
			EditorView.updateListener.of((update) => {
				if (update.docChanged) {
					// Don't trigger autosave/preview-sync on the initial load sync
					if (justLoadedRef.current) {
						justLoadedRef.current = false;
						return;
					}
					if (!readOnly) {
						const text = update.state.doc.toString();
						// Don't autosave while a file-load error is active
						if (loadErrorRef.current) return;
						// Update content state for live split-view preview
						setContent(text);
						// Autosave debounce
						if (autosaveTimerRef.current) {
							clearTimeout(autosaveTimerRef.current);
						}
						autosaveTimerRef.current = setTimeout(() => {
							void saveFile(text);
						}, AUTOSAVE_DEBOUNCE_MS);
					}
				}
			}),
			...(readOnly ? [EditorState.readOnly.of(true)] : []),
			...(langExt ? [langExt] : []),
		];

		const view = new EditorView({
			state: EditorState.create({
				doc: content,
				extensions,
			}),
			parent: editorRef.current,
		});

		viewRef.current = view;
		viewFilePathRef.current = filePath;
		if (pendingLocationRef.current) {
			const {
				line,
				column,
				filePath: targetFilePath,
			} = pendingLocationRef.current;
			queueMicrotask(() => revealLocation(line, column, targetFilePath));
		}

		// If a file was loaded while viewMode was "preview", the sync effect could not
		// clear justLoadedRef (viewRef was null at that time). Clear it now so the user's
		// first edit after switching to editor mode is not mistakenly swallowed.
		// The doc was initialised with `content` above, so no dispatch is needed.
		if (justLoadedRef.current) {
			justLoadedRef.current = false;
		}

		return () => {
			view.destroy();
			viewRef.current = null;
			viewFilePathRef.current = "";
			// Clear any pending autosave when the view is torn down (viewMode change,
			// file switch, or unmount) to prevent stale saves after the context changes.
			if (autosaveTimerRef.current) {
				clearTimeout(autosaveTimerRef.current);
				autosaveTimerRef.current = null;
			}
		};
		// content excluded intentionally — we update it via transaction below
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filePath, readOnly, viewMode, saveFile, revealLocation]);

	// ── Sync content into existing editor when file changes ───────────────
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const currentDoc = view.state.doc.toString();
		const isFileLoad = justLoadedRef.current;
		if (currentDoc !== content) {
			// When the change originates from a file load (justLoadedRef=true), mark the
			// transaction as non-history so it does not pollute the undo stack.
			// The updateListener will clear justLoadedRef.current after this dispatch.
			view.dispatch({
				changes: {
					from: 0,
					to: view.state.doc.length,
					insert: content,
				},
				...(isFileLoad && {
					annotations: Transaction.addToHistory.of(false),
				}),
			});
		} else if (isFileLoad) {
			// Content unchanged after file load (new file has same content as previous).
			// No dispatch needed, but clear the flag so the user's first edit is not
			// mistakenly swallowed by the justLoadedRef guard in updateListener.
			justLoadedRef.current = false;
		}
		if (pendingLocationRef.current) {
			const {
				line,
				column,
				filePath: targetFilePath,
			} = pendingLocationRef.current;
			queueMicrotask(() => revealLocation(line, column, targetFilePath));
		}
	}, [content, revealLocation]);

	// ── CSV: parse and sort ───────────────────────────────────────────────
	const csvResult = useMemo(() => {
		if (!isCsvFile(filePath) || !content) return null;
		return Papa.parse<string[]>(content, { skipEmptyLines: true });
	}, [filePath, content]);

	const csvRows = useMemo(() => {
		if (!csvResult || csvResult.data.length < 2) return [];
		const rows = csvResult.data.slice(1);
		if (sortCol === null) return rows;
		return [...rows].sort((a, b) => {
			const av = a[sortCol] ?? "";
			const bv = b[sortCol] ?? "";
			const cmp = av.localeCompare(bv, undefined, { numeric: true });
			return sortAsc ? cmp : -cmp;
		});
	}, [csvResult, sortCol, sortAsc]);

	// ── Log: ANSI → sanitized HTML ────────────────────────────────────────
	const logHtml = useMemo(() => {
		if (!isLogFile(filePath) || !content) return "";
		return DOMPurify.sanitize(ansiConverter.toHtml(content));
	}, [filePath, content]);

	// ── Empty state ───────────────────────────────────────────────────────
	if (!filePath) {
		return (
			<div className="workspace-editor workspace-editor--empty">
				<div className="workspace-editor__empty-hint">
					{t("workspace.editorEmptyHint")}
				</div>
			</div>
		);
	}

	const shortName = filePath.split("/").pop() ?? filePath;

	// ── Load error state ──────────────────────────────────────────────────
	if (loadError) {
		return (
			<div className="workspace-editor workspace-editor--error">
				<div className="workspace-editor__header">
					<span className="workspace-editor__filename" title={filePath}>{filePath}</span>
					<button
						type="button"
						className="workspace-editor__view-btn workspace-editor__copy-path-btn"
						data-usage-event="editor.button-1.click"
						onClick={() => void navigator.clipboard.writeText(filePath)}
						title={t("g1b.editorCopyPath")}
					>
						<ShellIcon name="copy" size={18} />
					</button>
				</div>
				<div className="workspace-editor__load-error">
					<p>{t("g1b.editorOpenFailed", { error: loadError })}</p>
					<button
						type="button"
						data-usage-event="editor.button-2.click"
						onClick={() => void reloadFile()}
						disabled={reloading}
					>
						{reloading ? t("editor.reloading") : t("common.retry")}
					</button>
				</div>
			</div>
		);
	}

	return (
		<div
			ref={wrapperRef}
			className="workspace-editor"
			style={{ fontSize: `${zoom}%` }}
		>
			{/* Header bar */}
			<div className="workspace-editor__header">
				<span className="workspace-editor__filename" title={filePath}>
					{filePath.startsWith("opfs://")
						? (filePath.split("/").filter(Boolean).pop() ?? filePath)
						: filePath}
				</span>
				<button
					type="button"
					className="workspace-editor__view-btn workspace-editor__copy-path-btn"
					data-usage-event="editor.button-3.click"
					onClick={() => void navigator.clipboard.writeText(filePath)}
					title={t("g1b.editorCopyPath")}
				>
					<ShellIcon name="copy" size={18} />
				</button>
				{badge && <span className="workspace-editor__badge">{badge}</span>}
				<button
					type="button"
					className="workspace-editor__view-btn workspace-editor__reload-btn"
					data-usage-event="editor.button-4.click"
					onClick={() => void reloadFile()}
					disabled={reloading}
					title={t("g1b.editorReloadDisk")}
				>
					{reloading ? "…" : "↻"}
				</button>
				{saving && <span className="workspace-editor__saving">{t("settings.saving")}</span>}
				{saveError && (
					<span className="workspace-editor__error" title={saveError}>
						{t("g1b.editorSaveFailed")}
					</span>
				)}
				{readOnly && (
					<span className="workspace-editor__readonly">{t("g1b.editorReadOnly")}</span>
				)}
				{isMd && viewMode === "preview" && (
					<button
						type="button"
						className="workspace-editor__view-btn"
						data-usage-event="editor.set-view-mode-5.click"
						onClick={() =>
							setViewMode(isNarrowPortraitScreen() ? "editor" : "split")
						}
						title={t("g1b.editorSwitchToEdit")}
					>
						{t("g1b.editorEdit")}
					</button>
				)}
				{isMd && viewMode === "split" && (
					<>
						<button
							type="button"
							className="workspace-editor__view-btn"
							data-usage-event="editor.set-view-mode-6.click"
							onClick={() => setViewMode("preview")}
							title={t("g1b.editorShowPreviewOnly")}
						>
							{t("g1b.editorPreviewOnly")}
						</button>
						<button
							type="button"
							className="workspace-editor__view-btn workspace-editor__view-btn--active"
							data-usage-event="editor.set-view-mode-7.click"
							onClick={() => setViewMode("editor")}
							title={t("g1b.editorShowEditorOnly")}
						>
							{t("g1b.editorEditorOnly")}
						</button>
					</>
				)}
				{isMd && viewMode === "editor" && (
					<button
						type="button"
						className="workspace-editor__view-btn"
						data-usage-event="editor.set-view-mode-8.click"
						onClick={() => setViewMode("preview")}
						title={t("g1b.editorSwitchToPreview")}
					>
						{t("g1b.editorPreview")}
					</button>
				)}
				<button
					type="button"
					className="workspace-editor__view-btn workspace-editor__print-btn"
					data-usage-event="editor.set-view-mode-9.click"
					onClick={() => {
						const printCurrentDocument = () => {
							if (isMd) {
								const previewEl =
									wrapperRef.current?.querySelector<HTMLElement>(
										".workspace-editor__preview",
									) ?? null;
								if (
									previewEl &&
									printMarkdownElement(previewEl, { title: shortName })
								) {
									return;
								}
							}
							window.print();
						};
						if (isMd && viewMode !== "preview") {
							const prev = viewMode;
							setViewMode("preview");
							// Double rAF: first frame commits React state, second ensures
							// DOM is painted before printing. Single rAF may fire before
							// React flushes the preview content.
							requestAnimationFrame(() => {
								requestAnimationFrame(() => {
									printCurrentDocument();
									setViewMode(prev);
								});
							});
						} else {
							printCurrentDocument();
						}
					}}
					title={t("g1b.editorPrint")}
				>
					<ShellIcon name="print" size={18} />
				</button>
			</div>

			{/* Viewer / Editor area */}
			{viewMode === "audio" || viewMode === "video" ? (
				<div className="workspace-editor__media-viewer">
					{viewMode === "audio" ? (
						// biome-ignore lint/a11y/useMediaCaption: arbitrary local audio has no companion caption track
						<audio
							key={filePath}
							ref={(element) => {
								mediaRef.current = element;
							}}
							controls
							preload="metadata"
							src={mediaBlobUrl ?? undefined}
							onError={() =>
								setMediaError(
									t("workspace.audioCodecError"),
								)
							}
							aria-label={`${shortName} audio player`}
						/>
					) : (
						// biome-ignore lint/a11y/useMediaCaption: arbitrary local video has no discoverable companion caption track
						<video
							key={filePath}
							ref={(element) => {
								mediaRef.current = element;
							}}
							controls
							preload="metadata"
							src={mediaBlobUrl ?? undefined}
							onError={() =>
								setMediaError(
									t("workspace.videoCodecError"),
								)
							}
							aria-label={`${shortName} video player`}
						/>
					)}
					<label className="workspace-editor__media-rate">
						{t("g1b.editorPlaybackRate")}
						<select
							value={playbackRate}
							data-usage-event="editor.set-playback-rate-10.select"
							onChange={(event) => {
								const rate = Number(event.target.value);
								setPlaybackRate(rate);
								if (mediaRef.current) mediaRef.current.playbackRate = rate;
							}}
						>
							{[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
								<option key={rate} value={rate}>
									{rate}×
								</option>
							))}
						</select>
					</label>
					<span className="workspace-editor__media-format">
						{workspaceMediaMime(filePath)}
					</span>
					{mediaError && (
						<div className="workspace-editor__media-error" role="alert">
							{mediaError}
						</div>
					)}
				</div>
			) : viewMode === "image" ? (
				<div className="workspace-editor__image-viewer">
					<div className="workspace-editor__image-toolbar">
						<button
							type="button"
							className={`workspace-editor__image-btn${imageZoom === "fit" ? " workspace-editor__image-btn--active" : ""}`}
							data-usage-event="editor.set-image-zoom-11.click"
							onClick={() => setImageZoom("fit")}
							title={t("g1b.editorZoomFitTitle")}
						>
							{t("g1b.editorZoomFit")}
						</button>
						<button
							type="button"
							className={`workspace-editor__image-btn${imageZoom === "original" ? " workspace-editor__image-btn--active" : ""}`}
							data-usage-event="editor.set-image-zoom-12.click"
							onClick={() => setImageZoom("original")}
							title={t("g1b.editorZoomOriginalTitle")}
						>
							1:1
						</button>
						<button
							type="button"
							className="workspace-editor__image-btn"
							data-usage-event="editor.set-image-zoom-13.click"
							onClick={() =>
								setImageZoom((prev) => {
									const current =
										prev === "fit" ? 1 : prev === "original" ? 1 : prev;
									return Math.max(0.1, current - 0.25);
								})
							}
							title={t("g1b.editorZoomOut")}
						>
							−
						</button>
						<span className="workspace-editor__image-zoom-label">
							{imageZoom === "fit"
								? t("g1b.editorZoomFit")
								: imageZoom === "original"
									? "100%"
									: `${Math.round(imageZoom * 100)}%`}
						</span>
						<button
							type="button"
							className="workspace-editor__image-btn"
							data-usage-event="editor.set-image-zoom-14.click"
							onClick={() =>
								setImageZoom((prev) => {
									const current =
										prev === "fit" ? 1 : prev === "original" ? 1 : prev;
									return Math.min(5, current + 0.25);
								})
							}
							title={t("g1b.editorZoomIn")}
						>
							+
						</button>
						{imageInfo && (
							<span className="workspace-editor__image-meta">
								{imageInfo.width}×{imageInfo.height} · {imageInfo.format} ·{" "}
								{imageInfo.fileSize}
							</span>
						)}
					</div>
					<div className="workspace-editor__image-container">
						{imageBlobUrl ? (
							<img
								src={imageBlobUrl}
								alt={shortName}
								className="workspace-editor__image"
								style={
									imageZoom === "fit"
										? {
												maxWidth: "100%",
												maxHeight: "100%",
												objectFit: "contain",
											}
										: imageZoom === "original"
											? { width: "auto", height: "auto" }
											: {
													width: "auto",
													height: "auto",
													transform: `scale(${imageZoom})`,
													transformOrigin: "top left",
												}
								}
								onLoad={(e) => {
									const img = e.currentTarget;
									const ext = filePath.split(".").pop()?.toUpperCase() ?? "IMG";
									setImageInfo((prev) => ({
										width: img.naturalWidth,
										height: img.naturalHeight,
										format: ext,
										fileSize: prev?.fileSize ?? "",
									}));
								}}
							/>
						) : (
							<div className="workspace-editor__image-loading">
							{t("g1b.editorImageLoading")}
						</div>
						)}
					</div>
				</div>
			) : viewMode === "pdf" ? (
				<div className="workspace-editor__pdf-viewer">
					<Document
						file={pdfBlobUrl ?? ""}
						onLoadSuccess={({ numPages }) => setPdfNumPages(numPages)}
						onLoadError={(err) => {
							loadErrorRef.current = true;
							setLoadError(t("g1b.editorPdfLoadFailed", { error: String(err?.message ?? err) }));
						}}
						loading={
							<div className="workspace-editor__pdf-loading">{t("g1b.editorPdfLoading")}</div>
						}
					>
						{Array.from({ length: pdfNumPages }, (_, i) => (
							<PdfPage
								key={`page-${i + 1}`}
								pageNumber={i + 1}
								width={Math.min(
									800,
									(typeof window !== "undefined" ? window.innerWidth : 800) -
										80,
								)}
								className="workspace-editor__pdf-page"
							/>
						))}
					</Document>
				</div>
			) : viewMode === "hwp" ? (
				<div className="workspace-editor__hwp-viewer">
					{hwpLoading ? (
						<div className="workspace-editor__hwp-placeholder">
							<div className="workspace-editor__hwp-placeholder-text">
								{t("g1b.editorHwpExtracting")}
							</div>
						</div>
					) : hwpSidecar !== null ? (
						<pre className="workspace-editor__hwp-content">{hwpSidecar}</pre>
					) : (
						<div className="workspace-editor__hwp-placeholder">
							<div className="workspace-editor__hwp-placeholder-icon"><ShellIcon name="document" size={18} /></div>
							<div className="workspace-editor__hwp-placeholder-text">
								{t("g1b.editorHwpUnavailable")}
							</div>
							<div className="workspace-editor__hwp-placeholder-hint">
								{t("g1b.editorHwpSidecarHint")}
							</div>
						</div>
					)}
				</div>
			) : viewMode === "csv" ? (
				<div className="workspace-editor__csv-viewer">
					{csvResult && csvResult.data.length > 0 ? (
						<table className="workspace-editor__csv-table">
							<thead>
								<tr>
									{csvResult.data[0].map((header, i) => {
										const toggleSort = () => {
											if (sortCol === i) {
												setSortAsc((prev) => !prev);
											} else {
												setSortCol(i);
												setSortAsc(true);
											}
										};
										return (
											<th
												// biome-ignore lint/suspicious/noArrayIndexKey: CSV columns have no natural key
												key={i}
												className="workspace-editor__csv-th"
												data-usage-event="editor.toggle-sort-15.click"
												onClick={toggleSort}
												onKeyDown={(e) => {
													if (e.key === "Enter" || e.key === " ") {
														e.preventDefault();
														toggleSort();
													}
												}}
											>
												{header}
												{sortCol === i && <ShellIcon name={sortAsc ? "chevronUp" : "chevronDown"} size={18} />}
											</th>
										);
									})}
								</tr>
							</thead>
							<tbody>
								{csvRows.map((row, ri) => (
									<tr
										// biome-ignore lint/suspicious/noArrayIndexKey: CSV rows have no natural key
										key={ri}
									>
										{row.map((cell, ci) => (
											<td
												// biome-ignore lint/suspicious/noArrayIndexKey: CSV cells have no natural key
												key={ci}
												className="workspace-editor__csv-td"
											>
												{cell}
											</td>
										))}
									</tr>
								))}
							</tbody>
						</table>
					) : (
						<div className="workspace-editor__empty-hint">
							{t("g1b.editorCsvEmpty")}
						</div>
					)}
				</div>
			) : viewMode === "log" ? (
				<div className="workspace-editor__log-viewer">
					<pre
						className="workspace-editor__log-pre"
						// biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by DOMPurify
						dangerouslySetInnerHTML={{ __html: logHtml }}
					/>
				</div>
			) : viewMode === "preview" ? (
				<MarkdownPreview
					content={content}
					filePath={filePath}
					workspaceRoot={workspaceRoot}
					onOpenFile={onOpenFile}
					codeComponent={CodeBlock}
				/>
			) : viewMode === "split" ? (
				<div className="workspace-editor__body--split">
					<div
						ref={editorRef}
						className="workspace-editor__codemirror workspace-editor__codemirror--half"
					/>
					<div className="workspace-editor__preview--half">
						<MarkdownPreview
							content={content}
							filePath={filePath}
							workspaceRoot={workspaceRoot}
							onOpenFile={onOpenFile}
							codeComponent={CodeBlock}
						/>
					</div>
				</div>
			) : (
				<div ref={editorRef} className="workspace-editor__codemirror" />
			)}
		</div>
	);
});
