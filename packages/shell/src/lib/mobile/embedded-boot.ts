/**
 * Offline-first embedded bundle boot plan loader for naia-shell.
 *
 * Pure browser/WebView-safe TypeScript (zero Node.js imports) shared across
 * Desktop (Tauri), Mobile (Capacitor Android/iOS), and Web runtimes.
 *
 * Fetches `./bundle-manifest.json` from the embedded static origin without ever
 * blocking UI startup or requiring external network reachability.
 */

import { Logger } from "../logger";
import {
	type BridgeCompatibilityResult,
	type BridgeCompatibilityStatus,
	type BridgeHealthSnapshot,
	type BundleManifestV1,
	type EmbeddedBootPlan,
	resolveEmbeddedBootPlan,
	validateBundleManifest,
} from "./offline-bundle-guard";

export type {
	BridgeCompatibilityResult,
	BridgeCompatibilityStatus,
	BridgeHealthSnapshot,
	BundleManifestV1,
	EmbeddedBootPlan,
};

export const EMBEDDED_BUNDLE_MANIFEST_URL = "./bundle-manifest.json";

export interface InitOfflineFirstBootOptions {
	/** Custom fetch implementation (defaults to `globalThis.fetch`). */
	fetchImpl?: typeof fetch;
	/** Online state or resolver (defaults to `navigator.onLine ?? true`). */
	isOnline?: boolean | (() => boolean);
	/** Optional async probe for Master Bridge `/v1/health` snapshot. */
	probeBridgeHealth?: () => Promise<BridgeHealthSnapshot | null>;
	/** Optional listener invoked when a valid boot plan is resolved. */
	onBootPlan?: (plan: EmbeddedBootPlan) => void;
}

let lastEmbeddedBootPlan: EmbeddedBootPlan | null = null;
const embeddedBootPlanListeners = new Set<
	(plan: EmbeddedBootPlan | null) => void
>();

function notifyEmbeddedBootPlanListeners(plan: EmbeddedBootPlan | null): void {
	for (const listener of embeddedBootPlanListeners) {
		try {
			listener(plan);
		} catch (error: unknown) {
			Logger.warn("EmbeddedBoot", "embedded boot plan subscriber threw", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}

/**
 * Browser-safe connectivity helper reading `navigator.onLine` (defaults to `true`
 * when unavailable, e.g. non-browser runtimes).
 */
export function isBrowserOnline(): boolean {
	if (
		typeof navigator !== "undefined" &&
		typeof navigator.onLine === "boolean"
	) {
		return navigator.onLine;
	}
	return true;
}

/**
 * Subscribes to embedded boot plan updates (resolved by `initOfflineFirstBoot()`
 * or cleared by `resetEmbeddedBootPlan()`). Returns an unsubscribe function.
 */
export function subscribeEmbeddedBootPlan(
	listener: (plan: EmbeddedBootPlan | null) => void,
): () => void {
	embeddedBootPlanListeners.add(listener);
	return () => {
		embeddedBootPlanListeners.delete(listener);
	};
}

/**
 * Returns the most recently resolved embedded boot plan, or `null` if no valid
 * embedded `bundle-manifest.json` has been loaded yet (e.g. dev mode).
 */
export function getLastEmbeddedBootPlan(): EmbeddedBootPlan | null {
	return lastEmbeddedBootPlan;
}

/**
 * Clears the cached embedded boot plan singleton (intended for test isolation).
 */
export function resetEmbeddedBootPlan(): void {
	lastEmbeddedBootPlan = null;
	notifyEmbeddedBootPlanListeners(null);
}

function resolveOnlineState(isOnline?: boolean | (() => boolean)): boolean {
	if (typeof isOnline === "boolean") {
		return isOnline;
	}
	if (typeof isOnline === "function") {
		try {
			return Boolean(isOnline());
		} catch {
			return false;
		}
	}
	return isBrowserOnline();
}

/**
 * Fetches `./bundle-manifest.json` from the embedded static origin with
 * `cache: "no-store"` and validates it strictly via `validateBundleManifest()`.
 *
 * Never throws or blocks UI startup when absent, malformed, or unreachable
 * (such as Vite dev mode).
 */
export async function loadEmbeddedBundleManifest(
	fetchImpl?: typeof fetch,
): Promise<BundleManifestV1 | null> {
	const fetcher =
		fetchImpl ??
		(typeof globalThis.fetch === "function"
			? globalThis.fetch.bind(globalThis)
			: null);
	if (!fetcher) {
		Logger.debug(
			"EmbeddedBoot",
			"loadEmbeddedBundleManifest skipped: fetch unavailable",
		);
		return null;
	}

	try {
		const res = await fetcher(EMBEDDED_BUNDLE_MANIFEST_URL, {
			cache: "no-store",
		});
		if (!res || !res.ok) {
			Logger.debug("EmbeddedBoot", "bundle-manifest.json absent", {
				status: res?.status ?? 0,
			});
			return null;
		}
		const raw: unknown = await res.json();
		const validated = validateBundleManifest(raw);
		if (!validated) {
			Logger.warn(
				"EmbeddedBoot",
				"bundle-manifest.json failed schema validation",
			);
			return null;
		}
		return validated;
	} catch (error: unknown) {
		Logger.debug(
			"EmbeddedBoot",
			"loadEmbeddedBundleManifest fell back to null",
			{
				error: error instanceof Error ? error.message : String(error),
			},
		);
		return null;
	}
}

/**
 * Asynchronously resolves and caches the offline-first embedded boot plan.
 *
 * Never delays initial UI render and never requires `www.naia.land`
 * reachability. When offline (`online === false`), skips remote bridge probes
 * and resolves cleanly to `status: "offline_embedded"`.
 */
export async function initOfflineFirstBoot(
	options?: InitOfflineFirstBootOptions,
): Promise<EmbeddedBootPlan | null> {
	const manifest = await loadEmbeddedBundleManifest(options?.fetchImpl);
	if (!manifest) {
		lastEmbeddedBootPlan = null;
		notifyEmbeddedBootPlanListeners(null);
		return null;
	}

	const online = resolveOnlineState(options?.isOnline);
	let bridgeHealth: BridgeHealthSnapshot | null = null;
	if (online && typeof options?.probeBridgeHealth === "function") {
		try {
			bridgeHealth = await options.probeBridgeHealth();
		} catch (error: unknown) {
			Logger.debug(
				"EmbeddedBoot",
				"bridge health probe failed; continuing offline_embedded",
				{
					error: error instanceof Error ? error.message : String(error),
				},
			);
			bridgeHealth = null;
		}
	}

	const plan = resolveEmbeddedBootPlan({
		manifest,
		online,
		bridgeHealth,
	});
	lastEmbeddedBootPlan = plan;
	notifyEmbeddedBootPlanListeners(plan);

	Logger.info("EmbeddedBoot", "Resolved embedded bundle boot plan", {
		target: manifest.target,
		releaseTag: manifest.releaseTag,
		online,
		status: plan.compatibility.status,
		canSyncMaster: plan.compatibility.canSyncMaster,
	});

	if (typeof options?.onBootPlan === "function") {
		try {
			options.onBootPlan(plan);
		} catch (error: unknown) {
			Logger.warn("EmbeddedBoot", "onBootPlan listener threw", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return plan;
}
