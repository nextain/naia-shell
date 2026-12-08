import { mkdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	SEED_ADK_PATH,
	TAURI_BASE_MOCK_FALLBACK,
} from "./helpers/tauri-base-mock";

const SHOTS_DIR = "/data/alpha-scratch/shell-mobile-overhaul/e2e-shots";
mkdirSync(SHOTS_DIR, { recursive: true });

function buildShellMockScript(opts: { mobile: boolean }) {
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
    adkPath: ${JSON.stringify(SEED_ADK_PATH)},
    locale: "ko",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    avatarType: "none",
    onboarded: true,
    bgmSource: "youtube",
    bgmYoutubeBackgroundVideo: false
  }));

  if (${opts.mobile ? "true" : "false"}) {
    document.addEventListener("DOMContentLoaded", function () {
      document.documentElement.dataset.naiaMobile = "true";
      document.documentElement.dataset.layoutOrientation = "portrait";
    });
    if (document.documentElement) {
      document.documentElement.dataset.naiaMobile = "true";
      document.documentElement.dataset.layoutOrientation = "portrait";
    }
  }

  window.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__ || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || {};
  window.__TAURI_INTERNALS__.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { windowLabel: "main", label: "main" },
  };
  var callbacks = new Map(); var nextCbId = 1;
  window.__TAURI_INTERNALS__.transformCallback = function (fn, once) {
    var id = nextCbId++;
    callbacks.set(id, function (data) { if (once) callbacks.delete(id); return fn && fn(data); });
    return id;
  };
  window.__TAURI_INTERNALS__.unregisterCallback = function (id) { callbacks.delete(id); };
  window.__TAURI_INTERNALS__.runCallback = function (id, data) { var cb = callbacks.get(id); if (cb) cb(data); };
  var eventListeners = new Map();
  window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener = function () {};
  function emitEvent(event, payload) {
    var hs = eventListeners.get(event) || [];
    for (var i = 0; i < hs.length; i++) window.__TAURI_INTERNALS__.runCallback(hs[i], { event: event, payload: payload });
  }
  window.__TAURI_INTERNALS__.convertFileSrc = function (p, proto) { return (proto || "asset") + "://localhost/" + encodeURIComponent(p); };
  window.__NAIA_E2E__ = { emitEvent: emitEvent };

  window.__TAURI_INTERNALS__.invoke = async function (cmd, args) {
    if (cmd === "plugin:event|listen") {
      if (!eventListeners.has(args.event)) eventListeners.set(args.event, []);
      eventListeners.get(args.event).push(args.handler);
      return args.handler;
    }
    if (cmd === "plugin:event|unlisten") return null;
    if (cmd === "list_naia_assets") return [];
    if (cmd === "read_naia_ui_config") return null;
    if (cmd === "write_naia_ui_config") return true;
    return undefined;
  };
})();
`;
}

async function routeYoutubeStub(page: Page) {
	await page.route("https://www.youtube-nocookie.com/embed/**", async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "text/html; charset=utf-8",
			body: `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#111827;color:#fff;display:flex;align-items:center;justify-content:center;font-family:sans-serif;height:100vh;"><div id="yt-stub" style="text-align:center;"><div style="font-size:28px;">▶</div><div style="font-size:12px;opacity:.85;">YouTube Stub</div></div></body></html>`,
		});
	});
}

async function triggerYoutubeTrack(page: Page, videoId = "e2emobile01", title = "Mobile Lo-Fi Beats") {
	await page.evaluate(
		({ videoId, title }) => {
			const e2e = (window as unknown as { __NAIA_E2E__?: { emitEvent: (e: string, p: string) => void } }).__NAIA_E2E__;
			e2e?.emitEvent(
				"bgm_command",
				JSON.stringify({ type: "bgm_youtube_play", videoId, title }),
			);
		},
		{ videoId, title },
	);
}

test.use({
	launchOptions: {
		executablePath: "/opt/google/chrome/chrome",
	},
});

