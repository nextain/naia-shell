import { expect, test } from "@playwright/test";

test.skip(process.env.NAIA_E2E_WEB !== "1", "requires the web shell");
test.setTimeout(120_000);
if (process.env.NAIA_E2E_BROWSER_CHANNEL) test.use({ channel: process.env.NAIA_E2E_BROWSER_CHANNEL });

for (const width of [390, 820, 1366]) {
	test.describe("web controls at " + width + "px", () => {
		test.use({
			viewport: { width, height: width === 820 ? 1180 : 844 },
			hasTouch: width <= 820, isMobile: width <= 820,
			reducedMotion: "reduce", serviceWorkers: "block", locale: "ko-KR",
		});
		if (width === 390) {
			test("collapsed chat leaves both input buttons entirely on screen", async ({ page }) => {
				await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
				await expect(page.getByTestId("web-home-narrow-apps-btn")).toBeVisible();
				const grip = page.locator(".web-mobile-sheet-handle:visible").first();
				await expect(grip).toHaveCSS("touch-action", "none");
				// Startup may move the sheet to half-height once setup finishes.
				// Visit a user-selected expanded state before testing collapse.
				const sheet = grip.locator("..");
				await expect(async () => {
					if ((await sheet.getAttribute("data-mobile-sheet")) !== "expanded") {
						await grip.press("Space");
					}
					expect(await sheet.getAttribute("data-mobile-sheet")).toBe("expanded");
				}).toPass({ timeout: 15_000 });
				await grip.press("Space");
				await expect(sheet).toHaveAttribute("data-mobile-sheet", "collapsed");
				for (const selector of [".chat-voice-btn", ".chat-input", ".chat-send-btn"]) {
					const field = sheet.locator(selector).first();
					await expect(field).toBeInViewport({ ratio: 1 });
					await expect.poll(() => field.evaluate((node) => node.getBoundingClientRect().height))
						.toBeGreaterThanOrEqual(44);
				}
			});
		}
		test("UC-WEB-COLOR-1219 · application art, accessible controls and settings colors", async ({ page }) => {
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			const drawer = page.locator('[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible').first();
			await expect(drawer.locator('img[data-action-art="app-drawer"]')).toBeVisible();
			await expect(page.locator(".chat-send-btn:not(.chat-cancel-btn)").first()).toHaveAccessibleName(/메시지 보내기|Send message/);
			await drawer.click();
			const dialog = page.getByTestId("web-home-apps-dialog");
			for (const [id, icon] of [
				["workspace", "workspace"], ["settings", "settings"], ["sessions", "ai-llm"],
				["terminal", "terminal"], ["projects", "projects"], ["schedule", "schedule"], ["land.naia.studio", "avatar-studio"],
				["land.naia.charcard", "charcard"], ["web-home-action:music", "music"],
			]) {
				const image = dialog.getByTestId("web-home-dialog-open-" + id).locator("img");
				await expect(image).toHaveAttribute("src", new RegExp("/brand/home/app-" + icon + "[.](webp|svg)$"));
				await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
			}
			await dialog.getByTestId("web-home-dialog-open-settings").click();
			const categories = page.locator(".settings-redesign__tab-icon:visible");
			await expect.poll(() => categories.evaluateAll((els) =>
				new Set(els.map(el => getComputedStyle(el).backgroundImage).filter(x => x !== "none")).size,
			)).toBeGreaterThanOrEqual(6);
		});
		test("UC-WEB-PLAYLIST-1219 · select, create and search at both text sizes", async ({ page }) => {
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			const drawer = page.locator('[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible').first();
			const music = page.locator(".music-app-screen:visible");
			const selector = music.locator(".bgm-playlist-toolbar select");
			const tabs = music.locator(".bgm-app-tab");
			const longName = "퇴근길에 듣는 음악과 주말 아침을 위한 긴 재생목록";
			for (const scale of [1, 1.5]) {
				if (scale === 1.5) {
					await page.reload({ waitUntil: "domcontentloaded" });
					await drawer.click();
					await page.getByTestId("web-home-dialog-open-settings").click();
					await page.locator('[data-settings-tab="display"]:visible').click();
					await page.getByTestId("ui-font-scale-xlarge").click();
					await page.getByTestId("settings-close-btn").click();
				}
				await drawer.click();
				await page.getByTestId("web-home-dialog-open-web-home-action:music").click();
				const original = await selector.inputValue();
				await expect(selector).toHaveCSS("font-size", 17 * scale + "px");
				await expect.poll(() => selector.evaluate((el) => el.offsetHeight))
					.toBeGreaterThanOrEqual(56);
				for (const [index, field] of [[2, ".bgm-playlist-create"], [0, ".bgm-yt-search-row"]] as const) {
					await tabs.nth(index).click();
					if (index === 0) await music.locator(".bgm-yt-tab").nth(1).click();
					const row = music.locator(field);
					await expect(row).toBeVisible();
					const input = row.locator("input");
					await expect(input).toHaveCSS("font-size", 17 * scale + "px");
					const box = await row.evaluate((form) => {
						const entry = form.querySelector("input")!.getBoundingClientRect();
						const action = form.querySelector("button")!.getBoundingClientRect();
						return [entry.height, action.height, action.width, Math.abs(entry.y - action.y)];
					});
					expect(Math.min(...box.slice(0, 3))).toBeGreaterThanOrEqual(56);
					expect(box[3]).toBeLessThanOrEqual(1);
					if (index === 2) {
						const name = longName + " " + scale;
						await input.fill(name);
						await input.press("Enter");
						await expect(selector.locator("option:checked")).toHaveText(name);
						expect(await music.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
						await selector.selectOption(original);
						await expect(selector).toHaveValue(original);
					}
				}
			}
		});

		test("UC-WEB-CONTROLS-1219 · playback, tabs and keyboard switches", async ({ page }) => {
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", { waitUntil: "domcontentloaded" });
			await page.locator('[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible').first().click();
			await page.getByTestId("web-home-dialog-open-web-home-action:music").click();
			const music = page.locator(".music-app-screen:visible");
			await expect(music).toBeVisible();
			const transport = music.locator(".music-transport button");
			await expect(transport).toHaveCount(5);
			expect(await transport.evaluateAll((nodes) =>
				nodes.map((n) => n.getAttribute("data-track-id")?.split(".").pop()),
			)).toEqual(["shuffle", "previous", "toggle-play", "next", "repeat"]);
			for (const [selector, height, font] of [
				[".music-transport button", 44, 0],
				[".bgm-app-tab", 52, 18],
				[".bgm-yt-tab", 48, 17],
				[".bgm-yt-options label", 48, 16],
			] as const) {
				const items = await music.locator(selector).evaluateAll((nodes) => nodes.map((el) => {
					const rect = el.getBoundingClientRect();
					return [rect.width, rect.height, parseFloat(getComputedStyle(el).fontSize)];
				}));
				expect(items.length).toBeGreaterThan(0);
				for (const [w, h, size] of items) {
					expect(w).toBeGreaterThanOrEqual(44);
					expect(h).toBeGreaterThanOrEqual(height);
					expect(size).toBeGreaterThanOrEqual(font);
				}
			}
			const input = music.locator(".bgm-yt-options input").first();
			const checked = await input.isChecked();
			await music.locator(".bgm-yt-options label").first().click();
			await expect(input).toBeChecked({ checked: !checked });
			await input.press("Space");
			await expect(input).toBeChecked({ checked });
			await expect.poll(() => input.evaluate((n) => {
				const track = getComputedStyle(n, "::before");
				const thumb = getComputedStyle(n, "::after");
				return [track.width, track.height, thumb.width, thumb.height];
			})).toEqual(["48px", "28px", "22px", "22px"]);
			await page.evaluate(() => document.documentElement.style.setProperty("--ui-font-scale", "1.5"));
			await expect(music.locator(".bgm-app-tab").first()).toHaveCSS("font-size", "27px");
			expect(await music.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
		});
	});
}
