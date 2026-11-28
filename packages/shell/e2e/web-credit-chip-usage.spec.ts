import { expect, test, type Locator } from "@playwright/test";
import { openWebShellWithBgm } from "./helpers/web-bgm";

test.skip(process.env.NAIA_E2E_WEB !== "1", "requires the web runtime");

const cors = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "content-type,x-anyllm-key,authorization",
	"access-control-allow-methods": "GET,POST,OPTIONS",
};

function pointerInterceptor(control: Locator) {
	return control.evaluate((element) => {
		const { x, y, width, height } = element.getBoundingClientRect();
		const hit = document.elementFromPoint(x + width / 2, y + height / 2);
		return element.contains(hit)
			? null
			: hit
				? { tag: hit.tagName, id: hit.id, className: hit.getAttribute("class") }
				: "outside viewport";
	});
}

test.describe("credit chip opens usage (1280)", () => {
	test.setTimeout(240_000);

	for (const { credits, locale, usageName } of [
		{ credits: 1234, locale: "en", usageName: "Usage history" },
		{ credits: 0, locale: "ko", usageName: "쓴 내역" },
	]) {
		test(`${credits} Cr (${locale}): click opens usage and blocked popup keeps a readable keyboard link`, async ({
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
					return route.fulfill({ headers: cors, json: { credits } });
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
			await page.addInitScript((locale) => {
				localStorage.setItem("naia-remote-key", "fixture-chip-usage-key");
				localStorage.setItem(
					"naia-config",
					JSON.stringify({
						provider: "nextain",
						model: "gpt-5.6-luna",
						locale,
						ttsEnabled: false,
					}),
				);
			}, locale);
			await openWebShellWithBgm(page, { openBgm: false });
			const chip = page.locator(".web-credit__chip");
			const balance = `${credits.toLocaleString(locale)} Cr`;
			const usagePath = `/${locale}/usage`;
			await expect(chip).toContainText(balance);

			const popupPromise = context.waitForEvent("page", { timeout: 10_000 });
			await chip.click();
			const popup = await popupPromise;
			await popup.waitForLoadState("domcontentloaded");
			expect(new URL(popup.url()).pathname).toBe(usagePath);
			await expect(page.locator(".web-credit__popover strong")).toHaveText(
				balance,
			);
			await popup.close();

			const blockedAttempts = await page.evaluateHandle(() => {
				const attempts = { count: 0 };
				window.open = () => {
					attempts.count += 1;
					return null;
				};
				return attempts;
			});
			await chip.click();
			await expect(page.locator(".web-credit__popover")).toHaveCount(0);
			expect(await blockedAttempts.jsonValue()).toEqual({ count: 0 });
			await expect(chip).toBeFocused();
			await page.keyboard.press("Enter");
			const popover = page.locator(".web-credit__popover");
			await expect(popover).toBeVisible();
			expect(await blockedAttempts.jsonValue()).toEqual({ count: 1 });
			expect(context.pages()).toEqual([page]);
			const charge = popover.getByRole("button", {
				name: /Charge Credits|크레딧 충전/,
			});
			const usageLink = popover.getByRole("link", {
				name: usageName,
				exact: true,
			});
			await expect(usageLink).toHaveAttribute("target", "_blank");
			await expect(usageLink).toHaveAttribute("rel", /noopener/);
			await expect(usageLink).toHaveAttribute(
				"href",
				new RegExp(`${usagePath}$`),
			);
			await page.keyboard.press("Tab");
			await expect(charge).toBeFocused();
			await page.keyboard.press("Tab");
			await expect(usageLink).toBeFocused();
			await expect(page.locator("html")).toHaveAttribute(
				"data-theme",
				"midnight",
			);
			const appearance = await usageLink.evaluate((link) => {
				const style = getComputedStyle(link);
				const luminance = (rgb: string) => {
					const [r, g, b] = (rgb.match(/[\d.]+/g) ?? [])
						.slice(0, 3)
						.map((part) => {
							const value = Number(part) / 255;
							return value <= 0.04045
								? value / 12.92
								: ((value + 0.055) / 1.055) ** 2.4;
						});
					return 0.2126 * r + 0.7152 * g + 0.0722 * b;
				};
				const bg = luminance(
					getComputedStyle(link.closest("section")!).backgroundColor,
				);
				const contrast = (color: string) => {
					const fg = luminance(color);
					return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
				};
				return {
					textContrast: contrast(style.color),
					outlineContrast: contrast(style.outlineColor),
					outlineWidth: Number.parseFloat(style.outlineWidth),
					focusVisible:
						link.matches(":focus-visible") && style.outlineStyle !== "none",
				};
			});
			expect
				.soft(appearance.textContrast, "usage link text contrast")
				.toBeGreaterThanOrEqual(4.5);
			expect
				.soft(appearance.outlineContrast, "usage link focus contrast")
				.toBeGreaterThanOrEqual(3);
			expect
				.soft(appearance.outlineWidth, "usage link focus outline width")
				.toBeGreaterThanOrEqual(2);
			expect
				.soft(appearance.focusVisible, "usage link focus indicator")
				.toBe(true);
			await expect.soft
				.poll(() => pointerInterceptor(usageLink), {
					message: "usage link is unobscured",
					timeout: 2_000,
				})
				.toBeNull();
			if (credits === 0) {
				const alert = page
					.getByRole("alert")
					.filter({ hasText: "무료 크레딧을 다 썼어요." });
				await expect(alert).toBeVisible();
				const dismiss = alert.getByRole("button", {
					name: "닫기",
					exact: true,
				});
				await expect.soft
					.poll(() => pointerInterceptor(dismiss), {
						message: "zero-credit notice is unobscured",
						timeout: 2_000,
					})
					.toBeNull();
			}
			const fallbackPromise = context.waitForEvent("page", { timeout: 10_000 });
			await page.keyboard.press("Enter");
			const fallback = await fallbackPromise;
			await fallback.waitForLoadState("domcontentloaded");
			expect(new URL(fallback.url()).pathname).toBe(usagePath);
		});
	}
});
