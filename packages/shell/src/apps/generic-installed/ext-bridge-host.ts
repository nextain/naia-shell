/**
 * `naia-ext-bridge:v1` (v1.2) Host Protocol Router for installed mini-apps.
 *
 * Enforces:
 * - Strict `event.source === frame.contentWindow` and `event.origin` checks
 *   (opaque sandbox `"null"` vs exact `frameSrc` origin).
 * - Per-action manifest permission gating (`files.pick`, `downloads`,
 *   `files.share`, `storage`).
 * - Account-scope isolation (`<accountScopeHash>/<appId>/<docKey>`), fail-closed
 *   paid-app enforcement, and automatic draft purge on logout / account switch.
 * - Full v1.2 dual-mode `saveCopy` state machine (`two_phase` and
 *   `atomic_export`) with bounded `cancelledRequestIds` tombstones,
 *   `ALREADY_PRESENTING`, and legacy `0.3.13` safety gate.
 * - Honest Android vs iOS `shareFile` semantics and 5-op `draftSync`.
 */

import { isPaidStoreOnlyApp } from "../../lib/app-catalog-ids";
import {
	EXT_BRIDGE_CHANNEL,
	EXT_BRIDGE_MAX_BYTES,
	ExtBridgeDraftStoreError,
	type ExtBridgeAction,
	type ExtBridgeControlAction,
	type ExtBridgeErrorCode,
	type ExtBridgePlatformAdapter,
	type TempRecoveryMetadata,
	computeAccountScopeHash,
	createDefaultExtBridgePlatformAdapter,
	hasValidDocumentMagic,
	isValidDocKey,
	isValidDocRevision,
	isValidKeyPrefix,
	isValidRawSourcePath,
} from "../../lib/ext-bridge-adapter";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
	getWebAuthenticatedUserId,
	isWebAuthenticated,
} from "../../lib/web-runtime/web-auth";

const ALLOWED_FRAME_SCHEMES = new Set(["https:", "http:", "tauri:", "asset:"]);
const REQUEST_ID_REGEX = /^[\w.:-]{1,128}$/;
const DEFAULT_COMMIT_TIMEOUT_MS = 15_000;
const DEFAULT_COMMIT_PRESENT_TIMEOUT_MS = 30_000;
const DEFAULT_CANCEL_TOMBSTONE_TTL_MS = 10 * 60_000; // 10 minutes
const DEFAULT_CANCEL_TOMBSTONE_MAX_ENTRIES = 256;

export interface ExtBridgeHostOptions {
	accountId?: string | null;
	tenantScope?: string;
	getAccountId?: () => string | null | undefined;
	adapter?: ExtBridgePlatformAdapter;
	commitTimeoutMs?: number;
	commitPresentTimeoutMs?: number;
	cancelTombstoneTtlMs?: number;
	cancelTombstoneMaxEntries?: number;
	now?: () => number;
}

type AnyBridgeAction = ExtBridgeAction | ExtBridgeControlAction;

type ActiveSavePhase =
	| "preparing"
	| "awaiting_commit_save"
	| "staging"
	| "awaiting_commit_present"
	| "presenting";

interface ActiveSaveState {
	mode: "two_phase" | "atomic_export";
	phase: ActiveSavePhase;
	cancelled: boolean;
	resolveDecision?: (decision: "commit" | "cancel" | "timeout") => void;
	timer?: ReturnType<typeof setTimeout>;
	cleanupOnDispose?: () => Promise<void>;
}

function normalizeAccountId(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toUint8Array(value: unknown): Uint8Array | null {
	if (value instanceof Uint8Array) {
		return value;
	}
	if (value instanceof ArrayBuffer) {
		return new Uint8Array(value);
	}
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	return null;
}

function isValidFileName(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 255) {
		return false;
	}
	if (
		value.includes("/") ||
		value.includes("\\") ||
		value.includes("..") ||
		/[\x00-\x1f\x7f]/.test(value)
	) {
		return false;
	}
	return true;
}

function hasActionPermission(
	action: ExtBridgeAction,
	permissions: readonly string[],
): boolean {
	switch (action) {
		case "openFile":
			return permissions.includes("files.pick");
		case "saveCopy":
			return permissions.includes("downloads");
		case "shareFile":
			return (
				permissions.includes("downloads") ||
				permissions.includes("files.share")
			);
		case "draftSync":
			return (
				permissions.includes("storage") ||
				(permissions.includes("files.pick") &&
					permissions.includes("downloads"))
			);
	}
}

