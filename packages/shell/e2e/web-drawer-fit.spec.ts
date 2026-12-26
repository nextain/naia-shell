import { expect, test } from "@playwright/test";

test.skip(process.env.NAIA_E2E_WEB !== "1", "requires the web shell");
if (process.env.NAIA_E2E_BROWSER_CHANNEL) test.use({ channel: process.env.NAIA_E2E_BROWSER_CHANNEL });

for (const width of [390, 820, 1366]) {
	test.describe("UC-WEB-DRAWER-1219 " + width, () => {
		test.use({
			viewport: { width, height: width === 820 ? 1180 : 844 },
			locale: "ko-KR", hasTouch: width < 1000, isMobile: width < 1000,
			serviceWorkers: "block", reducedMotion: "reduce",
		});
		test("keeps the last app and its title reachable with large text", async ({ page }) => {
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			const trigger = page.locator('[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible').first();
			await trigger.click();
			const dialog = page.getByTestId("web-home-apps-dialog");
			await expect(dialog).toBeVisible();
			await dialog.evaluate((node) => node.style.setProperty("--ui-font-scale", "1.5"));
			const apps = dialog.locator(".web-home-dialog-open:visible");
			await expect(apps.first()).toBeVisible();
			await apps.last().scrollIntoViewIfNeeded();
			await expect(apps.last()).toBeInViewport({ ratio: 0.9 });
			const unusable = await apps.evaluateAll((nodes) => nodes.filter((el) => {
				const { width, height } = el.getBoundingClientRect();
				return width < 44 || height < 44 || el.scrollWidth > el.clientWidth + 1 ||
					el.scrollHeight > el.clientHeight + 1;
			}).map((el) => el.getAttribute("data-testid")));
			expect(unusable).toEqual([]);
			await page.keyboard.press("Escape");
			await expect(trigger).toBeFocused();
		});

		test("settings fit without horizontal clipping in both color modes", async ({ page }) => {
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			await page.locator('[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible').first().click();
			await page.getByTestId("web-home-dialog-open-settings").click();
			await page.locator('[data-settings-tab="display"]:visible').first().click();
			const light = page.getByTestId("appearance-espresso");
			await expect(light).toBeVisible();
			for (const change of [false, true]) {
				if (change) await light.click();
				const fields = page.locator(".settings-background-variants button:visible, .settings-segmented__option:visible");
				await expect(fields.first()).toBeVisible();
				expect(await fields.evaluateAll((buttons) => buttons.filter((b) =>
					b.getBoundingClientRect().height < 44 || b.scrollWidth > b.clientWidth + 1).length)).toBe(0);
				expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
			}
		});

		test("the compact music widget stays usable after moving it right and reloading", async ({ page }) => {
			const drawer = page.locator('[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible').first();
			const widget = page.locator('[data-testid="mobile-music-widget"]:visible,[data-testid="music-widget"]:visible').first();
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			await expect(widget).toBeVisible();
			const initial = await widget.boundingBox();
			await drawer.click();
			await page.getByTestId("web-home-dialog-open-settings").click();
			await page.locator('[data-settings-tab="display"]:visible').first().click();
			await page.getByTestId("settings-widgets").click();
			await page.getByTestId("widget-small").click();
			await page.getByTestId("widget-right").click();
			await page.getByTestId("settings-close-btn").click();
			await page.reload({ waitUntil: "domcontentloaded" });
			await expect(drawer).toBeVisible();
			await expect(widget).toBeVisible({ timeout: 10000 });
			const rect = await widget.boundingBox();
			expect(rect?.width).toBeGreaterThanOrEqual(44);
			expect(rect?.height).toBeGreaterThanOrEqual(44);
			expect(rect?.x).toBeGreaterThan(initial!.x);
			await widget.click();
			await expect(page.locator(".music-app-screen:visible, .bgm-yt-app:not(.bgm-yt-app--hidden):visible").first()).toBeVisible();
		});
	});
}
