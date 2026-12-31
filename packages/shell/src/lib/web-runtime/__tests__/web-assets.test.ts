import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setLocale } from "../../i18n";
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncWebSttOnSpeakingChange } from "../../../components/ChatArea";
import {
	isReadyToChat,
	loadConfig,
	resolveThinkingLevel,
	resolveWebThinkingEnabled,
	saveConfig,
} from "../../config";
import {
	loadGuestAssetManifest,
	type GuestAssetFetch,
} from "../vivari-guest-assets";
import {
	RETIRED_WEB_BACKGROUND_FILENAMES,
	WEB_BACKGROUND_ASSETS,
	WEB_DEFAULT_BACKGROUND,
	WEB_DEFAULT_BACKGROUND_URL,
	WEB_DEFAULT_NVA,
	WEB_DEFAULT_VRM,
	WEB_NVA_ASSETS,
	WEB_NVA_THUMBNAILS,
	WEB_VRM_ASSETS,
	getMediaFormatBadge,
	getWebBasePath,
	isRetiredWebBackground,
	isLegacyWebNaiaSelection,
	isMobileWebRuntime,
	isNarrowPortraitScreen,
	isWebBundledAssetUrl,
	isWebMode,
	mobileWebLayout,
	normalizeRetiredWebBackgroundInRecord,
	resolveWebPublicAssetUrl,
	setWebAssetsModeForTests,
} from "../web-assets";

afterEach(() => {
	setWebAssetsModeForTests(null);
	localStorage.clear();
});

describe("isWebMode", () => {
	it("follows the test override when set", () => {
		setWebAssetsModeForTests(true);
		expect(isWebMode()).toBe(true);
		setWebAssetsModeForTests(false);
		expect(isWebMode()).toBe(false);
	});

	it("falls back to the build mode when the override is cleared", () => {
		// vitest runs with MODE=test, never "web".
		expect(import.meta.env.MODE).not.toBe("web");
		expect(isWebMode()).toBe(false);
	});
});

