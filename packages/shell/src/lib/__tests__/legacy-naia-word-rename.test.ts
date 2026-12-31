import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	localizeStoreProduct,
	normalizeGatewayStoreProduct,
	normalizeLegacyAppDisplayName,
	normalizePortalCatalogApp,
} from "../app-catalog";
import { loadInstalledApps } from "../app-loader";
import { appRegistry } from "../app-registry";

const { invokeMock } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => false,
	};
});

describe("legacy land.naia.office-rhwp display name normalization to Naia Word", () => {
	it("normalizes legacy Office names across locales for land.naia.office-rhwp only", () => {
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"ko",
				"나이아 오피스 (HWP)",
			),
		).toBe("나이아 워드");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"ko-KR",
				"Naia Office (HWP)",
			),
		).toBe("나이아 워드");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"en",
				"Naia Office (HWP)",
			),
		).toBe("Naia Word");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"ja",
				"Naia オフィス",
			),
		).toBe("Naia ワード");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"zh",
				"Naia 办公",
			),
		).toBe("Naia Word 文档");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"hi",
				"नाइया ऑफिस",
			),
		).toBe("Naia वर्ड");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"bn",
				"নাইয়া অফিস",
			),
		).toBe("Naia ওয়ার্ড");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.ieumoffice",
				"ko",
				"나이아 오피스 (HWP)",
			),
		).toBe("나이아 오피스 (HWP)");
		expect(
			normalizeLegacyAppDisplayName(
				"land.naia.office-rhwp",
				"ko",
				"Custom HWP Viewer",
			),
		).toBe("Custom HWP Viewer");
	});

	it("normalizes portal catalog entries and localizeStoreProduct output", () => {
		const entry = normalizePortalCatalogApp({
			id: "land.naia.office-rhwp",
			slug: "land.naia.office-rhwp",
			name: "나이아 오피스 (HWP)",
			nameKo: "나이아 오피스 (HWP)",
			nameEn: "Naia Office (HWP)",
			visibility: "public",
			version: "0.3.0",
		});
		expect(entry).not.toBeNull();
		expect(entry?.manifest.name).toBe("나이아 워드");
		expect(entry?.manifest.names?.ko).toBe("나이아 워드");
		expect(entry?.manifest.names?.en).toBe("Naia Word");
		expect(localizeStoreProduct(entry!, "ko").title).toBe("나이아 워드");
		expect(localizeStoreProduct(entry!, "en").title).toBe("Naia Word");
	});

	it("normalizes gateway store product entries", () => {
		const product = normalizeGatewayStoreProduct({
			app_id: "land.naia.office-rhwp",
			version: "0.3.0",
			price_credits: 0,
			manifest: {
				id: "land.naia.office-rhwp",
				name: "Naia Office (HWP)",
				names: {
					ko: "나이아 오피스 (HWP)",
					en: "Naia Office (HWP)",
				},
				version: "0.3.0",
			},
		});
		expect(product).not.toBeNull();
		expect(product?.manifest.name).toBe("Naia Word");
		expect(product?.manifest.names?.ko).toBe("나이아 워드");
		expect(product?.manifest.names?.en).toBe("Naia Word");
		expect(localizeStoreProduct(product!, "ko").title).toBe("나이아 워드");
		expect(localizeStoreProduct(product!, "en").title).toBe("Naia Word");
	});

	describe("installed manifest normalization in app-loader", () => {
		beforeEach(() => {
			invokeMock.mockReset();
			appRegistry.unregister("land.naia.office-rhwp");
		});

		it("rewrites previously installed legacy land.naia.office-rhwp manifests on load", async () => {
			invokeMock.mockImplementation(async (cmd: string) => {
				if (cmd === "app_list_installed") {
					return [
						{
							id: "land.naia.office-rhwp",
							name: "나이아 오피스 (HWP)",
							nameKo: "나이아 오피스 (HWP)",
							nameEn: "Naia Office (HWP)",
							names: {
								ko: "나이아 오피스 (HWP)",
								en: "Naia Office (HWP)",
							},
							version: "0.2.0",
							htmlEntry: "/tmp/office-rhwp/index.html",
						},
					];
				}
				return null;
			});

			await loadInstalledApps();

			const registered = appRegistry.get("land.naia.office-rhwp");
			expect(registered).toBeDefined();
			expect(registered?.name).toBe("나이아 워드");
			expect(registered?.names?.ko).toBe("나이아 워드");
			expect(registered?.names?.en).toBe("Naia Word");
		});
	});
});
