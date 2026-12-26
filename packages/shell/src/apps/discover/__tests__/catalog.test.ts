// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { publicLink, readCatalog } from "../catalog";

describe("Discover", () => {
	it("shows listed, released, localized apps only once, preserving price", () => {
		const row = {
			slug: "land.naia.test",
			visibility: "public",
			names: { ko: "앱" },
			creditPrice: 123,
		};
		const apps = [
			row,
			row,
			{ ...row, slug: "land.naia.later", comingSoon: true },
			{ ...row, slug: "land.naia.private", visibility: "private" },
			{ ...row, slug: "land.naia.en", locales: ["en"] },
		];
		expect(readCatalog({ apps }, true, "ko")).toMatchObject([
			{ id: row.slug, price: 123, title: "앱" },
		]);
	});
	it("shares canonical URLs only, without credentials or private input", () => {
		const item = { kind: "avatar" as const, id: "shw_abcd" };
		expect(publicLink(item, "ko", "http://localhost:1234/?token=no")).toBe(
			"https://www.naia.land/ko/naia-studio?item=avatar:shw_abcd&view=page",
		);
		expect(
			publicLink({ ...item, kind: "app" }, "ko", "https://dev.naia.land"),
		).toBe("https://dev.naia.land/ko/apps/shw_abcd");
		for (const id of [
			"../../../private",
			"ab?token=secret",
			"url#test",
			"a%2fb",
			"",
		])
			expect(publicLink({ ...item, id }, "ko", "")).toBe("");
	});
	it("uses the bundled Naia artwork and rejects untrusted media and private rows", () => {
		const row = {
			kind: "avatar",
			title: "나이아",
			isOfficial: true,
			id: "official-naia-default-avatar",
			thumbnailUrl: "/branding/old.webp",
		};
		const items = [
			row,
			{
				...row,
				id: "shw_n",
				isOfficial: false,
				thumbnailUrl: "https://private.invalid/img?token=x",
			},
			{ ...row, id: "shw_p", visibility: "private" },
		];
		const result = readCatalog({ items }, false, "ko");
		expect(result).toHaveLength(2);
		expect(result[0].bundle).toBe("naia");
		expect(result[0].thumbnail).toMatch(/nva\/naia\//);
		expect(result[1].thumbnail).toBeUndefined();
		expect(() => readCatalog({ error: true }, false, "ko")).toThrow();
	});
});

it("accepts public motion media only on its own backdrop route", () => {
	const row = {
		kind: "backdrop",
		title: "Lake",
		id: "shw_abc",
		previewVideoUrl: "/api/showcase/shw_abc/backdrop/media",
	};
	const parse = (entry: typeof row) =>
		readCatalog({ items: [entry] }, false, "ko")[0]?.motion;
	expect(parse(row)).toBe(row.previewVideoUrl);
	expect(parse({ ...row, kind: "avatar" })).toBeUndefined();
	expect(parse({ ...row, id: "shw_def" })).toBeUndefined();
	expect(
		parse({ ...row, previewVideoUrl: "https://example.org/video.mp4" }),
	).toBeUndefined();
	expect(
		parse({ ...row, previewVideoUrl: row.previewVideoUrl + "?private=1" }),
	).toBeUndefined();
});

it("maps all 5 official avatars including realistic Jina and Minho and attaches localFile/motion to official backdrops", () => {
	const items = [
		{
			kind: "avatar",
			id: "official-jina-original-avatar",
			title: "지나 실사 비서 아바타",
			isOfficial: true,
		},
		{
			kind: "avatar",
			id: "official-minho-original-avatar",
			title: "민호 실사 매니저 아바타",
			isOfficial: true,
		},
		{
			kind: "backdrop",
			id: "official-night-lounge-backdrop",
			title: "별빛 호수",
			isOfficial: true,
		},
		{
			kind: "backdrop",
			id: "official-autumn-office-backdrop",
			title: "가을 오피스",
			isOfficial: true,
		},
		{
			kind: "backdrop",
			id: "official-rainy-office-backdrop",
			title: "비 오는 스튜디오",
			isOfficial: true,
		},
		{
			kind: "backdrop",
			id: "official-sunset-terrace-backdrop",
			title: "하늘 정원",
			isOfficial: true,
		},
	];
	const parsed = readCatalog({ items }, false, "ko");
	expect(parsed).toHaveLength(6);
	expect(parsed[0]).toMatchObject({
		id: "official-jina-original-avatar",
		bundle: "jina",
		thumbnail: "/nva/jina/speech/neutral-head.png",
	});
	expect(parsed[1]).toMatchObject({
		id: "official-minho-original-avatar",
		bundle: "minho",
		thumbnail: "/nva/minho/speech/neutral-head.png",
	});
	expect(parsed[2]).toMatchObject({
		id: "official-night-lounge-backdrop",
		localFile: "naia-starlight-lake-live.mp4",
		motion: "/backgrounds/naia-starlight-lake-live.mp4",
	});
	expect(parsed[3]).toMatchObject({
		id: "official-autumn-office-backdrop",
		localFile: "naia-autumn-office-live.mp4",
		motion: "/backgrounds/naia-autumn-office-live.mp4",
	});
	expect(parsed[4]).toMatchObject({
		id: "official-rainy-office-backdrop",
		localFile: "naia-rainy-studio-live.mp4",
		motion: "/backgrounds/naia-rainy-studio-live.mp4",
	});
	expect(parsed[5]).toMatchObject({
		id: "official-sunset-terrace-backdrop",
		localFile: "naia-sky-garden-live.mp4",
		motion: "/backgrounds/naia-sky-garden-live.mp4",
	});
});