describe("web bundled catalogs", () => {
	it("exposes 4 VRM entries with absolute dist URLs", () => {
		expect(WEB_VRM_ASSETS).toHaveLength(4);
		for (const asset of WEB_VRM_ASSETS) {
			expect(asset.filename).toMatch(/\.vrm$/);
			expect(asset.url).toBe(`/avatars/${asset.filename}`);
			expect(asset.label.length).toBeGreaterThan(0);
		}
	});

	it("exposes 9 background entries with animated autumn office first, sky-garden live mp4, no dawn-city or war-room, and no parenthesized animated labels", () => {
		expect(WEB_BACKGROUND_ASSETS).toHaveLength(9);
		expect(WEB_BACKGROUND_ASSETS.map((asset) => asset.filename)).toEqual([
			"naia-autumn-office-live.mp4",
			"naia-starlight-lake-live.mp4",
			"naia-rainy-studio-live.mp4",
			"naia-sky-garden-live.mp4",
			"naia-autumn-office.webp",
			"naia-starlight-lake.webp",
			"naia-rainy-studio.webp",
			"naia-sunrise-river.webp",
			"naia-sky-garden.webp",
		]);
		expect(WEB_BACKGROUND_ASSETS.map((asset) => asset.label)).toEqual([
			"가을 사무실",
			"오로라 별빛 호수",
			"비 오는 작업실",
			"하늘 정원",
			"가을 사무실",
			"오로라 별빛 호수",
			"비 오는 작업실",
			"강변 해돋이",
			"하늘 정원",
		]);
		expect(WEB_BACKGROUND_ASSETS.map((asset) => asset.kind)).toEqual([
			"video",
			"video",
			"video",
			"video",
			"image",
			"image",
			"image",
			"image",
			"image",
		]);
		for (const asset of WEB_BACKGROUND_ASSETS) {
			expect(asset.url).toBe(`/backgrounds/${asset.filename}`);
		}
		const publicBgDir = resolve(__dirname, "../../../../public/backgrounds");
		expect(existsSync(resolve(publicBgDir, "naia-dawn-city-uhd.webp"))).toBe(false);
		expect(
			existsSync(resolve(publicBgDir, "naia-jina-minho-war-room-uhd.webp")),
		).toBe(false);
	});

	it("formats uppercase media extension badges (normalizing .jpeg to JPG)", () => {
		expect(getMediaFormatBadge("naia-autumn-office-live.mp4")).toBe("MP4");
		expect(getMediaFormatBadge("/backgrounds/naia-sky-garden.webp")).toBe("WEBP");
		expect(getMediaFormatBadge("photo.jpeg")).toBe("JPG");
		expect(getMediaFormatBadge("photo.JPG")).toBe("JPG");
		expect(getMediaFormatBadge("clip.webm?v=1")).toBe("WEBM");
		expect(getMediaFormatBadge("image.png")).toBe("PNG");
		expect(getMediaFormatBadge("noext")).toBe("");
	});

	it("exposes 5 NVA bundle names with naia as default", () => {
		expect(WEB_NVA_ASSETS).toEqual([
			"naia",
			"jina",
			"jina-anime",
			"minho",
			"minho-anime",
		]);
		expect(WEB_DEFAULT_NVA).toBe("naia");
	});

	it("ships thumbnail, manifest.json, and clips/idle.webm on disk for every WEB_NVA_ASSETS bundle", () => {
		const publicDir = resolve(__dirname, "../../../../public");
		for (const bundle of WEB_NVA_ASSETS) {
			const thumbnail = WEB_NVA_THUMBNAILS[bundle];
			expect(
				thumbnail,
				`missing WEB_NVA_THUMBNAILS entry for ${bundle}`,
			).toBeTruthy();
			const relThumbnail = thumbnail.replace(/^\/+/, "");
			expect(
				existsSync(resolve(publicDir, relThumbnail)),
				`missing thumbnail on disk: ${relThumbnail}`,
			).toBe(true);
			expect(
				existsSync(resolve(publicDir, "nva", bundle, "manifest.json")),
				`missing manifest.json on disk for ${bundle}`,
			).toBe(true);
			expect(
				existsSync(resolve(publicDir, "nva", bundle, "clips", "idle.webm")),
				`missing clips/idle.webm on disk for ${bundle}`,
			).toBe(true);
		}
	});

	it("normalizes official web Minho aliases to minho while preserving minho-anime and user paths", () => {
		setWebAssetsModeForTests(true);
		for (const nvaModel of [
			"minho",
			"minho-original",
			"av-def-minho",
			"av-default-minho",
			"av-def-minho-original",
			"av-default-minho-original",
			"opfs://user/minho",
		]) {
			localStorage.setItem("naia-config", JSON.stringify({ nvaModel }));
			expect(loadConfig()?.nvaModel).toBe(
				nvaModel.includes("/") ? nvaModel : "minho",
			);
		}
		localStorage.setItem("naia-config", JSON.stringify({ nvaModel: "minho-anime" }));
		expect(loadConfig()?.nvaModel).toBe("minho-anime");
	});

	it("maps saved naia-anime nvaModel to naia when reading config", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				avatarProvider: "naia-video-avatar",
				nvaModel: "naia-anime",
			}),
		);
		expect(loadConfig()?.nvaModel).toBe("naia");
	});

	it("maps legacy Naia VRMs to Naia NVA without changing other selections", () => {
		for (const model of ["Naia.vrm", "Naia-Base.vrm", "Naia-Hair.vrm"]) {
			expect(
				isLegacyWebNaiaSelection({
					avatarProvider: "vrm",
					vrmModel: `/avatars/${model}`,
				}),
			).toBe(true);
		}
		expect(
			isLegacyWebNaiaSelection({
				avatarProvider: "vrm",
				vrmModel: "/avatars/03-OL_Woman.vrm",
			}),
		).toBe(false);
		expect(
			isLegacyWebNaiaSelection({
				avatarProvider: "naia-video-avatar",
				vrmModel: "Naia.vrm",
			}),
		).toBe(false);
	});

	it("defaults to the official aurora lake while keeping the autumn office available", () => {
		expect(WEB_DEFAULT_VRM).toBe(WEB_VRM_ASSETS[0].url);
		expect(WEB_DEFAULT_BACKGROUND).toBe("naia-starlight-lake-live.mp4");
		expect(
			WEB_BACKGROUND_ASSETS.find(
				(asset) => asset.filename === WEB_DEFAULT_BACKGROUND,
			)?.kind,
		).toBe("video");
		expect(WEB_BACKGROUND_ASSETS).toEqual(expect.arrayContaining([
			expect.objectContaining({ filename: "naia-starlight-lake.webp", kind: "image" }),
			expect.objectContaining({ filename: "naia-autumn-office-live.mp4", kind: "video" }),
		]));
		expect(WEB_DEFAULT_BACKGROUND_URL).toBe(
			`/backgrounds/${WEB_DEFAULT_BACKGROUND}`,
		);
	});
});

