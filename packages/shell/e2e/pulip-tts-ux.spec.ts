import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";
import {
	SEED_ADK_PATH,
	TAURI_BASE_MOCK_FALLBACK,
} from "./helpers/tauri-base-mock";

const SYSTEM_CHROME =
	process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
	(existsSync("/opt/google/chrome/chrome") ? "/opt/google/chrome/chrome" : "");
if (SYSTEM_CHROME) {
	test.use({ launchOptions: { executablePath: SYSTEM_CHROME } });
}

const TAURI_MOCK = `
(function () {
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
  window.__TAURI_INTERNALS__.invoke = async function (cmd, args) {
    if (cmd === "plugin:event|listen") {
      if (!eventListeners.has(args.event)) eventListeners.set(args.event, []);
      eventListeners.get(args.event).push(args.handler);
      return args.handler;
    }
    if (cmd === "plugin:event|emit" || cmd === "plugin:event|unlisten") return null;
    if (cmd === "secure_store_get") return "e2e-mock-naia-key";
    if (cmd === "write_naia_config" || cmd === "write_naia_ui_config") return null;
    if (cmd === "detect_gpu_vram") return null;
    if (cmd === "send_to_agent_command") return undefined;
    return undefined;
  };
})();
`;

async function bootSettingsVoice(page: Page) {
	await page.addInitScript(TAURI_MOCK);
	await page.addInitScript({ content: TAURI_BASE_MOCK_FALLBACK });
	await page.addInitScript({ content: SEED_ADK_PATH });
	await page.addInitScript(() => {
		if (sessionStorage.getItem("pulip-e2e-seeded")) return;
		sessionStorage.setItem("pulip-e2e-seeded", "1");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				naiaKey: "e2e-mock-naia-key",
				enableTools: false,
				locale: "ko",
				theme: "midnight",
				ttsEnabled: true,
				ttsProvider: "browser",
				onboardingComplete: true,
			}),
		);
	});
	await page.goto("/");
	await expect(page.locator(".chat-app")).toBeVisible({ timeout: 20_000 });
	await page.locator(".app-bar-settings").click();
	await expect(page.locator('[data-settings-tab="voice"]')).toBeVisible({
		timeout: 15_000,
	});
	await page.locator('[data-settings-tab="voice"]').click();
	await expect(page.getByTestId("gateway-tts-provider")).toBeVisible({
		timeout: 15_000,
	});
}

