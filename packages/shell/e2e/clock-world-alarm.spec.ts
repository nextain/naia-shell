import { expect, test } from "@playwright/test";

test.use({
	channel: "chrome",
	locale: "en-US",
	timezoneId: "UTC",
	serviceWorkers: "block",
});
for (const width of [320, 390, 430, 1366]) {
	test(`world clock and alarm at ${width}px`, async ({ page }) => {
		await page.route("**/*", (route) =>
			new URL(route.request().url()).hostname === "127.0.0.1"
				? route.continue()
				: route.abort(),
		);
		page.on("pageerror", (error) => console.error(error));
		page.on("console", (message) => {
			if (message.type() === "error") console.error(message.text());
		});
		await page.setViewportSize({ width, height: 844 });
		await page.clock.install({ time: new Date("2026-12-20T08:00:00Z") });
		await page.goto("/e2e/clock-fixture.html", {
			waitUntil: "domcontentloaded",
		});
		const clock = page.getByTestId("clock-app");
		await expect(clock).toBeVisible();
		await clock.locator('[data-track-id="web.clock.tab-world"]').click();
		await clock.getByLabel("Search time zones").fill("Seoul");
		await clock
			.getByRole("combobox", { name: "Time zone" })
			.selectOption("Asia/Seoul");
		await clock.locator('[data-track-id="web.clock.add-zone"]').click();
		await expect(clock.getByText("Asia/Seoul", { exact: true })).toBeVisible();
		await clock.locator('[data-track-id="web.clock.tab-alarms"]').click();
		expect(
			await clock
				.locator('[data-track-id="web.clock.save-alarm"]')
				.evaluate((e) => e.getBoundingClientRect().height),
		).toBeGreaterThanOrEqual(44);
		await clock.getByLabel("Name", { exact: true }).fill("Wake up");
		await clock.getByLabel("Local time").fill("08:01");
		await clock.locator('[data-track-id="web.clock.save-alarm"]').click();
		await expect(
			clock.getByText("Wake up", { exact: false }).first(),
		).toBeVisible();
		expect(
			await clock.evaluate((e) => e.scrollWidth - e.clientWidth),
		).toBeLessThanOrEqual(1);
		await clock.locator('[data-track-id="web.clock.close"]').click();
		await page.clock.runFor(61000);
		const banner = page.getByTestId("clock-alarm-banner");
		await expect(banner).toContainText("Wake up");
		await banner.locator('[data-track-id="web.clock.snooze"]').click();
		await expect(banner).toHaveCount(0);
		await page.clock.runFor(301000);
		await expect(banner).toContainText("Wake up");
		await banner.locator('[data-track-id="web.clock.dismiss"]').click();
		await expect(banner).toHaveCount(0);
		await page.clock.runFor(61000);
		await expect(banner).toHaveCount(0);
		await page.reload();
		await page
			.getByTestId("clock-app")
			.locator('[data-track-id="web.clock.tab-world"]')
			.click();
		await expect(
			page.getByTestId("clock-app").getByText("Asia/Seoul", { exact: true }),
		).toBeVisible();
	});
}

test("storage errors remain visible and a retry can save", async ({ page }) => {
	await page.route("**/*", (route) =>
		new URL(route.request().url()).hostname === "127.0.0.1"
			? route.continue()
			: route.abort(),
	);
	await page.goto("/e2e/clock-fixture.html");
	const clock = page.getByTestId("clock-app");
	await clock.locator('[data-track-id="web.clock.tab-world"]').focus();
	await page.keyboard.press("Enter");
	await clock.getByLabel("Search time zones").fill("Seoul");
	await clock
		.getByRole("combobox", { name: "Time zone" })
		.selectOption("Asia/Seoul");
	await page.evaluate(() => {
		const original = Storage.prototype.setItem;
		(window as any).__restoreClockStorage = () => {
			Storage.prototype.setItem = original;
		};
		Storage.prototype.setItem = () => {
			throw new Error("full");
		};
	});
	await clock.locator('[data-track-id="web.clock.add-zone"]').click();
	await expect(clock.getByRole("alert")).toContainText(
		"Could not access clock storage",
	);
	await page.evaluate(() => (window as any).__restoreClockStorage());
	await clock.locator('[data-track-id="web.clock.add-zone"]').click();
	await expect(clock.getByText("Asia/Seoul", { exact: true })).toBeVisible();
	await expect(clock.getByRole("alert")).toHaveCount(0);
});

test("only one tab sounds a shared alarm", async ({ context, page }) => {
	await context.addInitScript(() => {
		Object.defineProperty(window, "AudioContext", {
			value: class {
				constructor() {
					sessionStorage.setItem(
						"played",
						String(Number(sessionStorage.getItem("played")) + 1),
					);
				}
			},
		});
	});
	const second = await context.newPage();
	for (const tab of [page, second]) {
		await tab.goto("/e2e/clock-fixture.html");
		await expect(tab.getByTestId("clock-app")).toBeVisible();
	}
	await page.evaluate(() => {
		localStorage.setItem(
			"naia-clock-v1",
			JSON.stringify({
				zones: [],
				alarms: [
					{
						id: "shared",
						name: "shared alarm",
						time: "08:00",
						days: [],
						enabled: true,
						nextAt: Date.now(),
						ringing: false,
					},
				],
			}),
		);
		window.dispatchEvent(new Event("naia-clock-change"));
	});
	for (const tab of [page, second])
		await expect(tab.getByTestId("clock-alarm-banner")).toContainText(
			"shared alarm",
		);
	const played = await Promise.all(
		[page, second].map((tab) =>
			tab.evaluate(() => Number(sessionStorage.getItem("played"))),
		),
	);
	expect(played[0] + played[1]).toBe(1);
	await second.locator('[data-track-id="web.clock.dismiss"]').click();
	await expect(page.getByTestId("clock-alarm-banner")).toHaveCount(0);
});
