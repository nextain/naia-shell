import { afterEach, describe, expect, it } from "vitest";
import { type Locale, setLocale, t } from "../i18n";

const ALL_LOCALES: readonly Locale[] = [
	"ko",
	"en",
	"ja",
	"zh",
	"ar",
	"bn",
	"de",
	"es",
	"fr",
	"hi",
	"id",
	"pt",
	"ru",
	"vi",
];

describe("widget.home i18n coverage", () => {
	afterEach(async () => {
		await setLocale("ko");
	});

	it("defines a non-empty widget.home translation in all 14 locales", async () => {
		for (const locale of ALL_LOCALES) {
			const mod = (await import(`../locales/${locale}.ts`)) as {
				default: Record<string, string | undefined>;
			};
			const raw = mod.default["widget.home"];
			expect(raw, `${locale} missing widget.home`).toBeTruthy();
			expect(raw).not.toBe("widget.home");

			await setLocale(locale);
			const translated = t("widget.home");
			expect(translated, `${locale} t("widget.home") empty`).toBeTruthy();
			expect(translated).not.toBe("widget.home");
			expect(translated).toBe(raw);
		}
	});
});
