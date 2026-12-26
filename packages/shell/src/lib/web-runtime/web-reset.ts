import { Logger } from "../logger";
import {
	STUDIO_HANDOFF_SEQ_KEY,
	readHandoffSeqState,
	recordCommittedSeq,
	withStudioHandoffLock,
} from "./studio-handoff-intent";
import { WEB_ADK_OPFS_DIR } from "./web-adk-path";
import { type WebFs, getWebFs } from "./web-fs";

/**
 * One-shot sessionStorage marker set by Web-mode Reset ("초기화").
 * After `window.location.reload()`, `read_naia_config` consumes this flag to seed
 * `onboardingComplete: false` so the user lands directly on Onboarding Step 1.
 */
export const WEB_RESET_FORCE_ONBOARDING_KEY = "naia-web-reset-onboarding";
/**
 * Persistent localStorage marker set by Web-mode Reset ("초기화") after clearing
 * storage so that post-reload boot keeps installed web apps at 0 instead of
 * auto-reinstalling default Stage-1 apps or gateway entitlements. Cleared when
 * the user explicitly installs an app.
 */
export const WEB_RESET_CLEAR_APPS_KEY = "naia-web-reset-clear-apps";

const SHELL_INDEXEDDB_NAMES = [
	"naia-installed-app-storage",
	"naia_behavior",
	"naia-app:charcard:cards-v1",
] as const;

const APP_STORAGE_KEY_PATTERN = /^(naia|vivari|yt-bgm|ax-)/i;
const APP_INDEXEDDB_NAME_PATTERN = /^(naia|vivari)/i;
// Dedicated CacheStorage filter covering shell/app/SW caches while leaving unrelated origin caches intact.
const APP_CACHE_NAME_PATTERN = /^(naia|vivari|workbox|vite-pwa|ax-)/i;

// Keep literal values matching web-auth.ts to avoid a circular import at module init.
const PRESERVED_AUTH_KEYS = new Set<string>([
	"naia-remote-key",
	"naia-remote-user-id",
]);

export function markWebResetPendingOnboarding(): void {
	if (typeof sessionStorage === "undefined") return;
	try {
		sessionStorage.setItem(WEB_RESET_FORCE_ONBOARDING_KEY, "1");
	} catch {
		// ignore storage errors
	}
}

export function hasWebResetPendingOnboarding(): boolean {
	if (typeof sessionStorage === "undefined") return false;
	try {
		return sessionStorage.getItem(WEB_RESET_FORCE_ONBOARDING_KEY) === "1";
	} catch {
		return false;
	}
}

export function consumeWebResetPendingOnboarding(): boolean {
	if (!hasWebResetPendingOnboarding()) return false;
	clearWebResetPendingOnboarding();
	return true;
}

export function clearWebResetPendingOnboarding(): void {
	if (typeof sessionStorage === "undefined") return;
	try {
		sessionStorage.removeItem(WEB_RESET_FORCE_ONBOARDING_KEY);
	} catch {
		// ignore storage errors
	}
}

export function markWebResetClearedApps(): void {
	if (typeof localStorage === "undefined") return;
	try {
		localStorage.setItem(WEB_RESET_CLEAR_APPS_KEY, "1");
	} catch {
		// ignore storage errors
	}
}

export function hasWebResetClearedApps(): boolean {
	if (typeof localStorage === "undefined") return false;
	try {
		return localStorage.getItem(WEB_RESET_CLEAR_APPS_KEY) === "1";
	} catch {
		return false;
	}
}

export function clearWebResetClearedApps(): void {
	if (typeof localStorage === "undefined") return;
	try {
		localStorage.removeItem(WEB_RESET_CLEAR_APPS_KEY);
	} catch {
		// ignore storage errors
	}
}

function isAppStorageKey(key: string): boolean {
	return (
		APP_STORAGE_KEY_PATTERN.test(key) ||
		key === "onboardingComplete" ||
		key.toLowerCase().includes("onboarding")
	);
}

function collectStorageKeys(storage: Storage): string[] {
	const keys: string[] = [];
	try {
		for (let i = 0; i < storage.length; i++) {
			const key = storage.key(i);
			if (key !== null) keys.push(key);
		}
	} catch {
		// ignore enumeration failure
	}
	return keys;
}

