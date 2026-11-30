import { describe, expect, it } from "vitest";
import {
	APP_BAR_ORDER_STORAGE_KEY,
	applyAppBarOrder,
	readAppBarOrder,
	reorderAppBarIds,
	writeAppBarOrder,
} from "../app-bar-order";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
	const store = new Map<string, string>(Object.entries(initial));
	return {
		get length() {
			return store.size;
		},
		clear() {
			store.clear();
		},
		getItem(key: string) {
			return store.has(key) ? (store.get(key) ?? null) : null;
		},
		key(index: number) {
			return Array.from(store.keys())[index] ?? null;
		},
		removeItem(key: string) {
			store.delete(key);
		},
		setItem(key: string, value: string) {
			store.set(key, value);
		},
	};
}

describe("app-bar-order", () => {
	it("exports the expected storage key", () => {
		expect(APP_BAR_ORDER_STORAGE_KEY).toBe("naia-app-bar-order");
	});

	it("readAppBarOrder returns [] on absent or corrupt data", () => {
		const empty = createMemoryStorage();
		expect(readAppBarOrder(empty)).toEqual([]);

		const invalidJson = createMemoryStorage({
			[APP_BAR_ORDER_STORAGE_KEY]: "{not-json",
		});
		expect(readAppBarOrder(invalidJson)).toEqual([]);

		const nonArray = createMemoryStorage({
			[APP_BAR_ORDER_STORAGE_KEY]: JSON.stringify({ a: 1 }),
		});
		expect(readAppBarOrder(nonArray)).toEqual([]);

		const mixed = createMemoryStorage({
			[APP_BAR_ORDER_STORAGE_KEY]: JSON.stringify([
				"slides",
				123,
				"",
				"charcard",
				"slides",
				null,
			]),
		});
		expect(readAppBarOrder(mixed)).toEqual(["slides", "charcard"]);
	});

	it("writeAppBarOrder dedupes and persists cleanly", () => {
		const storage = createMemoryStorage();
		writeAppBarOrder(["b", "a", "b", "", "c", "a"], storage);
		expect(storage.getItem(APP_BAR_ORDER_STORAGE_KEY)).toBe(
			JSON.stringify(["b", "a", "c"]),
		);
		expect(readAppBarOrder(storage)).toEqual(["b", "a", "c"]);
	});

	it("applyAppBarOrder places saved IDs first, ignores removed IDs, and appends new apps", () => {
		const items = [
			{ id: "ax-dashboard", name: "AX" },
			{ id: "land.naia.charcard", name: "CharCard" },
			{ id: "land.naia.slides", name: "Slides" },
			{ id: "new-app", name: "New" },
		];
		const ordered = applyAppBarOrder(items, [
			"land.naia.slides",
			"removed-app",
			"ax-dashboard",
		]);
		expect(ordered.map((i) => i.id)).toEqual([
			"land.naia.slides",
			"ax-dashboard",
			"land.naia.charcard",
			"new-app",
		]);
	});

	it("applyAppBarOrder returns items in original order when savedOrder is empty", () => {
		const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
		expect(applyAppBarOrder(items, []).map((i) => i.id)).toEqual([
			"a",
			"b",
			"c",
		]);
	});

	it("applyAppBarOrder enforces default 1-2-3 rail order (ax-dashboard, explorer/workspace, app-store) when savedOrder is empty", () => {
		const itemsWithExplorer = [
			{ id: "app-store" },
			{ id: "land.naia.slides" },
			{ id: "explorer" },
			{ id: "ax-dashboard" },
			{ id: "land.naia.charcard" },
		];
		expect(applyAppBarOrder(itemsWithExplorer, []).map((i) => i.id)).toEqual([
			"ax-dashboard",
			"explorer",
			"app-store",
			"land.naia.slides",
			"land.naia.charcard",
		]);

		const itemsWithWorkspace = [
			{ id: "app-store" },
			{ id: "workspace" },
			{ id: "ax-dashboard" },
			{ id: "projects" },
		];
		expect(applyAppBarOrder(itemsWithWorkspace, []).map((i) => i.id)).toEqual([
			"ax-dashboard",
			"workspace",
			"app-store",
			"projects",
		]);
	});

	it("reorderAppBarIds moves fromId to toId position and is a no-op for invalid/same IDs", () => {
		expect(reorderAppBarIds(["a", "b", "c", "d"], "c", "a")).toEqual([
			"c",
			"a",
			"b",
			"d",
		]);
		expect(reorderAppBarIds(["a", "b", "c", "d"], "a", "c")).toEqual([
			"b",
			"c",
			"a",
			"d",
		]);
		expect(reorderAppBarIds(["a", "b", "c"], "b", "b")).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(reorderAppBarIds(["a", "b", "c"], "missing", "a")).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(reorderAppBarIds(["a", "b", "c"], "a", "missing")).toEqual([
			"a",
			"b",
			"c",
		]);
	});
});
