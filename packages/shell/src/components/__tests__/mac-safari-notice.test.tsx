import { describe, expect, it } from "vitest";
import { isMacSafari, isSafariBrowser } from "../MacSafariNotice";

const safari =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
const iPhoneSafari =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";
const iPadMobileSafari =
	"Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";
const iPodSafari =
	"Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1";
const iOSWebKitSafari =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1";
const iOSWebView =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const chrome =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const info = (
	userAgent: string,
	platform = "MacIntel",
	maxTouchPoints = 0,
) => ({ userAgent, platform, maxTouchPoints });

describe("Mac Safari notice browser detection", () => {
	it("accepts desktop Safari and excludes other browsers and iPad desktop mode", () => {
		expect(isMacSafari(info(safari))).toBe(true);
		for (const ua of [
			chrome,
			`${chrome} Edg/130.0.0.0`,
			`${chrome} OPR/1.0`,
			safari.replace("Version/17.6", "Version/17.6 Chrome/130"),
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0",
			safari.replace("Macintosh", "iPhone"),
		]) {
			expect(isMacSafari(info(ua))).toBe(false);
		}
		expect(isMacSafari(info(safari, "MacIntel", 5))).toBe(false);
		expect(isMacSafari(info(safari, "Win32"))).toBe(false);
	});
});

describe("isSafariBrowser detection", () => {
	it("accepts macOS, iPadOS, and iOS Safari", () => {
		expect(isSafariBrowser(info(safari, "MacIntel", 0))).toBe(true);
		expect(isSafariBrowser(info(safari, "MacIntel", 5))).toBe(true);
		expect(isSafariBrowser(info(iPadMobileSafari, "iPad", 5))).toBe(true);
		expect(isSafariBrowser(info(iPhoneSafari, "iPhone", 5))).toBe(true);
		expect(isSafariBrowser(info(iPodSafari, "iPod", 5))).toBe(true);
		expect(isSafariBrowser(info(iOSWebKitSafari, "iPhone", 5))).toBe(true);
	});

	it("excludes non-Safari browsers, WebViews, and non-Apple platforms", () => {
		const nonSafari: Array<[string, string, number]> = [
			[chrome, "MacIntel", 0],
			[
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1",
				"iPhone",
				5,
			],
			[`${chrome} Edg/130.0.0.0`, "MacIntel", 0],
			[
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/130.0.2849.68 Mobile/15E148 Safari/605.1.15",
				"iPhone",
				5,
			],
			[
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0",
				"MacIntel",
				0,
			],
			[
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15",
				"iPhone",
				5,
			],
			[`${chrome} OPR/114.0.0.0`, "MacIntel", 0],
			[safari.replace("Safari/", "Opera/9.80 Safari/"), "MacIntel", 0],
			[safari.replace("Safari/", "Vivaldi/6.9 Safari/"), "MacIntel", 0],
			[safari.replace("Safari/", "Brave/1.70 Safari/"), "MacIntel", 0],
			[safari.replace("Safari/", "DuckDuckGo/7 Safari/"), "MacIntel", 0],
			[safari.replace("Safari/", "SamsungBrowser/25.0 Safari/"), "MacIntel", 0],
			[safari.replace("Safari/", "Whale/3.28 Safari/"), "MacIntel", 0],
			[iOSWebView, "iPhone", 5],
			[safari, "Win32", 0],
		];
		for (const [ua, platform, touch] of nonSafari) {
			expect(isSafariBrowser(info(ua, platform, touch))).toBe(false);
		}
	});
});