export function installExtBridgeHost(
	frame: HTMLIFrameElement,
	frameSrc: string,
	appId: string,
	permissions: readonly string[],
	options?: ExtBridgeHostOptions,
): () => void {
	const target = frame.contentWindow;
	if (!target) {
		return () => {};
	}

	let expectedFrameOrigin: string;
	try {
		const parsed = new URL(frameSrc);
		if (!ALLOWED_FRAME_SCHEMES.has(parsed.protocol)) {
			return () => {};
		}
		expectedFrameOrigin = parsed.origin;
	} catch {
		return () => {};
	}

	const adapter = options?.adapter ?? createDefaultExtBridgePlatformAdapter();
	const now = options?.now ?? Date.now;
	const commitTimeoutMs =
		options?.commitTimeoutMs ?? DEFAULT_COMMIT_TIMEOUT_MS;
	const commitPresentTimeoutMs =
		options?.commitPresentTimeoutMs ?? DEFAULT_COMMIT_PRESENT_TIMEOUT_MS;
	const cancelTombstoneTtlMs =
		options?.cancelTombstoneTtlMs ?? DEFAULT_CANCEL_TOMBSTONE_TTL_MS;
	const cancelTombstoneMaxEntries =
		options?.cancelTombstoneMaxEntries ?? DEFAULT_CANCEL_TOMBSTONE_MAX_ENTRIES;

	const isPaidApp = isPaidStoreOnlyApp(appId);
	const hasExplicitGetter = typeof options?.getAccountId === "function";
	const resolveLiveAccountId = (): string | null =>
		normalizeAccountId(
			hasExplicitGetter
				? options!.getAccountId!()
				: getWebAuthenticatedUserId(),
		);
	const initialLiveAccountId = resolveLiveAccountId();
	const boundAccountId: string | null =
		options?.accountId !== undefined
			? normalizeAccountId(options.accountId)
			: initialLiveAccountId;
	const initialBindingMatchedLive = boundAccountId === initialLiveAccountId;
	let sawWebAuthKey = !hasExplicitGetter && isWebAuthenticated();

	const boundScopeHashPromise = computeAccountScopeHash(
		boundAccountId,
		options?.tenantScope,
	);

	let disposed = false;
	let handleStale = false;
	let purgePromise: Promise<number> | null = null;

	const activeSaves = new Map<string, ActiveSaveState>();
	const cancelledRequestIds = new Map<string, number>();

	const isOpaqueSandbox = (): boolean => {
		const sb = frame.getAttribute("sandbox") ?? "";
		return sb.length > 0 && !/\ballow-same-origin\b/i.test(sb);
	};

	const pruneExpiredTombstones = (): void => {
		const currentMs = now();
		for (const [id, expiresAt] of cancelledRequestIds) {
			if (currentMs > expiresAt) {
				cancelledRequestIds.delete(id);
			}
		}
	};

	const recordCancelTombstone = (targetRequestId: string): void => {
		pruneExpiredTombstones();
		if (cancelledRequestIds.has(targetRequestId)) {
			cancelledRequestIds.delete(targetRequestId);
		}
		while (cancelledRequestIds.size >= cancelTombstoneMaxEntries) {
			const oldestKey = cancelledRequestIds.keys().next().value;
			if (oldestKey === undefined) break;
			cancelledRequestIds.delete(oldestKey);
		}
		cancelledRequestIds.set(targetRequestId, now() + cancelTombstoneTtlMs);
	};

	const isCancelledTombstoned = (targetRequestId: string): boolean => {
		const expiresAt = cancelledRequestIds.get(targetRequestId);
		if (expiresAt === undefined) return false;
		if (now() > expiresAt) {
			cancelledRequestIds.delete(targetRequestId);
			return false;
		}
		return true;
	};

	const triggerStaleAndPurge = (): Promise<number> => {
		handleStale = true;
		if (!purgePromise) {
			purgePromise = boundScopeHashPromise
				.then((scopeHash) => adapter.purgeAccount(scopeHash))
				.catch(() => 0);
		}
		return purgePromise;
	};

	const checkLiveAccount = async (): Promise<
		{ ok: true; scopeHash: string } | { ok: false; error: string }
	> => {
		if (isPaidApp && !boundAccountId) {
			return {
				ok: false,
				error: `Authenticated account is required for paid app ${appId}`,
			};
		}
		if (!initialBindingMatchedLive) {
			handleStale = true;
			return {
				ok: false,
				error: "Bound account does not match live authenticated session",
			};
		}
		if (handleStale) {
			if (purgePromise) await purgePromise;
			return {
				ok: false,
				error: "Account session changed; bridge handle is stale",
			};
		}
		const liveAccountId = resolveLiveAccountId();
		if (
			!hasExplicitGetter &&
			liveAccountId === boundAccountId &&
			isWebAuthenticated()
		) {
			sawWebAuthKey = true;
		}
		const webTokenRevoked =
			!hasExplicitGetter && sawWebAuthKey && !isWebAuthenticated();
		if (liveAccountId !== boundAccountId || webTokenRevoked) {
			if (boundAccountId !== null) {
				await triggerStaleAndPurge();
			} else {
				handleStale = true;
			}
			return {
				ok: false,
				error: "Account session changed or revoked; bridge handle invalidated",
			};
		}
		const scopeHash = await boundScopeHashPromise;
		return { ok: true, scopeHash };
	};

	const postToFrame = (
		message: Record<string, unknown>,
		replyTargetOrigin: string,
	): void => {
		if (disposed || frame.contentWindow !== target) return;
		target.postMessage(message, replyTargetOrigin);
	};

	const replyError = (
		requestId: string,
		action: AnyBridgeAction,
		errorCode: ExtBridgeErrorCode,
		error: string,
		replyTargetOrigin: string,
	): void => {
		postToFrame(
			{
				channel: EXT_BRIDGE_CHANNEL,
				requestId,
				action,
				ok: false,
				errorCode,
				error,
			},
			replyTargetOrigin,
		);
	};

	const replyOk = (
		requestId: string,
		action: AnyBridgeAction,
		fields: Record<string, unknown>,
		replyTargetOrigin: string,
	): void => {
		postToFrame(
			{
				channel: EXT_BRIDGE_CHANNEL,
				requestId,
				action,
				ok: true,
				...fields,
			},
			replyTargetOrigin,
		);
	};

	const emitInterimEvent = (
		requestId: string,
		action: ExtBridgeAction,
		eventName: string,
		payload: Record<string, unknown>,
		replyTargetOrigin: string,
	): void => {
		postToFrame(
			{
				channel: EXT_BRIDGE_CHANNEL,
				requestId,
				action,
				event: eventName,
				payload,
			},
			replyTargetOrigin,
		);
	};

	const handleOpenFile = async (
		requestId: string,
		payload: Record<string, unknown>,
		replyTargetOrigin: string,
	): Promise<void> => {
		const rawAccept = payload.accept;
		let accept: string[] | undefined;
		if (rawAccept !== undefined) {
			if (
				!Array.isArray(rawAccept) ||
				!rawAccept.every((item) => typeof item === "string")
			) {
				replyError(
					requestId,
					"openFile",
					"INVALID_FORMAT",
					"Invalid accept filter list",
					replyTargetOrigin,
				);
				return;
			}
			accept = rawAccept;
		}

		const res = await adapter.openFile({
			...(accept ? { accept } : {}),
			allowMultiple: false,
		});
		const postAuth = await checkLiveAccount();
		if (!postAuth.ok) {
			replyError(
				requestId,
				"openFile",
				"PERMISSION_DENIED",
				postAuth.error,
				replyTargetOrigin,
			);
			return;
		}
		if (!res.ok) {
			replyError(
				requestId,
				"openFile",
				res.errorCode,
				res.error,
				replyTargetOrigin,
			);
			return;
		}
		if (!(res.bytes instanceof Uint8Array) || res.bytes.byteLength === 0) {
			replyError(
				requestId,
				"openFile",
				"IO_ERROR",
				"Picked file is empty",
				replyTargetOrigin,
			);
			return;
		}
		if (res.bytes.byteLength > EXT_BRIDGE_MAX_BYTES) {
			replyError(
				requestId,
				"openFile",
				"FILE_TOO_LARGE",
				`Picked file exceeds ${EXT_BRIDGE_MAX_BYTES} bytes`,
				replyTargetOrigin,
			);
			return;
		}
		if (!hasValidDocumentMagic(res.bytes, accept)) {
			replyError(
				requestId,
				"openFile",
				"INVALID_FORMAT",
				"Picked file does not have a valid document signature",
				replyTargetOrigin,
			);
			return;
		}

		// Coerce any invalid sourcePath from adapter to null (never accept traversal/invalid paths).
		const safeSourcePath =
			res.sourcePath !== null &&
			res.sourcePath !== undefined &&
			isValidRawSourcePath(res.sourcePath)
				? res.sourcePath
				: null;

		replyOk(
			requestId,
			"openFile",
			{
				fileName: res.fileName,
				bytes: res.bytes,
				source: res.source ?? "host-file",
				sourcePath: safeSourcePath,
			},
			replyTargetOrigin,
		);
	};

	const waitForSaveDecision = (
		state: ActiveSaveState,
		timeoutMs: number,
	): Promise<"commit" | "cancel" | "timeout"> => {
		return new Promise<"commit" | "cancel" | "timeout">((resolve) => {
			if (state.cancelled || disposed) {
				resolve("cancel");
				return;
			}
			let settled = false;
			const finish = (decision: "commit" | "cancel" | "timeout") => {
				if (settled) return;
				settled = true;
				if (state.timer !== undefined) {
					clearTimeout(state.timer);
					state.timer = undefined;
				}
				state.resolveDecision = undefined;
				resolve(decision);
			};
			state.resolveDecision = finish;
			state.timer = setTimeout(() => finish("timeout"), timeoutMs);
		});
	};

	const handleSaveCopy = async (
		requestId: string,
		payload: Record<string, unknown>,
		replyTargetOrigin: string,
	): Promise<void> => {
		// Validate docRevision strictly before anything else (reject null, string, float, negative, NaN, Infinity).
		let docRevision: number | undefined;
		if ("docRevision" in payload && payload.docRevision !== undefined) {
			if (!isValidDocRevision(payload.docRevision)) {
				replyError(
					requestId,
					"saveCopy",
					"INVALID_REVISION",
					"docRevision must be a non-negative safe integer",
					replyTargetOrigin,
				);
				return;
			}
			docRevision = payload.docRevision;
		}

		if (!isValidFileName(payload.fileName)) {
			replyError(
				requestId,
				"saveCopy",
				"INVALID_NAME",
				"Invalid fileName for saveCopy",
				replyTargetOrigin,
			);
			return;
		}

		const mimeType =
			typeof payload.mimeType === "string" && payload.mimeType.trim().length > 0
				? payload.mimeType
				: "application/octet-stream";

		const bytes = toUint8Array(payload.bytes);
		if (!bytes || bytes.byteLength === 0) {
			replyError(
				requestId,
				"saveCopy",
				"IO_ERROR",
				"saveCopy bytes must be a non-empty Uint8Array",
				replyTargetOrigin,
			);
			return;
		}
		if (bytes.byteLength > EXT_BRIDGE_MAX_BYTES) {
			replyError(
				requestId,
				"saveCopy",
				"FILE_TOO_LARGE",
				`saveCopy payload exceeds ${EXT_BRIDGE_MAX_BYTES} bytes`,
				replyTargetOrigin,
			);
			return;
		}
		if (!hasValidDocumentMagic(bytes, [".docx", ".hwpx"])) {
			replyError(
				requestId,
				"saveCopy",
				"INVALID_FORMAT",
				"saveCopy payload must have a valid ZIP document signature",
				replyTargetOrigin,
			);
			return;
		}

		let suggestedPath: string | undefined;
		if (
			payload.suggestedPath !== undefined &&
			payload.suggestedPath !== null
		) {
			if (!isValidRawSourcePath(payload.suggestedPath)) {
				replyError(
					requestId,
					"saveCopy",
					"INVALID_NAME",
					"Invalid suggestedPath for saveCopy",
					replyTargetOrigin,
				);
				return;
			}
			suggestedPath = payload.suggestedPath;
		}

		const mode = adapter.saveCommitMode;
		if (mode === "unsupported") {
			replyError(
				requestId,
				"saveCopy",
				"UNSUPPORTED_HOST",
				"Native saveCopy is not supported on this host",
				replyTargetOrigin,
			);
			return;
		}

		// Legacy 0.3.13 safety gate: require v1.2 commit handshake declaration so
		// legacy 12s auto-fallback clients cannot double-save.
		const supportsV12Handshake =
			payload.supportsCommitHandshake === true ||
			payload.protocolVersion === "1.2";
		if (!supportsV12Handshake) {
			replyError(
				requestId,
				"saveCopy",
				"UNSUPPORTED_HOST",
				"v1.2 commit handshake (supportsCommitHandshake or protocolVersion 1.2) is required for native saveCopy",
				replyTargetOrigin,
			);
			return;
		}

		if (isCancelledTombstoned(requestId)) {
			replyError(
				requestId,
				"saveCopy",
				"CANCELLED",
				"Cancelled by guest before presentation",
				replyTargetOrigin,
			);
			return;
		}

		const saveReq = {
			fileName: payload.fileName,
			mimeType,
			bytes,
			...(suggestedPath !== undefined ? { suggestedPath } : {}),
			...(docRevision !== undefined ? { docRevision } : {}),
		};

		if (mode === "two_phase") {
			if (typeof adapter.prepareTwoPhaseSave !== "function") {
				replyError(
					requestId,
					"saveCopy",
					"UNSUPPORTED_HOST",
					"Host adapter missing prepareTwoPhaseSave",
					replyTargetOrigin,
				);
				return;
			}

			const state: ActiveSaveState = {
				mode: "two_phase",
				phase: "preparing",
				cancelled: false,
			};
			activeSaves.set(requestId, state);

			try {
				emitInterimEvent(
					requestId,
					"saveCopy",
					"dialogOpened",
					{ commitMode: "two_phase" },
					replyTargetOrigin,
				);

				const prepared = await adapter.prepareTwoPhaseSave(saveReq);
				if (!prepared.ok) {
					replyError(
						requestId,
						"saveCopy",
						prepared.errorCode,
						prepared.error,
						replyTargetOrigin,
					);
					return;
				}

				state.cleanupOnDispose = () => prepared.abort();

				if (
					disposed ||
					state.cancelled ||
					isCancelledTombstoned(requestId)
				) {
					await prepared.abort().catch(() => {});
					replyError(
						requestId,
						"saveCopy",
						"CANCELLED",
						"Cancelled before commitSave",
						replyTargetOrigin,
					);
					return;
				}

				state.phase = "awaiting_commit_save";
				emitInterimEvent(
					requestId,
					"saveCopy",
					"readyToCommit",
					{ targetRequestId: requestId },
					replyTargetOrigin,
				);

				const decision = await waitForSaveDecision(state, commitTimeoutMs);
				if (
					decision !== "commit" ||
					disposed ||
					state.cancelled ||
					isCancelledTombstoned(requestId)
				) {
					await prepared.abort().catch(() => {});
					replyError(
						requestId,
						"saveCopy",
						"CANCELLED",
						"Save cancelled or commitSave window expired",
						replyTargetOrigin,
					);
					return;
				}

				const postAuth = await checkLiveAccount();
				if (!postAuth.ok) {
					await prepared.abort().catch(() => {});
					replyError(
						requestId,
						"saveCopy",
						"PERMISSION_DENIED",
						postAuth.error,
						replyTargetOrigin,
					);
					return;
				}

				const commitRes = await prepared.commitWrite();
				if (!commitRes.ok) {
					replyError(
						requestId,
						"saveCopy",
						commitRes.errorCode,
						commitRes.error,
						replyTargetOrigin,
					);
					return;
				}

				const echoedRevision =
					commitRes.docRevision !== undefined
						? commitRes.docRevision
						: docRevision;
				replyOk(
					requestId,
					"saveCopy",
					{
						confirmed: commitRes.confirmed === true,
						...(commitRes.savedPath !== undefined
							? { savedPath: commitRes.savedPath }
							: {}),
						...(echoedRevision !== undefined
							? { docRevision: echoedRevision }
							: {}),
					},
					replyTargetOrigin,
				);
			} catch (err) {
				replyError(
					requestId,
					"saveCopy",
					"IO_ERROR",
					err instanceof Error ? err.message : String(err),
					replyTargetOrigin,
				);
			} finally {
				activeSaves.delete(requestId);
			}
			return;
		}

		// mode === "atomic_export"
		if (typeof adapter.stageAtomicExport !== "function") {
			replyError(
				requestId,
				"saveCopy",
				"UNSUPPORTED_HOST",
				"Host adapter missing stageAtomicExport",
				replyTargetOrigin,
			);
			return;
		}

		const state: ActiveSaveState = {
			mode: "atomic_export",
			phase: "staging",
			cancelled: false,
		};
		activeSaves.set(requestId, state);

		try {
			const staged = await adapter.stageAtomicExport(saveReq);
			if (!staged.ok) {
				replyError(
					requestId,
					"saveCopy",
					staged.errorCode,
					staged.error,
					replyTargetOrigin,
				);
				return;
			}

			state.cleanupOnDispose = () => staged.cleanup();

			// Synchronously check tombstone before emitting readyToPresent; picker NEVER opens.
			if (disposed || state.cancelled || isCancelledTombstoned(requestId)) {
				await staged.cleanup().catch(() => {});
				replyError(
					requestId,
					"saveCopy",
					"CANCELLED",
					"Cancelled before readyToPresent",
					replyTargetOrigin,
				);
				return;
			}

			state.phase = "awaiting_commit_present";
			emitInterimEvent(
				requestId,
				"saveCopy",
				"readyToPresent",
				{ commitMode: "atomic_export" },
				replyTargetOrigin,
			);

			const decision = await waitForSaveDecision(
				state,
				commitPresentTimeoutMs,
			);
			if (
				decision !== "commit" ||
				disposed ||
				state.cancelled ||
				isCancelledTombstoned(requestId)
			) {
				await staged.cleanup().catch(() => {});
				replyError(
					requestId,
					"saveCopy",
					"CANCELLED",
					"Cancelled or expired before commitPresent",
					replyTargetOrigin,
				);
				return;
			}

			const postAuth = await checkLiveAccount();
			if (!postAuth.ok) {
				await staged.cleanup().catch(() => {});
				replyError(
					requestId,
					"saveCopy",
					"PERMISSION_DENIED",
					postAuth.error,
					replyTargetOrigin,
				);
				return;
			}

			state.phase = "presenting";
			try {
				const presentRes = await staged.present();
				if (!presentRes.ok) {
					replyError(
						requestId,
						"saveCopy",
						presentRes.errorCode,
						presentRes.error,
						replyTargetOrigin,
					);
					return;
				}
				const echoedRevision =
					presentRes.docRevision !== undefined
						? presentRes.docRevision
						: docRevision;
				replyOk(
					requestId,
					"saveCopy",
					{
						confirmed: presentRes.confirmed === true,
						...(presentRes.savedPath !== undefined
							? { savedPath: presentRes.savedPath }
							: {}),
						...(echoedRevision !== undefined
							? { docRevision: echoedRevision }
							: {}),
					},
					replyTargetOrigin,
				);
			} catch (err) {
				replyError(
					requestId,
					"saveCopy",
					"IO_ERROR",
					err instanceof Error ? err.message : String(err),
					replyTargetOrigin,
				);
			} finally {
				await staged.cleanup().catch(() => {});
			}
		} catch (err) {
			replyError(
				requestId,
				"saveCopy",
				"IO_ERROR",
				err instanceof Error ? err.message : String(err),
				replyTargetOrigin,
			);
		} finally {
			activeSaves.delete(requestId);
		}
	};

	const handleControlAction = (
		requestId: string,
		action: ExtBridgeControlAction,
		payload: Record<string, unknown>,
		replyTargetOrigin: string,
	): void => {
		const targetRequestId = payload.targetRequestId;
		if (
			typeof targetRequestId !== "string" ||
			!REQUEST_ID_REGEX.test(targetRequestId)
		) {
			replyError(
				requestId,
				action,
				"INVALID_KEY",
				"Invalid targetRequestId",
				replyTargetOrigin,
			);
			return;
		}

		if (action === "cancel") {
			const active = activeSaves.get(targetRequestId);
			if (active && active.phase === "presenting") {
				// NEVER fake CANCELLED once the OS picker is already presenting.
				replyError(
					requestId,
					"cancel",
					"ALREADY_PRESENTING",
					"Picker already presenting; user must cancel in OS picker",
					replyTargetOrigin,
				);
				return;
			}
			recordCancelTombstone(targetRequestId);
			if (active) {
				active.cancelled = true;
				active.resolveDecision?.("cancel");
			}
			replyOk(
				requestId,
				"cancel",
				{ cancelled: true, targetRequestId },
				replyTargetOrigin,
			);
			return;
		}

		if (action === "commitSave") {
			const active = activeSaves.get(targetRequestId);
			if (
				!active ||
				active.mode !== "two_phase" ||
				active.phase !== "awaiting_commit_save" ||
				active.cancelled ||
				isCancelledTombstoned(targetRequestId)
			) {
				replyError(
					requestId,
					"commitSave",
					"CANCELLED",
					"No active two_phase save awaiting commitSave",
					replyTargetOrigin,
				);
				return;
			}
			active.resolveDecision?.("commit");
			replyOk(
				requestId,
				"commitSave",
				{ committed: true, targetRequestId },
				replyTargetOrigin,
			);
			return;
		}

		// action === "commitPresent"
		const active = activeSaves.get(targetRequestId);
		if (
			!active ||
			active.mode !== "atomic_export" ||
			active.phase !== "awaiting_commit_present" ||
			active.cancelled ||
			isCancelledTombstoned(targetRequestId)
		) {
			replyError(
				requestId,
				"commitPresent",
				"CANCELLED",
				"No active atomic_export save awaiting commitPresent",
				replyTargetOrigin,
			);
			return;
		}
		active.resolveDecision?.("commit");
		replyOk(
			requestId,
			"commitPresent",
			{ committed: true, targetRequestId },
			replyTargetOrigin,
		);
	};

	const handleShareFile = async (
		requestId: string,
		payload: Record<string, unknown>,
		replyTargetOrigin: string,
	): Promise<void> => {
		if (!isValidFileName(payload.fileName)) {
			replyError(
				requestId,
				"shareFile",
				"INVALID_NAME",
				"Invalid fileName for shareFile",
				replyTargetOrigin,
			);
			return;
		}
		const bytes = toUint8Array(payload.bytes);
		if (!bytes || bytes.byteLength === 0) {
			replyError(
				requestId,
				"shareFile",
				"IO_ERROR",
				"shareFile bytes must be a non-empty Uint8Array",
				replyTargetOrigin,
			);
			return;
		}
		if (bytes.byteLength > EXT_BRIDGE_MAX_BYTES) {
			replyError(
				requestId,
				"shareFile",
				"FILE_TOO_LARGE",
				`shareFile payload exceeds ${EXT_BRIDGE_MAX_BYTES} bytes`,
				replyTargetOrigin,
			);
			return;
		}
		const mimeType =
			typeof payload.mimeType === "string" && payload.mimeType.trim().length > 0
				? payload.mimeType
				: "application/octet-stream";
		const title =
			typeof payload.title === "string" ? payload.title : undefined;

		const res = await adapter.shareFile({
			fileName: payload.fileName,
			mimeType,
			bytes,
			...(title !== undefined ? { title } : {}),
		});
		const postAuth = await checkLiveAccount();
		if (!postAuth.ok) {
			replyError(
				requestId,
				"shareFile",
				"PERMISSION_DENIED",
				postAuth.error,
				replyTargetOrigin,
			);
			return;
		}
		if (!res.ok) {
			replyError(
				requestId,
				"shareFile",
				res.errorCode,
				res.error,
				replyTargetOrigin,
			);
			return;
		}
		replyOk(
			requestId,
			"shareFile",
			{
				shared: res.shared === true,
				...(res.launched !== undefined ? { launched: res.launched } : {}),
				...(res.completionStatus !== undefined
					? { completionStatus: res.completionStatus }
					: {}),
			},
			replyTargetOrigin,
		);
	};

	const handleDraftSync = async (
		requestId: string,
		payload: Record<string, unknown>,
		scopeHash: string,
		replyTargetOrigin: string,
	): Promise<void> => {
		const op = payload.op;
		try {
			if (op === "probe") {
				const res = await adapter.draftStore.probe(scopeHash, appId);
				const postAuth = await checkLiveAccount();
				if (!postAuth.ok) {
					replyError(
						requestId,
						"draftSync",
						"PERMISSION_DENIED",
						postAuth.error,
						replyTargetOrigin,
					);
					return;
				}
				replyOk(
					requestId,
					"draftSync",
					{
						available: res.available,
						maxBytesPerSnapshot: res.maxBytesPerSnapshot,
						maxSnapshots: res.maxSnapshots,
						ttlDays: res.ttlDays,
					},
					replyTargetOrigin,
				);
				return;
			}

			if (op === "get") {
				if (!isValidDocKey(payload.docKey)) {
					replyError(
						requestId,
						"draftSync",
						"INVALID_KEY",
						"Invalid docKey for draftSync.get",
						replyTargetOrigin,
					);
					return;
				}
				const res = await adapter.draftStore.get(
					scopeHash,
					appId,
					payload.docKey,
				);
				const postAuth = await checkLiveAccount();
				if (!postAuth.ok) {
					replyError(
						requestId,
						"draftSync",
						"PERMISSION_DENIED",
						postAuth.error,
						replyTargetOrigin,
					);
					return;
				}
				replyOk(
					requestId,
					"draftSync",
					{
						record: res.record,
						...(res.bytes !== undefined ? { bytes: res.bytes } : {}),
					},
					replyTargetOrigin,
				);
				return;
			}

			if (op === "list") {
				let keyPrefix: string | undefined;
				if (payload.keyPrefix !== undefined) {
					if (!isValidKeyPrefix(payload.keyPrefix)) {
						replyError(
							requestId,
							"draftSync",
							"INVALID_KEY",
							"Invalid keyPrefix for draftSync.list",
							replyTargetOrigin,
						);
						return;
					}
					keyPrefix = payload.keyPrefix;
				}
				const res = await adapter.draftStore.list(
					scopeHash,
					appId,
					keyPrefix,
				);
				const postAuth = await checkLiveAccount();
				if (!postAuth.ok) {
					replyError(
						requestId,
						"draftSync",
						"PERMISSION_DENIED",
						postAuth.error,
						replyTargetOrigin,
					);
					return;
				}
				replyOk(
					requestId,
					"draftSync",
					{ records: res.records },
					replyTargetOrigin,
				);
				return;
			}

			if (op === "put") {
				const rawRecord = payload.record;
				if (!isPlainRecord(rawRecord)) {
					replyError(
						requestId,
						"draftSync",
						"INVALID_KEY",
						"Missing or invalid record object for draftSync.put",
						replyTargetOrigin,
					);
					return;
				}
				if (!isValidDocKey(rawRecord.docKey)) {
					replyError(
						requestId,
						"draftSync",
						"INVALID_KEY",
						"Invalid record.docKey for draftSync.put",
						replyTargetOrigin,
					);
					return;
				}
				if (
					rawRecord.sourcePath !== null &&
					rawRecord.sourcePath !== undefined &&
					!isValidRawSourcePath(rawRecord.sourcePath)
				) {
					replyError(
						requestId,
						"draftSync",
						"INVALID_KEY",
						"Invalid record.sourcePath for draftSync.put",
						replyTargetOrigin,
					);
					return;
				}
				if (
					!isValidDocRevision(payload.docRevision) ||
					!isValidDocRevision(rawRecord.docRevision) ||
					payload.docRevision !== rawRecord.docRevision
				) {
					replyError(
						requestId,
						"draftSync",
						"INVALID_REVISION",
						"docRevision must be a non-negative safe integer matching record.docRevision",
						replyTargetOrigin,
					);
					return;
				}
				const bytes = toUint8Array(payload.bytes);
				if (!bytes || bytes.byteLength === 0) {
					replyError(
						requestId,
						"draftSync",
						"IO_ERROR",
						"draftSync.put bytes must be a non-empty Uint8Array",
						replyTargetOrigin,
					);
					return;
				}
				if (bytes.byteLength > EXT_BRIDGE_MAX_BYTES) {
					replyError(
						requestId,
						"draftSync",
						"PAYLOAD_TOO_LARGE",
						`Draft snapshot exceeds ${EXT_BRIDGE_MAX_BYTES} bytes`,
						replyTargetOrigin,
					);
					return;
				}

				const record: TempRecoveryMetadata = {
					docKey: rawRecord.docKey,
					fileName:
						typeof rawRecord.fileName === "string" ? rawRecord.fileName : "",
					format: typeof rawRecord.format === "string" ? rawRecord.format : "",
					source: typeof rawRecord.source === "string" ? rawRecord.source : "",
					sourcePath:
						rawRecord.sourcePath === null ||
						rawRecord.sourcePath === undefined
							? null
							: rawRecord.sourcePath,
					baseSha256:
						typeof rawRecord.baseSha256 === "string"
							? rawRecord.baseSha256
							: "",
					snapshotSha256:
						typeof rawRecord.snapshotSha256 === "string"
							? rawRecord.snapshotSha256
							: "",
					docRevision: payload.docRevision,
					savedAtMs:
						typeof rawRecord.savedAtMs === "number" &&
						Number.isFinite(rawRecord.savedAtMs)
							? rawRecord.savedAtMs
							: now(),
					activePage:
						typeof rawRecord.activePage === "number" &&
						Number.isFinite(rawRecord.activePage)
							? rawRecord.activePage
							: 1,
					byteLength: bytes.byteLength,
					...(typeof rawRecord.previewSnippet === "string"
						? { previewSnippet: rawRecord.previewSnippet }
						: {}),
				};

				const res = await adapter.draftStore.put(
					scopeHash,
					appId,
					record,
					bytes,
				);
				const postAuth = await checkLiveAccount();
				if (!postAuth.ok) {
					replyError(
						requestId,
						"draftSync",
						"PERMISSION_DENIED",
						postAuth.error,
						replyTargetOrigin,
					);
					return;
				}
				replyOk(
					requestId,
					"draftSync",
					{ savedAtMs: res.savedAtMs },
					replyTargetOrigin,
				);
				return;
			}

			if (op === "discard") {
				if (!isValidDocKey(payload.docKey)) {
					replyError(
						requestId,
						"draftSync",
						"INVALID_KEY",
						"Invalid docKey for draftSync.discard",
						replyTargetOrigin,
					);
					return;
				}
				const res = await adapter.draftStore.discard(
					scopeHash,
					appId,
					payload.docKey,
				);
				const postAuth = await checkLiveAccount();
				if (!postAuth.ok) {
					replyError(
						requestId,
						"draftSync",
						"PERMISSION_DENIED",
						postAuth.error,
						replyTargetOrigin,
					);
					return;
				}
				replyOk(
					requestId,
					"draftSync",
					{ discarded: res.discarded },
					replyTargetOrigin,
				);
				return;
			}

			replyError(
				requestId,
				"draftSync",
				"UNSUPPORTED_HOST",
				`Unsupported draftSync op: ${String(op)}`,
				replyTargetOrigin,
			);
		} catch (err) {
			if (err instanceof ExtBridgeDraftStoreError) {
				replyError(
					requestId,
					"draftSync",
					err.code,
					err.message,
					replyTargetOrigin,
				);
				return;
			}
			replyError(
				requestId,
				"draftSync",
				"IO_ERROR",
				err instanceof Error ? err.message : String(err),
				replyTargetOrigin,
			);
		}
	};

	const onMessage = (event: MessageEvent): void => {
		if (disposed) return;
		if (event.source !== target) return;

		const opaque = isOpaqueSandbox();
		const expectedOrigin = opaque ? "null" : expectedFrameOrigin;
		if (event.origin !== expectedOrigin) return;

		const data = event.data;
		if (!isPlainRecord(data)) return;
		if (data.channel !== EXT_BRIDGE_CHANNEL) return;

		const requestId = data.requestId;
		if (typeof requestId !== "string" || !REQUEST_ID_REGEX.test(requestId)) {
			return;
		}
		const action = data.action;
		if (typeof action !== "string") return;

		const replyTargetOrigin = opaque ? "*" : event.origin;
		const payload = isPlainRecord(data.payload) ? data.payload : {};

		if (
			action === "cancel" ||
			action === "commitSave" ||
			action === "commitPresent"
		) {
			if (!permissions.includes("downloads")) {
				replyError(
					requestId,
					action,
					"PERMISSION_DENIED",
					`App ${appId} lacks permission for ${action}`,
					replyTargetOrigin,
				);
				return;
			}
			handleControlAction(requestId, action, payload, replyTargetOrigin);
			return;
		}

		if (
			action !== "openFile" &&
			action !== "saveCopy" &&
			action !== "shareFile" &&
			action !== "draftSync"
		) {
			return;
		}

		if (!hasActionPermission(action, permissions)) {
			replyError(
				requestId,
				action,
				"PERMISSION_DENIED",
				`App ${appId} lacks required permission for ${action}`,
				replyTargetOrigin,
			);
			return;
		}

		void (async () => {
			const auth = await checkLiveAccount();
			if (!auth.ok) {
				replyError(
					requestId,
					action,
					"PERMISSION_DENIED",
					auth.error,
					replyTargetOrigin,
				);
				return;
			}

			if (action === "openFile") {
				await handleOpenFile(requestId, payload, replyTargetOrigin);
			} else if (action === "saveCopy") {
				await handleSaveCopy(requestId, payload, replyTargetOrigin);
			} else if (action === "shareFile") {
				await handleShareFile(requestId, payload, replyTargetOrigin);
			} else if (action === "draftSync") {
				await handleDraftSync(
					requestId,
					payload,
					auth.scopeHash,
					replyTargetOrigin,
				);
			}
		})();
	};

	const evaluateLiveAuthTransition = (): void => {
		if (disposed || !initialBindingMatchedLive) return;
		const liveAccountId = resolveLiveAccountId();
		if (liveAccountId === boundAccountId) {
			if (!hasExplicitGetter && isWebAuthenticated()) {
				sawWebAuthKey = true;
				return;
			}
			if (!hasExplicitGetter && sawWebAuthKey && !isWebAuthenticated()) {
				if (boundAccountId !== null) {
					void triggerStaleAndPurge();
				} else {
					handleStale = true;
				}
			}
			return;
		}
		if (boundAccountId !== null) {
			void triggerStaleAndPurge();
		} else {
			handleStale = true;
		}
	};

	const onAuthChanged = (): void => {
		evaluateLiveAuthTransition();
	};

	const onAuthStorage = (event: StorageEvent): void => {
		if (
			event.key === null ||
			event.key === WEB_REMOTE_KEY_STORAGE_KEY ||
			event.key === WEB_REMOTE_USER_ID_STORAGE_KEY
		) {
			evaluateLiveAuthTransition();
		}
	};

	window.addEventListener("message", onMessage);
	window.addEventListener("naia-web-auth-changed", onAuthChanged);
	window.addEventListener("storage", onAuthStorage);

	return () => {
		disposed = true;
		window.removeEventListener("message", onMessage);
		window.removeEventListener("naia-web-auth-changed", onAuthChanged);
		window.removeEventListener("storage", onAuthStorage);
		for (const state of activeSaves.values()) {
			state.cancelled = true;
			if (state.timer !== undefined) {
				clearTimeout(state.timer);
				state.timer = undefined;
			}
			state.resolveDecision?.("cancel");
			if (state.phase !== "presenting" && state.cleanupOnDispose) {
				void state.cleanupOnDispose().catch(() => {});
			}
		}
		activeSaves.clear();
		cancelledRequestIds.clear();
	};
}
