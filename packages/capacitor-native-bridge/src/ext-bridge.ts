/**
 * Shared `NaiaExtBridge` (naia-ext-bridge:v1 / v1.2) Capacitor native plugin
 * contract, capability detectors, and thin client.
 *
 * Kept strictly zero-dependency (zero `@capacitor/*` and zero `node:*` imports)
 * so desktop, web, mobile shell, Word, and Team hosts share a single contract.
 */

import { resolveTargetWindow, UNSET_WINDOW } from "./runtime.js";
import type { CapacitorWindowLike } from "./types.js";

export const EXT_BRIDGE_CHANNEL = "naia-ext-bridge:v1" as const;
export const EXT_BRIDGE_MAX_BYTES = 26_214_400; // 25 MiB
export const EXT_BRIDGE_DEFAULT_MAX_SNAPSHOTS = 5;
export const EXT_BRIDGE_DEFAULT_TTL_DAYS = 7;
export const EXT_BRIDGE_DEFAULT_APP_QUOTA_BYTES = 128 * 1024 * 1024; // 128 MiB

export type ExtBridgeSaveCommitMode =
	| "two_phase"
	| "atomic_export"
	| "unsupported";

export type ExtBridgeErrorCode =
	| "UNSUPPORTED_HOST"
	| "TIMEOUT"
	| "PERMISSION_DENIED"
	| "CANCELLED"
	| "USER_CANCELLED"
	| "IO_ERROR"
	| "INVALID_REVISION"
	| "STALE_REVISION"
	| "FILE_TOO_LARGE"
	| "INVALID_NAME"
	| "INVALID_FORMAT"
	| "ALREADY_PRESENTING"
	| "INVALID_KEY"
	| "PAYLOAD_TOO_LARGE"
	| "QUOTA_EXCEEDED"
	| "RATE_LIMITED";

export interface ExtBridgeErrorResult {
	ok: false;
	errorCode: ExtBridgeErrorCode;
	error: string;
}

export interface ExtBridgeDraftMetadata {
	docKey: string;
	fileName: string;
	format: string;
	source: string;
	sourcePath: string | null;
	baseSha256: string;
	snapshotSha256: string;
	docRevision: number;
	savedAtMs: number;
	activePage: number;
	byteLength: number;
	previewSnippet?: string;
}

export interface ExtBridgeDraftProbeResult {
	available: boolean;
	maxBytesPerSnapshot: number;
	maxSnapshots: number;
	ttlDays: number;
}

export interface ExtBridgeDraftGetNativeResult {
	record: ExtBridgeDraftMetadata | null;
	bytesBase64?: string;
}

export interface ExtBridgeDraftListResult {
	records: ExtBridgeDraftMetadata[];
}

export interface ExtBridgeDraftPutResult {
	savedAtMs: number;
}

export interface ExtBridgeDraftDiscardResult {
	discarded: boolean;
}

export type ExtBridgeDraftPurgeResult = { removed?: number } | number;

export interface ExtBridgeOpenFileRequest {
	accept?: readonly string[];
	allowMultiple?: false;
}

export type ExtBridgeOpenFileNativeResult =
	| {
			ok: true;
			fileName: string;
			bytesBase64: string;
			source?: "host-file" | "local-file";
			sourcePath?: string | null;
	  }
	| ExtBridgeErrorResult;

export interface ExtBridgeSaveCopyNativeRequest {
	fileName: string;
	mimeType: string;
	bytesBase64: string;
	suggestedPath?: string;
	docRevision?: number;
}

export type ExtBridgePrepareTwoPhaseSaveResult =
	| { ok: true; sessionId: string }
	| ExtBridgeErrorResult;

export type ExtBridgeStageAtomicExportResult =
	| { ok: true; stageId: string }
	| ExtBridgeErrorResult;

export type ExtBridgeSaveCopyCommitResult =
	| {
			ok: true;
			confirmed: boolean;
			savedPath?: string;
			docRevision?: number;
	  }
	| ExtBridgeErrorResult;

export type ExtBridgeSaveCopyAbortResult =
	| { ok?: boolean }
	| ExtBridgeErrorResult
	| void;

export type ExtBridgeCleanupAtomicExportResult =
	| { ok?: boolean }
	| ExtBridgeErrorResult
	| void;

export interface ExtBridgeShareFileNativeRequest {
	fileName: string;
	mimeType: string;
	bytesBase64: string;
	title?: string;
}

