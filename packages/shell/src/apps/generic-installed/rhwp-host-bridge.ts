import { notifyAxWorkspaceChanged } from "../ax-dashboard/ax-store";
import { t } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { Logger } from "../../lib/logger";
import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import {
	getWebFs,
	isLocalBridgeWebFsActive,
	isMasAdkWebFsActive,
} from "../../lib/web-runtime/web-fs";
import {
	WEB_WORKSPACE_IMPORT_ROOT,
	withWorkspaceImportLock,
} from "../../lib/web-runtime/web-workspace-files";
import {
	NAIA_WORD_APP_ID,
	RHWP_APP_ID,
	RHWP_MAX_FILE_BYTES,
	RHWP_OPEN_FILE_EVENT,
	type PendingRhwpFilePayload,
} from "../workspace/WebOfficePreview";

export const RHWP_READY_MESSAGE_TYPE = "naia-rhwp:ready";
export const RHWP_OPEN_FILE_MESSAGE_TYPE = "naia-rhwp:open-file";
export const RHWP_OPEN_FILE_RESULT_MESSAGE_TYPE = "naia-rhwp:open-file-result";

export const NAIA_WORD_READY_MESSAGE_TYPE = "naia-word:ready";
export const NAIA_WORD_OPEN_FILE_MESSAGE_TYPE = "naia-word:open-file";
export const NAIA_WORD_OPEN_FILE_RESULT_MESSAGE_TYPE =
	"naia-word:open-file-result";
export const NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE = "naia-word:save-to-docs";
export const NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE =
	"naia-word:save-to-docs-result";

export type NaiaWordSaveToDocsErrorCode =
	| "INVALID_NAME"
	| "INVALID_SUBDIR"
	| "INVALID_FORMAT"
	| "FILE_TOO_LARGE"
	| "FILE_EXISTS"
	| "OVERWRITE_DECLINED"
	| "UNSUPPORTED_HOST"
	| "WRITE_FAILED";

const MAX_SOURCE_PATH_LENGTH = 512;
const MAX_SAVE_NAME_LENGTH = 160;
const MAX_SAVE_SUBDIR_LENGTH = 160;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally stripping/rejecting ASCII control characters including NUL
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally stripping ASCII control characters including NUL
const CONTROL_CHARS_GLOBAL_RE = /[\x00-\x1f\x7f]/g;
const WORD_SAVE_EXT_RE = /\.(docx|hwpx)$/i;

export function sanitizeWordSourcePath(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = raw.replace(CONTROL_CHARS_GLOBAL_RE, "").trim();
	if (!cleaned) return undefined;
	return cleaned.length > MAX_SOURCE_PATH_LENGTH
		? cleaned.slice(0, MAX_SOURCE_PATH_LENGTH)
		: cleaned;
}

function validateWordSaveFileName(
	raw: unknown,
): { ok: true; fileName: string } | { ok: false; error: string } {
	if (typeof raw !== "string") {
		return { ok: false, error: "fileName must be a non-empty string." };
	}
	if (CONTROL_CHARS_RE.test(raw)) {
		return { ok: false, error: "fileName contains invalid control characters." };
	}
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > MAX_SAVE_NAME_LENGTH) {
		return {
			ok: false,
			error: `fileName must be between 1 and ${MAX_SAVE_NAME_LENGTH} characters.`,
		};
	}
	if (
		trimmed === "." ||
		trimmed.includes("/") ||
		trimmed.includes("\\") ||
		trimmed.includes("..") ||
		trimmed.includes(":")
	) {
		return {
			ok: false,
			error: "fileName must be a plain basename without path separators or '..'.",
		};
	}
	const dotIdx = trimmed.lastIndexOf(".");
	if (dotIdx <= 0 || !WORD_SAVE_EXT_RE.test(trimmed)) {
		return {
			ok: false,
			error: "fileName must end with .docx or .hwpx.",
		};
	}
	return { ok: true, fileName: trimmed };
}

