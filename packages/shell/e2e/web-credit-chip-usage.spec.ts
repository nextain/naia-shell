import { expect, test } from "@playwright/test";
import { openWebShellWithBgm } from "./helpers/web-bgm";

test.skip(process.env.NAIA_E2E_WEB !== "1", "requires the web runtime");

const cors = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "content-type,x-anyllm-key,authorization",
	"access-control-allow-methods": "GET,POST,OPTIONS",
};

test.describe("credit chip opens usage (1280)", () => {
	test.setTimeout(240_000);

	test("click opens usage in a new tab; blocked popup keeps a keyboard link", async ({
		page,
		context,
	}) => {
		await page.setViewportSize({ width: 1280, height: 720 });
		await context.route(/^https?:\/\//, async (route) => {
			const url = new URL(route.request().url());
			if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
				return route.continue();
			if (route.request().method() === "OPTIONS")
				return route.fulfill({ status: 204, headers: cors });
			if (url.pathname === "/v1/profile/balance")
				return route.fulfill({ headers: cors, json: { credits: 1234 } });
			if (url.pathname === "/v1/pricing")
				return route.fulfill({ headers: cors, json: [] });
			if (url.pathname === "/v1/models")
				return route.fulfill({
					headers: cors,
					json: { data: [{ id: "gpt-5.6-luna", object: "model" }] },
				});
			return route.fulfill({
				status: 200,
				contentType: "text/html",
				body: "<html><body>usage fixture</body></html>",
			});
		});
		await page.addInitScript(() => {
			localStorage.setItem("naia-remote-key", "fixture-chip-usage-key");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider: "nextain",
					model: "gpt-5.6-luna",
					locale: "en",
					ttsEnabled: false,
				}),
			);
		});
		await openWebShellWithBgm(page, { openBgm: false });

		const chip = page.locator(".web-credit__chip");
		await expect(chip).toHaveText(/1,234 Cr/);

		const popupPromise = context.waitForEvent("page");
		await chip.click();
		const popup = await popupPromise;
		await popup.waitForLoadState("domcontentloaded");
		expect(new URL(popup.url()).pathname).toBe("/en/usage");
		await expect(page.locator(".web-credit__popover strong")).toHaveText(
			"1,234 Cr",
		);
		await popup.close();

		let extraPages = 0;
		context.on("page", () => {
			extraPages += 1;
		});
		await chip.click();
		await expect(page.locator(".web-credit__popover")).toHaveCount(0);
		await page.waitForTimeout(500);
		expect(extraPages).toBe(0);

		await page.evaluate(() => {
			window.open = () => null;
		});
		await chip.focus();
		await page.keyboard.press("Enter");
		await expect(page.locator(".web-credit__popover")).toBeVisible();
		await page.waitForTimeout(500);
		expect(extraPages).toBe(0);

		const usageLink = page.locator(".web-credit__popover a", {
			hasText: /usage/i,
		});
		await expect(usageLink).toHaveAttribute("target", "_blank");
		await expect(usageLink).toHaveAttribute("rel", /noopener/);
		await expect(usageLink).toHaveAttribute("href", /\/en\/usage$/);
		await usageLink.focus();
		await expect(usageLink).toBeFocused();
		const fallbackPromise = context.waitForEvent("page");
		await page.keyboard.press("Enter");
		const fallback = await fallbackPromise;
		await fallback.waitForLoadState("domcontentloaded");
		expect(new URL(fallback.url()).pathname).toBe("/en/usage");
	});
});
