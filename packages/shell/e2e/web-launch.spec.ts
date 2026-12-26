import { expect, test } from "@playwright/test";

test.skip(process.env.NAIA_E2E_WEB !== "1", "web only");
if (process.env.NAIA_E2E_BROWSER_CHANNEL)
	test.use({ channel: process.env.NAIA_E2E_BROWSER_CHANNEL });
for (const width of [360, 390, 820, 1366]) {
	test.describe(`UC-WEB-LAUNCH-1219 ${width}`, () => {
		test.use({
			viewport: { width, height: width === 820 ? 1180 : 844 },
			hasTouch: width < 1000,
			isMobile: width < 1000,
			locale: "ko-KR",
			serviceWorkers: "block",
			reducedMotion: "reduce",
		});
		test("clock, weather consent, notifications and store", async ({
			page,
		}) => {
			let attempts = 0;
			await page.route("**/api.open-meteo.com/**", async (route) => {
				attempts++;
				await route.abort();
			});
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", {
				waitUntil: "domcontentloaded",
			});
			const action = (name: string) =>
				page
					.locator(`[data-track-id="web.widget-bar.${name}"]:visible`)
					.first();
			const modal = page.getByTestId("web-quick-dialog");
			for (const which of ["weather", "notifications"]) {
				const trigger = action(which);
				await trigger.click();
				await expect(modal).toBeInViewport({ ratio: 0.99 });
				expect(
					await modal.evaluate((e) => e.scrollWidth - e.clientWidth),
				).toBeLessThanOrEqual(1);
				await page.keyboard.press("Escape");
				await expect(modal).toHaveCount(0);
				await expect(trigger).toBeFocused();
			}
			expect(attempts).toBe(0);
			await action("clock").click();
			const clock = page.getByTestId("clock-app");
			await expect(clock).toBeVisible();
			const time = clock.locator("time");
			const before = await time.innerText();
			await expect(time).not.toHaveText(before);
			await clock.locator('[data-track-id="web.clock.toggle"]').click();
			await expect(clock.locator("output")).not.toHaveText("00:00.0");
			await clock.locator('[data-track-id="web.clock.reset"]').click();
			await expect(clock.locator("output")).toHaveText("00:00.0");
			await clock.locator('[data-track-id="web.clock.close"]').click();
			const drawer = page
				.locator(
					'[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible',
				)
				.first();
			await drawer.click();
			await expect(
				page.getByTestId("web-home-dialog-open-clock"),
			).toContainText("시계");
			await expect(
				page.getByTestId("web-home-install-more"),
			).toHaveCount(0);
			await page
				.getByTestId("web-home-dialog-open-web-home-action:store")
				.click();
			await expect(page.getByTestId("app-store")).toBeVisible();
			await expect(
				page.getByTestId("web-home-apps-dialog"),
			).toHaveCount(0);
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - innerWidth,
				),
			).toBeLessThanOrEqual(1);
		});
	});
}

test.describe("Arabic clock", () => {
	test.use({
		locale: "ar",
		viewport: { width: 390, height: 844 },
		serviceWorkers: "block",
	});
	test("reads labels right to left and keeps time in number order", async ({
		page,
	}) => {
		await page.goto(process.env.NAIA_E2E_ENTRY || "/", {
			waitUntil: "domcontentloaded",
		});
		await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
		await page
			.locator('[data-track-id="web.widget-bar.clock"]:visible')
			.first()
			.click();
		await expect(page.getByTestId("clock-app").locator("time")).toHaveAttribute(
			"dir",
			"ltr",
		);
	});
});