export type ExtBridgeShareFileResult =
	| {
			ok: true;
			shared: boolean;
			launched?: boolean;
			completionStatus?: "completed" | "launched";
	  }
	| ExtBridgeErrorResult;

export interface CapacitorNaiaExtBridgePlugin {
	saveCommitMode?: ExtBridgeSaveCommitMode;
	openFile?: (
		req: ExtBridgeOpenFileRequest,
	) => Promise<ExtBridgeOpenFileNativeResult>;
	prepareTwoPhaseSave?: (
		req: ExtBridgeSaveCopyNativeRequest,
	) => Promise<ExtBridgePrepareTwoPhaseSaveResult>;
	commitTwoPhaseSave?: (args: {
		sessionId: string;
	}) => Promise<ExtBridgeSaveCopyCommitResult>;
	abortTwoPhaseSave?: (args: {
		sessionId: string;
	}) => Promise<ExtBridgeSaveCopyAbortResult>;
	stageAtomicExport?: (
		req: ExtBridgeSaveCopyNativeRequest,
	) => Promise<ExtBridgeStageAtomicExportResult>;
	presentAtomicExport?: (args: {
		stageId: string;
	}) => Promise<ExtBridgeSaveCopyCommitResult>;
	cleanupAtomicExport?: (args: {
		stageId: string;
	}) => Promise<ExtBridgeCleanupAtomicExportResult>;
	shareFile?: (
		req: ExtBridgeShareFileNativeRequest,
	) => Promise<ExtBridgeShareFileResult>;
	draftProbe?: (args: {
		accountScopeHash: string;
		appId: string;
	}) => Promise<ExtBridgeDraftProbeResult>;
	draftGet?: (args: {
		accountScopeHash: string;
		appId: string;
		docKey: string;
	}) => Promise<ExtBridgeDraftGetNativeResult>;
	draftList?: (args: {
		accountScopeHash: string;
		appId: string;
		keyPrefix?: string;
	}) => Promise<ExtBridgeDraftListResult>;
	draftPut?: (args: {
		accountScopeHash: string;
		appId: string;
		record: ExtBridgeDraftMetadata;
		bytesBase64: string;
	}) => Promise<ExtBridgeDraftPutResult>;
	draftDiscard?: (args: {
		accountScopeHash: string;
		appId: string;
		docKey: string;
	}) => Promise<ExtBridgeDraftDiscardResult>;
	purgeApp?: (args: {
		accountScopeHash: string;
		appId: string;
	}) => Promise<ExtBridgeDraftPurgeResult>;
	purgeAccount?: (args: {
		accountScopeHash: string;
	}) => Promise<ExtBridgeDraftPurgeResult>;
}

/**
 * Detects the active `saveCopy` commit protocol supported by a native
 * `NaiaExtBridge` plugin, matching `packages/shell/src/lib/ext-bridge-adapter.ts`:
 * - Android exposes `prepareTwoPhaseSave`/`commitTwoPhaseSave`/`abortTwoPhaseSave` -> `"two_phase"`
 * - iOS exposes `stageAtomicExport`/`presentAtomicExport`/`cleanupAtomicExport` -> `"atomic_export"`
 * - Partial or missing method sets -> `"unsupported"`
 */
export function detectCapacitorExtBridgeSaveCommitMode(
	plugin: CapacitorNaiaExtBridgePlugin | null | undefined,
): ExtBridgeSaveCommitMode {
	if (!plugin) {
		return "unsupported";
	}
	const hasTwoPhase =
		typeof plugin.prepareTwoPhaseSave === "function" &&
		typeof plugin.commitTwoPhaseSave === "function" &&
		typeof plugin.abortTwoPhaseSave === "function";
	const hasAtomicExport =
		typeof plugin.stageAtomicExport === "function" &&
		typeof plugin.presentAtomicExport === "function" &&
		typeof plugin.cleanupAtomicExport === "function";

	if (plugin.saveCommitMode === "atomic_export") {
		return hasAtomicExport ? "atomic_export" : "unsupported";
	}
	if (plugin.saveCommitMode === "two_phase") {
		return hasTwoPhase ? "two_phase" : "unsupported";
	}
	if (plugin.saveCommitMode === "unsupported") {
		return "unsupported";
	}
	if (hasAtomicExport) {
		return "atomic_export";
	}
	if (hasTwoPhase) {
		return "two_phase";
	}
	return "unsupported";
}