function validateWordSaveSubDir(
	raw: unknown,
): { ok: true; segments: string[] } | { ok: false; error: string } {
	if (raw === undefined || raw === null || raw === "") {
		return { ok: true, segments: [] };
	}
	if (typeof raw !== "string") {
		return { ok: false, error: "subDir must be a string." };
	}
	if (CONTROL_CHARS_RE.test(raw)) {
		return { ok: false, error: "subDir contains invalid control characters." };
	}
	if (raw.length > MAX_SAVE_SUBDIR_LENGTH) {
		return {
			ok: false,
			error: `subDir must be at most ${MAX_SAVE_SUBDIR_LENGTH} characters.`,
		};
	}
	if (raw.includes("\\") || raw.includes(":")) {
		return {
			ok: false,
			error: "subDir must be a relative slash-separated path under docs/.",
		};
	}
	const segments = raw.split("/");
	for (const seg of segments) {
		if (seg.length === 0 || seg === "." || seg === "..") {
			return {
				ok: false,
				error: "subDir must not contain empty, '.', or '..' segments.",
			};
		}
	}
	return { ok: true, segments };
}

function hasZipMagicBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === 0x50 &&
		bytes[1] === 0x4b &&
		bytes[2] === 0x03 &&
		bytes[3] === 0x04
	);
}

function canSaveWordDocsViaWebFs(): boolean {
	if (isKioskDemo()) return false;
	return isWebMode() || isMasAdkWebFsActive() || isLocalBridgeWebFsActive();
}

export interface RhwpHostBridgeOptions {
	onError?: (message: string | null) => void;
	confirmOverwrite?: (
		path: string,
		fileName: string,
	) => boolean | Promise<boolean>;
}

let wordRequestCounter = 0;

function nextWordRequestId(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	wordRequestCounter += 1;
	return `naia-word-${Date.now()}-${wordRequestCounter}`;
}

function resolveReplyTargetOrigin(eventOrigin: string): string | null {
	if (eventOrigin === "null") {
		return "*";
	}
	if (!eventOrigin || eventOrigin === "*") {
		return null;
	}
	try {
		const parsed = new URL(eventOrigin);
		if (
			parsed.protocol === "https:" ||
			parsed.protocol === "http:" ||
			parsed.protocol === "tauri:" ||
			parsed.protocol === "asset:"
		) {
			return parsed.origin;
		}
	} catch {
		// Reject malformed origins
	}
	return null;
}

function clearPendingPayloadIfMatches(payload: PendingRhwpFilePayload): void {
	if (
		typeof window !== "undefined" &&
		window.__NAIA_PENDING_RHWP_FILE__ === payload
	) {
		delete window.__NAIA_PENDING_RHWP_FILE__;
	}
}

/**
 * Host-side postMessage handshake bridge for `land.naia.word` (`naia-word:*`)
 * and legacy `land.naia.office-rhwp` (`naia-rhwp:*`).
 *
 * Security invariants:
 * - Strictly requires `event.source === frame.contentWindow` before acting on
 *   any message from the iframe.
 * - Uses exact `event.origin` when valid; uses `"*"` ONLY when
 *   `event.origin === "null"` (opaque sandbox) AND `event.source` strictly
 *   matches `frame.contentWindow`.
 * - Enforces `0 < bytes.byteLength <= 26_214_400` (25 MiB) before dispatching.
 */
