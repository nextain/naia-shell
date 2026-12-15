// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAvatarStore } from "../../../stores/avatar";
import * as adkStore from "../../adk-store";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import { resetUiPreferencesForTests } from "../../ui-preferences";
import { setWebAssetsModeForTests } from "../web-assets";
import * as webSettingsAssets from "../web-settings-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
} from "../web-studio-handoff";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue("standard"),
}));

function makeStudioCard(name: string, naiaStudio: Record<string, unknown>) {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: `${name} description`,
			personality: "Warm and attentive",
			scenario: "Evening cafe",
			first_mes: "Hello there!",
			extensions: { naia_studio: naiaStudio },
		},
	};
}

describe("Wave3 RED: studio handoff cure + tts default + cloud fallback + scene + scenario", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(true);
		useAvatarStore.getState().setSceneBackgrounds([]);
		useAvatarStore.getState().setActiveSceneId("");
	});

	afterEach(() => {
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("W3-1a: same-origin /api/studio download nva_url without inline gets ?inline=1", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockResolvedValue(
			"opfs://naia-adk/naia-settings/nva-files/studio-abc12345.nva",
		);
		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-wave3",
					nva_url: "/api/studio/avatars/av_42/download",
				}),
			),
		);
		await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(mockFetch).toHaveBeenCalledWith(
			"https://www.naia.land/api/studio/avatars/av_42/download?inline=1",
			{ credentials: "include" },
		);
	});

	it("W3-1a2: Korean card name does not collapse to bare studio .nva filename", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const imported: File[] = [];
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				imported.push(file);
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);
		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("한글이름", {
					apply_mode: "add_slot",
					nva_url: "/api/studio/avatars/av_77/download",
				}),
			),
		);
		await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(imported).toHaveLength(1);
		expect(imported[0]?.name).toMatch(/^studio-[0-9a-f]{8}\.nva$/);
	});

	it("W3-1b: re-applying same studio themeId in add_slot updates in place (no slot pile-up)", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({
			provider: "webllm",
			model: "test-model",
			apiKey: "",
		} as AppConfig);
		const first = makeStudioCard("WaveThree", {
			apply_mode: "add_slot",
			theme_id: "thm-dedupe",
			avatar_id: "av-def-jina",
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(first),
		);
		const loc = {
			pathname: "/app",
			search: "",
			hash: "",
			origin: "https://www.naia.land",
		};
		await consumePendingStudioCharacterCard({ location: loc });
		const afterFirst = loadConfig();
		const firstCount = (
			(afterFirst?.uiPreferences?.b2cCardLibrary as unknown[] | undefined) ?? []
		).length;
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(first),
		);
		await consumePendingStudioCharacterCard({ location: loc });
		const afterSecond = loadConfig();
		const secondCount = (
			(afterSecond?.uiPreferences?.b2cCardLibrary as unknown[] | undefined) ?? []
		).length;
		expect(secondCount).toBe(firstCount);
	});

	it("W3-1c: failed remote .nva cache with hint nvaUrl reports nvaCacheFailed (no silent naia fallback)", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const mockFetch = vi.fn().mockRejectedValue(new Error("boom"));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-cachefail",
					nva_url: "/api/studio/avatars/av_42/download?inline=1",
				}),
			),
		);
		const res = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res).toMatchObject({ handled: true, ok: true });
		expect(
			(res as unknown as Record<string, unknown>).nvaCacheFailed,
		).toBe(true);
	});

	it("W3-1d: apply result exposes effective nvaModel/avatarProvider/ttsEnabled", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-expose",
					avatar_id: "av-def-jina",
				}),
			),
		);
		const res = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res).toMatchObject({ handled: true, ok: true });
		const r = res as unknown as Record<string, unknown>;
		expect(typeof r.nvaModel).toBe("string");
		expect(r.avatarProvider).toBe("naia-video-avatar");
		expect(typeof r.ttsEnabled).toBe("boolean");
	});

	it("W3-1e: App.tsx handoff handler syncs nvaModel/avatarProvider/ttsEnabled state immediately", () => {
		const appSource = readFileSync(resolve(__dirname, "../../../App.tsx"), "utf8");
		const handlerIdx = appSource.indexOf("consumePendingStudioCharacterCard()");
		expect(handlerIdx).toBeGreaterThan(0);
		const window_ = appSource.slice(handlerIdx, handlerIdx + 2200);
		expect(window_).toContain("setNvaModel");
		expect(window_).toContain("setAvatarProvider");
		expect(window_).toContain("setTtsEnabled");
	});

	it("W3-2: TTS defaults to true for fresh config but explicit false is respected", async () => {
		const appStoreSource = readFileSync(
			resolve(__dirname, "../../../stores/app.ts"),
			"utf8",
		);
		expect(appStoreSource).toContain("ttsEnabled: true");
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({ provider: "webllm", model: "m", apiKey: "" } as AppConfig);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-tts",
					avatar_id: "av-def-jina",
				}),
			),
		);
		await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(loadConfig()?.ttsEnabled).toBe(true);
		saveConfig({
			provider: "webllm",
			model: "m",
			apiKey: "",
			ttsEnabled: false,
		} as AppConfig);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-tts2",
					avatar_id: "av-def-jina",
				}),
			),
		);
		await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(loadConfig()?.ttsEnabled).toBe(false);
	});

	it("W3-3a: empty existing provider defaults to nextain (not hard webllm)", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({ provider: "", model: "", apiKey: "" } as unknown as AppConfig);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-prov",
					avatar_id: "av-def-jina",
				}),
			),
		);
		await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(loadConfig()?.provider).toBe("nextain");
	});

	it("W3-3b: logged-in no-webgpu auto-falls back to cloud provider", async () => {
		const mod = await import("../web-model-status");
		const fn = (
			mod as unknown as Record<string, unknown>
		).shouldAutoFallbackToCloudProvider;
		expect(typeof fn).toBe("function");
		const decide = fn as (args: {
			provider: string;
			errorKind?: string;
			isAuthenticated: boolean;
		}) => boolean;
		expect(
			decide({ provider: "webllm", errorKind: "no-webgpu", isAuthenticated: true }),
		).toBe(true);
		expect(
			decide({ provider: "webllm", errorKind: "no-webgpu", isAuthenticated: false }),
		).toBe(false);
		expect(
			decide({ provider: "nextain", errorKind: "no-webgpu", isAuthenticated: true }),
		).toBe(false);
	});

	it("W3-4a: opfs:// scene file is not double-prefixed for the background loader", async () => {
		const mod = await import("../../character-theme");
		const fn = (mod as unknown as Record<string, unknown>)
			.toSceneBackgroundLoadRef;
		expect(typeof fn).toBe("function");
		const ref = (fn as (file: string) => string)(
			"opfs://naia-adk/naia-settings/background/cozy-room.mp4",
		);
		expect(ref).toBe("opfs://naia-adk/naia-settings/background/cozy-room.mp4");
	});

	it("W3-4b: multi-background theme prompt context advertises [scene:<id>] tags", async () => {
		const mod = await import("../../character-theme");
		const fn = (mod as unknown as Record<string, unknown>)
			.buildThemeScenePromptContext;
		expect(typeof fn).toBe("function");
		const ctx = (fn as (scenes: { id: string; label: string; cue?: string }[]) => string | undefined)([
			{ id: "day", label: "Day" },
		]);
		expect(ctx).toBeUndefined();
		const ctx2 = (fn as (scenes: { id: string; label: string; cue?: string }[]) => string | undefined)([
			{ id: "day", label: "Day", cue: "sunny" },
			{ id: "night", label: "Night", cue: "quiet" },
		]);
		expect(ctx2).toContain("[scene:day]");
		expect(ctx2).toContain("[scene:night]");
	});

	it("W3-5: disabling scenario strips roleplay fields via effective persona", async () => {
		const mod = await import("../../character-theme");
		const fn = (mod as unknown as Record<string, unknown>)
			.resolveEffectivePersonaForConfig;
		expect(typeof fn).toBe("function");
		const card = {
			version: 1,
			id: "c1",
			name: "WaveThree",
			rawJson: makeStudioCard("WaveThree", {}),
			greeting: "hi",
			sourceName: "s.json",
			sourceBase64: "e30=",
		};
		const withScenario = (
			fn as (
				config: Record<string, unknown>,
				userName?: string,
				locale?: string,
			) => { persona: string }
		)(
			{
				persona: "base",
				uiPreferences: {
					b2cCardLibrary: [card],
					b2cActiveCardId: "c1",
					b2cCardPersona: "ROLEPLAY-SCENARIO-MARKER",
					b2cCardPersonaCardId: "c1",
					b2cIncludeScenario: false,
				},
			},
			"tester",
			"en",
		);
		expect(withScenario.persona).not.toContain("ROLEPLAY-SCENARIO-MARKER");
	});
});
