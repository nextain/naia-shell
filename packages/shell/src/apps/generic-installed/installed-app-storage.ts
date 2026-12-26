import { isPaidStoreOnlyApp } from "../../lib/app-catalog-ids";

/**
 * R11: key/value storage kept by the shell for sandboxed mini apps.
 *
 * Hosted and web mini apps run in an opaque iframe sandbox (no
 * `allow-same-origin`, see GenericInstalledApp). Their own `indexedDB` therefore
 * throws. Existing free apps (including Character Cards) keep their legacy
 * app-id storage namespace across login, account switch, and logout. Paid
 * store-only apps are isolated strictly per authenticated account ID and fail
 * closed without one so one account or guest can never read another's data.
 */

export interface InstalledAppStorage {
	get(appId: string, key: string, accountId?: string): Promise<unknown>;
	set(appId: string, key: string, value: unknown, accountId?: string): Promise<void>;
	delete(appId: string, key: string, accountId?: string): Promise<void>;
	keys(appId: string, accountId?: string): Promise<string[]>;
}

/**
 * Build a storage namespace for `(appId, accountId)`.
 * Free apps stay on the pre-change `appId` namespace regardless of auth state.
 * Paid store-only apps require an authenticated account ID and fail closed (`null`)
 * when absent.
 */
export function resolveInstalledAppStorageScope(
	appId: string,
	accountId?: string | null,
): string | null {
	if (!isPaidStoreOnlyApp(appId)) {
		return appId;
	}
	const trimmedAccount = typeof accountId === "string" ? accountId.trim() : "";
	if (!trimmedAccount) {
		return null;
	}
	return `account:${encodeURIComponent(trimmedAccount)}:${appId}`;
}

function requireStorageScope(appId: string, accountId?: string | null): string {
	const scope = resolveInstalledAppStorageScope(appId, accountId);
	if (scope === null) {
		throw new Error("account_required");
	}
	return scope;
}

export const MAX_APP_STORAGE_KEY_CHARS = 200;
/** Per value, measured as JSON text (a card with an embedded PNG fits). */
export const MAX_APP_STORAGE_VALUE_CHARS = 8 * 1024 * 1024;

const DB_NAME = "naia-installed-app-storage";
const STORE = "kv";

function request<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error("indexeddb_error"));
	});
}

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
	if (dbPromise) return dbPromise;
	dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
		if (typeof indexedDB === "undefined") {
			reject(new Error("indexeddb_unavailable"));
			return;
		}
		const req = indexedDB.open(DB_NAME, 1);
		req.onupgradeneeded = () => {
			if (!req.result.objectStoreNames.contains(STORE)) {
				req.result.createObjectStore(STORE);
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error("indexeddb_error"));
	}).catch((err) => {
		dbPromise = null;
		throw err;
	});
	return dbPromise;
}

async function withStore<T>(
	mode: IDBTransactionMode,
	run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	const db = await openDb();
	const tx = db.transaction(STORE, mode);
	const result = await request(run(tx.objectStore(STORE)));
	if (mode === "readwrite") {
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error ?? new Error("indexeddb_error"));
			tx.onabort = () => reject(tx.error ?? new Error("indexeddb_abort"));
		});
	}
	return result;
}

export const shellIndexedDbAppStorage: InstalledAppStorage = {
	get: async (appId, key, accountId) => {
		const scope = requireStorageScope(appId, accountId);
		return withStore("readonly", (s) => s.get([scope, key]));
	},
	set: async (appId, key, value, accountId) => {
		const scope = requireStorageScope(appId, accountId);
		await withStore("readwrite", (s) => s.put(value, [scope, key]));
	},
	delete: async (appId, key, accountId) => {
		const scope = requireStorageScope(appId, accountId);
		await withStore("readwrite", (s) => s.delete([scope, key]));
	},
	keys: async (appId, accountId) => {
		const scope = requireStorageScope(appId, accountId);
		const range = IDBKeyRange.bound([scope, ""], [scope, "￿"]);
		const all = await withStore("readonly", (s) => s.getAllKeys(range));
		return all.map((k) => (Array.isArray(k) ? String(k[1]) : String(k)));
	},
};

/** In-memory backend for tests and for browsers without IndexedDB. */
export function createMemoryAppStorage(): InstalledAppStorage {
	const data = new Map<string, unknown>();
	const id = (scope: string, key: string) => `${scope}\u0000${key}`;
	return {
		get: async (appId, key, accountId) => {
			const scope = requireStorageScope(appId, accountId);
			return structuredClone(data.get(id(scope, key)));
		},
		set: async (appId, key, value, accountId) => {
			const scope = requireStorageScope(appId, accountId);
			data.set(id(scope, key), structuredClone(value));
		},
		delete: async (appId, key, accountId) => {
			const scope = requireStorageScope(appId, accountId);
			data.delete(id(scope, key));
		},
		keys: async (appId, accountId) => {
			const scope = requireStorageScope(appId, accountId);
			return [...data.keys()]
				.filter((k) => k.startsWith(`${scope}\u0000`))
				.map((k) => k.slice(scope.length + 1))
				.sort();
		},
	};
}

let activeStorage: InstalledAppStorage = shellIndexedDbAppStorage;
export function getInstalledAppStorage(): InstalledAppStorage {
	return activeStorage;
}
export function setInstalledAppStorageForTests(
	storage: InstalledAppStorage | null,
): void {
	activeStorage = storage ?? shellIndexedDbAppStorage;
}