export function clearWebAppStorage(opts?: { preserveAuth?: boolean }): void {
	const preserveAuth = opts?.preserveAuth ?? true;

	if (typeof localStorage !== "undefined") {
		for (const key of collectStorageKeys(localStorage)) {
			if (!isAppStorageKey(key)) continue;
			if (key === STUDIO_HANDOFF_SEQ_KEY) continue;
			if (preserveAuth && PRESERVED_AUTH_KEYS.has(key)) continue;
			try {
				localStorage.removeItem(key);
			} catch {
				// ignore per-key removal failure
			}
		}
	}

	if (typeof sessionStorage !== "undefined") {
		for (const key of collectStorageKeys(sessionStorage)) {
			if (!isAppStorageKey(key)) continue;
			try {
				sessionStorage.removeItem(key);
			} catch {
				// ignore per-key removal failure
			}
		}
	}
}

export async function clearOpfsStorage(fs: WebFs = getWebFs()): Promise<void> {
	try {
		if (fs.clearRoot) {
			await fs.clearRoot();
		}
		if (fs.removeDir) {
			const stillExists = await fs.exists(WEB_ADK_OPFS_DIR).catch(() => false);
			if (!fs.clearRoot || stillExists) {
				await fs.removeDir(WEB_ADK_OPFS_DIR);
			}
		}
	} catch (error) {
		Logger.warn("WebReset", "OPFS clear failed; continuing reset", {
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

async function clearWebAppCaches(): Promise<void> {
	if (typeof caches === "undefined" || typeof caches.keys !== "function") return;
	try {
		const keys = await caches.keys();
		await Promise.all(
			keys
				.filter((name) => APP_CACHE_NAME_PATTERN.test(name))
				.map((name) => caches.delete(name).catch(() => false)),
		);
	} catch {
		// ignore CacheStorage errors
	}
}

function deleteIndexedDbOnce(dbName: string, timeoutMs = 500): Promise<void> {
	return new Promise((resolve) => {
		if (typeof indexedDB === "undefined" || !indexedDB?.deleteDatabase) {
			resolve();
			return;
		}
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(finish, timeoutMs);
		try {
			const req = indexedDB.deleteDatabase(dbName);
			req.onsuccess = finish;
			req.onerror = finish;
			req.onblocked = finish;
		} catch {
			finish();
		}
	});
}

export async function clearShellIndexedDbDatabases(): Promise<void> {
	if (typeof indexedDB === "undefined" || !indexedDB) return;
	const dbNames = new Set<string>(SHELL_INDEXEDDB_NAMES);
	try {
		if (typeof indexedDB.databases === "function") {
			const list = await indexedDB.databases();
			for (const info of list) {
				if (info?.name && APP_INDEXEDDB_NAME_PATTERN.test(info.name)) {
					dbNames.add(info.name);
				}
			}
		}
	} catch {
		// indexedDB.databases() is not supported in all browsers; fall back to known shell DBs
	}

	await Promise.all(
		Array.from(dbNames).map((name) => deleteIndexedDbOnce(name)),
	);
}

export interface ResetWebAppDataOptions {
	fs?: WebFs;
	/** Preserve Web OAuth key & userId so the user lands directly on Onboarding Step 1. Defaults to true. */
	preserveAuth?: boolean;
	/** Override reload function (for tests). Defaults to `window.location.reload()`. */
	reload?: () => void;
	/** Skip calling reload (used when caller performs final store/locale reset and reloads itself). */
	skipReload?: boolean;
}

/**
 * Full Web-mode Reset ("초기화"):
 * 1. Clears OPFS workspace & user data.
 * 2. Clears app keys in localStorage & sessionStorage (preserving web auth keys by default).
 * 3. Deletes shell IndexedDB databases.
 * 4. Marks pending onboarding so the next boot starts cleanly from Onboarding Step 1.
 * 5. Triggers page reload unless `skipReload` is true.
 */
export async function resetWebAppData(
	options?: ResetWebAppDataOptions,
): Promise<void> {
	await withStudioHandoffLock(async () => {
		const seqState = readHandoffSeqState();
		recordCommittedSeq(seqState, seqState.nextSeq + 1, [], true, true);
		await clearOpfsStorage(options?.fs ?? getWebFs());
		clearWebAppStorage({ preserveAuth: options?.preserveAuth ?? true });
	});
	await clearShellIndexedDbDatabases();
	await clearWebAppCaches();
	markWebResetPendingOnboarding();
	markWebResetClearedApps();

	if (!options?.skipReload) {
		if (options?.reload) {
			options.reload();
		} else if (
			typeof window !== "undefined" &&
			typeof window.location?.reload === "function"
		) {
			window.location.reload();
		}
	}
}
