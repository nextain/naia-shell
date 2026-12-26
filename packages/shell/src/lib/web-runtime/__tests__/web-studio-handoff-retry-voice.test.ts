// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as adkStore from "../../adk-store";
import {
	type CharacterTheme,
	type SavedCharacterCard,
	readCharacterLibrary,
	readCharacterThemes,
} from "../../character-theme";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import { resetUiPreferencesForTests } from "../../ui-preferences";
import { setWebAssetsModeForTests } from "../web-assets";
import * as webFs from "../web-fs";
import * as webSettingsAssets from "../web-settings-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	applyNormalizedCharacterCardToWebShell,
	consumePendingStudioCharacterCard,
	extractStudioCardExtensions,
} from "../web-studio-handoff";
import {
	STUDIO_HANDOFF_SEQ_KEY,
	buildSelectionTargetKeys,
	commitUserSelectionIntent,
	readHandoffWriteEpoch,
} from "../studio-handoff-intent";
import { resetWebAppData } from "../web-reset";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue("standard"),
}));

const ORIGIN = "https://www.naia.land";
const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0xaa]);
const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x02, 0xbb, 0x01]);
const bytesC = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x03, 0xcc, 0x02, 0x03]);

function makeStudioCard(name: string, naiaStudio: Record<string, unknown>) {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: `${name} description`,
			personality: "Warm and attentive",
			scenario: "Retry voice preservation test",
			first_mes: `Hello from ${name}!`,
			extensions: { naia_studio: naiaStudio },
		},
	};
}