async function measureLayoutAndContrast(page: Page) {
	return page.evaluate(() => {
		function parseRgba(str: string): [number, number, number, number] {
			const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
			if (!m) return [0, 0, 0, 1];
			return [
				Number(m[1]),
				Number(m[2]),
				Number(m[3]),
				m[4] === undefined ? 1 : Number(m[4]),
			];
		}
		function compositeOver(
			fg: [number, number, number, number],
			bg: [number, number, number, number],
		): [number, number, number, number] {
			const a = fg[3];
			return [
				fg[0] * a + bg[0] * (1 - a),
				fg[1] * a + bg[1] * (1 - a),
				fg[2] * a + bg[2] * (1 - a),
				1,
			];
		}
		function effectiveBg(el: Element | null): [number, number, number, number] {
			const layers: Array<[number, number, number, number]> = [];
			let cur: Element | null = el;
			while (cur) {
				const bg = parseRgba(getComputedStyle(cur).backgroundColor);
				if (bg[3] > 0) layers.push(bg);
				cur = cur.parentElement;
			}
			let acc: [number, number, number, number] = [20, 20, 28, 1];
			for (let i = layers.length - 1; i >= 0; i--) {
				acc = compositeOver(layers[i], acc);
			}
			return acc;
		}
		function relLum([r, g, b]: [number, number, number, number]): number {
			const lin = [r, g, b].map((c) => {
				const s = c / 255;
				return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
		}
		function contrastRatio(
			fg: [number, number, number, number],
			bg: [number, number, number, number],
		): number {
			const c = compositeOver(fg, bg);
			const l1 = relLum(c);
			const l2 = relLum(bg);
			return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
		}

		const docEl = document.documentElement;
		const contentEl = document.querySelector(".settings-redesign__content");
		const attrEl = document.querySelector('[data-testid="pulip-tts-attribution"]');
		const fieldEl = attrEl?.closest(".settings-field") ?? null;
		const linkEl = attrEl?.querySelector("a") ?? null;
		const statusEl = document.querySelector('[data-testid="pulip-tts-status"]');

		const attrRect = attrEl?.getBoundingClientRect();
		const fieldRect = fieldEl?.getBoundingClientRect();
		const linkRect = linkEl?.getBoundingClientRect();
		const bg = effectiveBg(attrEl);
		const textFg = attrEl ? parseRgba(getComputedStyle(attrEl).color) : [255, 255, 255, 1] as [number, number, number, number];
		const linkFg = linkEl ? parseRgba(getComputedStyle(linkEl).color) : [255, 255, 255, 1] as [number, number, number, number];
		const statusFg = statusEl ? parseRgba(getComputedStyle(statusEl).color) : textFg;

		return {
			viewport: { width: window.innerWidth, height: window.innerHeight },
			document_scroll_width: docEl.scrollWidth,
			document_client_width: docEl.clientWidth,
			document_overflow: docEl.scrollWidth > docEl.clientWidth,
			content_scroll_width: contentEl ? contentEl.scrollWidth : null,
			content_client_width: contentEl ? contentEl.clientWidth : null,
			content_overflow: contentEl
				? contentEl.scrollWidth > contentEl.clientWidth + 1
				: false,
			field_scroll_width: fieldEl ? fieldEl.scrollWidth : null,
			field_client_width: fieldEl ? fieldEl.clientWidth : null,
			field_overflow: fieldEl
				? fieldEl.scrollWidth > fieldEl.clientWidth + 1
				: false,
			attr_scroll_width: attrEl ? attrEl.scrollWidth : null,
			attr_client_width: attrEl ? attrEl.clientWidth : null,
			attr_overflow: attrEl
				? attrEl.scrollWidth > attrEl.clientWidth + 1
				: false,
			field_bbox: fieldRect
				? {
						x: Math.round(fieldRect.x),
						y: Math.round(fieldRect.y),
						width: Math.round(fieldRect.width),
						height: Math.round(fieldRect.height),
						right: Math.round(fieldRect.right),
					}
				: null,
			attribution_bbox: attrRect
				? {
						x: Math.round(attrRect.x),
						y: Math.round(attrRect.y),
						width: Math.round(attrRect.width),
						height: Math.round(attrRect.height),
						right: Math.round(attrRect.right),
					}
				: null,
			link_bbox: linkRect
				? {
						x: Math.round(linkRect.x),
						y: Math.round(linkRect.y),
						width: Math.round(linkRect.width),
						height: Math.round(linkRect.height),
						right: Math.round(linkRect.right),
					}
				: null,
			link_href: linkEl?.getAttribute("href") ?? null,
			link_rel: linkEl?.getAttribute("rel") ?? null,
			opacity: attrEl ? Number(getComputedStyle(attrEl).opacity) : null,
			line_height: attrEl ? getComputedStyle(attrEl).lineHeight : null,
			contrast_text_vs_bg: contrastRatio(textFg, bg),
			contrast_link_vs_bg: contrastRatio(linkFg, bg),
			contrast_status_vs_bg: contrastRatio(statusFg, bg),
		};
	});
}

async function setupMockPulipStatusDriver(page: Page) {
	await page.evaluate(async () => {
		const mod = await import("/src/lib/tts/pulip-tts.ts");
		let mockWorker: {
			onmessage: ((ev: MessageEvent) => void) | null;
			onerror: ((ev: ErrorEvent) => void) | null;
			postMessage: (m: unknown) => void;
			terminate: () => void;
		} | null = null;
		let lastId = 1;
		const mockAudio = {
			state: "running",
			currentTime: 0,
			destination: {},
			resume: async () => {},
			createBuffer: (_c: number, len: number, sr: number) => ({
				duration: len / sr,
				getChannelData: () => new Float32Array(len),
			}),
			createBufferSource: () => ({
				buffer: null,
				onended: null,
				connect: () => {},
				start: () => {},
				stop: () => {},
			}),
		};
		const engine = new mod.PulipTtsEngine({
			createWorker: () => {
				mockWorker = {
					onmessage: null,
					onerror: null,
					postMessage: (msg: unknown) => {
						const m = msg as { id?: number };
						if (typeof m?.id === "number") lastId = m.id;
					},
					terminate: () => {},
				};
				return mockWorker;
			},
			createAudioContext: () => mockAudio,
		});
		mod.setPulipEngineForTest(engine);

		(window as unknown as Record<string, unknown>).__PULIP_UT_DRIVER__ = {
			startDownloading: (progress: number) => {
				void mod.speakWithPulipTts({ text: "브라우저 테스트 음성" }).catch(() => {});
				mockWorker?.onmessage?.({
					data: { type: "progress", value: progress },
				} as MessageEvent);
			},
			emitReady: () => {
				mockWorker?.onmessage?.({ data: { type: "ready" } } as MessageEvent);
			},
			emitFallback: () => {
				mockWorker?.onmessage?.({
					data: {
						type: "error",
						id: lastId,
						code: "DOWNLOAD_FAILED",
						message: "offline",
					},
				} as MessageEvent);
			},
			reset: () => {
				mod.resetPulipSessionForTest();
			},
		};
	});
}

test("PulipTTS adversarial UI/UX verification at desktop 1280x800 and mobile 390x844", async ({
	page,
}) => {
	const outDir = process.env.PULIP_UT_OUT_DIR || "";
	if (outDir) mkdirSync(outDir, { recursive: true });

	// 1. Desktop 1280x800
	await page.setViewportSize({ width: 1280, height: 800 });
	await bootSettingsVoice(page);

	const attribution = page.getByTestId("pulip-tts-attribution");
	await expect(attribution).toBeVisible();
	await expect(page.getByTestId("pulip-tts-size-hint")).toContainText(
		"한국어 브라우저 음성 (최초 1회 약 10MB·오프라인 동작):",
	);
	await expect(page.getByTestId("pulip-tts-status")).toHaveCount(0);

	await setupMockPulipStatusDriver(page);

	// Downloading 45%
	await page.evaluate(() => {
		(
			window as unknown as {
				__PULIP_UT_DRIVER__: { startDownloading: (p: number) => void };
			}
		).__PULIP_UT_DRIVER__.startDownloading(0.45);
	});
	const statusEl = page.getByTestId("pulip-tts-status");
	await expect(statusEl).toBeVisible();
	const downloadingText = (await statusEl.textContent())?.trim() ?? "";
	expect(downloadingText).toBe("한국어 음성 모델 다운로드 중… 45%");

	await attribution.scrollIntoViewIfNeeded();
	const desktopMetrics = await measureLayoutAndContrast(page);
	expect(desktopMetrics.document_overflow).toBe(false);
	expect(desktopMetrics.field_overflow).toBe(false);
	expect(desktopMetrics.attr_overflow).toBe(false);
	expect(desktopMetrics.opacity).toBe(1);
	expect(desktopMetrics.contrast_text_vs_bg).toBeGreaterThanOrEqual(4.5);
	expect(desktopMetrics.contrast_link_vs_bg).toBeGreaterThanOrEqual(4.5);
	expect(desktopMetrics.link_bbox).not.toBeNull();
	expect(desktopMetrics.link_bbox!.width).toBeGreaterThan(40);
	expect(desktopMetrics.link_bbox!.right).toBeLessThanOrEqual(1280);

	const desktopShot = outDir
		? join(outDir, "pulip-ux-desktop-1280x800.png")
		: null;
	if (desktopShot) {
		await page.screenshot({ path: desktopShot });
	}

	// Ready
	await page.evaluate(() => {
		(
			window as unknown as {
				__PULIP_UT_DRIVER__: { emitReady: () => void };
			}
		).__PULIP_UT_DRIVER__.emitReady();
	});
	await expect(statusEl).toHaveText("한국어 음성 준비 완료 (오프라인 사용 가능)");
	const readyText = (await statusEl.textContent())?.trim() ?? "";

	// Fallback
	await page.evaluate(() => {
		(
			window as unknown as {
				__PULIP_UT_DRIVER__: { emitFallback: () => void };
			}
		).__PULIP_UT_DRIVER__.emitFallback();
	});
	await expect(statusEl).toHaveText("기기 기본 브라우저 음성으로 자동 전환됨");
	const fallbackText = (await statusEl.textContent())?.trim() ?? "";

	// Verify nextain hides PulipTTS clutter
	await page.getByTestId("gateway-tts-provider").selectOption("nextain");
	await expect(attribution).toHaveCount(0);
	const hiddenOnNextainDesktop = (await attribution.count()) === 0;

	// Restore browser provider + downloading state for Mobile 390x844
	await page.getByTestId("gateway-tts-provider").selectOption("browser");
	await expect(attribution).toBeVisible();
	await setupMockPulipStatusDriver(page);
	await page.evaluate(() => {
		(
			window as unknown as {
				__PULIP_UT_DRIVER__: { startDownloading: (p: number) => void };
			}
		).__PULIP_UT_DRIVER__.startDownloading(0.45);
	});
	await expect(statusEl).toHaveText("한국어 음성 모델 다운로드 중… 45%");

	// Hide side chat panel so Settings gets full 390px mobile width
	const hideChatBtn = page.getByRole("button", { name: /채팅 숨기기/i });
	if (await hideChatBtn.isVisible()) {
		await hideChatBtn.click();
	}
	await page.setViewportSize({ width: 390, height: 844 });
	await attribution.scrollIntoViewIfNeeded();
	await expect(attribution).toBeVisible();

	const mobileMetrics = await measureLayoutAndContrast(page);
	expect(mobileMetrics.document_overflow).toBe(false);
	expect(mobileMetrics.field_overflow).toBe(false);
	expect(mobileMetrics.attr_overflow).toBe(false);
	expect(mobileMetrics.opacity).toBe(1);
	expect(mobileMetrics.attribution_bbox).not.toBeNull();
	expect(mobileMetrics.attribution_bbox!.right).toBeLessThanOrEqual(390);
	expect(mobileMetrics.link_bbox).not.toBeNull();
	expect(mobileMetrics.link_bbox!.width).toBeGreaterThan(40);
	expect(mobileMetrics.link_bbox!.right).toBeLessThanOrEqual(390);
	expect(mobileMetrics.contrast_text_vs_bg).toBeGreaterThanOrEqual(4.5);
	expect(mobileMetrics.contrast_link_vs_bg).toBeGreaterThanOrEqual(4.5);

	const mobileShot = outDir
		? join(outDir, "pulip-ux-mobile-390x844.png")
		: null;
	if (mobileShot) {
		await page.screenshot({ path: mobileShot });
	}

	// Verify nextain also hides clutter at mobile width
	await page.getByTestId("gateway-tts-provider").selectOption("nextain");
	await expect(attribution).toHaveCount(0);
	const hiddenOnNextainMobile = (await attribution.count()) === 0;

	// Clean up status
	await page.evaluate(() => {
		(
			window as unknown as {
				__PULIP_UT_DRIVER__: { reset: () => void };
			}
		).__PULIP_UT_DRIVER__.reset();
	});

	if (outDir) {
		const report = {
			desktop_overflow:
				desktopMetrics.document_overflow ||
				desktopMetrics.field_overflow ||
				desktopMetrics.attr_overflow,
			mobile_overflow:
				mobileMetrics.document_overflow ||
				mobileMetrics.field_overflow ||
				mobileMetrics.attr_overflow,
			desktop_metrics: desktopMetrics,
			mobile_metrics: mobileMetrics,
			link_bbox: {
				desktop: desktopMetrics.link_bbox,
				mobile: mobileMetrics.link_bbox,
			},
			attribution_hidden_on_nextain:
				hiddenOnNextainDesktop && hiddenOnNextainMobile,
			status_strings_checked: {
				idle_hidden: true,
				downloading_45: downloadingText,
				ready: readyText,
				fallback: fallbackText,
			},
			screenshots: {
				desktop: desktopShot,
				mobile: mobileShot,
			},
			command:
				process.env.PULIP_UT_CMD ||
				"PLAYWRIGHT_PORT=1439 PULIP_UT_OUT_DIR=/home/nextain/naia/tmp pnpm exec playwright test e2e/pulip-tts-ux.spec.ts",
		};
		writeFileSync(
			join(outDir, "pulip-ux-browser-ut.json"),
			`${JSON.stringify(report, null, 2)}\n`,
			"utf8",
		);
	}
});
