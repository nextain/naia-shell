import { describe, expect, it } from "vitest";
import ar from "../locales/ar";
import bn from "../locales/bn";
import de from "../locales/de";
import en from "../locales/en";
import es from "../locales/es";
import fr from "../locales/fr";
import hi from "../locales/hi";
import id from "../locales/id";
import ja from "../locales/ja";
import ko from "../locales/ko";
import pt from "../locales/pt";
import ru from "../locales/ru";
import vi from "../locales/vi";
import zh from "../locales/zh";

/**
 * 로그인 유도 시트(`/app` 비로그인)와 실제 로그인 화면(Google 단독) 사이
 * 문구 불일치 회귀 방지.
 *
 * 실측: 시트 버튼이 두 로그인 수단을 함께 안내했지만 로그인 화면에는 Google
 * 버튼만 있었다. 시트의 로그인 수단은 Google 단독이어야 한다.
 */
const TABLES = {
	ar,
	bn,
	de,
	en,
	es,
	fr,
	hi,
	id,
	ja,
	ko,
	pt,
	ru,
	vi,
	zh,
} as const;
const LOCALES = Object.keys(TABLES) as (keyof typeof TABLES)[];

describe("login prompt offers Google-only sign-in", () => {
	it("14개 로케일 전수의 loginCta에 Discord가 없고 Google이 포함된다", () => {
		expect(LOCALES).toHaveLength(14);
		for (const locale of LOCALES) {
			const cta = TABLES[locale]["loginPrompt.loginCta"] as string;
			expect(cta, `${locale}.loginPrompt.loginCta`).toContain("Google");
			expect(cta, `${locale}.loginPrompt.loginCta`).not.toMatch(/discord/i);
		}
	});

	it("ko/en loginCta는 핀 문구와 글자까지 같다", () => {
		expect(ko["loginPrompt.loginCta"]).toBe("Naia 로그인 (Google)");
		expect(en["loginPrompt.loginCta"]).toBe("Sign in to Naia (Google)");
	});

	it("14개 로케일 전수의 reasonAccount에 Discord 로그인 안내가 없다", () => {
		for (const locale of LOCALES) {
			const reason = TABLES[locale]["loginPrompt.reasonAccount"] as string;
			expect(reason, `${locale}.loginPrompt.reasonAccount`).toContain("Google");
			expect(reason, `${locale}.loginPrompt.reasonAccount`).not.toMatch(
				/discord/i,
			);
		}
	});

	it("ko/en reasonAccount는 핀 문구와 글자까지 같다", () => {
		expect(ko["loginPrompt.reasonAccount"]).toBe(
			"Google 계정으로 5초 만에 시작할 수 있어요.",
		);
		expect(en["loginPrompt.reasonAccount"]).toBe(
			"Sign in with Google in seconds.",
		);
	});

	it("런타임 경로(setLocale/t)에서도 ko/en loginCta가 Google 단독이다", async () => {
		const { setLocale, t } = await import("../i18n");
		await setLocale("ko");
		expect(t("loginPrompt.loginCta")).toBe("Naia 로그인 (Google)");
		await setLocale("en");
		expect(t("loginPrompt.loginCta")).toBe("Sign in to Naia (Google)");
		await setLocale("ko");
	});
});
