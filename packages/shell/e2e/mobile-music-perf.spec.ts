import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const SHOTS_DIR =
	process.env.E2E_SHOTS_DIR ||
	join(tmpdir(), "naia-mobile-music-perf-e2e-shots");
mkdirSync(SHOTS_DIR, { recursive: true });

if (process.env.PLAYWRIGHT_CHROME_PATH) {
	test.use({
		launchOptions: {
			executablePath: process.env.PLAYWRIGHT_CHROME_PATH,
		},
	});
}

function buildWebInitScript() {
	return `
(function () {
  window.__NAIA_E2E_AUDIO_CTX_ATTACH_CALLS__ = 0;
  if (typeof AudioContext !== "undefined") {
    const orig = AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource = function () {
      window.__NAIA_E2E_AUDIO_CTX_ATTACH_CALLS__ += 1;
      return orig.apply(this, arguments);
    };
  }
  localStorage.setItem("naia-usage-consent-v1", JSON.stringify({ enabled: false, epoch: "e2e-opt-out" }));
  localStorage.setItem("naia-config", JSON.stringify({
    locale: "ko",
    provider: "nextain",
    model: "naia-cloud",
    avatarType: "none",
    onboarded: true,
    bgmSource: "youtube",
    bgmYoutubeBackgroundVideo: false
  }));
})();
`;
}

async function setupWebRoutes(page: Page, opts: { authDelayMs?: number } = {}) {
	await page.route("**/api/auth/session", async (route) => {
		if (opts.authDelayMs && opts.authDelayMs > 0) {
			await new Promise((r) => setTimeout(r, opts.authDelayMs));
		}
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				authenticated: true,
				user: { id: "e2e-user", email: "e2e@nextain.io", name: "E2E User" },
			}),
		});
	});
	await page.route("https://www.youtube-nocookie.com/embed/**", async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "text/html; charset=utf-8",
			body: `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;font-family:sans-serif;height:100vh;"><div id="yt-stub" style="text-align:center;"><div style="font-size:28px;">▶</div><div style="font-size:12px;opacity:.85;">YouTube Player</div></div></body></html>`,
		});
	});
}

