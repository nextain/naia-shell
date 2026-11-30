export const APP_BAR_ORDER_STORAGE_KEY = "naia-app-bar-order";

export const DEFAULT_APP_RAIL_ORDER = [
	"ax-dashboard",
	"explorer",
	"workspace",
	"app-store",
] as const;

function getDefaultStorage(): Storage | null {
	try {
		return typeof globalThis.localStorage !== "undefined"
			? globalThis.localStorage
			: null;
	} catch {
		return null;
	}
}

function dedupeIds(ids: readonly unknown[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const id of ids) {
		if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
		seen.add(id);
		result.push(id);
	}
	return result;
}

export function readAppBarOrder(storage?: Storage | null): string[] {
	const store = storage === undefined ? getDefaultStorage() : storage;
	if (!store) return [];
	try {
		const raw = store.getItem(APP_BAR_ORDER_STORAGE_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return dedupeIds(parsed);
	} catch {
		return [];
	}
}

export function writeAppBarOrder(
	ids: string[],
	storage?: Storage | null,
): void {
	const store = storage === undefined ? getDefaultStorage() : storage;
	if (!store) return;
	try {
		store.setItem(APP_BAR_ORDER_STORAGE_KEY, JSON.stringify(dedupeIds(ids)));
	} catch {
		// Ignore quota or private-mode storage errors
	}
}

export function applyAppBarOrder<T extends { id: string }>(
	items: readonly T[],
	savedOrder: readonly string[],
): T[] {
	if (items.length <= 1) {
		return [...items];
	}
	const effectiveOrder =
		savedOrder.length > 0 ? savedOrder : DEFAULT_APP_RAIL_ORDER;
	const byId = new Map<string, T>();
	for (const item of items) {
		byId.set(item.id, item);
	}
	const ordered: T[] = [];
	const placed = new Set<string>();
	for (const id of effectiveOrder) {
		if (placed.has(id)) continue;
		const item = byId.get(id);
		if (item) {
			ordered.push(item);
			placed.add(id);
		}
	}
	for (const item of items) {
		if (!placed.has(item.id)) {
			ordered.push(item);
			placed.add(item.id);
		}
	}
	return ordered;
}

export function reorderAppBarIds(
	ids: readonly string[],
	fromId: string,
	toId: string,
): string[] {
	if (fromId === toId) return [...ids];
	const fromIdx = ids.indexOf(fromId);
	const toIdx = ids.indexOf(toId);
	if (fromIdx === -1 || toIdx === -1) return [...ids];
	const next = [...ids];
	const [moved] = next.splice(fromIdx, 1);
	next.splice(toIdx, 0, moved);
	return next;
}
