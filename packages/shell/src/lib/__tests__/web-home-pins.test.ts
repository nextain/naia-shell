import { describe, expect, it } from "vitest";
import {
	WEB_HOME_ACTION_MUSIC,
	WEB_HOME_ACTION_STORE,
	WEB_HOME_DEFAULT_PINS,
	isWebHomeSuggestedApp,
	readStoredWebHomePins,
	readWebHomePins,
	resolveWebHomePins,
	toggleWebHomePin,
	writeWebHomePins,
} from "../web-home-pins";

function memoryStorage(initial: Record<string, string> = {}): Storage {
	const data = new Map(Object.entries(initial));
	return {
		get length() {
			return data.size;
		},
		clear: () => data.clear(),
		getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
		key: (index: number) => [...data.keys()][index] ?? null,
		removeItem: (key: string) => {
			data.delete(key);
		},
		setItem: (key: string, value: string) => {
			data.set(key, value);
		},
	};
}

describe("web-home-pins", () => {
	it("기본 고정은 실제 열기 경로만 둔다", () => {
		expect([...WEB_HOME_DEFAULT_PINS]).toEqual([
			"schedule",
			"projects",
			"workspace",
			"local-bridge",
			"settings",
			WEB_HOME_ACTION_STORE,
			WEB_HOME_ACTION_MUSIC,
		]);
	});

	it("개발 전용과 출시 예정은 기본·추천에서 뺀다", () => {
		expect(isWebHomeSuggestedApp("ax-dashboard")).toBe(false);
		expect(isWebHomeSuggestedApp("land.naia.ieumoffice")).toBe(false);
		expect(isWebHomeSuggestedApp("ieumoffice")).toBe(false);
		expect(isWebHomeSuggestedApp("land.naia.blackjack")).toBe(false);
		expect(isWebHomeSuggestedApp("blackjack")).toBe(false);
		expect(isWebHomeSuggestedApp("land.naia.nts-edu-helper")).toBe(false);
		expect(isWebHomeSuggestedApp("nts-edu-helper")).toBe(false);
		expect(isWebHomeSuggestedApp("workspace")).toBe(true);
		expect(isWebHomeSuggestedApp("land.naia.charcard")).toBe(true);
		for (const pin of WEB_HOME_DEFAULT_PINS) {
			expect(isWebHomeSuggestedApp(pin)).toBe(true);
		}
	});

	it("저장값이 없으면 기본 고정을 쓴다", () => {
		expect(
			resolveWebHomePins(null, new Set(["schedule", "projects", "workspace", "local-bridge", "land.naia.charcard", "settings"])),
		).toEqual([...WEB_HOME_DEFAULT_PINS]);
	});

	it("등록되지 않은 설치 앱 id는 빼고 특수 동작은 둔다", () => {
		expect(
			resolveWebHomePins(
				["workspace", "gone.app", WEB_HOME_ACTION_MUSIC],
				new Set(["workspace"]),
			),
		).toEqual(["workspace", WEB_HOME_ACTION_MUSIC]);
	});

	it("고정 토글은 빼고 더한다", () => {
		expect(toggleWebHomePin(["a", "b"], "b")).toEqual(["a"]);
		expect(toggleWebHomePin(["a"], "b")).toEqual(["a", "b"]);
		expect(toggleWebHomePin(["a", "a", "b"], "a")).toEqual(["b"]);
	});

	it("저장·읽기가 왕복한다", () => {
		const storage = memoryStorage();
		writeWebHomePins(["workspace", WEB_HOME_ACTION_STORE], storage);
		expect(readWebHomePins(storage)).toEqual(["workspace", WEB_HOME_ACTION_STORE]);
	});

	it("키 없음·깨짐은 null이라 기본 고정을 쓰고, 빈 저장은 그대로 둔다", () => {
		expect(readStoredWebHomePins(memoryStorage())).toBeNull();
		expect(
			readStoredWebHomePins(memoryStorage({ "naia-web-home-pins": "{broken" })),
		).toBeNull();
		const emptied = memoryStorage();
		writeWebHomePins([], emptied);
		expect(readStoredWebHomePins(emptied)).toEqual([]);
		expect(resolveWebHomePins([], new Set(["workspace"]))).toEqual([]);
	});

	it("깨진 저장소는 기본 고정을 쓰게 한다", () => {
		const storage = memoryStorage({ "naia-web-home-pins": "{broken" });
		expect(readWebHomePins(storage)).toEqual([]);
		expect(
			resolveWebHomePins(readStoredWebHomePins(storage), new Set(["workspace"])),
		).toEqual(["workspace", WEB_HOME_ACTION_STORE, WEB_HOME_ACTION_MUSIC]);
	});

	it("읽기 실패해도 쓰기는 조용히 넘긴다", () => {
		const failing: Storage = {
			...memoryStorage(),
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
		};
		expect(readWebHomePins(failing)).toEqual([]);
		expect(() =>
			writeWebHomePins(["workspace"], failing),
		).not.toThrow();
	});
});
