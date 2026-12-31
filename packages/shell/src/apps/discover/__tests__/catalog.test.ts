// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	clearAppStoreHelpCacheForTests,
	fetchAppStoreHelp,
} from "../app-store-help";
import {
	compareSemver,
	publicLink,
	readCatalog,
	resolveStoreCategory,
	resolveStoreTrailerUrl,
	sanitizeStoreAssetImageUrl,
	sanitizeStoreManualUrl,
	sanitizeStoreTrailerUrl,
} from "../catalog";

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

describe("App Store storefront parity sanitizers, metadata & semver", () => {
	it("resolves single, KO/EN split, and trailerUrls map trailers and rejects unsafe URLs", () => {
		const appId = "land.naia.llm-atlas";
		expect(
			resolveStoreTrailerUrl(
				{
					trailerUrl: `/api/apps/${appId}/trailer?version=v1.2.0&lang=ko`,
				},
				appId,
				"ko",
			),
		).toBe(`/api/apps/${appId}/trailer?version=v1.2.0&lang=ko`);

		expect(
			resolveStoreTrailerUrl(
				{
					trailerUrlKo: "/films/atlas-ko.mp4",
					trailerUrlEn: "/films/atlas-en.webm",
				},
				appId,
				"ko-KR",
			),
		).toBe("/films/atlas-ko.mp4");
		expect(
			resolveStoreTrailerUrl(
				{
					trailerUrlKo: "/films/atlas-ko.mp4",
					trailerUrlEn: "/films/atlas-en.webm",
				},
				appId,
				"en",
			),
		).toBe("/films/atlas-en.webm");

		expect(
			resolveStoreTrailerUrl(
				{
					trailerUrls: {
						ja: "/assets/apps/llm-atlas/trailer-ja.mp4",
						en: "https://stnaiapub83b29893.blob.core.windows.net/releases/apps/llm-atlas/trailer.mp4",
					},
				},
				appId,
				"ja",
			),
		).toBe("/assets/apps/llm-atlas/trailer-ja.mp4");

		for (const bad of [
			"javascript:alert(1)",
			"data:video/mp4;base64,AAAA",
			"blob:https://www.naia.land/abc",
			"http://www.naia.land/films/a.mp4",
			"https://evil.example/trailer.mp4",
			`/api/apps/land.naia.other/trailer`,
			`/api/apps/${appId}/trailer?token=secret`,
			`/api/apps/${appId}/trailer?version=1.0#frag`,
			"/films/../secret.mp4",
			"/assets/apps/atlas/trailer.mp4?x=1",
			"https://stnaiapub83b29893.blob.core.windows.net/releases/apps/../a.mp4",
		]) {
			expect(sanitizeStoreTrailerUrl(bad, appId)).toBeUndefined();
		}
	});

	it("sanitizes store screenshots and manual URLs fail-closed", () => {
		expect(sanitizeStoreAssetImageUrl("/assets/apps/llm-atlas/shot1.webp")).toBe(
			"/assets/apps/llm-atlas/shot1.webp",
		);
		expect(sanitizeStoreAssetImageUrl("/branding/hero.png")).toBe(
			"/branding/hero.png",
		);
		expect(
			sanitizeStoreAssetImageUrl(
				"https://stnaiapub83b29893.blob.core.windows.net/releases/apps/llm-atlas/1.0/s1.webp",
			),
		).toBe(
			"https://stnaiapub83b29893.blob.core.windows.net/releases/apps/llm-atlas/1.0/s1.webp",
		);
		for (const badImg of [
			"javascript:alert(1)",
			"https://evil.example/a.png",
			"/assets/apps/../secret.png",
			"/assets/apps/a.png?token=1",
			"https://stnaiapub83b29893.blob.core.windows.net/releases/apps/a.svg",
		]) {
			expect(sanitizeStoreAssetImageUrl(badImg)).toBeUndefined();
		}

		expect(
			sanitizeStoreManualUrl("https://www.naia.land/ko/manual/cloud-drive-sync"),
		).toBe("https://www.naia.land/ko/manual/cloud-drive-sync");
		expect(
			sanitizeStoreManualUrl("https://dev.naia.land/en/manual/llm-atlas"),
		).toBe("https://dev.naia.land/en/manual/llm-atlas");
		expect(sanitizeStoreManualUrl("/ko/manual/cloud-drive-sync")).toBe(
			"/ko/manual/cloud-drive-sync",
		);
		for (const badManual of [
			"javascript:alert(1)",
			"https://evil.example/ko/manual/a",
			"http://www.naia.land/ko/manual/a",
			"/ko/manual/../secret",
			"https://www.naia.land/ko/manual/../../etc",
		]) {
			expect(sanitizeStoreManualUrl(badManual)).toBeUndefined();
		}
	});

	it("extracts store metadata and resolves fallback categories in readCatalog", () => {
		expect(resolveStoreCategory("tool", "land.naia.llm-atlas")).toBe("tool");
		expect(resolveStoreCategory(undefined, "land.naia.llm-atlas")).toBe("edu");
		expect(resolveStoreCategory("invalid", "land.naia.cloud-drive-sync")).toBe(
			"tool",
		);
		expect(resolveStoreCategory(undefined, "land.naia.cafelua-tarot")).toBe(
			"ent",
		);
		expect(resolveStoreCategory(undefined, "land.naia.unknown")).toBeUndefined();

		const items = readCatalog(
			{
				apps: [
					{
						slug: "land.naia.llm-atlas",
						visibility: "public",
						version: "1.2.3",
						updatedAt: "2026-12-27T00:00:00Z",
						names: { ko: "LLM 아틀라스" },
						descriptions: { ko: "LLM 구조 학습 앱" },
						naiaDoes: "나이아가 개념을 쉽게 풀어줍니다.",
						tags: ["LLM", "AI", "LLM"],
						trailerUrl: "/api/apps/land.naia.llm-atlas/trailer?version=1.2.3",
						screenshots: [
							"/assets/apps/llm-atlas/1.webp",
							"/assets/apps/llm-atlas/1.webp",
							"https://evil.example/x.png",
						],
						manualUrl: "https://www.naia.land/ko/manual/llm-atlas",
					},
				],
			},
			true,
			"ko",
		);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			id: "land.naia.llm-atlas",
			version: "1.2.3",
			updatedAt: "2026-12-27T00:00:00Z",
			category: "edu",
			trailerUrl: "/api/apps/land.naia.llm-atlas/trailer?version=1.2.3",
			naiaDoes: "나이아가 개념을 쉽게 풀어줍니다.",
			tags: ["LLM", "AI"],
			screenshots: ["/assets/apps/llm-atlas/1.webp"],
			manualUrl: "https://www.naia.land/ko/manual/llm-atlas",
		});
	});

	it("compares semver strings cleanly", () => {
		expect(compareSemver("1.0.0", "1.0.1")).toBeGreaterThan(0);
		expect(compareSemver("v0.9.5", "1.0.0")).toBeGreaterThan(0);
		expect(compareSemver("1.2.0", "1.2.0")).toBe(0);
		expect(compareSemver("1.2.0-beta.1", "1.2.0")).toBe(0);
		expect(compareSemver("2.0.0", "1.9.9")).toBeLessThan(0);
		expect(compareSemver(undefined, "1.0.0")).toBe(0);
		expect(compareSemver("bad", "1.0.0")).toBe(0);
	});

	it("accepts hosted-apps preview thumbnails, rejects %2e%2e traversal, and deduplicates tags case-insensitively", () => {
		const previewUrl =
			"https://dev.naia.land/app/hosted-apps/lab.ludex.yeoul-madi-studio/preview.png";
		expect(
			sanitizeStoreAssetImageUrl(previewUrl, "lab.ludex.yeoul-madi-studio"),
		).toBe(previewUrl);
		expect(
			sanitizeStoreAssetImageUrl(
				"/app/hosted-apps/lab.ludex.yeoul-madi-studio/preview.webp",
				"lab.ludex.yeoul-madi-studio",
			),
		).toBe("/app/hosted-apps/lab.ludex.yeoul-madi-studio/preview.webp");
		expect(
			sanitizeStoreAssetImageUrl(previewUrl, "land.naia.other-app"),
		).toBeUndefined();
		expect(
			sanitizeStoreAssetImageUrl(
				"https://dev.naia.land/app/hosted-apps/lab.ludex.yeoul-madi-studio/%2e%2e/secret.png",
				"lab.ludex.yeoul-madi-studio",
			),
		).toBeUndefined();
		expect(
			sanitizeStoreManualUrl("https://dev.naia.land/ko/manual/%2e%2e/secret"),
		).toBeUndefined();

		const items = readCatalog(
			{
				apps: [
					{
						slug: "lab.ludex.yeoul-madi-studio",
						visibility: "public",
						version: "0.1.0",
						names: { ko: "여울 마디 3D 스튜디오" },
						thumbnailUrl: previewUrl,
						tags: ["3D", "avatar", "Avatar", "3d"],
					},
				],
			},
			true,
			"ko",
		);
		expect(items).toHaveLength(1);
		expect(items[0].thumbnail).toBe(previewUrl);
		expect(items[0].tags).toEqual(["3D", "avatar"]);
	});

	it("does not negative-cache transient 5xx or 429 responses in fetchAppStoreHelp", async () => {
		clearAppStoreHelpCacheForTests();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
			.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }))
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						appId: "lab.ludex.yeoul-madi-studio",
						tags: ["3D"],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
			);
		vi.stubGlobal("fetch", fetchMock);
		try {
			expect(
				await fetchAppStoreHelp("lab.ludex.yeoul-madi-studio", "ko"),
			).toBeNull();
			expect(
				await fetchAppStoreHelp("lab.ludex.yeoul-madi-studio", "ko"),
			).toBeNull();
			const ok = await fetchAppStoreHelp("lab.ludex.yeoul-madi-studio", "ko");
			expect(ok?.appId).toBe("lab.ludex.yeoul-madi-studio");
			expect(fetchMock).toHaveBeenCalledTimes(3);
		} finally {
			clearAppStoreHelpCacheForTests();
			vi.unstubAllGlobals();
		}
	});
});
