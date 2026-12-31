import { expect, test } from "@playwright/test";

test.skip(process.env.NAIA_E2E_WEB !== "1", "requires the web shell");
if (process.env.NAIA_E2E_BROWSER_CHANNEL) test.use({ channel: process.env.NAIA_E2E_BROWSER_CHANNEL });

for (const width of [390, 820, 1366]) {
	test.describe("UC-WEB-LAKE-1219 at " + width, () => {
		test.use({
			viewport: { width, height: width === 820 ? 1180 : 844 },
			locale: "ko-KR", reducedMotion: "no-preference", serviceWorkers: "block",
			isMobile: width <= 820, hasTouch: width <= 820,
		});
		test("uses the live lake on first launch and advances frames", async ({ page }) => {
			const lake: number[] = [];
			page.on("response", (response) => {
				if (new URL(response.url()).pathname.endsWith("/backgrounds/naia-starlight-lake-live.mp4")) {
					lake.push(response.status());
				}
			});
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			const video = page.locator("video.app-bg-video:visible").first();
			await expect(video).toBeVisible();
			await expect.poll(() => lake.some((s) => s === 200 || s === 206)).toBe(true);
			const position = () => video.evaluate((el: HTMLVideoElement) =>
				el.muted && el.playsInline && el.loop && !el.paused && el.readyState >= 2 ? el.currentTime : -1);
			await expect.poll(position).toBeGreaterThanOrEqual(0);
			const start = await position();
			await expect.poll(async () => {
				const t = await position();
				return t >= 0 && Math.abs(t - start) > 0.25;
			}).toBe(true);
			if (width === 390) {
				await expect(page.locator(".web-mobile-sheet-handle")).toHaveAccessibleName(/대화/);
			}
		});
	});
}
