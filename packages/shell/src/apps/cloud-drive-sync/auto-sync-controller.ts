import type { WebFs } from "../../lib/web-runtime/web-fs";
import {
	createProfileScopedAdapter,
	sanitizeSyncProfileId,
} from "./profile-sync";
import {
	executeSync,
	isSensitiveSyncPath,
	sanitizeSettingsJsonForUpload,
} from "./sync-engine";
import type { CloudDriveAdapter } from "./types";

export const DEFAULT_AUTO_SYNC_DEBOUNCE_MS = 3_000;

export type AutoSyncOperation = "pull" | "push";

export interface AutoSyncDocumentLike {
	readonly visibilityState: DocumentVisibilityState | string;
	addEventListener(type: "visibilitychange", listener: () => void): void;
	removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface AutoSyncRunContext {
	profileId: string;
	signal?: AbortSignal;
}

export type AutoSyncRunner = (context: AutoSyncRunContext) => Promise<unknown>;

export interface AutoSyncControllerOptions {
	profileId?: string | null;
	/** Custom pull handler. Defaults to `executeSync(..., direction: "download")` when `adapter` is supplied. */
	pull?: AutoSyncRunner;
	/** Custom push handler. Defaults to `executeSync(..., direction: "upload")` when `adapter` is supplied. */
	push?: AutoSyncRunner;
	/** Optional adapter used to construct default profile-scoped pull/push handlers via `sync-engine.ts`. */
	adapter?: CloudDriveAdapter;
	webFs?: WebFs;
	rootDirs?: readonly string[];
	/** Debounce delay (ms) after `markDirty()` before running `push`. Defaults to 3000ms. */
	debounceMs?: number;
	/** Automatically run `pull` when `start()` is invoked. Defaults to `true`. */
	pullOnStart?: boolean;
	/** Document-like target for `visibilitychange` events. Defaults to global `document` if present. */
	documentTarget?: AutoSyncDocumentLike | null;
	/** Mandatory error reporter — errors are never silently swallowed. */
	onError: (error: unknown, operation: AutoSyncOperation) => void;
	/** Optional callback invoked after each successful pull or push. */
	onSynced?: (operation: AutoSyncOperation, result: unknown) => void;
}

export interface AutoSyncController {
	readonly profileId: string;
	start(): void;
	triggerPull(): Promise<void>;
	markDirty(): void;
	flushPush(): Promise<void>;
	dispose(): void;
	isDisposed(): boolean;
}

/**
 * Re-export sync-engine fail-closed sensitive-key helpers for callers composing
 * custom profile sync pipelines.
 */
export { isSensitiveSyncPath, sanitizeSettingsJsonForUpload };

export function createAutoSyncController(
	options: AutoSyncControllerOptions,
): AutoSyncController {
	const profileId = sanitizeSyncProfileId(options.profileId);
	const debounceMs = options.debounceMs ?? DEFAULT_AUTO_SYNC_DEBOUNCE_MS;
	if (!Number.isFinite(debounceMs) || debounceMs < 0) {
		throw new Error(`auto_sync_invalid_debounce_ms:${String(debounceMs)}`);
	}
	if (typeof options.onError !== "function") {
		throw new Error("auto_sync_missing_onError");
	}

	const scopedAdapter = options.adapter
		? createProfileScopedAdapter(options.adapter, profileId)
		: undefined;

	const pullRunner: AutoSyncRunner | undefined =
		options.pull ??
		(scopedAdapter
			? ({ signal }) =>
					executeSync({
						adapter: scopedAdapter,
						webFs: options.webFs,
						direction: "download",
						rootDirs: options.rootDirs,
						signal,
					})
			: undefined);

	const pushRunner: AutoSyncRunner | undefined =
		options.push ??
		(scopedAdapter
			? ({ signal }) =>
					executeSync({
						adapter: scopedAdapter,
						webFs: options.webFs,
						direction: "upload",
						rootDirs: options.rootDirs,
						signal,
					})
			: undefined);

	if (!pullRunner || !pushRunner) {
		throw new Error("auto_sync_missing_handler");
	}

	const docTarget: AutoSyncDocumentLike | null =
		options.documentTarget !== undefined
			? options.documentTarget
			: typeof document !== "undefined"
				? document
				: null;

	const pullOnStart = options.pullOnStart ?? true;

	let started = false;
	let disposed = false;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	let abortController: AbortController | null = null;

	let activeOp: AutoSyncOperation | null = null;
	let activePromise: Promise<void> | null = null;
	let pendingPull = false;
	let pendingPush = false;
	let pendingPullWaiters: Array<() => void> = [];
	let pendingPushWaiters: Array<() => void> = [];

	const clearDebounceTimer = () => {
		if (debounceTimer !== null) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
	};

	const flushWaiters = (waiters: Array<() => void>) => {
		for (const resolve of waiters) {
			resolve();
		}
	};

	const drain = async (initialOp: AutoSyncOperation): Promise<void> => {
		let nextOp: AutoSyncOperation | null = initialOp;
		let currentWaiters: Array<() => void> = [];

		while (nextOp !== null && !disposed) {
			const op = nextOp;
			activeOp = op;
			abortController = new AbortController();
			const runner = op === "pull" ? pullRunner : pushRunner;

			try {
				const result = await runner({
					profileId,
					signal: abortController.signal,
				});
				if (!disposed) {
					options.onSynced?.(op, result);
				}
			} catch (err) {
				if (!disposed) {
					options.onError(err, op);
				}
			} finally {
				abortController = null;
				flushWaiters(currentWaiters);
				currentWaiters = [];
			}

			if (disposed) {
				break;
			}

			if (pendingPull) {
				pendingPull = false;
				currentWaiters = pendingPullWaiters;
				pendingPullWaiters = [];
				nextOp = "pull";
			} else if (pendingPush) {
				pendingPush = false;
				currentWaiters = pendingPushWaiters;
				pendingPushWaiters = [];
				nextOp = "push";
			} else {
				nextOp = null;
			}
		}

		activeOp = null;
		activePromise = null;
		if (disposed) {
			flushWaiters(pendingPullWaiters);
			flushWaiters(pendingPushWaiters);
			pendingPullWaiters = [];
			pendingPushWaiters = [];
		}
	};

	const triggerPull = (): Promise<void> => {
		if (disposed) return Promise.resolve();
		if (activeOp === "pull" && activePromise) {
			// Coalesce duplicate pull requests while a pull is already running.
			return activePromise;
		}
		if (activePromise) {
			// Serialize behind an in-flight push; multiple pulls coalesce into one queued pull.
			pendingPull = true;
			return new Promise<void>((resolve) => {
				pendingPullWaiters.push(resolve);
			});
		}
		activeOp = "pull";
		activePromise = drain("pull");
		return activePromise;
	};

	const triggerPush = (): Promise<void> => {
		if (disposed) return Promise.resolve();
		clearDebounceTimer();
		if (activePromise) {
			// Serialize behind the active operation; coalesces into a single follow-up push.
			pendingPush = true;
			return new Promise<void>((resolve) => {
				pendingPushWaiters.push(resolve);
			});
		}
		activeOp = "push";
		activePromise = drain("push");
		return activePromise;
	};

	const onVisibilityChange = () => {
		if (disposed) return;
		if (docTarget?.visibilityState === "visible") {
			void triggerPull();
		}
	};

	return {
		profileId,
		start() {
			if (disposed || started) return;
			started = true;
			docTarget?.addEventListener("visibilitychange", onVisibilityChange);
			if (pullOnStart) {
				void triggerPull();
			}
		},
		triggerPull,
		markDirty() {
			if (disposed) return;
			clearDebounceTimer();
			debounceTimer = setTimeout(() => {
				debounceTimer = null;
				if (!disposed) {
					void triggerPush();
				}
			}, debounceMs);
		},
		flushPush() {
			return triggerPush();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			clearDebounceTimer();
			if (started) {
				docTarget?.removeEventListener("visibilitychange", onVisibilityChange);
				started = false;
			}
			pendingPull = false;
			pendingPush = false;
			abortController?.abort();
			flushWaiters(pendingPullWaiters);
			flushWaiters(pendingPushWaiters);
			pendingPullWaiters = [];
			pendingPushWaiters = [];
		},
		isDisposed() {
			return disposed;
		},
	};
}
