import { t } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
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

export interface RhwpHostBridgeOptions {
	onError?: (message: string | null) => void;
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
				contentWindow.postMessage(
					{
						type: NAIA_WORD_OPEN_FILE_MESSAGE_TYPE,
						requestId,
						fileName: payload.name,
						mimeType: payload.mime,
						bytes: payload.bytes,
					},
					readyTargetOrigin,
				);
				Logger.debug(
					"RhwpHostBridge",
					"Dispatched pending file to naia-word iframe",
					{
						requestId,
						fileName: payload.name,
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