/**
 * Atomically checks that ALL 7 cohesive native `draftSync` methods are exposed.
 * Partial implementations must not be mixed with a fallback store.
 */
export function hasCompleteNativeExtBridgeDraftStore(
	plugin: CapacitorNaiaExtBridgePlugin | null | undefined,
): boolean {
	if (!plugin) {
		return false;
	}
	return (
		typeof plugin.draftProbe === "function" &&
		typeof plugin.draftGet === "function" &&
		typeof plugin.draftList === "function" &&
		typeof plugin.draftPut === "function" &&
		typeof plugin.draftDiscard === "function" &&
		typeof plugin.purgeApp === "function" &&
		typeof plugin.purgeAccount === "function"
	);
}

export interface CapacitorExtBridgeClient {
	isAvailable(): boolean;
	getSaveCommitMode(): ExtBridgeSaveCommitMode;
	hasCompleteDraftStore(): boolean;
	openFile(
		req?: ExtBridgeOpenFileRequest,
	): Promise<ExtBridgeOpenFileNativeResult>;
	prepareTwoPhaseSave(
		req: ExtBridgeSaveCopyNativeRequest,
	): Promise<ExtBridgePrepareTwoPhaseSaveResult>;
	commitTwoPhaseSave(args: {
		sessionId: string;
	}): Promise<ExtBridgeSaveCopyCommitResult>;
	abortTwoPhaseSave(args: {
		sessionId: string;
	}): Promise<ExtBridgeSaveCopyAbortResult>;
	stageAtomicExport(
		req: ExtBridgeSaveCopyNativeRequest,
	): Promise<ExtBridgeStageAtomicExportResult>;
	presentAtomicExport(args: {
		stageId: string;
	}): Promise<ExtBridgeSaveCopyCommitResult>;
	cleanupAtomicExport(args: {
		stageId: string;
	}): Promise<ExtBridgeCleanupAtomicExportResult>;
	shareFile(
		req: ExtBridgeShareFileNativeRequest,
	): Promise<ExtBridgeShareFileResult>;
	draftProbe(args: {
		accountScopeHash: string;
		appId: string;
	}): Promise<ExtBridgeDraftProbeResult>;
	draftGet(args: {
		accountScopeHash: string;
		appId: string;
		docKey: string;
	}): Promise<ExtBridgeDraftGetNativeResult>;
	draftList(args: {
		accountScopeHash: string;
		appId: string;
		keyPrefix?: string;
	}): Promise<ExtBridgeDraftListResult>;
	draftPut(args: {
		accountScopeHash: string;
		appId: string;
		record: ExtBridgeDraftMetadata;
		bytesBase64: string;
	}): Promise<ExtBridgeDraftPutResult>;
	draftDiscard(args: {
		accountScopeHash: string;
		appId: string;
		docKey: string;
	}): Promise<ExtBridgeDraftDiscardResult>;
	purgeApp(args: {
		accountScopeHash: string;
		appId: string;
	}): Promise<number>;
	purgeAccount(args: { accountScopeHash: string }): Promise<number>;
}

function unsupportedError(feature: string): ExtBridgeErrorResult {
	return {
		ok: false,
		errorCode: "UNSUPPORTED_HOST",
		error: `Native NaiaExtBridge.${feature} is not available on this host`,
	};
}

/**
 * Creates a fail-closed typed client wrapping `window.Capacitor?.Plugins?.NaiaExtBridge`.
 */
