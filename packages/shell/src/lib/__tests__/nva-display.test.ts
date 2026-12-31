import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocale } from "../i18n";
import {
	extractManifestDisplayName,
	getNvaLogicalBaseKey,
	resolveNvaDisplayEntries,
	resolveNvaDisplayLabel,
} from "../nva-display";
import {
	clearWebUploadedNvaManifestMetaCache,
	readWebUploadedNvaManifestMeta,
} from "../web-runtime/web-nva-archive";
import { createMemoryWebFs, setWebFsForTests } from "../web-runtime/web-fs";

/** Exact 13 sample entries from the CEO screenshot bug report. */
const CEO_SCREENSHOT_SAMPLES = [
	"naia",
	"jina",
	"jina-anime",
	"minho",
	"minho-anime",
	"naia-org.nva",
	"showcase-shw_984cd62f092a.nva",
	"shw-theme-official--0f6bce791e9f470e.nva",
	"shw-theme-official--31c68dc4cc85d8bd.nva",
	"shw-theme-official--4aa75f78e9235fc6___v205caad479b24680237444dcd919623a.nva",
	"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
	"shw-theme-official--4b35192d3fc78df5.nva",
	"shw-theme-official--791b5f9b36c7fdb1.nva",
] as const;

describe("nva-display", () => {
	beforeEach(async () => {
		await setLocale("ko");
		clearWebUploadedNvaManifestMetaCache();
	});

	afterEach(async () => {
		setWebFsForTests(null);
		clearWebUploadedNvaManifestMetaCache();
		await setLocale("ko");
	});

	it("formats and deduplicates all 13 CEO screenshot samples cleanly in Korean", () => {
		const entries = resolveNvaDisplayEntries(CEO_SCREENSHOT_SAMPLES, {
			selectedNvaModel: "naia",
		});

		// 13 raw entries -> 12 logical entries (4b35192d3fc78df5 deduped)
		expect(entries).toHaveLength(12);
		expect(entries.map((e) => e.label)).toEqual([
			"나이아",
			"지나",
			"지나 (애니)",
			"민호",
			"민호 (애니)",
			"Naia Org",
			"쇼케이스 아바타",
			"공식 테마 아바타 (0f6b)",
			"공식 테마 아바타 (31c6)",
			"공식 테마 아바타 (4aa7)",
			"공식 테마 아바타 (4b35)",
			"공식 테마 아바타 (791b)",
		]);

		// Every label and tooltip must be free of raw .nva, ___v<hex>, prefixes, and 16+ char hex hashes
		for (const entry of entries) {
			expect(entry.label).not.toMatch(/\.nva/i);
			expect(entry.label).not.toMatch(/___v[0-9a-f]+/i);
			expect(entry.label).not.toMatch(/[0-9a-f]{16,}/i);
			expect(entry.label).not.toMatch(/shw-theme-official--/i);
			expect(entry.label).not.toMatch(/showcase-shw_/i);
			expect(entry.tooltip).not.toMatch(/___v[0-9a-f]+/i);
			expect(entry.tooltip).not.toMatch(/[0-9a-f]{16,}/i);
		}

		// Unique display labels across the entire list
		expect(new Set(entries.map((e) => e.label)).size).toBe(entries.length);

		// Selected state and real persisted identifiers are preserved untouched
		expect(entries[0]).toMatchObject({
			value: "naia",
			isSelected: true,
		});
		const deduped4b35 = entries.find(
			(e) => e.baseKey === "shw-theme-official--4b35192d3fc78df5",
		);
		expect(deduped4b35?.value).toBe(
			"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
		);
		expect(deduped4b35?.groupValues).toEqual([
			"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
			"shw-theme-official--4b35192d3fc78df5.nva",
		]);
	});

	it("formats all 13 CEO screenshot samples cleanly in English", async () => {
		await setLocale("en");
		const entries = resolveNvaDisplayEntries(CEO_SCREENSHOT_SAMPLES, {
			selectedNvaModel: "jina-anime",
		});

		expect(entries).toHaveLength(12);
		expect(entries.map((e) => e.label)).toEqual([
			"Naia",
			"Jina",
			"Jina (Anime)",
			"Minho",
			"Minho (Anime)",
			"Naia Org",
			"Showcase Avatar",
			"Official Theme Avatar (0f6b)",
			"Official Theme Avatar (31c6)",
			"Official Theme Avatar (4aa7)",
			"Official Theme Avatar (4b35)",
			"Official Theme Avatar (791b)",
		]);
		expect(entries.find((e) => e.value === "jina-anime")?.isSelected).toBe(true);
	});

	it("dedupes 4b35192d3fc78df5 preferring selected entry over versioned, and versioned over unversioned regardless of order", () => {
		const unversioned = "shw-theme-official--4b35192d3fc78df5.nva";
		const versioned =
			"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva";

		// Unversioned first, neither selected -> prefers versioned
		const noneSelected = resolveNvaDisplayEntries([unversioned, versioned], {
			selectedNvaModel: "naia",
		});
		expect(noneSelected).toHaveLength(1);
		expect(noneSelected[0]).toMatchObject({
			value: versioned,
			isSelected: false,
			label: "공식 테마 아바타",
		});

		// Unversioned selected -> prefers unversioned stored identifier
		const unversionedSelected = resolveNvaDisplayEntries(
			[versioned, unversioned],
			{ selectedNvaModel: unversioned },
		);
		expect(unversionedSelected).toHaveLength(1);
		expect(unversionedSelected[0]).toMatchObject({
			value: unversioned,
			isSelected: true,
		});

		// Full OPFS path matching unversioned -> still selects unversioned
		const opfsSelected = resolveNvaDisplayEntries([versioned, unversioned], {
			selectedNvaModel: `opfs://naia-adk/naia-settings/nva-files/${unversioned}`,
		});
		expect(opfsSelected).toHaveLength(1);
		expect(opfsSelected[0]).toMatchObject({
			value: unversioned,
			isSelected: true,
		});

		// Versioned selected -> prefers versioned stored identifier
		const versionedSelected = resolveNvaDisplayEntries(
			[unversioned, versioned],
			{ selectedNvaModel: versioned },
		);
		expect(versionedSelected).toHaveLength(1);
		expect(versionedSelected[0]).toMatchObject({
			value: versioned,
			isSelected: true,
		});
	});

	it("resolves Priority 1 metadata from manifest (including localized objects), characterThemes, characterCards, and showcaseCatalog", async () => {
		const entries = resolveNvaDisplayEntries(CEO_SCREENSHOT_SAMPLES, {
			selectedNvaModel: "shw-theme-official--4b35192d3fc78df5.nva",
			locale: "ko",
			manifests: {
				"naia-org.nva": {
					meta: {
						name: { ko: "나이아 오리지널", en: "Naia Original" },
						tagline: { ko: "오리지널 버전", en: "Original version" },
					},
				},
				"shw-theme-official--0f6bce791e9f470e.nva": {
					displayName: "별빛 바리스타",
				},
			},
			characterThemes: [
				{
					id: "theme-winter",
					name: "겨울 요정 루나",
					// Theme points to the versioned copy, while user selected the unversioned copy
					nvaModel:
						"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
				},
				{
					// Must NOT hijack bare built-in "jina" preset
					id: "kiosk-jina-theme",
					name: "지나 시연 테마",
					nvaModel: "jina",
				},
				{
					// Opaque theme name must be ignored
					id: "bad-name",
					name: "shw-theme-official--31c68dc4cc85d8bd.nva",
					nvaModel: "shw-theme-official--31c68dc4cc85d8bd.nva",
				},
			],
			characterCards: [
				{
					id: "card-showcase",
					name: "은하수 안내원",
					showcaseId: "shw_984cd62f092a",
				},
			],
			showcaseCatalog: [
				{
					id: "shw-theme-official--791b5f9b36c7fdb1",
					title: "사이버 네코",
				},
			],
		});

		const byKey = new Map(entries.map((e) => [e.baseKey, e]));
		expect(byKey.get("builtin:jina")?.label).toBe("지나");
		expect(byKey.get("naia-org")?.label).toBe("나이아 오리지널");
		expect(byKey.get("naia-org")?.tooltip).toBe("나이아 오리지널 — 오리지널 버전");
		expect(byKey.get("shw-theme-official--0f6bce791e9f470e")?.label).toBe(
			"별빛 바리스타",
		);
		expect(byKey.get("shw-theme-official--4b35192d3fc78df5")?.label).toBe(
			"겨울 요정 루나",
		);
		expect(byKey.get("shw-theme-official--4b35192d3fc78df5")?.value).toBe(
			"shw-theme-official--4b35192d3fc78df5.nva",
		);
		expect(byKey.get("showcase-shw_984cd62f092a")?.label).toBe("은하수 안내원");
		expect(byKey.get("shw-theme-official--791b5f9b36c7fdb1")?.label).toBe(
			"사이버 네코",
		);
		// Remaining 2 unnamed official themes still disambiguate cleanly
		expect(byKey.get("shw-theme-official--31c68dc4cc85d8bd")?.label).toBe(
			"공식 테마 아바타 (31c6)",
		);
		expect(byKey.get("shw-theme-official--4aa75f78e9235fc6")?.label).toBe(
			"공식 테마 아바타 (4aa7)",
		);

		// Verify English localization on manifest object
		expect(
			extractManifestDisplayName(
				{ meta: { name: { ko: "나이아 오리지널", en: "Naia Original" } } },
				"en",
			),
		).toBe("Naia Original");
	});

	it("disambiguates identical labels even when 4-char prefixes collide or manifest names match", () => {
		const entries = resolveNvaDisplayEntries(
			[
				"shw-theme-official--4b35aaaa11112222.nva",
				"shw-theme-official--4b35bbbb33334444.nva",
				"alpha-custom.nva",
				"beta-custom.nva",
			],
			{
				manifests: {
					"alpha-custom.nva": { name: "Luna" },
					"beta-custom.nva": { name: "Luna" },
				},
			},
		);

		expect(entries).toHaveLength(4);
		expect(new Set(entries.map((e) => e.label)).size).toBe(4);
		expect(entries[0].label).toMatch(/^공식 테마 아바타 \([0-9a-f]{4}\)$/);
		expect(entries[1].label).toMatch(/^공식 테마 아바타 \([0-9a-f]{4}\)$/);
		expect(entries[2].label).toBe("Luna (alph)");
		expect(entries[3].label).toBe("Luna (beta)");
	});

	it("keeps bare built-in preset distinct from user-uploaded <preset>.nva", () => {
		expect(getNvaLogicalBaseKey("naia")).toBe("builtin:naia");
		expect(getNvaLogicalBaseKey("naia.nva")).toBe("naia");

		const entries = resolveNvaDisplayEntries(["naia", "naia.nva"], {
			selectedNvaModel: "naia.nva",
		});
		expect(entries).toHaveLength(2);
		expect(entries[0]).toMatchObject({ value: "naia", isSelected: false });
		expect(entries[1]).toMatchObject({ value: "naia.nva", isSelected: true });
	});

	it("formats single label via resolveNvaDisplayLabel consistently with list context", () => {
		const label = resolveNvaDisplayLabel(
			"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
			{ entries: CEO_SCREENSHOT_SAMPLES },
		);
		expect(label).toBe("공식 테마 아바타 (4b35)");

		const singleWithoutList = resolveNvaDisplayLabel(
			"showcase-shw_984cd62f092a.nva",
		);
		expect(singleWithoutList).toBe("쇼케이스 아바타");
	});

	it("extracts manifest display metadata from OPFS .nva archives without decoding clips", async () => {
		const memFs = createMemoryWebFs();
		setWebFsForTests(memFs);

		const zipBytes = zipSync({
			"manifest.json": strToU8(
				JSON.stringify({
					nva_version: "0.2",
					meta: {
						name: "스튜디오 스타",
						tagline: "라이브 쇼케이스",
					},
				}),
			),
			"clips/idle.webm": new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
		});
		await memFs.writeBytes!(
			"naia-adk/naia-settings/nva-files/showcase-shw_984cd62f092a.nva",
			zipBytes,
		);
		await memFs.writeBytes!(
			"naia-adk/naia-settings/nva-files/broken.nva",
			new Uint8Array([1, 2, 3, 4]),
		);

		const meta = await readWebUploadedNvaManifestMeta(
			"showcase-shw_984cd62f092a.nva",
		);
		expect(meta?.meta?.name).toBe("스튜디오 스타");
		expect(meta?.meta?.tagline).toBe("라이브 쇼케이스");
		expect(await readWebUploadedNvaManifestMeta("broken.nva")).toBeNull();
		expect(await readWebUploadedNvaManifestMeta("missing.nva")).toBeNull();
		expect(await readWebUploadedNvaManifestMeta("naia")).toBeNull();
	});

	it("defines all 8 nva.* display keys non-empty across all 14 locales", async () => {
		const locales = [
			"ko",
			"en",
			"ja",
			"zh",
			"fr",
			"de",
			"ru",
			"es",
			"ar",
			"hi",
			"bn",
			"pt",
			"id",
			"vi",
		] as const;
		const keys = [
			"nva.preset.naia",
			"nva.preset.jina",
			"nva.preset.jinaAnime",
			"nva.preset.minho",
			"nva.preset.minhoAnime",
			"nva.fallback.officialTheme",
			"nva.fallback.showcase",
			"nva.fallback.custom",
		] as const;

		for (const locale of locales) {
			const mod = (await import(`../locales/${locale}.ts`)) as {
				default: Record<string, string | undefined>;
			};
			for (const key of keys) {
				expect(mod.default[key], `${locale} missing ${key}`).toBeTruthy();
			}
		}
	});
});
