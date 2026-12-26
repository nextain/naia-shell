import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

const REAL_ALPHA_ONNX_PATH =
	process.env.ALPHA_ONNX_MODEL_PATH ||
	"/data/alpha-pulip-emotion-poc-1226/smoke_receipt/alpha-emotion-v1-int8.onnx.gz";
const LOCAL_ORT_WASM_PATH = resolve(
	process.cwd(),
	"node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
);
const SCREENSHOT_DIR =
	process.env.CUSTOM_VOICE_E2E_OUT_DIR ||
	"/data/alpha-shell-custom-browser-voice-1227-artifacts/e2e-screenshots";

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

async function routeLocalOrtWasm(page: Page) {
	if (!existsSync(LOCAL_ORT_WASM_PATH)) return;
	const wasmBytes = readFileSync(LOCAL_ORT_WASM_PATH);
	await page.route(
		"https://cdn.jsdelivr.net/npm/onnxruntime-web@*/dist/ort-wasm-simd-threaded.wasm",
		async (route) => {
			await route.fulfill({
				status: 200,
				contentType: "application/wasm",
				headers: {
					"Access-Control-Allow-Origin": "*",
				},
				body: wasmBytes,
			});
		},
	);
}

async function openVoiceSettings(page: Page) {
	await expect(page.locator(".app-bar-settings")).toBeVisible({
		timeout: 25_000,
	});
	await page.locator(".app-bar-settings").click();
	await expect(page.locator('[data-settings-tab="voice"]')).toBeVisible({
		timeout: 15_000,
	});
	await page.locator('[data-settings-tab="voice"]').click();
	await expect(page.getByTestId("custom-browser-voice-section")).toBeVisible({
		timeout: 15_000,
	});
}

async function measureSectionOverflow(page: Page) {
	return page.evaluate(() => {
		const doc = document.documentElement;
		const section = document.querySelector(
			'[data-testid="custom-browser-voice-section"]',
		);
		const rect = section?.getBoundingClientRect();
		return {
			viewport: { width: window.innerWidth, height: window.innerHeight },
			documentOverflow: doc.scrollWidth > doc.clientWidth + 1,
			sectionOverflow: section
				? section.scrollWidth > section.clientWidth + 1
				: false,
			sectionRight: rect ? Math.round(rect.right) : 0,
			sectionWidth: rect ? Math.round(rect.width) : 0,
		};
	});
}

async function measureSpeakerSelect(page: Page, testId: string) {
	const locator = page.getByTestId(testId);
	await expect(locator).toBeVisible();
	const box = await locator.boundingBox();
	const styles = await locator.evaluate((el) => {
		const cs = window.getComputedStyle(el);
		return {
			paddingRight: cs.paddingRight,
			paddingLeft: cs.paddingLeft,
			minWidth: cs.minWidth,
			minHeight: cs.minHeight,
			fontSize: cs.fontSize,
			backgroundPosition: cs.backgroundPosition,
		};
	});
	return {
		width: box ? Math.round(box.width * 100) / 100 : 0,
		height: box ? Math.round(box.height * 100) / 100 : 0,
		...styles,
	};
}