function toBase64Url(obj: unknown): string {
	return btoa(JSON.stringify(obj))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function makeSavedCard(
	overrides: Partial<SavedCharacterCard> & {
		id: string;
		name: string;
		themeId: string;
		nvaModel: string;
	},
): SavedCharacterCard {
	const raw = makeStudioCard(overrides.name, {
		apply_mode: "add_slot",
		theme_id: overrides.themeId,
		asset_id: overrides.assetId ?? "a",
		nva_url: overrides.nvaUrl ?? "/api/studio/avatars/a/download?inline=1",
	});
	return {
		version: 1,
		rawJson: raw,
		greeting: "Hi",
		sourceName: "owned.json",
		sourceBase64: btoa(JSON.stringify(raw)),
		assetId: "a",
		nvaUrl: `${ORIGIN}/api/studio/avatars/a/download?inline=1`,
		...overrides,
	};
}

function makeTheme(
	overrides: Partial<CharacterTheme> & {
		id: string;
		name: string;
		nvaModel: string;
		ttsVoice: string;
	},
): CharacterTheme {
	return {
		version: 1,
		ttsProvider: "nextain",
		...overrides,
	};
}

async function applyPending(
	card: unknown,
	fetchImpl: typeof fetch,
) {
	localStorage.setItem(
		STUDIO_PENDING_CHARACTER_STORAGE_KEY,
		JSON.stringify(card),
	);
	return consumePendingStudioCharacterCard({
		fetchImpl,
		location: { pathname: "/app", search: "", hash: "", origin: ORIGIN },
	});
}

describe("Studio handoff failed avatar retry voice consistency", () => {
	let nvaFiles: Map<string, Uint8Array>;
	let writtenConfigs: Array<Record<string, unknown>>;

	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(true);
		nvaFiles = new Map();
		writtenConfigs = [];

		vi.spyOn(adkStore, "writeNaiaConfig").mockImplementation(async (cfg) => {
			writtenConfigs.push(structuredClone(cfg));
		});
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () =>
				[...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file, options) => {
				const dest = options?.chooseDestination
					? await options.chooseDestination(async (name) => nvaFiles.has(name))
					: file.name;
				nvaFiles.set(dest, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${dest}`;
			},
		);
	});

	afterEach(() => {
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("preserves prior voice, provider, and bytes on 500 retry with replaced tts_voice (EXTRA1)", async () => {
		nvaFiles.set("same-explicit.nva", new Uint8Array(bytesB));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "same-explicit.nva",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:slow-v2",
			uiPreferences: {
				b2cActiveCardId: "same-exp-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "same-exp-card",
						name: "SameExpSlow",
						themeId: "same-explicit",
						nvaModel: "same-explicit.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "same-explicit",
						name: "SameExpSlow",
						nvaModel: "same-explicit.nva",
						ttsProvider: "nextain",
						ttsVoice: "naia-voice:slow-v2",
					}),
				],
			},
		} as AppConfig);

		const failFetch = vi.fn().mockResolvedValue(new Response("err", { status: 500 }));
		const res = await applyPending(
			makeStudioCard("SameExpFail", {
				apply_mode: "add_slot",
				theme_id: "same-explicit",
				asset_id: "a",
				tts_voice: "naia-voice:fail-voice",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		expect(res.ok).toBe(true);
		expect(res.nvaCacheFailed).toBe(true);

		const cfg = loadConfig();
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes).toHaveLength(1);
		expect(themes[0]?.ttsVoice).toBe("naia-voice:slow-v2");
		expect(themes[0]?.ttsProvider).toBe("nextain");
		expect(cfg?.ttsVoice).toBe("naia-voice:slow-v2");
		expect(cfg?.nvaModel).toBe("same-explicit.nva");
		// Failed retry rejects the handoff without rewriting OPFS config.
		expect(writtenConfigs).toHaveLength(0);
		expect(nvaFiles.get("same-explicit.nva")).toEqual(bytesB);

		// Subsequent successful retry updates to new bytes and valid voice
		const okFetch = vi.fn().mockResolvedValue(new Response(bytesC, { status: 200 }));
		const resOk = await applyPending(
			makeStudioCard("SameExpOk", {
				apply_mode: "add_slot",
				theme_id: "same-explicit",
				asset_id: "a",
				tts_voice: "naia-voice:ok-v3",
				nva_url: "/api/studio/avatars/c/download?inline=1",
			}),
			okFetch as unknown as typeof fetch,
		);
		expect(resOk.ok).toBe(true);
		expect(resOk.nvaCacheFailed).toBeUndefined();
		const cfgOk = loadConfig();
		const themesOk = readCharacterThemes(cfgOk?.uiPreferences?.b2cNvaThemes);
		expect(themesOk[0]?.ttsVoice).toBe("naia-voice:ok-v3");
		expect(cfgOk?.ttsVoice).toBe("naia-voice:ok-v3");
		expect(nvaFiles.get(cfgOk!.nvaModel!)).toEqual(bytesC);
	});

	it("preserves prior voice and bytes on 500 retry with omitted or explicit empty tts_voice (EXTRA6)", async () => {
		nvaFiles.set("owned-voice.nva", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "owned-voice.nva",
			ttsProvider: "edge",
			ttsVoice: "ko-KR-SunHiNeural",
			uiPreferences: {
				b2cActiveCardId: "owned-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "owned-card",
						name: "VoiceOwned",
						themeId: "owned-voice",
						nvaModel: "owned-voice.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "owned-voice",
						name: "VoiceOwned",
						nvaModel: "owned-voice.nva",
						ttsProvider: "edge",
						ttsVoice: "ko-KR-SunHiNeural",
					}),
				],
			},
		} as AppConfig);

		const failFetch = vi.fn().mockResolvedValue(new Response("err", { status: 500 }));
		await applyPending(
			makeStudioCard("VoiceOwnedOmitted", {
				apply_mode: "add_slot",
				theme_id: "owned-voice",
				asset_id: "a",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		let cfg = loadConfig();
		let theme = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes)[0];
		expect(theme?.ttsProvider).toBe("edge");
		expect(theme?.ttsVoice).toBe("ko-KR-SunHiNeural");
		// loadConfig() intentionally normalizes non-web TTS providers (e.g. "edge") to "browser" in web mode.
		expect(cfg?.ttsProvider).toBe("browser");
		expect(cfg?.ttsVoice).toBe("ko-KR-SunHiNeural");
		expect(nvaFiles.get("owned-voice.nva")).toEqual(bytesA);

		// Explicit empty tts_voice
		await applyPending(
			makeStudioCard("VoiceOwnedEmpty", {
				apply_mode: "add_slot",
				theme_id: "owned-voice",
				asset_id: "a",
				tts_voice: "",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		cfg = loadConfig();
		theme = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes)[0];
		expect(theme?.ttsProvider).toBe("edge");
		expect(theme?.ttsVoice).toBe("ko-KR-SunHiNeural");
		expect(cfg?.ttsVoice).toBe("ko-KR-SunHiNeural");
		expect(nvaFiles.get("owned-voice.nva")).toEqual(bytesA);

		// Unsupported voice + voice_ref_url on failed retry must not overwrite or attach
		const retryFetch = vi.fn().mockImplementation(async (url: string) =>
			url.includes("voice-ref")
				? new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), { status: 200 })
				: new Response("err", { status: 500 }),
		);
		await applyPending(
			makeStudioCard("VoiceOwnedUnsupported", {
				apply_mode: "add_slot",
				theme_id: "owned-voice",
				asset_id: "a",
				tts_voice: "user-voice:u1",
				voice_ref_url: "/api/studio/themes/owned-voice/voice-ref",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			retryFetch as unknown as typeof fetch,
		);
		cfg = loadConfig();
		theme = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes)[0];
		expect(theme?.ttsProvider).toBe("edge");
		expect(theme?.ttsVoice).toBe("ko-KR-SunHiNeural");
		expect(theme?.voiceRef).toBeUndefined();
		expect(cfg?.voiceRefUrl).toBeUndefined();
		expect(cfg?.ttsVoice).toBe("ko-KR-SunHiNeural");
	});

	it("preserves owned theme voiceRef when a failed retry omits or replaces voice settings", async () => {
		nvaFiles.set("owned-ref.nva", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "owned-ref.nva",
			ttsProvider: "nextain",
			voiceRefUrl: "opfs://naia-adk/naia-settings/voice-ref/owned-ref.wav",
			uiPreferences: {
				b2cActiveCardId: "ref-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "ref-card",
						name: "RefOwned",
						themeId: "owned-ref",
						nvaModel: "owned-ref.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "owned-ref",
						name: "RefOwned",
						nvaModel: "owned-ref.nva",
						ttsProvider: "nextain",
						ttsVoice: "",
						voiceRef: "opfs://naia-adk/naia-settings/voice-ref/owned-ref.wav",
					}),
				],
			},
		} as AppConfig);

		const failFetch = vi.fn().mockResolvedValue(new Response("forbidden", { status: 403 }));
		await applyPending(
			makeStudioCard("RefOwnedRetry", {
				apply_mode: "add_slot",
				theme_id: "owned-ref",
				asset_id: "a",
				tts_voice: "naia-voice:bad-override",
				nva_url: "/api/studio/avatars/forbidden/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		const cfg = loadConfig();
		const theme = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes)[0];
		expect(theme?.voiceRef).toBe("opfs://naia-adk/naia-settings/voice-ref/owned-ref.wav");
		expect(theme?.ttsVoice).toBe("");
		expect(cfg?.voiceRefUrl).toBe("opfs://naia-adk/naia-settings/voice-ref/owned-ref.wav");
		expect(cfg?.ttsVoice).toBeUndefined();
	});

	it("preserves prior voice and bytes on 403 forbidden retry (replaced and omitted)", async () => {
		nvaFiles.set("owned-403.nva", new Uint8Array(bytesB));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "owned-403.nva",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:keep-403",
			uiPreferences: {
				b2cActiveCardId: "c-403",
				b2cCardLibrary: [
					makeSavedCard({
						id: "c-403",
						name: "Owned403",
						themeId: "owned-403",
						nvaModel: "owned-403.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "owned-403",
						name: "Owned403",
						nvaModel: "owned-403.nva",
						ttsVoice: "naia-voice:keep-403",
					}),
				],
			},
		} as AppConfig);

		const forbiddenFetch = vi.fn().mockResolvedValue(new Response("nope", { status: 403 }));
		await applyPending(
			makeStudioCard("Owned403Rep", {
				apply_mode: "add_slot",
				theme_id: "owned-403",
				asset_id: "a",
				tts_voice: "naia-voice:forbidden-voice",
				nva_url: "/api/studio/avatars/forbidden/download?inline=1",
			}),
			forbiddenFetch as unknown as typeof fetch,
		);
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]?.ttsVoice).toBe("naia-voice:keep-403");
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:keep-403");

		await applyPending(
			makeStudioCard("Owned403Omit", {
				apply_mode: "add_slot",
				theme_id: "owned-403",
				asset_id: "a",
				nva_url: "/api/studio/avatars/forbidden/download?inline=1",
			}),
			forbiddenFetch as unknown as typeof fetch,
		);
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]?.ttsVoice).toBe("naia-voice:keep-403");
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:keep-403");
		expect(nvaFiles.get("owned-403.nva")).toEqual(bytesB);
	});

	it("preserves winning voice when a delayed stale 500 failure finishes after a newer update", async () => {
		nvaFiles.set("same-stale.nva", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "same-stale.nva",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:init-v1",
			uiPreferences: {
				b2cActiveCardId: "stale-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "stale-card",
						name: "StaleInit",
						themeId: "same-stale",
						nvaModel: "same-stale.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "same-stale",
						name: "StaleInit",
						nvaModel: "same-stale.nva",
						ttsVoice: "naia-voice:init-v1",
					}),
				],
			},
		} as AppConfig);

		let releaseSlowFail!: () => void;
		const slowFailGate = new Promise<void>((r) => {
			releaseSlowFail = r;
		});
		const racingFetch = vi.fn().mockImplementation(async (url: string) => {
			if (url.includes("/fail-slow/")) {
				await slowFailGate;
				return new Response("err", { status: 500 });
			}
			return new Response(bytesB, { status: 200 });
		});

		const freshCard = makeStudioCard("StaleFreshOk", {
			apply_mode: "add_slot",
			theme_id: "same-stale",
			asset_id: "a",
			tts_voice: "naia-voice:fresh-v2",
			nva_url: "/api/studio/avatars/b/download?inline=1",
		});
		const staleCard = makeStudioCard("StaleDelayedFail", {
			apply_mode: "add_slot",
			theme_id: "same-stale",
			asset_id: "a",
			tts_voice: "naia-voice:stale-fail",
			nva_url: "/api/studio/avatars/fail-slow/download?inline=1",
		});

		const pFresh = consumePendingStudioCharacterCard({
			fetchImpl: racingFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(freshCard))}`,
				hash: "",
				origin: ORIGIN,
			},
		});
		const pSlow = consumePendingStudioCharacterCard({
			fetchImpl: racingFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(staleCard))}`,
				hash: "",
				origin: ORIGIN,
			},
		});

		const freshRes = await pFresh;
		expect(freshRes.ok).toBe(true);
		releaseSlowFail();
		const slowRes = await pSlow;
		expect(slowRes.ok).toBe(true);
		expect(slowRes.nvaCacheFailed).toBe(true);

		const cfg = loadConfig();
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes).toHaveLength(1);
		expect(themes[0]?.ttsVoice).toBe("naia-voice:fresh-v2");
		expect(cfg?.ttsVoice).toBe("naia-voice:fresh-v2");
		expect(nvaFiles.get(readCharacterLibrary(cfg?.uiPreferences?.b2cCardLibrary)[0]!.nvaModel!)).toEqual(bytesB);
	});

	it("keeps another active theme isolated and never leaks its voice into a failed owned theme", async () => {
		nvaFiles.set("active-other.nva", new Uint8Array(bytesC));
		nvaFiles.set("owned-bg.nva", new Uint8Array(bytesA));
		nvaFiles.set("owned-empty.nva", new Uint8Array(bytesB));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "active-other.nva",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:other-active",
			uiPreferences: {
				b2cActiveCardId: "other-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "other-card",
						name: "ActiveOther",
						themeId: "active-other",
						assetId: "c",
						nvaModel: "active-other.nva",
					}),
					makeSavedCard({
						id: "bg-card",
						name: "OwnedInactive",
						themeId: "owned-bg",
						assetId: "a",
						nvaModel: "owned-bg.nva",
					}),
					makeSavedCard({
						id: "bg-empty-card",
						name: "OwnedEmpty",
						themeId: "owned-empty",
						assetId: "b",
						nvaModel: "owned-empty.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "active-other",
						name: "ActiveOther",
						nvaModel: "active-other.nva",
						ttsVoice: "naia-voice:other-active",
					}),
					makeTheme({
						id: "owned-bg",
						name: "OwnedInactive",
						nvaModel: "owned-bg.nva",
						ttsVoice: "naia-voice:owned-bg-keep",
					}),
					makeTheme({
						id: "owned-empty",
						name: "OwnedEmpty",
						nvaModel: "owned-empty.nva",
						ttsProvider: "browser",
						ttsVoice: "",
					}),
				],
			},
		} as AppConfig);

		const failFetch = vi.fn().mockResolvedValue(new Response("err", { status: 500 }));
		await applyPending(
			makeStudioCard("OwnedInactiveFail", {
				apply_mode: "add_slot",
				theme_id: "owned-bg",
				asset_id: "a",
				tts_voice: "naia-voice:fail-bg",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		let cfg = loadConfig();
		let themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes.find((t) => t.id === "active-other")?.ttsVoice).toBe("naia-voice:other-active");
		expect(themes.find((t) => t.id === "owned-bg")?.ttsVoice).toBe("naia-voice:owned-bg-keep");
		expect(cfg?.ttsVoice).toBe("naia-voice:other-active");
		expect(cfg?.nvaModel).toBe("active-other.nva");
		expect(cfg?.uiPreferences?.b2cActiveCardId).toBe("other-card");

		// Fail on empty-voice owned theme while active-other is active:
		// neither active theme/voice/slot nor owned-empty may change.
		await applyPending(
			makeStudioCard("OwnedEmptyFail", {
				apply_mode: "add_slot",
				theme_id: "owned-empty",
				asset_id: "b",
				tts_voice: "naia-voice:fail-empty-bg",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		cfg = loadConfig();
		themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes.find((t) => t.id === "active-other")?.ttsVoice).toBe("naia-voice:other-active");
		expect(themes.find((t) => t.id === "owned-empty")?.ttsProvider).toBe("browser");
		expect(themes.find((t) => t.id === "owned-empty")?.ttsVoice).toBe("");
		expect(cfg?.ttsProvider).toBe("nextain");
		expect(cfg?.ttsVoice).toBe("naia-voice:other-active");
		expect(cfg?.nvaModel).toBe("active-other.nva");
		expect(cfg?.uiPreferences?.b2cActiveCardId).toBe("other-card");
		expect(writtenConfigs).toHaveLength(0);
	});

	it("never binds an orphan theme voice or another active voice to a new failed card", async () => {
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:other-active",
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [
					makeTheme({
						id: "studio-theme-old",
						name: "Orphan",
						nvaModel: "naia",
						ttsVoice: "preserve-me",
					}),
				],
			},
		} as AppConfig);

		const failFetch = vi.fn().mockResolvedValue(new Response("err", { status: 500 }));
		const res = await applyPending(
			makeStudioCard("OrphanNewFail", {
				apply_mode: "add_slot",
				theme_id: "studio-theme-old",
				tts_voice: "naia-voice:should-not-apply",
				nva_url: "/api/studio/avatars/fail/download?inline=1",
			}),
			failFetch as unknown as typeof fetch,
		);
		expect(res.ok).toBe(true);
		expect(res.nvaCacheFailed).toBe(true);
		expect(res.themeId).toBeUndefined();
		const cfg = loadConfig();
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes).toHaveLength(1);
		expect(themes.find((t) => t.id === "studio-theme-old")?.ttsVoice).toBe("preserve-me");
		expect(readCharacterLibrary(cfg?.uiPreferences?.b2cCardLibrary)).toHaveLength(0);
		expect(cfg?.ttsVoice).toBe("naia-voice:other-active");
		expect(writtenConfigs).toHaveLength(0);
	});

	it("does not override intentional voice-only changes (no nva_url)", async () => {
		nvaFiles.set("vo.nva", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "vo.nva",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:old-v1",
			uiPreferences: {
				b2cActiveCardId: "vo-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "vo-card",
						name: "VoiceOnly",
						themeId: "vo-theme",
						nvaModel: "vo.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "vo-theme",
						name: "VoiceOnly",
						nvaModel: "vo.nva",
						ttsVoice: "naia-voice:old-v1",
					}),
				],
			},
		} as AppConfig);

		const unusedFetch = vi.fn();
		await applyPending(
			makeStudioCard("VoiceOnlyUpdated", {
				apply_mode: "add_slot",
				theme_id: "vo-theme",
				asset_id: "a",
				tts_voice: "naia-voice:new-v2",
			}),
			unusedFetch as unknown as typeof fetch,
		);
		expect(unusedFetch).not.toHaveBeenCalled();
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]?.ttsVoice).toBe("naia-voice:new-v2");
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:new-v2");

		// Intentional clear on voice-only change with nva_model
		await applyPending(
			makeStudioCard("VoiceOnlyCleared", {
				apply_mode: "add_slot",
				theme_id: "vo-theme",
				asset_id: "a",
				nva_model: "jina",
				tts_voice: "",
			}),
			unusedFetch as unknown as typeof fetch,
		);
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]?.ttsVoice).toBe("");
		expect(loadConfig()?.ttsVoice).toBeUndefined();
	});

	it("preserves voiceRef bytes and theme/card when NVA fails with 500 or OPFS throw despite 200 voiceRef download", async () => {
		const audioFiles = new Map<string, number[]>();
		webFs.getWebFs().writeBytes = async (p, bytes) => {
			if (typeof bytes !== "string") audioFiles.set(p, Array.from(bytes));
		};
		const fetchOk = async (url: RequestInfo | URL) =>
			String(url).includes("voice-ref")
				? new Response(new Uint8Array([1, 2, 3]), { status: 200 })
				: new Response(bytesA, { status: 200 });
		await applyPending(
			makeStudioCard("OldRef", {
				apply_mode: "add_slot",
				theme_id: "owned-ref-bytes",
				asset_id: "a",
				nva_url: "/api/studio/avatars/a/download?inline=1",
				voice_ref_url: "/api/studio/themes/owned-ref-bytes/voice-ref",
			}),
			fetchOk as typeof fetch,
		);
		const before = loadConfig();
		const beforeTheme = readCharacterThemes(before?.uiPreferences?.b2cNvaThemes)[0];
		expect([...audioFiles.values()]).toEqual([[1, 2, 3]]);

		// Case 1: NVA HTTP 500 while voice_ref returns HTTP 200
		let voiceRefFetched = false;
		const fetch500 = async (url: RequestInfo | URL) => {
			if (String(url).includes("voice-ref")) {
				voiceRefFetched = true;
				return new Response(new Uint8Array([4, 5, 6]), { status: 200 });
			}
			return new Response("boom", { status: 500 });
		};
		const retry500 = await applyPending(
			makeStudioCard("Retry500", {
				apply_mode: "add_slot",
				theme_id: "owned-ref-bytes",
				asset_id: "a",
				tts_voice: "naia-voice:bad-voice",
				nva_url: "/api/studio/avatars/a/download?inline=1",
				voice_ref_url: "/api/studio/themes/owned-ref-bytes/voice-ref",
			}),
			fetch500 as typeof fetch,
		);
		expect(voiceRefFetched).toBe(true);
		expect(retry500.nvaCacheFailed).toBe(true);
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]).toEqual(beforeTheme);
		expect(readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]?.name).toBe("OldRef");
		expect([...audioFiles.values()]).toEqual([[1, 2, 3]]);
		expect(nvaFiles.get("owned-ref-bytes.nva")).toEqual(bytesA);

		// Case 2: NVA HTTP 200, OPFS NVA import throws, while voice_ref returns HTTP 200
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockRejectedValueOnce(
			new Error("disk_full"),
		);
		const fetch200WithRef = async (url: RequestInfo | URL) =>
			String(url).includes("voice-ref")
				? new Response(new Uint8Array([7, 8, 9]), { status: 200 })
				: new Response(bytesB, { status: 200 });
		const retryThrow = await applyPending(
			makeStudioCard("RetryThrow", {
				apply_mode: "add_slot",
				theme_id: "owned-ref-bytes",
				asset_id: "a",
				nva_url: "/api/studio/avatars/b/download?inline=1",
				voice_ref_url: "/api/studio/themes/owned-ref-bytes/voice-ref",
			}),
			fetch200WithRef as typeof fetch,
		);
		expect(retryThrow.nvaCacheFailed).toBe(true);
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]).toEqual(beforeTheme);
		expect(readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]?.name).toBe("OldRef");
		expect([...audioFiles.values()]).toEqual([[1, 2, 3]]);
		expect(nvaFiles.get("owned-ref-bytes.nva")).toEqual(bytesA);
	});

	it("never pairs failed new theme B voice/ref with active theme A NVA", async () => {
		const audioFiles = new Map<string, number[]>();
		webFs.getWebFs().writeBytes = async (p, bytes) => {
			if (typeof bytes !== "string") audioFiles.set(p, Array.from(bytes));
		};
		await applyPending(
			makeStudioCard("CardA", {
				apply_mode: "add_slot",
				theme_id: "theme-a",
				asset_id: "a",
				tts_voice: "naia-voice:alice",
				nva_url: "/api/studio/avatars/a/download?inline=1",
				voice_ref_url: "/api/studio/themes/theme-a/voice-ref",
			}),
			(async (url: RequestInfo | URL) =>
				String(url).includes("voice-ref")
					? new Response(new Uint8Array([1, 1, 1]), { status: 200 })
					: new Response(bytesA, { status: 200 })) as typeof fetch,
		);
		const cfgA = loadConfig();
		const writesBefore = writtenConfigs.length;

		const failB = await applyPending(
			makeStudioCard("CardB", {
				apply_mode: "add_slot",
				theme_id: "theme-b",
				asset_id: "b",
				tts_voice: "naia-voice:bob",
				nva_url: "/api/studio/avatars/b/download?inline=1",
				voice_ref_url: "/api/studio/themes/theme-b/voice-ref",
			}),
			(async (url: RequestInfo | URL) =>
				String(url).includes("voice-ref")
					? new Response(new Uint8Array([9, 9, 9]), { status: 200 })
					: new Response("fail", { status: 500 })) as typeof fetch,
		);
		expect(failB.nvaCacheFailed).toBe(true);
		const cfgAfter = loadConfig();
		expect(cfgAfter?.nvaModel).toBe("theme-a.nva");
		expect(cfgAfter?.ttsVoice).toBe("naia-voice:alice");
		expect(cfgAfter?.uiPreferences?.b2cActiveCardId).toBe(
			cfgA?.uiPreferences?.b2cActiveCardId,
		);
		expect(readCharacterLibrary(cfgAfter?.uiPreferences?.b2cCardLibrary)).toHaveLength(1);
		expect(readCharacterThemes(cfgAfter?.uiPreferences?.b2cNvaThemes)).toHaveLength(1);
		expect([...audioFiles.values()]).toEqual([[1, 1, 1]]);
		expect(writtenConfigs.length).toBe(writesBefore);
	});

	it("rejects late reverse-order HTTP 200 and 500 responses and keeps latest valid retry", async () => {
		const audioFiles = new Map<string, number[]>();
		webFs.getWebFs().writeBytes = async (p, bytes) => {
			if (typeof bytes !== "string") audioFiles.set(p, Array.from(bytes));
		};
		let releaseSlow!: () => void;
		let slowStarted!: () => void;
		const slowStartedP = new Promise<void>((r) => {
			slowStarted = r;
		});
		const slowGate = new Promise<void>((r) => {
			releaseSlow = r;
		});

		const fetchImpl = async (url: RequestInfo | URL) => {
			const s = String(url);
			if (s.includes("/slow/")) {
				slowStarted();
				await slowGate;
				return new Response(bytesA, { status: 200 });
			}
			if (s.includes("voice-ref-slow")) {
				return new Response(new Uint8Array([1, 1, 1]), { status: 200 });
			}
			if (s.includes("voice-ref-fresh")) {
				return new Response(new Uint8Array([2, 2, 2]), { status: 200 });
			}
			if (s.includes("voice-ref-retry")) {
				return new Response(new Uint8Array([3, 3, 3]), { status: 200 });
			}
			if (s.includes("/retry/")) {
				return new Response(bytesC, { status: 200 });
			}
			return new Response(bytesB, { status: 200 });
		};

		const slowCard = makeStudioCard("SlowOld", {
			apply_mode: "add_slot",
			theme_id: "race-theme",
			asset_id: "a",
			tts_voice: "naia-voice:slow-old",
			nva_url: "/api/studio/avatars/slow/download?inline=1",
			voice_ref_url: "/api/studio/themes/race-theme/voice-ref-slow",
		});
		const freshCard = makeStudioCard("FreshNew", {
			apply_mode: "add_slot",
			theme_id: "race-theme",
			asset_id: "a",
			tts_voice: "naia-voice:fresh-new",
			nva_url: "/api/studio/avatars/fresh/download?inline=1",
			voice_ref_url: "/api/studio/themes/race-theme/voice-ref-fresh",
		});

		const pSlow = consumePendingStudioCharacterCard({
			fetchImpl: fetchImpl as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(slowCard))}`,
				hash: "",
				origin: ORIGIN,
			},
		});
		await slowStartedP;
		const pFresh = consumePendingStudioCharacterCard({
			fetchImpl: fetchImpl as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(freshCard))}`,
				hash: "",
				origin: ORIGIN,
			},
		});
		const freshRes = await pFresh;
		expect(freshRes.ok).toBe(true);
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:fresh-new");
		expect(nvaFiles.get("race-theme.nva")).toEqual(bytesB);
		expect([...audioFiles.values()]).toEqual([[2, 2, 2]]);

		releaseSlow();
		const slowRes = await pSlow;
		expect(slowRes.ok).toBe(false);
		expect(slowRes.staleRejected).toBe(true);
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:fresh-new");
		expect(readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]?.name).toBe("FreshNew");
		expect(readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]?.ttsVoice).toBe("naia-voice:fresh-new");
		expect(nvaFiles.get("race-theme.nva")).toEqual(bytesB);
		expect([...audioFiles.values()]).toEqual([[2, 2, 2]]);

		// Subsequent valid retry wins cleanly
		const retryRes = await applyPending(
			makeStudioCard("RetryOk", {
				apply_mode: "add_slot",
				theme_id: "race-theme",
				asset_id: "a",
				tts_voice: "naia-voice:retry-v3",
				nva_url: "/api/studio/avatars/retry/download?inline=1",
				voice_ref_url: "/api/studio/themes/race-theme/voice-ref-retry",
			}),
			fetchImpl as typeof fetch,
		);
		expect(retryRes.ok).toBe(true);
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:retry-v3");
		expect(readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]?.name).toBe("RetryOk");
		expect(nvaFiles.get("race-theme.nva")).toEqual(bytesC);
		expect([...audioFiles.values()]).toEqual([[3, 3, 3]]);
	});

	it("keeps newer disjoint theme active when an older different theme finishes late", async () => {
		let releaseA!: () => void;
		let aStarted!: () => void;
		const aStartedP = new Promise<void>((r) => {
			aStarted = r;
		});
		const aGate = new Promise<void>((r) => {
			releaseA = r;
		});
		const fetchImpl = async (url: RequestInfo | URL) => {
			if (String(url).includes("/avatars/a/")) {
				aStarted();
				await aGate;
				return new Response(bytesA, { status: 200 });
			}
			return new Response(bytesB, { status: 200 });
		};
		const cardA = makeStudioCard("ThemeASlow", {
			apply_mode: "add_slot",
			theme_id: "disjoint-a",
			asset_id: "a",
			tts_voice: "naia-voice:alice",
			nva_url: "/api/studio/avatars/a/download?inline=1",
		});
		const cardB = makeStudioCard("ThemeBFast", {
			apply_mode: "add_slot",
			theme_id: "disjoint-b",
			asset_id: "b",
			tts_voice: "naia-voice:bob",
			nva_url: "/api/studio/avatars/b/download?inline=1",
		});
		const pA = consumePendingStudioCharacterCard({
			fetchImpl: fetchImpl as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(cardA))}`,
				hash: "",
				origin: ORIGIN,
			},
		});
		await aStartedP;
		const pB = consumePendingStudioCharacterCard({
			fetchImpl: fetchImpl as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(cardB))}`,
				hash: "",
				origin: ORIGIN,
			},
		});
		const resB = await pB;
		const activeCardId = loadConfig()?.uiPreferences?.b2cActiveCardId;
		releaseA();
		const resA = await pA;
		expect(resB.ok).toBe(true);
		expect(resA.ok).toBe(true);
		expect(resA.supersededActive).toBe(true);
		const after = loadConfig();
		expect(after?.uiPreferences?.b2cActiveCardId).toBe(activeCardId);
		expect(after?.nvaModel).toBe("disjoint-b.nva");
		expect(after?.ttsVoice).toBe("naia-voice:bob");
		expect(nvaFiles.get("disjoint-b.nva")).toEqual(bytesB);
		expect(nvaFiles.get("disjoint-a.nva")).toEqual(bytesA);
	});

	it("rejects stale NVA finishing after a newer voice-only change", async () => {
		nvaFiles.set("vo-race.nva", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "vo-race.nva",
			ttsProvider: "nextain",
			ttsVoice: "naia-voice:init",
			uiPreferences: {
				b2cActiveCardId: "vo-race-card",
				b2cCardLibrary: [
					makeSavedCard({
						id: "vo-race-card",
						name: "VoRaceInit",
						themeId: "vo-race",
						nvaModel: "vo-race.nva",
					}),
				],
				b2cNvaThemes: [
					makeTheme({
						id: "vo-race",
						name: "VoRaceInit",
						nvaModel: "vo-race.nva",
						ttsVoice: "naia-voice:init",
					}),
				],
			},
		} as AppConfig);

		let releaseSlow!: () => void;
		let slowStarted!: () => void;
		const slowStartedP = new Promise<void>((r) => {
			slowStarted = r;
		});
		const slowGate = new Promise<void>((r) => {
			releaseSlow = r;
		});
		const fetchImpl = async () => {
			slowStarted();
			await slowGate;
			return new Response(bytesB, { status: 200 });
		};
		const slowCard = makeStudioCard("StaleNva", {
			apply_mode: "add_slot",
			theme_id: "vo-race",
			asset_id: "a",
			tts_voice: "naia-voice:stale-nva",
			nva_url: "/api/studio/avatars/stale/download?inline=1",
		});
		const pSlow = consumePendingStudioCharacterCard({
			fetchImpl: fetchImpl as typeof fetch,
			location: {
				pathname: "/app",
				search: `?character=${encodeURIComponent(toBase64Url(slowCard))}`,
				hash: "",
				origin: ORIGIN,
			},
		});
		await slowStartedP;
		const voRes = await applyPending(
			makeStudioCard("VoiceOnlyNew", {
				apply_mode: "add_slot",
				theme_id: "vo-race",
				asset_id: "a",
				tts_voice: "naia-voice:voice-only-winner",
			}),
			fetchImpl as typeof fetch,
		);
		expect(voRes.ok).toBe(true);
		releaseSlow();
		const slowRes = await pSlow;
		expect(slowRes.ok).toBe(false);
		expect(slowRes.staleRejected).toBe(true);
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:voice-only-winner");
		expect(nvaFiles.get("vo-race.nva")).toEqual(bytesA);
	});

	it("claims intent before remote card JSON download so late old.json loses to fresh.json (same theme)", async () => {
		const audioFiles = new Map<string, number[]>();
		webFs.getWebFs().writeBytes = async (p, bytes) => {
			if (typeof bytes !== "string") audioFiles.set(p, Array.from(bytes));
		};
		const cardFor = (v: string) =>
			makeStudioCard(v, {
				apply_mode: "add_slot",
				theme_id: "race-remote",
				asset_id: "a",
				tts_voice: `naia-voice:${v}`,
				nva_url: `/api/studio/avatars/${v}/download?inline=1`,
				voice_ref_url: `/api/studio/themes/race-remote/voice-ref-${v}`,
			});
		let releaseOldJson!: () => void;
		let oldJsonEntered!: () => void;
		const oldJsonHeld = new Promise<void>((r) => {
			releaseOldJson = r;
		});
		const oldJsonArrived = new Promise<void>((r) => {
			oldJsonEntered = r;
		});
		const fetchImpl = (v: string) =>
			(async (url: RequestInfo | URL) => {
				const s = String(url);
				if (s.endsWith(".json")) {
					if (v === "old") {
						oldJsonEntered();
						await oldJsonHeld;
					}
					return Response.json(cardFor(v));
				}
				if (s.includes("voice-ref")) {
					return new Response(new Uint8Array(v === "old" ? [1, 1, 1] : [2, 2, 2]), {
						status: 200,
					});
				}
				return new Response(v === "old" ? bytesA : bytesB, { status: 200 });
			}) as typeof fetch;

		const oldP = consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "?character=/api/studio/old.json",
				hash: "",
				origin: ORIGIN,
			},
			replaceUrl: () => {},
			fetchImpl: fetchImpl("old"),
		});
		await oldJsonArrived;

		const freshRes = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "?character=/api/studio/fresh.json",
				hash: "",
				origin: ORIGIN,
			},
			replaceUrl: () => {},
			fetchImpl: fetchImpl("fresh"),
		});
		expect(freshRes.ok).toBe(true);
		const freshSnapshot = {
			tts: loadConfig()?.ttsVoice,
			name: readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]?.name,
			audio: [...audioFiles.values()],
			nva: [...nvaFiles.values()].map((buf) => Array.from(buf)),
		};
		expect(freshSnapshot.tts).toBe("naia-voice:fresh");

		releaseOldJson();
		const oldRes = await oldP;
		expect(oldRes.ok).toBe(false);
		expect(oldRes.staleRejected).toBe(true);
		expect(oldRes.error).toBe("stale_handoff");
		expect({
			tts: loadConfig()?.ttsVoice,
			name: readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]?.name,
			audio: [...audioFiles.values()],
			nva: [...nvaFiles.values()].map((buf) => Array.from(buf)),
		}).toEqual(freshSnapshot);
	});

	it("keeps newer remote disjoint theme active when an older remote card JSON arrives late", async () => {
		let releaseOldJson!: () => void;
		let oldJsonEntered!: () => void;
		const oldJsonHeld = new Promise<void>((r) => {
			releaseOldJson = r;
		});
		const oldJsonArrived = new Promise<void>((r) => {
			oldJsonEntered = r;
		});
		const oldP = consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "?character=/api/studio/disjoint-a.json",
				hash: "",
				origin: ORIGIN,
			},
			replaceUrl: () => {},
			fetchImpl: (async (url: RequestInfo | URL) => {
				if (String(url).endsWith(".json")) {
					oldJsonEntered();
					await oldJsonHeld;
					return Response.json(
						makeStudioCard("OldDisjointA", {
							apply_mode: "add_slot",
							theme_id: "remote-disjoint-a",
							asset_id: "a",
							tts_voice: "naia-voice:alice",
							nva_url: "/api/studio/avatars/a/download?inline=1",
						}),
					);
				}
				return new Response(bytesA, { status: 200 });
			}) as typeof fetch,
		});
		await oldJsonArrived;

		const freshRes = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "?character=/api/studio/disjoint-b.json",
				hash: "",
				origin: ORIGIN,
			},
			replaceUrl: () => {},
			fetchImpl: (async (url: RequestInfo | URL) => {
				if (String(url).endsWith(".json")) {
					return Response.json(
						makeStudioCard("FreshDisjointB", {
							apply_mode: "add_slot",
							theme_id: "remote-disjoint-b",
							asset_id: "b",
							tts_voice: "naia-voice:bob",
							nva_url: "/api/studio/avatars/b/download?inline=1",
						}),
					);
				}
				return new Response(bytesB, { status: 200 });
			}) as typeof fetch,
		});
		expect(freshRes.ok).toBe(true);
		const activeCardId = loadConfig()?.uiPreferences?.b2cActiveCardId;

		releaseOldJson();
		const oldRes = await oldP;
		expect(oldRes.ok).toBe(true);
		expect(oldRes.supersededActive).toBe(true);
		const after = loadConfig();
		expect(after?.uiPreferences?.b2cActiveCardId).toBe(activeCardId);
		expect(after?.nvaModel).toBe("remote-disjoint-b.nva");
		expect(after?.ttsVoice).toBe("naia-voice:bob");
		expect(nvaFiles.get("remote-disjoint-b.nva")).toEqual(bytesB);
		expect(nvaFiles.get("remote-disjoint-a.nva")).toEqual(bytesA);
	});

	it("rejects explicitly invalid or untrusted nva_url and voice_ref_url before any fetch, voice, or card change", async () => {
		const audioFiles = new Map<string, number[]>();
		webFs.getWebFs().writeBytes = async (p, bytes) => {
			if (typeof bytes !== "string") audioFiles.set(p, Array.from(bytes));
		};
		await applyPending(
			makeStudioCard("A", {
				apply_mode: "add_slot",
				theme_id: "theme-a",
				asset_id: "a",
				tts_voice: "naia-voice:alice",
				nva_url: "/api/studio/avatars/a/download?inline=1",
				voice_ref_url: "/api/studio/themes/theme-a/voice-ref",
			}),
			(async (url: RequestInfo | URL) =>
				String(url).includes("voice-ref")
					? new Response(new Uint8Array([1, 1, 1]), { status: 200 })
					: new Response(bytesA, { status: 200 })) as typeof fetch,
		);
		const before = loadConfig();
		const writesBefore = writtenConfigs.length;
		const fetcher = vi.fn(async () => new Response(bytesB, { status: 200 }));

		const badCases: Array<{ label: string; ext: Record<string, unknown>; expectedError: string }> = [
			{
				label: "untrusted-nva-https",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					asset_id: "b",
					avatar_id: "av-def-naia",
					tts_voice: "naia-voice:bob",
					nva_url: "https://untrusted.invalid/b.nva",
					voice_ref_url: "/api/studio/themes/theme-b/voice-ref",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "loopback-ssrf-nva",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b-ssrf",
					tts_voice: "naia-voice:bob",
					nva_url: "http://127.0.0.1:8080/internal.nva",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "non-string-nva",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b-type",
					tts_voice: "naia-voice:bob",
					nva_url: 123,
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "untrusted-voice-ref",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b-vr",
					tts_voice: "naia-voice:bob",
					nva_url: "/api/studio/avatars/b/download?inline=1",
					voice_ref_url: "https://untrusted.invalid/voice.wav",
				},
				expectedError: "untrusted_voice_ref_url",
			},
			{
				label: "empty-primary-invalid-camelCase",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b-camel",
					tts_voice: "naia-voice:bob",
					nva_url: "",
					nvaUrl: "https://untrusted.invalid/camel.nva",
				},
				expectedError: "untrusted_nva_url",
			},
		];

		for (const tc of badCases) {
			const res = await applyPending(makeStudioCard(`B-${tc.label}`, tc.ext), fetcher);
			expect(res.ok, tc.label).toBe(false);
			expect(res.error, tc.label).toBe(tc.expectedError);
			expect(fetcher, tc.label).not.toHaveBeenCalled();
			const after = loadConfig();
			expect(after?.nvaModel, tc.label).toBe(before?.nvaModel);
			expect(after?.ttsVoice, tc.label).toBe(before?.ttsVoice);
			expect(after?.uiPreferences?.b2cActiveCardId, tc.label).toBe(
				before?.uiPreferences?.b2cActiveCardId,
			);
			expect(readCharacterLibrary(after?.uiPreferences?.b2cCardLibrary), tc.label).toHaveLength(1);
			expect(readCharacterThemes(after?.uiPreferences?.b2cNvaThemes), tc.label).toHaveLength(1);
			expect([...audioFiles.values()], tc.label).toEqual([[1, 1, 1]]);
			expect(writtenConfigs.length, tc.label).toBe(writesBefore);
		}

		// Valid retry after rejected URL succeeds cleanly
		const retryRes = await applyPending(
			makeStudioCard("BValid", {
				apply_mode: "add_slot",
				theme_id: "theme-b",
				asset_id: "b",
				tts_voice: "naia-voice:bob",
				nva_url: "/api/studio/avatars/b/download?inline=1",
				voice_ref_url: "/api/studio/themes/theme-b/voice-ref",
			}),
			(async (url: RequestInfo | URL) =>
				String(url).includes("voice-ref")
					? new Response(new Uint8Array([2, 2, 2]), { status: 200 })
					: new Response(bytesB, { status: 200 })) as typeof fetch,
		);
		expect(retryRes.ok).toBe(true);
		expect(loadConfig()?.nvaModel).toBe("theme-b.nva");
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:bob");
		expect(nvaFiles.get("theme-b.nva")).toEqual(bytesB);
	});

	it("validates all explicit NVA/voice-ref aliases (avatar_url, falsey, wrong type, non-primitive objects, conflicts) without partial changes or TypeError", async () => {
		const audioFiles = new Map<string, number[]>();
		webFs.getWebFs().writeBytes = async (p, bytes) => {
			if (typeof bytes !== "string") audioFiles.set(p, Array.from(bytes));
		};
		await applyPending(
			makeStudioCard("AliceBase", {
				apply_mode: "add_slot",
				theme_id: "theme-a",
				asset_id: "a",
				tts_voice: "naia-voice:alice",
				nva_url: "/api/studio/avatars/a/download?inline=1",
				voice_ref_url: "/api/studio/themes/theme-a/voice-ref",
			}),
			(async (url: RequestInfo | URL) =>
				String(url).includes("voice-ref")
					? new Response(new Uint8Array([1, 1, 1]), { status: 200 })
					: new Response(bytesA, { status: 200 })) as typeof fetch,
		);
		const before = loadConfig();
		const writesBefore = writtenConfigs.length;
		const fetcher = vi.fn(async () => new Response(bytesB, { status: 200 }));

		const brokenToString = { toString: "not callable" };
		const nullProtoObj = Object.create(null);
		const badCases: Array<{
			label: string;
			ext: Record<string, unknown>;
			expectedError: string;
		}> = [
			{
				label: "untrusted-avatar_url",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					avatar_url: "https://untrusted.invalid/b.nva",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "untrusted-avatarUrl",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					avatarUrl: "https://untrusted.invalid/b.nva",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "nva_url-broken-toString",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_url: brokenToString,
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "avatar_url-null-proto",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					avatar_url: nullProtoObj,
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "voice_ref_url-broken-toString",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					voice_ref_url: brokenToString,
				},
				expectedError: "untrusted_voice_ref_url",
			},
			{
				label: "nva_url-false",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_url: false,
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "avatar_url-zero",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					avatar_url: 0,
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "nva_url-false-with-valid-alias",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_url: false,
					nvaUrl: "/api/studio/avatars/b/download?inline=1",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "nva_model-false",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_model: false,
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "canonical_key-untrusted-url",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					canonical_key: "https://untrusted.invalid/x.nva",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "avatar_id-javascript-scheme",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					avatar_id: "javascript:alert(1)",
				},
				expectedError: "untrusted_nva_url",
			},
			{
				label: "voice_ref_url-false",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					voice_ref_url: false,
				},
				expectedError: "untrusted_voice_ref_url",
			},
			{
				label: "conflicting-nva_url-and-nvaUrl",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_url: "/api/studio/avatars/a/download?inline=1",
					nvaUrl: "/api/studio/avatars/b/download?inline=1",
				},
				expectedError: "conflicting_nva_url",
			},
			{
				label: "conflicting-nva_url-and-avatar_url",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_url: "/api/studio/avatars/a/download?inline=1",
					avatar_url: "/api/studio/avatars/b/download?inline=1",
				},
				expectedError: "conflicting_nva_url",
			},
			{
				label: "conflicting-nva_url-and-avatar_url-preview",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_url: "/api/studio/avatars/a/download?inline=1",
					avatar_url: "/nva/jina",
				},
				expectedError: "conflicting_nva_url",
			},
			{
				label: "conflicting-explicit-model-aliases-0",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_model: "theme-a.nva",
					nvaModel: "theme-b.nva",
				},
				expectedError: "conflicting_nva_model",
			},
			{
				label: "conflicting-explicit-model-aliases-1",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_model: "jina",
					nvaModel: "theme-b.nva",
				},
				expectedError: "conflicting_nva_model",
			},
			{
				label: "conflicting-explicit-model-aliases-2",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_model: "/api/studio/avatars/a/download",
					nvaModel: "/api/studio/avatars/b/download",
				},
				expectedError: "conflicting_nva_model",
			},
			{
				label: "conflicting-nva_model-and-canonical_key",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					nva_model: "jina",
					canonical_key: "minho-anime",
				},
				expectedError: "conflicting_nva_model",
			},
			{
				label: "conflicting-voice_ref_url-and-voiceRefUrl",
				ext: {
					apply_mode: "add_slot",
					theme_id: "theme-b",
					tts_voice: "naia-voice:bob",
					voice_ref_url: "/api/studio/themes/a/voice-ref",
					voiceRefUrl: "/api/studio/themes/b/voice-ref",
				},
				expectedError: "conflicting_voice_ref_url",
			},
		];

		for (const tc of badCases) {
			const res = await applyPending(makeStudioCard(`Bad-${tc.label}`, tc.ext), fetcher);
			expect(res.ok, tc.label).toBe(false);
			expect(res.error, tc.label).toBe(tc.expectedError);
			expect(fetcher, tc.label).not.toHaveBeenCalled();
			const after = loadConfig();
			expect(after?.nvaModel, tc.label).toBe(before?.nvaModel);
			expect(after?.ttsVoice, tc.label).toBe(before?.ttsVoice);
			expect(after?.uiPreferences?.b2cActiveCardId, tc.label).toBe(
				before?.uiPreferences?.b2cActiveCardId,
			);
			expect(readCharacterLibrary(after?.uiPreferences?.b2cCardLibrary), tc.label).toHaveLength(1);
			expect(readCharacterThemes(after?.uiPreferences?.b2cNvaThemes), tc.label).toHaveLength(1);
			expect([...audioFiles.values()], tc.label).toEqual([[1, 1, 1]]);
			expect(writtenConfigs.length, tc.label).toBe(writesBefore);
		}

		// Non-serialized NaN and broken object directly through applyNormalizedCharacterCardToWebShell
		for (const val of [Number.NaN, 0n, brokenToString, nullProtoObj]) {
			const directRes = await applyNormalizedCharacterCardToWebShell(
				{
					specVersion: "v2",
					sourceFormat: "json",
					name: "DirectBad",
					description: "",
					personality: "",
					scenario: "",
					first_mes: "",
					alternate_greetings: [],
					mes_example: "",
					system_prompt: "",
					post_history_instructions: "",
					creator: "",
					creator_notes: "",
					tags: [],
					character_book: { name: "", description: "", entries: [] },
					rawJson: makeStudioCard("DirectBad", {
						apply_mode: "add_slot",
						theme_id: "theme-direct-bad",
						tts_voice: "naia-voice:bob",
						nva_url: val,
					}),
				},
				undefined,
				"direct.json",
				{ fetchImpl: fetcher, shellOrigin: ORIGIN },
			);
			expect(directRes.invalidAssetUrl).toBe(true);
			expect(directRes.invalidAssetError).toBe("untrusted_nva_url");
			expect(fetcher).not.toHaveBeenCalled();
		}

		// Preview avatar_url resolves to nvaModel without turning into a ZIP download
		const previewHint = extractStudioCardExtensions(
			{
				specVersion: "v2",
				sourceFormat: "json",
				name: "PreviewAvatar",
				description: "",
				personality: "",
				scenario: "",
				first_mes: "",
				alternate_greetings: [],
				mes_example: "",
				system_prompt: "",
				post_history_instructions: "",
				creator: "",
				creator_notes: "",
				tags: [],
				character_book: { name: "", description: "", entries: [] },
				rawJson: makeStudioCard("PreviewAvatar", {
					avatar_url: "/nva/jina",
					avatar_id: "av-def-jina",
				}),
			},
			ORIGIN,
		);
		expect(previewHint.invalidNvaUrl).toBeUndefined();
		expect(previewHint.nvaUrl).toBeUndefined();
		expect(previewHint.nvaModel).toBe("jina");

		// Equivalent normalized URL aliases + equivalent model aliases remain valid
		const validAliasesRes = await applyPending(
			makeStudioCard("BobAliases", {
				apply_mode: "add_slot",
				theme_id: "theme-b",
				asset_id: "b",
				tts_voice: "naia-voice:bob",
				nva_url: "/api/studio/avatars/b/download?inline=1",
				avatarUrl: `${ORIGIN}/api/studio/avatars/b/download?inline=1`,
				avatar_id: "av-def-jina-anime",
				nva_model: "jina-anime",
			}),
			fetcher,
		);
		expect(validAliasesRes.ok).toBe(true);
		expect(loadConfig()?.nvaModel).toBe("theme-b.nva");
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:bob");
		expect(nvaFiles.get("theme-b.nva")).toEqual(bytesB);

		// Healthy voice-only requests (omitted / null / empty / whitespace) still work
		const voiceOnlyNull = await applyPending(
			makeStudioCard("VoiceOnlyNull", {
				apply_mode: "add_slot",
				theme_id: "theme-b",
				asset_id: "b",
				tts_voice: "naia-voice:bob-null",
				nva_url: null,
				avatar_url: "",
				voice_ref_url: "   ",
			}),
			vi.fn() as unknown as typeof fetch,
		);
		expect(voiceOnlyNull.ok).toBe(true);
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:bob-null");
	});

	it("keeps manual selection, release, and reset authoritative over slow in-flight remote cards", async () => {
		const cardFor = (name: string, themeId: string, voice: string, assetId: string) =>
			makeStudioCard(name, {
				apply_mode: "add_slot",
				theme_id: themeId,
				asset_id: assetId,
				tts_voice: voice,
				nva_url: `/api/studio/avatars/${assetId}/download?inline=1`,
			});

		// Seed Bob manually
		await applyPending(cardFor("Bob", "theme-b", "naia-voice:bob", "b"), async () => new Response(bytesB));
		const bobId = loadConfig()?.uiPreferences?.b2cActiveCardId as string;

		// 1. Slow remote Carol starts before manual Bob selection commits
		let releaseCarol!: () => void;
		let carolEntered!: () => void;
		const carolGate = new Promise<void>((r) => {
			releaseCarol = r;
		});
		const carolArrived = new Promise<void>((r) => {
			carolEntered = r;
		});
		const slowCarolPromise = consumePendingStudioCharacterCard({
			location: { pathname: "/app", search: "?character=/api/studio/cards/slow-carol.json", hash: "", origin: ORIGIN },
			replaceUrl: () => {},
			fetchImpl: async (url) => {
				if (String(url).endsWith(".json")) {
					carolEntered();
					await carolGate;
					return Response.json(cardFor("SlowCarol", "theme-c", "naia-voice:carol", "c"));
				}
				return new Response(bytesC);
			},
		});
		await carolArrived;

		// Commit manual Bob selection via centralized intent helper
		await commitUserSelectionIntent(
			{
				targetKeys: buildSelectionTargetKeys({ cardId: bobId, themeId: "theme-b" }),
				updateActive: true,
			},
			() => {
				const cfg = loadConfig()!;
				saveConfig({
					...cfg,
					nvaModel: "theme-b.nva",
					ttsVoice: "naia-voice:bob",
					uiPreferences: { ...(cfg.uiPreferences ?? {}), b2cActiveCardId: bobId },
				});
			},
		);
		const epochAfterBob = readHandoffWriteEpoch();
		expect(epochAfterBob).toBeGreaterThan(0);

		releaseCarol();
		const carolRes = await slowCarolPromise;
		expect(carolRes.ok).toBe(true);
		expect(carolRes.supersededActive).toBe(true);
		expect(loadConfig()?.uiPreferences?.b2cActiveCardId).toBe(bobId);
		expect(loadConfig()?.ttsVoice).toBe("naia-voice:bob");
		expect(loadConfig()?.nvaModel).toBe("theme-b.nva");
		expect(readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary).map((c) => c.name)).toContain("SlowCarol");

		// 2. Slow remote Dave starts before manual release
		let releaseDave!: () => void;
		let daveEntered!: () => void;
		const daveGate = new Promise<void>((r) => {
			releaseDave = r;
		});
		const daveArrived = new Promise<void>((r) => {
			daveEntered = r;
		});
		const slowDavePromise = consumePendingStudioCharacterCard({
			location: { pathname: "/app", search: "?character=/api/studio/cards/slow-dave.json", hash: "", origin: ORIGIN },
			replaceUrl: () => {},
			fetchImpl: async (url) => {
				if (String(url).endsWith(".json")) {
					daveEntered();
					await daveGate;
					return Response.json(cardFor("SlowDave", "theme-d", "naia-voice:dave", "d"));
				}
				return new Response(bytesC);
			},
		});
		await daveArrived;
		await commitUserSelectionIntent(
			{
				targetKeys: buildSelectionTargetKeys({ cardId: bobId }),
				updateActive: true,
			},
			() => {
				const cfg = loadConfig()!;
				const prefs = { ...(cfg.uiPreferences ?? {}) };
				delete prefs.b2cActiveCardId;
				saveConfig({ ...cfg, uiPreferences: prefs });
			},
		);
		releaseDave();
		const daveRes = await slowDavePromise;
		expect(daveRes.ok).toBe(true);
		expect(daveRes.supersededActive).toBe(true);
		expect(loadConfig()?.uiPreferences?.b2cActiveCardId).toBeUndefined();

		// 3. Slow remote Eve starts before resetWebAppData -> rejected as stale_handoff, zero resurrection
		let releaseEve!: () => void;
		let eveEntered!: () => void;
		const eveGate = new Promise<void>((r) => {
			releaseEve = r;
		});
		const eveArrived = new Promise<void>((r) => {
			eveEntered = r;
		});
		const slowEvePromise = consumePendingStudioCharacterCard({
			location: { pathname: "/app", search: "?character=/api/studio/cards/slow-eve.json", hash: "", origin: ORIGIN },
			replaceUrl: () => {},
			fetchImpl: async (url) => {
				if (String(url).endsWith(".json")) {
					eveEntered();
					await eveGate;
					return Response.json(cardFor("SlowEve", "theme-e", "naia-voice:eve", "e"));
				}
				return new Response(bytesC);
			},
		});
		await eveArrived;
		await resetWebAppData({
			skipReload: true,
			fs: {
				readText: async () => null,
				writeBytes: async () => {},
				exists: async () => false,
				ensureDir: async () => {},
				clearRoot: async () => {
					nvaFiles.clear();
				},
			},
		});
		expect(localStorage.getItem(STUDIO_HANDOFF_SEQ_KEY)).not.toBeNull();
		releaseEve();
		const eveRes = await slowEvePromise;
		expect(eveRes.ok).toBe(false);
		expect(eveRes.error).toBe("stale_handoff");
		expect(loadConfig()).toBeNull();
		expect(nvaFiles.size).toBe(0);
	});
});
