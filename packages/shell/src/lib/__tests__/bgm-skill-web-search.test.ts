// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({
	emit: vi.fn().mockResolvedValue(undefined),
}));

import {
	executeBgmSkill,
	searchWebYoutubeCatalog,
	searchWebYoutubeLive,
} from "../bgm-skill";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("searchWebYoutubeLive — web mode live /api/yt/search with catalog fallback", () => {
	it("returns live /api/yt/search results instead of the offline catalog on HTTP 200", async () => {
		const liveResults = [
			{
				id: "liveApoth01",
				title: "약사의 혼잣말 OST 재즈 편곡",
				thumbnail: "https://i.ytimg.com/vi/liveApoth01/hqdefault.jpg",
				duration: "3:42",
				channel: "Anime Jazz Studio",
			},
			{
				id: "liveApoth02",
				title: "Apothecary Diaries Jazz Cover",
			},
		];
		const fetchImpl = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ results: liveResults }),
		} as unknown as Response);

		const results = await searchWebYoutubeLive(
			"약사의 혼잣말 재즈",
			fetchImpl as unknown as typeof fetch,
		);

		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [calledUrl, calledInit] = fetchImpl.mock.calls[0] as [
			string,
			RequestInit | undefined,
		];
		expect(calledUrl).toBe(
			`/api/yt/search?q=${encodeURIComponent("약사의 혼잣말 재즈")}&max=12`,
		);
		expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
		expect(results).toEqual([
			{
				id: "liveApoth01",
				title: "약사의 혼잣말 OST 재즈 편곡",
				thumbnail: "https://i.ytimg.com/vi/liveApoth01/hqdefault.jpg",
				duration: "3:42",
				channel: "Anime Jazz Studio",
			},
			{
				id: "liveApoth02",
				title: "Apothecary Diaries Jazz Cover",
				thumbnail: "https://i.ytimg.com/vi/liveApoth02/hqdefault.jpg",
				duration: "",
				channel: "",
			},
		]);
	});

	it("handles direct YouTube URL/ID immediately via searchWebYoutubeCatalog without fetching", async () => {
		const fetchImpl = vi.fn();

		const byUrl = await searchWebYoutubeLive(
			"https://www.youtube.com/watch?v=dQw4w9WgXcQ",
			fetchImpl as unknown as typeof fetch,
		);
		const byId = await searchWebYoutubeLive(
			"dQw4w9WgXcQ",
			fetchImpl as unknown as typeof fetch,
		);

		expect(fetchImpl).not.toHaveBeenCalled();
		expect(byUrl[0].title).not.toMatch(/YouTube|유튜브/i);
		expect(byUrl[0].channel).toBe("");
		expect(byUrl).toEqual(
			searchWebYoutubeCatalog("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
		);
		expect(byId).toEqual(searchWebYoutubeCatalog("dQw4w9WgXcQ"));
	});

	it("returns empty array for blank queries without fetching", async () => {
		const fetchImpl = vi.fn();

		const results = await searchWebYoutubeLive(
			"   ",
			fetchImpl as unknown as typeof fetch,
		);

		expect(fetchImpl).not.toHaveBeenCalled();
		expect(results).toEqual([]);
	});

	it("falls back to searchWebYoutubeCatalog on network error", async () => {
		const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));

		const results = await searchWebYoutubeLive(
			"lofi chill",
			fetchImpl as unknown as typeof fetch,
		);

		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(results).toEqual(searchWebYoutubeCatalog("lofi chill"));
	});

	it("falls back to searchWebYoutubeCatalog on HTTP 500", async () => {
		const fetchImpl = vi.fn().mockResolvedValue({
			ok: false,
			status: 500,
			json: async () => ({ error: "upstream error" }),
		} as unknown as Response);

		const results = await searchWebYoutubeLive(
			"jazz piano",
			fetchImpl as unknown as typeof fetch,
		);

		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(results).toEqual(searchWebYoutubeCatalog("jazz piano"));
	});

	it("falls back to searchWebYoutubeCatalog when /api/yt/search returns empty results", async () => {
		const fetchImpl = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ results: [] }),
		} as unknown as Response);

		const results = await searchWebYoutubeLive(
			"synthwave",
			fetchImpl as unknown as typeof fetch,
		);

		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(results).toEqual(searchWebYoutubeCatalog("synthwave"));
	});

	it("aborts and falls back to searchWebYoutubeCatalog when request times out", async () => {
		let aborted = false;
		const fetchImpl = vi.fn().mockImplementation(
			(_url: string, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						aborted = true;
						reject(new DOMException("Aborted", "AbortError"));
					});
				}),
		);

		const results = await searchWebYoutubeLive(
			"classical study",
			fetchImpl as unknown as typeof fetch,
			25,
		);

		expect(aborted).toBe(true);
		expect(results).toEqual(searchWebYoutubeCatalog("classical study"));
	});

	it("wires sidecarSearch in web mode to live /api/yt/search via executeBgmSkill", async () => {
		vi.stubEnv("MODE", "web");
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({
				results: [
					{
						id: "webLive9999",
						title: "약사의 혼잣말 재즈 피아노",
						thumbnail: "https://i.ytimg.com/vi/webLive9999/hqdefault.jpg",
						duration: "3:30",
						channel: "Jazz Anime",
					},
				],
			}),
		} as unknown as Response);

		const rawOutcome = await executeBgmSkill({
			action: "play",
			query: "약사의 혼잣말 재즈",
		});
		const parsed = JSON.parse(rawOutcome) as { ok?: boolean };

		expect(fetchSpy).toHaveBeenCalledWith(
			`/api/yt/search?q=${encodeURIComponent("약사의 혼잣말 재즈")}&max=12`,
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
		expect(parsed.ok).toBe(true);
		expect(rawOutcome).toContain("약사의 혼잣말 재즈 피아노");
		expect(rawOutcome).toContain("webLive9999");
	});
});