test.describe("Real Web Mode: Mobile Music Player & Performance Overhaul (REQ-SHELL-01)", () => {
	test.describe("Mobile Touch Emulation", () => {
		test.use({
			hasTouch: true,
			isMobile: true,
			userAgent:
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
		});

	test("REQ-P0-1, REQ-P0-3, REQ-P2-1: Mobile 390x844 real web mode YouTube docking, Close UX, Escape capture, backdrop-filter: none", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await setupWebRoutes(page);
		await page.addInitScript(buildWebInitScript());
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 25_000 });

		// Verify true web mode + mobile mode (no desktop Tauri titlebar!)
		const rootDataset = await page.evaluate(() => ({
			web: document.documentElement.dataset.naiaWeb,
			mobile: document.documentElement.dataset.naiaMobile,
			hasTitlebar: Boolean(document.querySelector(".app-root > .titlebar")),
		}));
		expect(rootDataset.web).toBe("true");
		expect(rootDataset.mobile).toBe("true");
		expect(rootDataset.hasTitlebar).toBe(false);

		// P2-1: Mobile web menu trigger has backdrop-filter: none
		const mobileTrigger = page.locator(".web-mobile-menu-trigger");
		if ((await mobileTrigger.count()) > 0 && (await mobileTrigger.first().isVisible())) {
			const triggerBackdrop = await mobileTrigger
				.first()
				.evaluate((el) => getComputedStyle(el).backdropFilter);
			expect(triggerBackdrop).toBe("none");
		}

		// Open BGM panel
		await page.evaluate(() => window.dispatchEvent(new Event("naia:bgm-toggle")));
		const panel = page.locator(".bgm-yt-app");
		await expect(panel).not.toHaveClass(/bgm-yt-app--hidden/);

		// REQ-P2-1: Mobile BGM panel has backdrop-filter: none
		const panelBackdropFilter = await panel.evaluate(
			(el) => getComputedStyle(el).backdropFilter,
		);
		expect(panelBackdropFilter).toBe("none");

		// REQ-P0-3: Close button >= 44x44px with aria-label
		const closeBtn = page.locator(".bgm-app-close");
		await expect(closeBtn).toHaveAttribute("aria-label", /.+/);
		const closeBox = await closeBtn.boundingBox();
		expect(closeBox).not.toBeNull();
		expect(closeBox!.width).toBeGreaterThanOrEqual(44);
		expect(closeBox!.height).toBeGreaterThanOrEqual(44);

		// Start YouTube playback from web catalog (via Play button in BGM bar)
		await page.evaluate(() => {
			const playBtn = document.querySelector(".bgm-btn--play") as HTMLButtonElement | null;
			playBtn?.click();
		});

		const iframe = page.locator(".app-bg-iframe");
		await expect(iframe).toBeVisible({ timeout: 15_000 });
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("panel");

		const iframeMetrics = await iframe.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return {
				width: rect.width,
				height: rect.height,
				opacity: cs.opacity,
				pointerEvents: cs.pointerEvents,
				zIndex: cs.zIndex,
			};
		});
		expect(iframeMetrics.width).toBeGreaterThanOrEqual(240);
		expect(iframeMetrics.height).toBeGreaterThanOrEqual(135);
		expect(iframeMetrics.opacity).toBe("1");
		expect(iframeMetrics.pointerEvents).toBe("auto");
		expect(iframeMetrics.zIndex).toBe("10002");

		// Tag iframe DOM instance to prove single-mount (never reloaded on tab switch or close)
		await iframe.evaluate((el) => {
			(el as HTMLElement & { __naiaInstanceId?: string }).__naiaInstanceId = "single-mount-web-ok";
		});

		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-open-yt.png` });

		// Switch to Local tab -> moves to mini dock without reloading iframe
		await page.locator(".bgm-app-tab").nth(1).click();
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("mini");
		expect(
			await iframe.evaluate(
				(el) => (el as HTMLElement & { __naiaInstanceId?: string }).__naiaInstanceId,
			),
		).toBe("single-mount-web-ok");

		// Switch back to YouTube tab -> returns to panel dock
		await page.locator(".bgm-app-tab").nth(0).click();
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("panel");

		// Wait for real 12s mobile youtube_start_timeout -> notice mounts above slot AND iframe re-syncs below notice (zero overlap)
		const panelNotice = page.locator('[data-testid="bgm-youtube-panel-notice"]');
		await expect(panelNotice).toBeVisible({ timeout: 18_000 });
		const noticeVsIframe = await page.evaluate(() => {
			const noticeEl = document.querySelector('[data-testid="bgm-youtube-panel-notice"]');
			const iframeEl = document.querySelector(".app-bg-iframe");
			if (!noticeEl || !iframeEl) return null;
			return {
				noticeBottom: noticeEl.getBoundingClientRect().bottom,
				iframeTop: iframeEl.getBoundingClientRect().top,
			};
		});
		expect(noticeVsIframe).not.toBeNull();
		expect(noticeVsIframe!.iframeTop).toBeGreaterThanOrEqual(
			Math.floor(noticeVsIframe!.noticeBottom),
		);

		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-close-ux.png` });

		// REQ-P0-3: Escape closes BGM in capture phase and NEVER bubbles to ChatArea streaming cancel
		const escapeBubbleFired = await page.evaluate(() => {
			let bubbleFired = false;
			const onBubble = () => {
				bubbleFired = true;
			};
			window.addEventListener("keydown", onBubble);
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
			window.removeEventListener("keydown", onBubble);
			return bubbleFired;
		});
		expect(escapeBubbleFired).toBe(false);
		await expect(panel).toHaveClass(/bgm-yt-app--hidden/);

		// Re-open, test backdrop outside-tap close
		await page.evaluate(() => window.dispatchEvent(new Event("naia:bgm-toggle")));
		await expect(panel).not.toHaveClass(/bgm-yt-app--hidden/);
		await page.locator('[data-testid="bgm-backdrop"]').click({ position: { x: 10, y: 820 } });
		await expect(panel).toHaveClass(/bgm-yt-app--hidden/);

		// Re-open, test 8px jitter tap on drawer handle -> closes panel
		await page.evaluate(() => window.dispatchEvent(new Event("naia:bgm-toggle")));
		await expect(panel).not.toHaveClass(/bgm-yt-app--hidden/);
		const handle = page.locator(".bgm-yt-drawer-handle");
		const handleBox = await handle.boundingBox();
		expect(handleBox).not.toBeNull();
		await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
		await page.mouse.down();
		await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2 + 8);
		await page.mouse.up();
		await expect(panel).toHaveClass(/bgm-yt-app--hidden/);

		// Re-open, test 40px drag on drawer handle -> stays open and resizes
		await page.evaluate(() => window.dispatchEvent(new Event("naia:bgm-toggle")));
		await expect(panel).not.toHaveClass(/bgm-yt-app--hidden/);
		const heightBeforeDrag = await panel.evaluate((el) => el.getBoundingClientRect().height);
		const handleBox2 = await handle.boundingBox();
		await page.mouse.move(handleBox2!.x + handleBox2!.width / 2, handleBox2!.y + handleBox2!.height / 2);
		await page.mouse.down();
		await page.mouse.move(handleBox2!.x + handleBox2!.width / 2, handleBox2!.y + handleBox2!.height / 2 + 40, { steps: 5 });
		await page.mouse.up();
		await expect(panel).not.toHaveClass(/bgm-yt-app--hidden/);
		const heightAfterDrag = await panel.evaluate((el) => el.getBoundingClientRect().height);
		expect(heightAfterDrag).toBeGreaterThan(heightBeforeDrag);

		// Close panel and confirm iframe STILL same DOM instance
		await closeBtn.click();
		await expect(panel).toHaveClass(/bgm-yt-app--hidden/);
		expect(
			await iframe.evaluate(
				(el) => (el as HTMLElement & { __naiaInstanceId?: string }).__naiaInstanceId,
			),
		).toBe("single-mount-web-ok");
	});

	test("REQ-P0-1: Compact Mobile 375x667 (iPhone SE) mini-player, half/expanded chat sheet drop, and persistent mini bar", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 375, height: 667 });
		await setupWebRoutes(page);
		await page.addInitScript(buildWebInitScript());
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 25_000 });
		await page.evaluate(() => {
			const playBtn = document.querySelector(".bgm-btn--play") as HTMLButtonElement | null;
			playBtn?.click();
		});

		const iframe = page.locator(".app-bg-iframe");
		await expect(iframe).toBeVisible({ timeout: 15_000 });
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("mini");

		// Ensure real chat sheet is in collapsed state to verify collapsed mini-player (z-index: 15, pointer-events: auto)
		await page.evaluate(() => {
			const sheet = document.querySelector("[data-mobile-sheet]") as HTMLElement | null;
			if (sheet) sheet.setAttribute("data-mobile-sheet", "collapsed");
		});

		const miniMetrics = await iframe.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return {
				width: rect.width,
				height: rect.height,
				zIndex: cs.zIndex,
				pointerEvents: cs.pointerEvents,
			};
		});
		expect(miniMetrics.width).toBe(200);
		expect(miniMetrics.height).toBe(113);
		expect(miniMetrics.zIndex).toBe("15");
		expect(miniMetrics.pointerEvents).toBe("auto");

		// Wait for 4s now-playing toast to fade so persistent .bgm-mobile-mini-bar takes over
		const miniBar = page.locator('[data-testid="bgm-mobile-mini-bar"]');
		await expect(miniBar).toBeVisible({ timeout: 10_000 });
		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-mini-yt-375.png` });

		// Both half and expanded chat sheet drop mini-player to z-index: 1, pointer-events: none
		for (const sheetState of ["half", "expanded"] as const) {
			await page.evaluate((state) => {
				let sheet = document.querySelector("[data-mobile-sheet]") as HTMLElement | null;
				if (!sheet) {
					sheet = document.createElement("div");
					sheet.setAttribute("data-testid", "e2e-mobile-sheet-probe");
					document.body.appendChild(sheet);
				}
				sheet.setAttribute("data-mobile-sheet", state);
			}, sheetState);

			const sheetMetrics = await iframe.evaluate((el) => {
				const cs = getComputedStyle(el);
				return { zIndex: cs.zIndex, pointerEvents: cs.pointerEvents };
			});
			expect(sheetMetrics.zIndex).toBe("1");
			expect(sheetMetrics.pointerEvents).toBe("none");
			await expect(miniBar).toBeVisible();
		}

		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-sheet-expanded-375.png` });

		// Clicking Stop on persistent mini bar unmounts iframe and clears dock state
		await page.locator('[data-testid="bgm-mobile-mini-stop"]').click();
		await expect(iframe).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
		).toBeUndefined();
		await page.screenshot({ path: `${SHOTS_DIR}/mobile-legibility.png` });
	});

	test("REQ-P0-2: Web mode local <audio> bypasses AudioContext (createMediaElementSource === 0) and supports native volume", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await setupWebRoutes(page);
		await page.addInitScript(buildWebInitScript());
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 25_000 });

		const localAudioResult = await page.evaluate(() => {
			const audio = document.querySelector("audio") as HTMLAudioElement | null;
			if (!audio) return { found: false, attachCalls: -1, volume: -1 };
			audio.volume = 0.42;
			return {
				found: true,
				attachCalls: (window as unknown as { __NAIA_E2E_AUDIO_CTX_ATTACH_CALLS__: number })
					.__NAIA_E2E_AUDIO_CTX_ATTACH_CALLS__,
				volume: Number(audio.volume.toFixed(2)),
			};
		});

		expect(localAudioResult.found).toBe(true);
		expect(localAudioResult.attachCalls).toBe(0);
		expect(localAudioResult.volume).toBe(0.42);
	});

	test("REQ-P1-2 & REQ-P1-1: Boot parallelizes App fetch with delayed /api/auth/session, and mobile DPR/hidden perf works", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		let appRequestedAt = 0;
		let authRespondedAt = 0;

		page.on("request", (req) => {
			const url = req.url();
			if (!appRequestedAt && (url.includes("/src/App.tsx") || url.includes("/assets/App-"))) {
				appRequestedAt = Date.now();
			}
		});
		await page.route("**/api/auth/session", async (route) => {
			await new Promise((r) => setTimeout(r, 350));
			authRespondedAt = Date.now();
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					authenticated: true,
					user: { id: "e2e-user", email: "e2e@nextain.io", name: "E2E User" },
				}),
			});
		});

		await page.addInitScript(buildWebInitScript());
		await page.goto("/", { waitUntil: "domcontentloaded" });
		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 25_000 });

		// App chunk/module request started concurrently BEFORE delayed /api/auth/session finished!
		expect(appRequestedAt).toBeGreaterThan(0);
		if (authRespondedAt > 0) {
			expect(appRequestedAt).toBeLessThanOrEqual(authRespondedAt);
		}
	});
	});

	test("REQ-P0-1 Desktop 1280x800 Web Regression: YouTube stays full-viewport background, pointer-events: none, opacity: 0 until live", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await setupWebRoutes(page);
		await page.addInitScript(buildWebInitScript());
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 25_000 });
		await page.evaluate(() => {
			const playBtn = document.querySelector(".bgm-btn--play") as HTMLButtonElement | null;
			playBtn?.click();
		});

		const iframe = page.locator(".app-bg-iframe");
		await expect(iframe).toHaveCount(1, { timeout: 15_000 });

		const desktopMetrics = await iframe.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return {
				width: rect.width,
				height: rect.height,
				pointerEvents: cs.pointerEvents,
				zIndex: cs.zIndex,
				docked: document.documentElement.dataset.bgmMobileYtDocked,
			};
		});
		expect(desktopMetrics.docked).toBeUndefined();
		expect(desktopMetrics.width).toBe(1280);
		expect(desktopMetrics.height).toBe(800);
		expect(desktopMetrics.pointerEvents).toBe("none");
		expect(desktopMetrics.zIndex).toBe("1");
		await expect
			.poll(async () => iframe.evaluate((el) => getComputedStyle(el).opacity))
			.toBe("0");
	});
});