test.describe("Mobile Music Player & Web/Mobile Performance Overhaul (WP-1..WP-6)", () => {

	test("WP-1 & WP-3 & WP-6: Mobile 390x844 YouTube panel docking, Close UX, Escape capture, and backdrop-filter: none", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await routeYoutubeStub(page);
		await page.addInitScript(buildShellMockScript({ mobile: true }));
		await page.addInitScript(TAURI_BASE_MOCK_FALLBACK);
		await page.addInitScript(SEED_ADK_PATH);
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 20_000 });

		// Ensure mobile/portrait root attributes are set after shell boot
		await page.evaluate(() => {
			document.documentElement.dataset.naiaMobile = "true";
			document.documentElement.dataset.layoutOrientation = "portrait";
			window.dispatchEvent(new Event("resize"));
			document.documentElement.dataset.naiaMobile = "true";
		});

		// Open BGM panel via event
		await page.evaluate(() => window.dispatchEvent(new Event("naia:bgm-toggle")));
		const panel = page.locator(".bgm-yt-app");
		await expect(panel).not.toHaveClass(/bgm-yt-app--hidden/);

		// WP-6: Mobile backdrop-filter MUST be none for GPU compositing relief
		const panelBackdropFilter = await panel.evaluate(
			(el) => getComputedStyle(el).backdropFilter,
		);
		expect(panelBackdropFilter).toBe("none");

		// WP-3: Close button >= 44x44px with aria-label
		const closeBtn = page.locator(".bgm-app-close");
		await expect(closeBtn).toHaveAttribute("aria-label", /.+/);
		const closeBox = await closeBtn.boundingBox();
		expect(closeBox).not.toBeNull();
		expect(closeBox!.width).toBeGreaterThanOrEqual(44);
		expect(closeBox!.height).toBeGreaterThanOrEqual(44);

		// Trigger YouTube track while panel is open on YouTube tab
		await triggerYoutubeTrack(page, "e2emob390", "Midnight Study Lo-Fi");

		const iframe = page.locator(".app-bg-iframe");
		await expect(iframe).toBeVisible();

		// Even with data-bgm-youtube-background="hidden" and live="false", mobile docked iframe MUST be visible & interactive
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

		// Tag iframe DOM instance to prove single-mount (never reloaded on tab switch or panel close)
		await iframe.evaluate((el) => {
			(el as HTMLElement & { __naiaInstanceId?: string }).__naiaInstanceId = "single-mount-ok";
		});

		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-open-yt.png` });

		// Switch to Local tab -> switches to mini dock without reloading iframe
		await page.locator(".bgm-app-tab").nth(1).click();
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("mini");
		const stillSameAfterTab = await iframe.evaluate(
			(el) => (el as HTMLElement & { __naiaInstanceId?: string }).__naiaInstanceId,
		);
		expect(stillSameAfterTab).toBe("single-mount-ok");

		// Switch back to YouTube tab -> returns to panel dock
		await page.locator(".bgm-app-tab").nth(0).click();
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("panel");

		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-close-ux.png` });

		// WP-3: Escape closes BGM in capture phase and NEVER bubbles to ChatArea streaming cancel
		const escapeResult = await page.evaluate(() => {
			let bubbleFired = false;
			const onBubble = () => {
				bubbleFired = true;
			};
			window.addEventListener("keydown", onBubble);
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
			window.removeEventListener("keydown", onBubble);
			return bubbleFired;
		});
		expect(escapeResult).toBe(false);
		await expect(panel).toHaveClass(/bgm-yt-app--hidden/);

		// Re-open, test backdrop tap close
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
		const stillSameAfterClose = await iframe.evaluate(
			(el) => (el as HTMLElement & { __naiaInstanceId?: string }).__naiaInstanceId,
		);
		expect(stillSameAfterClose).toBe("single-mount-ok");
	});

	test("WP-1: Compact Mobile 375x667 (iPhone SE) mini-player, half/expanded chat sheet z-index coordination, and persistent mini bar", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 375, height: 667 });
		await routeYoutubeStub(page);
		await page.addInitScript(buildShellMockScript({ mobile: true }));
		await page.addInitScript(TAURI_BASE_MOCK_FALLBACK);
		await page.addInitScript(SEED_ADK_PATH);
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 20_000 });
		await page.evaluate(() => {
			document.documentElement.dataset.naiaMobile = "true";
			document.documentElement.dataset.layoutOrientation = "portrait";
			window.dispatchEvent(new Event("resize"));
			document.documentElement.dataset.naiaMobile = "true";
		});
		await triggerYoutubeTrack(page, "e2ese375", "Compact SE Radio");

		const iframe = page.locator(".app-bg-iframe");
		await expect(iframe).toBeVisible();
		await expect
			.poll(async () =>
				page.evaluate(() => document.documentElement.dataset.bgmMobileYtDocked),
			)
			.toBe("mini");

		// Collapsed mini-player should be 200x113 and positioned above collapsed chat input
		const miniMetrics = await iframe.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return {
				width: rect.width,
				height: rect.height,
				bottom: rect.bottom,
				zIndex: cs.zIndex,
				pointerEvents: cs.pointerEvents,
			};
		});
		expect(miniMetrics.width).toBe(200);
		expect(miniMetrics.height).toBe(113);
		expect(miniMetrics.zIndex).toBe("15");
		expect(miniMetrics.pointerEvents).toBe("auto");

		// Persistent top-right mini bar (Open + Stop) is visible and clickable
		const miniBar = page.locator('[data-testid="bgm-mobile-mini-bar"]');
		await expect(miniBar).toBeVisible();
		await page.screenshot({ path: `${SHOTS_DIR}/mobile-bgm-mini-yt-375.png` });

		// Simulate chat sheet half and expanded states -> mini-player drops to z-index: 1, pointer-events: none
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

		// Clicking Stop on persistent mini bar unmounts iframe and cleans up dock state
		await page.locator('[data-testid="bgm-mobile-mini-stop"]').click();
		await expect(iframe).toHaveCount(0);
		const dockAfterStop = await page.evaluate(
			() => document.documentElement.dataset.bgmMobileYtDocked,
		);
		expect(dockAfterStop).toBeUndefined();
		await page.screenshot({ path: `${SHOTS_DIR}/mobile-legibility.png` });
	});

	test("WP-1 Desktop 1280x800 Regression: YouTube stays full-viewport background, pointer-events: none, opacity: 0 until live", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await routeYoutubeStub(page);
		await page.addInitScript(buildShellMockScript({ mobile: false }));
		await page.addInitScript(TAURI_BASE_MOCK_FALLBACK);
		await page.addInitScript(SEED_ADK_PATH);
		await page.goto("/", { waitUntil: "domcontentloaded" });

		await page.waitForSelector(".bgm-yt-app", { state: "attached", timeout: 20_000 });
		await triggerYoutubeTrack(page, "e2edesk1280", "Desktop Ambient");

		const iframe = page.locator(".app-bg-iframe");
		await expect(iframe).toHaveCount(1);

		const desktopMetrics = await iframe.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return {
				width: rect.width,
				height: rect.height,
				opacity: cs.opacity,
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