describe("isWebBundledAssetUrl", () => {
	it("accepts dist asset URLs", () => {
		expect(isWebBundledAssetUrl("/avatars/03-OL_Woman.vrm")).toBe(true);
		expect(isWebBundledAssetUrl("/backgrounds/naia-dawn-city-uhd.webp")).toBe(
			true,
		);
		expect(isWebBundledAssetUrl("avatars/03-OL_Woman.vrm")).toBe(true);
	});

	it("rejects workspace absolute paths and remote URLs", () => {
		expect(isWebBundledAssetUrl("/home/user/naia-adk/naia-settings")).toBe(
			false,
		);
		expect(isWebBundledAssetUrl("https://example.com/a.vrm")).toBe(false);
		expect(isWebBundledAssetUrl("blob:https://x/y")).toBe(false);
	});
});

describe("retired face-crop web backgrounds", () => {
	it("identifies retired face-crop and removed dawn-city/war-room filenames and paths", () => {
		for (const retired of RETIRED_WEB_BACKGROUND_FILENAMES) {
			expect(isRetiredWebBackground(retired)).toBe(true);
			expect(isRetiredWebBackground(`/backgrounds/${retired}`)).toBe(true);
		}
		expect(isRetiredWebBackground("naia-dawn-city-uhd.webp")).toBe(true);
		expect(isRetiredWebBackground("/backgrounds/naia-dawn-city-uhd.webp")).toBe(
			true,
		);
		expect(isRetiredWebBackground("naia-jina-minho-war-room-uhd.webp")).toBe(true);
		expect(isRetiredWebBackground("naia-autumn-office-live.mp4")).toBe(false);
		expect(isRetiredWebBackground("/backgrounds/naia-sky-garden.webp")).toBe(
			false,
		);
		expect(isRetiredWebBackground("")).toBe(false);
		expect(isRetiredWebBackground(null)).toBe(false);
	});

	it("replaces retired backgroundVideo and backgroundImage in stored records with default background", () => {
		const record: Record<string, unknown> = {
			backgroundVideo: "ol-woman-dusk.webp",
			backgroundImage: "/backgrounds/shino-uniform-dusk.webp",
		};
		expect(normalizeRetiredWebBackgroundInRecord(record)).toBe(true);
		expect(record.backgroundVideo).toBe(WEB_DEFAULT_BACKGROUND);
		expect(record.backgroundImage).toBe(WEB_DEFAULT_BACKGROUND_URL);

		expect(normalizeRetiredWebBackgroundInRecord(record)).toBe(false);
	});

	it("preserves desktop background filenames and provider readiness in loadConfig/saveConfig when isWebMode() is false", () => {
		setWebAssetsModeForTests(false);
		saveConfig({
			provider: "webllm",
			model: "Qwen3-4B-q4f16_1-MLC",
			apiKey: "",
			backgroundVideo: "ol-woman-dusk.webp",
			backgroundImage: "/backgrounds/shino-uniform-dusk.webp",
		});

		const desktopLoaded = loadConfig();
		expect(desktopLoaded?.backgroundVideo).toBe("ol-woman-dusk.webp");
		expect(desktopLoaded?.backgroundImage).toBe(
			"/backgrounds/shino-uniform-dusk.webp",
		);
		expect(isReadyToChat()).toBe(false);

		// In web mode, retired face-crop backgrounds are migrated and webllm needs no API key
		setWebAssetsModeForTests(true);
		const webLoaded = loadConfig();
		expect(webLoaded?.backgroundVideo).toBe(WEB_DEFAULT_BACKGROUND);
		expect(webLoaded?.backgroundImage).toBe(WEB_DEFAULT_BACKGROUND_URL);
		expect(isReadyToChat()).toBe(true);
	});

	it("does not pause or schedule resume of STT on desktop when setSpeaking fires, and only pauses/resumes in web mode", () => {
		const clearCooldownTimer = vi.fn();
		const pauseStt = vi.fn();
		const scheduleResumeStt = vi.fn();

		// Desktop mode: no STT pause or resume side effects
		setWebAssetsModeForTests(false);
		syncWebSttOnSpeakingChange({
			isSpeaking: true,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		syncWebSttOnSpeakingChange({
			isSpeaking: false,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(clearCooldownTimer).not.toHaveBeenCalled();
		expect(pauseStt).not.toHaveBeenCalled();
		expect(scheduleResumeStt).not.toHaveBeenCalled();

		// Web mode: keeps STT open by default for barge-in, pauses only when bargeInEnabled=false
		setWebAssetsModeForTests(true);
		syncWebSttOnSpeakingChange({
			isSpeaking: true,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(clearCooldownTimer).toHaveBeenCalledTimes(1);
		expect(pauseStt).not.toHaveBeenCalled();

		syncWebSttOnSpeakingChange({
			isSpeaking: true,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			bargeInEnabled: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(clearCooldownTimer).toHaveBeenCalledTimes(2);
		expect(pauseStt).toHaveBeenCalledTimes(1);

		syncWebSttOnSpeakingChange({
			isSpeaking: false,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(scheduleResumeStt).toHaveBeenCalledWith(800);
	});

	it("maps legacy thinkingLevel low/high to on (true) in resolveWebThinkingEnabled while preserving desktop resolveThinkingLevel", () => {
		expect(resolveWebThinkingEnabled({ thinkingLevel: "off" })).toBe(false);
		expect(resolveWebThinkingEnabled({ thinkingLevel: "low" })).toBe(true);
		expect(resolveWebThinkingEnabled({ thinkingLevel: "high" })).toBe(true);
		expect(resolveWebThinkingEnabled({ enableThinking: true })).toBe(true);
		expect(resolveWebThinkingEnabled({ enableThinking: false })).toBe(false);

		expect(resolveThinkingLevel({ thinkingLevel: "off" })).toBe("off");
		expect(resolveThinkingLevel({ thinkingLevel: "low" })).toBe("low");
		expect(resolveThinkingLevel({ thinkingLevel: "high" })).toBe("high");
		expect(resolveThinkingLevel({ enableThinking: true })).toBe("low");
	});
});

beforeEach(async () => { await setLocale("ko"); });


describe("web phone layout", () => {
 it("recognizes phones including desktop-site mode and excludes PCs and landscape tablets", () => {
  expect(mobileWebLayout(true, 412, 892, true, 412)).toEqual({ mobile: true, zoom: 1 });
  expect(mobileWebLayout(true, 412, 892, true, 980)).toEqual({ mobile: true, zoom: 980 / 412 });
  expect(mobileWebLayout(false, 1920, 1080, false, 1920)).toEqual({ mobile: false, zoom: 1 });
  expect(mobileWebLayout(true, 1024, 768, false, 1024)).toEqual({ mobile: false, zoom: 1 });
 });
 it("updates and removes root attributes and zoom on resize and mode changes", () => {
  const width = vi.spyOn(screen, "width", "get").mockReturnValue(412);
  const height = vi.spyOn(screen, "height", "get").mockReturnValue(892);
  const viewport = vi.spyOn(window, "innerWidth", "get").mockReturnValue(980);
  const viewportHeight = vi.spyOn(window, "innerHeight", "get").mockReturnValue(2120);
  const match = vi.fn().mockImplementation((query) => ({ matches: query.includes("coarse") || query.includes("portrait") }) as MediaQueryList);
  vi.stubGlobal("matchMedia", match);
  setWebAssetsModeForTests(true);
  expect(document.documentElement.dataset.naiaMobile).toBe("true");
  expect(isNarrowPortraitScreen()).toBe(true);
  expect(isMobileWebRuntime()).toBe(true);
  // 좁은 세로 화면 공통 규칙: data-naia-web="true" 없이도(모바일 앱 셸) 동일하게 적용된다.
  setWebAssetsModeForTests(false);
  expect(document.documentElement.dataset.naiaWeb).toBeUndefined();
  expect(document.documentElement.dataset.naiaMobile).toBe("true");
  expect(isNarrowPortraitScreen()).toBe(true);
  expect(Number(document.documentElement.style.zoom)).toBeCloseTo(980 / 412);
  expect(parseFloat(document.documentElement.style.getPropertyValue("--naia-vh"))).toBeCloseTo(2120 / (980 / 412) / 100);
  expect(parseFloat(document.documentElement.style.getPropertyValue("--naia-vw"))).toBeCloseTo(4.12);
  viewportHeight.mockReturnValue(1800);
  window.dispatchEvent(new Event("resize"));
  expect(parseFloat(document.documentElement.style.getPropertyValue("--naia-vh"))).toBeCloseTo(1800 / (980 / 412) / 100);
  height.mockReturnValue(412); width.mockReturnValue(892);
  match.mockImplementation(() => ({ matches: false }) as MediaQueryList);
  window.dispatchEvent(new Event("orientationchange"));
  expect(document.documentElement.dataset.naiaMobile).toBeUndefined();
  expect(isNarrowPortraitScreen()).toBe(false);
  expect(isMobileWebRuntime()).toBe(false);
  expect(document.documentElement.style.zoom).toBe("");
  expect(document.documentElement.style.getPropertyValue("--naia-vh")).toBe("");
  expect(document.documentElement.style.getPropertyValue("--naia-vw")).toBe("");
  width.mockRestore(); height.mockRestore(); viewport.mockRestore(); viewportHeight.mockRestore(); vi.unstubAllGlobals();
 });
});

describe("getWebBasePath defense-in-depth /app/ detection", () => {
	it("auto-detects /app/ from window.location.pathname when BASE_URL is /", () => {
		const prev = window.location.pathname;
		try {
			window.history.replaceState({}, "", "/app/");
			expect(getWebBasePath()).toBe("/app/");
			expect(resolveWebPublicAssetUrl("/brand/logo.png")).toBe(
				"/app/brand/logo.png",
			);
			expect(resolveWebPublicAssetUrl("/charcard/baek-hajin.png")).toBe(
				"/app/charcard/baek-hajin.png",
			);
			expect(resolveWebPublicAssetUrl("/charcard/seo-yunha.png")).toBe(
				"/app/charcard/seo-yunha.png",
			);
			expect(resolveWebPublicAssetUrl("charcard/baek-hajin.png")).toBe(
				"/app/charcard/baek-hajin.png",
			);
			expect(
				resolveWebPublicAssetUrl("/app/charcard/baek-hajin.png", "/app/"),
			).toBe("/app/charcard/baek-hajin.png");

			window.history.replaceState({}, "", "/app");
			expect(getWebBasePath()).toBe("/app/");

			window.history.replaceState({}, "", "/app/workspace");
			expect(getWebBasePath()).toBe("/app/");

			expect(getWebBasePath("/custom")).toBe("/custom/");
			expect(resolveWebPublicAssetUrl("/charcard/baek-hajin.png", "/custom/")).toBe(
				"/custom/charcard/baek-hajin.png",
			);

			window.history.replaceState({}, "", "/");
			expect(getWebBasePath()).toBe("/");
			expect(resolveWebPublicAssetUrl("charcard/baek-hajin.png", "/")).toBe(
				"/charcard/baek-hajin.png",
			);
		} finally {
			window.history.replaceState({}, "", prev || "/");
		}
	});

	it("returns /app/ on /visual-agent routes and loads codex-guest manifest from /app/codex-guest/manifest.json", async () => {
		const prev = window.location.pathname;
		try {
			window.history.replaceState({}, "", "/visual-agent/alpha-yang");
			expect(getWebBasePath()).toBe("/app/");
			expect(resolveWebPublicAssetUrl("/brand/logo.png")).toBe(
				"/app/brand/logo.png",
			);

			const requestedUrls: string[] = [];
			const fetchAsset: GuestAssetFetch = async (url) => {
				requestedUrls.push(url);
				return new Response(
					JSON.stringify({
						version: 1,
						base: "/app/",
						files: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			};
			const manifest = await loadGuestAssetManifest({ fetchAsset });
			expect(requestedUrls).toEqual(["/app/codex-guest/manifest.json"]);
			expect(manifest.version).toBe(1);

			window.history.replaceState({}, "", "/visual-agent");
			expect(getWebBasePath()).toBe("/app/");

			window.history.replaceState({}, "", "/visual-agent/");
			expect(getWebBasePath()).toBe("/app/");

			// Explicit override still wins; unrelated prefix must not match.
			expect(getWebBasePath("/")).toBe("/");
			window.history.replaceState({}, "", "/visual-agent-other");
			expect(getWebBasePath()).toBe("/");
		} finally {
			window.history.replaceState({}, "", prev || "/");
		}
	});
});