export function createCapacitorExtBridgeClient(
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): CapacitorExtBridgeClient {
	const getPlugin = (): CapacitorNaiaExtBridgePlugin | undefined => {
		const target = resolveTargetWindow(win);
		return target?.Capacitor?.Plugins?.NaiaExtBridge;
	};

	const requireCompleteDraftPlugin = (): CapacitorNaiaExtBridgePlugin => {
		const plugin = getPlugin();
		if (!hasCompleteNativeExtBridgeDraftStore(plugin) || !plugin) {
			throw new Error(
				"UNSUPPORTED_HOST: Native NaiaExtBridge draftSync store is incomplete or unavailable",
			);
		}
		return plugin;
	};

	return {
		isAvailable(): boolean {
			return getPlugin() !== undefined;
		},

		getSaveCommitMode(): ExtBridgeSaveCommitMode {
			return detectCapacitorExtBridgeSaveCommitMode(getPlugin());
		},

		hasCompleteDraftStore(): boolean {
			return hasCompleteNativeExtBridgeDraftStore(getPlugin());
		},

		async openFile(
			req: ExtBridgeOpenFileRequest = {},
		): Promise<ExtBridgeOpenFileNativeResult> {
			const plugin = getPlugin();
			if (typeof plugin?.openFile !== "function") {
				return unsupportedError("openFile");
			}
			return plugin.openFile(req);
		},

		async prepareTwoPhaseSave(
			req: ExtBridgeSaveCopyNativeRequest,
		): Promise<ExtBridgePrepareTwoPhaseSaveResult> {
			const plugin = getPlugin();
			if (
				detectCapacitorExtBridgeSaveCommitMode(plugin) !== "two_phase" ||
				typeof plugin?.prepareTwoPhaseSave !== "function"
			) {
				return unsupportedError("prepareTwoPhaseSave");
			}
			return plugin.prepareTwoPhaseSave(req);
		},

		async commitTwoPhaseSave(args: {
			sessionId: string;
		}): Promise<ExtBridgeSaveCopyCommitResult> {
			const plugin = getPlugin();
			if (
				detectCapacitorExtBridgeSaveCommitMode(plugin) !== "two_phase" ||
				typeof plugin?.commitTwoPhaseSave !== "function"
			) {
				return unsupportedError("commitTwoPhaseSave");
			}
			return plugin.commitTwoPhaseSave(args);
		},

		async abortTwoPhaseSave(args: {
			sessionId: string;
		}): Promise<ExtBridgeSaveCopyAbortResult> {
			const plugin = getPlugin();
			if (
				detectCapacitorExtBridgeSaveCommitMode(plugin) !== "two_phase" ||
				typeof plugin?.abortTwoPhaseSave !== "function"
			) {
				return unsupportedError("abortTwoPhaseSave");
			}
			return plugin.abortTwoPhaseSave(args);
		},

		async stageAtomicExport(
			req: ExtBridgeSaveCopyNativeRequest,
		): Promise<ExtBridgeStageAtomicExportResult> {
			const plugin = getPlugin();
			if (
				detectCapacitorExtBridgeSaveCommitMode(plugin) !== "atomic_export" ||
				typeof plugin?.stageAtomicExport !== "function"
			) {
				return unsupportedError("stageAtomicExport");
			}
			return plugin.stageAtomicExport(req);
		},

		async presentAtomicExport(args: {
			stageId: string;
		}): Promise<ExtBridgeSaveCopyCommitResult> {
			const plugin = getPlugin();
			if (
				detectCapacitorExtBridgeSaveCommitMode(plugin) !== "atomic_export" ||
				typeof plugin?.presentAtomicExport !== "function"
			) {
				return unsupportedError("presentAtomicExport");
			}
			return plugin.presentAtomicExport(args);
		},

		async cleanupAtomicExport(args: {
			stageId: string;
		}): Promise<ExtBridgeCleanupAtomicExportResult> {
			const plugin = getPlugin();
			if (
				detectCapacitorExtBridgeSaveCommitMode(plugin) !== "atomic_export" ||
				typeof plugin?.cleanupAtomicExport !== "function"
			) {
				return unsupportedError("cleanupAtomicExport");
			}
			return plugin.cleanupAtomicExport(args);
		},

		async shareFile(
			req: ExtBridgeShareFileNativeRequest,
		): Promise<ExtBridgeShareFileResult> {
			const plugin = getPlugin();
			if (typeof plugin?.shareFile !== "function") {
				return unsupportedError("shareFile");
			}
			return plugin.shareFile(req);
		},

		async draftProbe(args) {
			return requireCompleteDraftPlugin().draftProbe!(args);
		},

		async draftGet(args) {
			return requireCompleteDraftPlugin().draftGet!(args);
		},

		async draftList(args) {
			return requireCompleteDraftPlugin().draftList!(args);
		},

		async draftPut(args) {
			return requireCompleteDraftPlugin().draftPut!(args);
		},

		async draftDiscard(args) {
			return requireCompleteDraftPlugin().draftDiscard!(args);
		},

		async purgeApp(args) {
			const res = await requireCompleteDraftPlugin().purgeApp!(args);
			return typeof res === "number" ? res : (res?.removed ?? 0);
		},

		async purgeAccount(args) {
			const res = await requireCompleteDraftPlugin().purgeAccount!(args);
			return typeof res === "number" ? res : (res?.removed ?? 0);
		},
	};
}