export function installRhwpHostBridge(
	frame: HTMLIFrameElement,
	appId: string,
	options?: RhwpHostBridgeOptions,
): () => void {
	const isWordApp = appId === NAIA_WORD_APP_ID;
	const isRhwpApp = appId === RHWP_APP_ID;
	if (!isWordApp && !isRhwpApp) {
		return () => {};
	}

	let disposed = false;
	let ready = false;
	let readyTargetOrigin: string | null = null;

	Logger.debug("RhwpHostBridge", "install", { appId });

	const dispatchPayload = (payload: PendingRhwpFilePayload): boolean => {
		if (disposed || !ready || !readyTargetOrigin) {
			return false;
		}
		if (payload.targetAppId && payload.targetAppId !== appId) {
			return false;
		}
		const contentWindow = frame.contentWindow;
		if (!contentWindow) {
			return false;
		}
		if (
			!(payload.bytes instanceof Uint8Array) ||
			payload.bytes.byteLength === 0 ||
			payload.bytes.byteLength > RHWP_MAX_FILE_BYTES
		) {
			clearPendingPayloadIfMatches(payload);
			const errMsg =
				payload.bytes instanceof Uint8Array &&
				payload.bytes.byteLength > RHWP_MAX_FILE_BYTES
					? t("shellUi.rhwpFileTooLarge")
					: t("shellUi.rhwpFileEmpty");
			Logger.warn("RhwpHostBridge", "Rejected invalid pending file payload", {
				appId,
				name: payload.name,
				byteLength:
					payload.bytes instanceof Uint8Array ? payload.bytes.byteLength : -1,
			});
			options?.onError?.(errMsg);
			return false;
		}

		try {
			clearPendingPayloadIfMatches(payload);
			if (isWordApp) {
				const requestId = nextWordRequestId();
				const sourcePath = sanitizeWordSourcePath(payload.path);
				contentWindow.postMessage(
					{
						type: NAIA_WORD_OPEN_FILE_MESSAGE_TYPE,
						requestId,
						fileName: payload.name,
						mimeType: payload.mime,
						bytes: payload.bytes,
						...(sourcePath ? { sourcePath } : {}),
					},
					readyTargetOrigin,
				);
				Logger.debug(
					"RhwpHostBridge",
					"Dispatched pending file to naia-word iframe",
					{
						requestId,
						fileName: payload.name,
						hasSourcePath: Boolean(sourcePath),
						byteLength: payload.bytes.byteLength,
						targetOrigin: readyTargetOrigin,
					},
				);
			} else {
				contentWindow.postMessage(
					{
						type: RHWP_OPEN_FILE_MESSAGE_TYPE,
						name: payload.name,
						mime: payload.mime,
						bytes: payload.bytes,
					},
					readyTargetOrigin,
				);
				Logger.debug(
					"RhwpHostBridge",
					"Dispatched pending file to rhwp iframe",
					{
						name: payload.name,
						byteLength: payload.bytes.byteLength,
						targetOrigin: readyTargetOrigin,
					},
				);
			}
			return true;
		} catch (cause) {
			Logger.warn("RhwpHostBridge", "Failed to postMessage file to iframe", {
				appId,
				name: payload.name,
				error: cause instanceof Error ? cause.message : String(cause),
			});
			options?.onError?.(t("shellUi.rhwpOpenFailed"));
			return false;
		}
	};

	const onMessage = (event: MessageEvent): void => {
		if (disposed) return;
		const contentWindow = frame.contentWindow;
		if (!contentWindow || event.source !== contentWindow) {
			return;
		}
		const data = event.data;
		if (!data || typeof data !== "object") {
			return;
		}

		if (isWordApp && data.type === NAIA_WORD_READY_MESSAGE_TYPE) {
			if (data.appId !== NAIA_WORD_APP_ID) {
				return;
			}
			const targetOrigin = resolveReplyTargetOrigin(event.origin);
			if (!targetOrigin) {
				Logger.warn(
					"RhwpHostBridge",
					"Ignored naia-word ready with invalid origin",
					{
						origin: event.origin,
					},
				);
				return;
			}
			ready = true;
			readyTargetOrigin = targetOrigin;
			Logger.debug("RhwpHostBridge", "Received naia-word:ready", {
				targetOrigin,
			});
			const pending =
				typeof window !== "undefined"
					? window.__NAIA_PENDING_RHWP_FILE__
					: undefined;
			if (pending) {
				dispatchPayload(pending);
			}
			return;
		}

		if (isRhwpApp && data.type === RHWP_READY_MESSAGE_TYPE) {
			if (data.version !== 1 || data.appId !== RHWP_APP_ID) {
				return;
			}
			const targetOrigin = resolveReplyTargetOrigin(event.origin);
			if (!targetOrigin) {
				Logger.warn("RhwpHostBridge", "Ignored rhwp ready with invalid origin", {
					origin: event.origin,
				});
				return;
			}
			ready = true;
			readyTargetOrigin = targetOrigin;
			Logger.debug("RhwpHostBridge", "Received naia-rhwp:ready", {
				targetOrigin,
			});
			const pending =
				typeof window !== "undefined"
					? window.__NAIA_PENDING_RHWP_FILE__
					: undefined;
			if (pending) {
				dispatchPayload(pending);
			}
			return;
		}

		if (isWordApp && data.type === NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE) {
			const requestId =
				typeof data.requestId === "string" ? data.requestId.trim() : "";
			if (!requestId) {
				Logger.warn(
					"RhwpHostBridge",
					"Ignored naia-word:save-to-docs without requestId",
				);
				return;
			}
			const targetOrigin = resolveReplyTargetOrigin(event.origin);
			if (!targetOrigin) {
				Logger.warn(
					"RhwpHostBridge",
					"Ignored naia-word:save-to-docs with invalid origin",
					{ origin: event.origin, requestId },
				);
				return;
			}

			const reply = (payload: Record<string, unknown>): void => {
				if (disposed || frame.contentWindow !== contentWindow) return;
				try {
					contentWindow.postMessage(
						{
							type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
							requestId,
							...payload,
						},
						targetOrigin,
					);
				} catch (cause) {
					Logger.warn(
						"RhwpHostBridge",
						"Failed to send naia-word:save-to-docs-result",
						{
							requestId,
							error: cause instanceof Error ? cause.message : String(cause),
						},
					);
				}
			};

			const nameCheck = validateWordSaveFileName(data.fileName);
			if (!nameCheck.ok) {
				Logger.warn("RhwpHostBridge", "Rejected save-to-docs invalid name", {
					requestId,
					reason: nameCheck.error,
				});
				reply({
					ok: false,
					errorCode: "INVALID_NAME" satisfies NaiaWordSaveToDocsErrorCode,
					error: nameCheck.error,
				});
				return;
			}

			const subDirCheck = validateWordSaveSubDir(data.subDir);
			if (!subDirCheck.ok) {
				Logger.warn("RhwpHostBridge", "Rejected save-to-docs invalid subDir", {
					requestId,
					reason: subDirCheck.error,
				});
				reply({
					ok: false,
					errorCode: "INVALID_SUBDIR" satisfies NaiaWordSaveToDocsErrorCode,
					error: subDirCheck.error,
				});
				return;
			}

			const rawBytes = data.bytes;
			if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength === 0) {
				reply({
					ok: false,
					errorCode: "INVALID_FORMAT" satisfies NaiaWordSaveToDocsErrorCode,
					error: "bytes must be a non-empty Uint8Array.",
				});
				return;
			}
			if (rawBytes.byteLength > RHWP_MAX_FILE_BYTES) {
				reply({
					ok: false,
					errorCode: "FILE_TOO_LARGE" satisfies NaiaWordSaveToDocsErrorCode,
					error: `File exceeds maximum allowed size (${RHWP_MAX_FILE_BYTES} bytes).`,
				});
				return;
			}
			if (!hasZipMagicBytes(rawBytes)) {
				reply({
					ok: false,
					errorCode: "INVALID_FORMAT" satisfies NaiaWordSaveToDocsErrorCode,
					error: "File bytes must start with a valid ZIP header (PK\\x03\\x04).",
				});
				return;
			}

			if (!canSaveWordDocsViaWebFs()) {
				Logger.debug(
					"RhwpHostBridge",
					"Host does not support direct docs/ binary save",
					{ requestId, fileName: nameCheck.fileName },
				);
				reply({
					ok: false,
					errorCode: "UNSUPPORTED_HOST" satisfies NaiaWordSaveToDocsErrorCode,
					error:
						"Direct docs/ save is not supported on this host. Use skill_word_save_copy instead.",
				});
				return;
			}

			const overwrite = data.overwrite === true;
			const docsRootLogicalPath = `${WEB_WORKSPACE_IMPORT_ROOT}/docs`;
			const subPathSegments = [...subDirCheck.segments, nameCheck.fileName];
			const logicalPath = `${docsRootLogicalPath}/${subPathSegments.join("/")}`;
			const opfsRelPath = webAdkOpfsPath(logicalPath);
			const parentLogicalDir =
				subDirCheck.segments.length > 0
					? `${docsRootLogicalPath}/${subDirCheck.segments.join("/")}`
					: docsRootLogicalPath;
			const parentRelDir = webAdkOpfsPath(parentLogicalDir);

			Logger.debug("RhwpHostBridge", "Handling naia-word:save-to-docs", {
				requestId,
				path: logicalPath,
				byteLength: rawBytes.byteLength,
				overwrite,
			});

			// Save via getWebFs() + withWorkspaceImportLock under WEB_WORKSPACE_IMPORT_ROOT/docs
			// so files match WebWorkspace.tsx / Editor.tsx / web-workspace-files.ts (design.md §2.4 #6).
			void withWorkspaceImportLock(async () => {
				const fs = getWebFs();
				const existed = await fs.exists(opfsRelPath);
				if (existed && !overwrite) {
					reply({
						ok: false,
						errorCode: "FILE_EXISTS" satisfies NaiaWordSaveToDocsErrorCode,
						path: logicalPath,
						error: `File already exists at ${logicalPath}. Set overwrite: true to replace it.`,
					});
					return;
				}
				if (existed && overwrite) {
					let approved = false;
					try {
						approved =
							(options?.confirmOverwrite
								? await options.confirmOverwrite(
										logicalPath,
										nameCheck.fileName,
									)
								: typeof window !== "undefined" &&
									  typeof window.confirm === "function"
									? window.confirm(
											`기존 파일("${nameCheck.fileName}")을 덮어쓰시겠습니까?`,
										)
									: false) === true;
					} catch {
						approved = false;
					}
					if (!approved) {
						Logger.debug(
							"RhwpHostBridge",
							"User declined overwriting existing work/docs file",
							{
								requestId,
								path: logicalPath,
							},
						);
						reply({
							ok: false,
							errorCode:
								"OVERWRITE_DECLINED" satisfies NaiaWordSaveToDocsErrorCode,
							path: logicalPath,
							error: "User declined overwriting the existing file.",
						});
						return;
					}
				}
				await fs.ensureDir(parentRelDir);
				await fs.writeBytes(opfsRelPath, rawBytes);
				notifyAxWorkspaceChanged({
					scope: "docs",
					path: logicalPath,
					action: "write",
				});
				Logger.debug(
					"RhwpHostBridge",
					"Saved naia-word document to work/docs/",
					{
						requestId,
						path: logicalPath,
						byteLength: rawBytes.byteLength,
						overwritten: existed,
					},
				);
				reply({
					ok: true,
					path: logicalPath,
					fileName: nameCheck.fileName,
					bytesLength: rawBytes.byteLength,
					overwritten: existed,
				});
			}).catch((cause: unknown) => {
				const errMsg = cause instanceof Error ? cause.message : String(cause);
				Logger.warn("RhwpHostBridge", "Failed to save naia-word document", {
					requestId,
					path: logicalPath,
					error: errMsg,
				});
				reply({
					ok: false,
					errorCode: "WRITE_FAILED" satisfies NaiaWordSaveToDocsErrorCode,
					path: logicalPath,
					error: errMsg,
				});
			});
			return;
		}

		if (isWordApp && data.type === NAIA_WORD_OPEN_FILE_RESULT_MESSAGE_TYPE) {
			if (data.ok === true) {
				Logger.debug("RhwpHostBridge", "naia-word iframe opened file", {
					requestId: typeof data.requestId === "string" ? data.requestId : "",
					fileName: typeof data.fileName === "string" ? data.fileName : "",
					format: typeof data.format === "string" ? data.format : "",
				});
				options?.onError?.(null);
			} else if (data.ok === false) {
				const errText =
					typeof data.error === "string" && data.error.trim().length > 0
						? data.error.trim()
						: t("shellUi.rhwpOpenFailed");
				Logger.warn(
					"RhwpHostBridge",
					"naia-word iframe reported open-file failure",
					{
						requestId:
							typeof data.requestId === "string" ? data.requestId : "",
						fileName: typeof data.fileName === "string" ? data.fileName : "",
						error: errText,
					},
				);
				options?.onError?.(errText);
			}
			return;
		}

		if (isRhwpApp && data.type === RHWP_OPEN_FILE_RESULT_MESSAGE_TYPE) {
			if (data.ok === true) {
				Logger.debug("RhwpHostBridge", "rhwp iframe opened file", {
					name: typeof data.name === "string" ? data.name : "",
				});
				options?.onError?.(null);
			} else if (data.ok === false) {
				const errText =
					typeof data.error === "string" && data.error.trim().length > 0
						? data.error.trim()
						: t("shellUi.rhwpOpenFailed");
				Logger.warn("RhwpHostBridge", "rhwp iframe reported open-file failure", {
					name: typeof data.name === "string" ? data.name : "",
					error: errText,
				});
				options?.onError?.(errText);
			}
		}
	};

	const onOpenFileEvent = (event: Event): void => {
		if (disposed) return;
		const custom = event as CustomEvent<PendingRhwpFilePayload | undefined>;
		const payload =
			custom.detail ??
			(typeof window !== "undefined"
				? window.__NAIA_PENDING_RHWP_FILE__
				: undefined);
		if (!payload) return;
		if (ready) {
			dispatchPayload(payload);
		}
	};

	window.addEventListener("message", onMessage);
	window.addEventListener(RHWP_OPEN_FILE_EVENT, onOpenFileEvent);

	return () => {
		disposed = true;
		window.removeEventListener("message", onMessage);
		window.removeEventListener(RHWP_OPEN_FILE_EVENT, onOpenFileEvent);
		Logger.debug("RhwpHostBridge", "dispose", { appId });
	};
}