test("Custom browser voice (.onnx.gz) real ONNX upload, OPFS persistence, PCM preview, invalid rejection, reload, delete, and desktop/mobile layout", async ({
	page,
}) => {
	test.setTimeout(90_000);
	expect(
		existsSync(REAL_ALPHA_ONNX_PATH),
		`Real ONNX model missing: ${REAL_ALPHA_ONNX_PATH}`,
	).toBe(true);
	mkdirSync(SCREENSHOT_DIR, { recursive: true });

	const pageErrors: string[] = [];
	const consoleErrors: string[] = [];
	page.on("pageerror", (err) => pageErrors.push(String(err)));
	page.on("console", (msg) => {
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});

	await routeLocalOrtWasm(page);
	await page.addInitScript(TAURI_MOCK);
	await page.addInitScript({ content: TAURI_BASE_MOCK_FALLBACK });
	await page.addInitScript({ content: SEED_ADK_PATH });
	await page.addInitScript(() => {
		// Track real Web Audio buffer playback calls from PulipTTS synthesis
		(window as unknown as Record<string, unknown>).__PULIP_AUDIO_BUFFERS__ = [];
		const OrigAudioCtx = window.AudioContext;
		if (typeof OrigAudioCtx === "function") {
			const origCreateBuffer = OrigAudioCtx.prototype.createBuffer;
			OrigAudioCtx.prototype.createBuffer = function (
				channels: number,
				length: number,
				sampleRate: number,
			) {
				(
					window as unknown as {
						__PULIP_AUDIO_BUFFERS__: Array<{
							channels: number;
							length: number;
							sampleRate: number;
						}>;
					}
				).__PULIP_AUDIO_BUFFERS__.push({ channels, length, sampleRate });
				return origCreateBuffer.call(this, channels, length, sampleRate);
			};
		}

		if (sessionStorage.getItem("custom-voice-e2e-seeded")) return;
		sessionStorage.setItem("custom-voice-e2e-seeded", "1");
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
				ttsVoice: "pulip",
				onboardingComplete: true,
			}),
		);
	});

	// 1. Desktop 1280x800 boot & open Voice Settings
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto("/");
	await openVoiceSettings(page);

	const section = page.getByTestId("custom-browser-voice-section");
	await expect(page.getByTestId("custom-browser-voice-storage")).toHaveText(
		"OPFS",
	);

	// 2. Upload REAL 6.8MB alpha-emotion-v1-int8.onnx.gz -> worker validates schema & persists to OPFS
	const fileInput = page.getByTestId("custom-browser-voice-input");
	await fileInput.setInputFiles(REAL_ALPHA_ONNX_PATH);

	const itemRow = page.getByTestId(
		"custom-browser-voice-item-alpha-emotion-v1-int8",
	);
	await expect(itemRow).toBeVisible({ timeout: 30_000 });
	await expect(itemRow).toContainText("alpha-emotion-v1-int8");
	await expect(itemRow).toContainText("MB");
	await expect(
		page.getByTestId(
			"custom-browser-voice-emotion-badge-alpha-emotion-v1-int8",
		),
	).toHaveText("감정 지원");
	await expect(
		page.getByTestId("custom-browser-voice-speaker-alpha-emotion-v1-int8"),
	).toHaveValue("3");
	await expect(
		page.getByTestId("custom-browser-voice-emotion-presets"),
	).toBeVisible();
	await expect(page.getByTestId("custom-browser-voice-status")).toHaveText(
		"저장됨 (OPFS)",
	);

	// 3. Verify unified preview copy, select joy emotion preset, and click preview -> real ONNX WASM PCM synthesis runs!
	const previewBtn = page.getByTestId(
		"custom-browser-voice-preview-alpha-emotion-v1-int8",
	);
	await expect(previewBtn).toHaveText("미리 듣기");
	await page.getByTestId("custom-voice-emotion-preset-joy").click();
	await previewBtn.click();

	await expect
		.poll(
			() =>
				page.evaluate(
					() =>
						(
							window as unknown as {
								__PULIP_AUDIO_BUFFERS__: Array<{
									length: number;
									sampleRate: number;
								}>;
							}
						).__PULIP_AUDIO_BUFFERS__.length,
				),
			{ timeout: 25_000 },
		)
		.toBeGreaterThan(0);

	const pcmMeta = await page.evaluate(
		() =>
			(
				window as unknown as {
					__PULIP_AUDIO_BUFFERS__: Array<{
						channels: number;
						length: number;
						sampleRate: number;
					}>;
				}
			).__PULIP_AUDIO_BUFFERS__[0],
	);
	expect(pcmMeta.sampleRate).toBe(24000);
	expect(pcmMeta.length).toBeGreaterThan(1000);

	// Desktop layout check + computed-style speaker select check + screenshot
	await section.scrollIntoViewIfNeeded();
	const desktopMetrics = await measureSectionOverflow(page);
	const desktopSpeaker = await measureSpeakerSelect(
		page,
		"custom-browser-voice-speaker-alpha-emotion-v1-int8",
	);
	console.log("DESKTOP_SPEAKER_METRICS", JSON.stringify(desktopSpeaker));
	expect(desktopMetrics.documentOverflow).toBe(false);
	expect(desktopMetrics.sectionOverflow).toBe(false);
	expect(desktopMetrics.sectionRight).toBeLessThanOrEqual(1280);
	expect(
		Number.parseFloat(desktopSpeaker.paddingRight),
	).toBeGreaterThanOrEqual(36);
	expect(Number.parseFloat(desktopSpeaker.minWidth)).toBeGreaterThanOrEqual(
		104,
	);
	expect(desktopSpeaker.width).toBeGreaterThanOrEqual(104);
	const desktopShot = join(SCREENSHOT_DIR, "custom-voice-desktop-1280x800.png");
	await page.screenshot({ path: desktopShot });

	// 4. Mobile 390x844 layout check + computed-style speaker select check + screenshot
	const hideChatBtn = page.getByRole("button", { name: /채팅 숨기기/i });
	if (await hideChatBtn.isVisible()) {
		await hideChatBtn.click();
	}
	await page.setViewportSize({ width: 390, height: 844 });
	await section.scrollIntoViewIfNeeded();
	await expect(itemRow).toBeVisible();
	const mobileMetrics = await measureSectionOverflow(page);
	const mobileSpeaker = await measureSpeakerSelect(
		page,
		"custom-browser-voice-speaker-alpha-emotion-v1-int8",
	);
	console.log("MOBILE_SPEAKER_METRICS", JSON.stringify(mobileSpeaker));
	expect(mobileMetrics.documentOverflow).toBe(false);
	expect(mobileMetrics.sectionOverflow).toBe(false);
	expect(mobileMetrics.sectionRight).toBeLessThanOrEqual(390);
	expect(
		Number.parseFloat(mobileSpeaker.paddingRight),
	).toBeGreaterThanOrEqual(36);
	expect(Number.parseFloat(mobileSpeaker.minWidth)).toBeGreaterThanOrEqual(104);
	expect(mobileSpeaker.width).toBeGreaterThanOrEqual(104);
	const mobileShot = join(SCREENSHOT_DIR, "custom-voice-mobile-390x844.png");
	await page.screenshot({ path: mobileShot });

	// Restore desktop viewport for reload + bogus rejection + delete checks
	await page.setViewportSize({ width: 1280, height: 800 });

	// 5. Reload page -> custom model persists in OPFS & remains selected!
	await page.reload();
	await openVoiceSettings(page);
	await expect(
		page.getByTestId("custom-browser-voice-item-alpha-emotion-v1-int8"),
	).toBeVisible({ timeout: 15_000 });
	await expect(
		page.getByTestId("custom-browser-voice-item-alpha-emotion-v1-int8"),
	).toHaveAttribute("data-selected", "true");
	await expect(page.getByTestId("browser-tts-voice")).toHaveValue(
		"custom:alpha-emotion-v1-int8:3",
	);

	// 6. Upload bogus .onnx file -> rejected cleanly with clear user error and ZERO orphan entries in OPFS
	const bogusPath = join(SCREENSHOT_DIR, "bogus-invalid.onnx");
	writeFileSync(bogusPath, Buffer.from("not-a-valid-onnx-protobuf-file"));
	try {
		await page.getByTestId("custom-browser-voice-input").setInputFiles(bogusPath);
		await expect(page.getByTestId("custom-browser-voice-error")).toHaveText(
			"유효한 PulipTTS 호환 ONNX 모델이 아닙니다.",
			{ timeout: 15_000 },
		);
	} finally {
		rmSync(bogusPath, { force: true });
	}
	await expect(
		page.getByTestId("custom-browser-voice-item-bogus-invalid"),
	).toHaveCount(0);

	// Verify OPFS voice-models directory has zero bogus entries
	const opfsEntriesAfterBogus = await page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const adk = await root.getDirectoryHandle("naia-adk");
		const settings = await adk.getDirectoryHandle("naia-settings");
		const voiceModels = await settings.getDirectoryHandle("voice-models");
		const names: string[] = [];
		for await (const [name] of (
			voiceModels as unknown as AsyncIterable<[string, unknown]>
		)) {
			names.push(name);
		}
		return names.sort();
	});
	expect(opfsEntriesAfterBogus).toEqual([
		"alpha-emotion-v1-int8.meta.json",
		"alpha-emotion-v1-int8.onnx.gz",
	]);

	// 7. Delete custom model -> removed cleanly & reverted to built-in "pulip"
	await page
		.getByTestId("custom-browser-voice-delete-alpha-emotion-v1-int8")
		.click();
	await expect(
		page.getByTestId("custom-browser-voice-item-alpha-emotion-v1-int8"),
	).toHaveCount(0);
	await expect(page.getByTestId("browser-tts-voice")).toHaveValue("pulip");

	const opfsEntriesAfterDelete = await page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const adk = await root.getDirectoryHandle("naia-adk");
		const settings = await adk.getDirectoryHandle("naia-settings");
		const voiceModels = await settings.getDirectoryHandle("voice-models");
		const names: string[] = [];
		for await (const [name] of (
			voiceModels as unknown as AsyncIterable<[string, unknown]>
		)) {
			names.push(name);
		}
		return names;
	});
	expect(opfsEntriesAfterDelete).toEqual([]);

	expect(pageErrors).toEqual([]);
	const voiceOrRuntimeConsoleErrors = consoleErrors.filter(
		(msg) =>
			!/dev\.naia\.land\/api\/announcements|ERR_CONNECTION_REFUSED|ERR_FAILED|status of 404/i.test(
				msg,
			),
	);
	expect(voiceOrRuntimeConsoleErrors).toEqual([]);
});
