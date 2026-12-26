// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../stores/app";
import { useAvatarStore } from "../../../stores/avatar";
import * as adkStore from "../../adk-store";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import { NEXTAIN_DEFAULT_MODEL } from "../../llm/model-defaults";
import { effectiveMainRole } from "../../slots/model";
import { resetUiPreferencesForTests } from "../../ui-preferences";
import { setWebAssetsModeForTests } from "../web-assets";
import * as webSettingsAssets from "../web-settings-assets";
import { WEB_LLM_MODEL_ID } from "../webllm-model";
import { restartAgentBridgeSession } from "../agent-bridge";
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
			{ credentials: "include", cache: "no-store" },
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
		expect(imported[0]?.name).toMatch(/^studio-[0-9a-f]{16}\.nva$/);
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

	it("W3-1e: handoff live-state resolver syncs nvaModel/avatarProvider/ttsEnabled", async () => {
		const mod = await import("../web-studio-handoff");
		const fn = (mod as unknown as Record<string, unknown>)
			.resolveStudioHandoffLiveState;
		expect(typeof fn).toBe("function");
		const resolveLiveState = fn as (
			res: {
				nvaModel?: string;
				avatarProvider?: string;
				ttsEnabled?: boolean;
			},
			completedConfig?: {
				nvaModel?: string;
				avatarProvider?: string;
				ttsEnabled?: boolean;
			} | null,
		) => {
			nvaModel?: string;
			avatarProvider?: "vrm" | "naia-video-avatar";
			ttsEnabled: boolean;
		};
		expect(
			resolveLiveState(
				{
					nvaModel: "jina",
					avatarProvider: "naia-video-avatar",
					ttsEnabled: true,
				},
				{ nvaModel: "naia", avatarProvider: "vrm", ttsEnabled: false },
			),
		).toEqual({
			nvaModel: "jina",
			avatarProvider: "naia-video-avatar",
			ttsEnabled: true,
		});
		const gated = resolveLiveState({ avatarProvider: "webgpu" }, null);
		expect(gated.avatarProvider).toBeUndefined();
		expect(gated.nvaModel).toBeUndefined();
		expect(gated.ttsEnabled).toBe(true);
		expect(
			resolveLiveState(
				{},
				{ nvaModel: "naia", avatarProvider: "vrm", ttsEnabled: false },
			),
		).toEqual({
			nvaModel: "naia",
			avatarProvider: "vrm",
			ttsEnabled: false,
		});
	});

	it("W3-1f: re-applying the same studio assetId without themeId updates in place", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({
			provider: "webllm",
			model: "test-model",
			apiKey: "",
		} as AppConfig);
		const loc = {
			pathname: "/app",
			search: "",
			hash: "",
			origin: "https://www.naia.land",
		};
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					asset_id: "asset-dedupe-1",
					avatar_id: "av-def-jina",
				}),
			),
		);
		await consumePendingStudioCharacterCard({ location: loc });
		const afterFirst = loadConfig();
		const firstCount = (
			(afterFirst?.uiPreferences?.b2cCardLibrary as unknown[] | undefined) ??
			[]
		).length;
		expect(firstCount).toBe(1);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree Renamed", {
					apply_mode: "add_slot",
					asset_id: "asset-dedupe-1",
					avatar_id: "av-def-jina",
				}),
			),
		);
		await consumePendingStudioCharacterCard({ location: loc });
		const afterSecond = loadConfig();
		const secondCount = (
			(afterSecond?.uiPreferences?.b2cCardLibrary as unknown[] | undefined) ??
			[]
		).length;
		expect(secondCount).toBe(firstCount);
	});

	it("W3-1g: re-applying the same studio nvaUrl without themeId updates in place", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockResolvedValue(
			"opfs://naia-adk/naia-settings/nva-files/studio-abc12345.nva",
		);
		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
				status: 200,
			}),
		);
		saveConfig({
			provider: "webllm",
			model: "test-model",
			apiKey: "",
		} as AppConfig);
		const loc = {
			pathname: "/app",
			search: "",
			hash: "",
			origin: "https://www.naia.land",
		};
		const fetchOpts = {
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: loc,
		};
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					nva_url: "https://www.naia.land/api/studio/avatars/av_42/download",
				}),
			),
		);
		await consumePendingStudioCharacterCard(fetchOpts);
		const afterFirst = loadConfig();
		const firstCount = (
			(afterFirst?.uiPreferences?.b2cCardLibrary as unknown[] | undefined) ??
			[]
		).length;
		expect(firstCount).toBe(1);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree Renamed", {
					apply_mode: "add_slot",
					nva_url: "https://www.naia.land/api/studio/avatars/av_42/download",
				}),
			),
		);
		await consumePendingStudioCharacterCard(fetchOpts);
		const afterSecond = loadConfig();
		const secondCount = (
			(afterSecond?.uiPreferences?.b2cCardLibrary as unknown[] | undefined) ??
			[]
		).length;
		expect(secondCount).toBe(firstCount);
	});

	it("W3-2: TTS defaults to true for fresh config but explicit false is respected", async () => {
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
		expect(useAppStore.getState().ttsEnabled).toBe(true);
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
		expect(useAppStore.getState().ttsEnabled).toBe(false);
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

	it("W3-3c: fresh handoff config pairs nextain provider with a cloud model", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({ provider: "", model: "", apiKey: "" } as unknown as AppConfig);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-prov-model",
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
		const cfg = loadConfig();
		expect(cfg?.provider).toBe("nextain");
		expect(cfg?.model).toBe(NEXTAIN_DEFAULT_MODEL);
		expect(cfg?.model).not.toBe(WEB_LLM_MODEL_ID);
	});

	it("W3-3d: explicit webllm provider keeps the on-device model default", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({
			provider: "webllm",
			model: "",
			apiKey: "",
		} as unknown as AppConfig);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("WaveThree", {
					apply_mode: "add_slot",
					theme_id: "thm-prov-webllm",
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
		const cfg = loadConfig();
		expect(cfg?.provider).toBe("webllm");
		expect(cfg?.model).toBe(WEB_LLM_MODEL_ID);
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

	it("W3-7a: no-webgpu fallback predicate follows the effective main role", async () => {
		const mod = await import("../web-cloud-fallback");
		const fn = (mod as unknown as Record<string, unknown>)
			.shouldAutoCloudFallbackAfterNoWebgpu;
		expect(typeof fn).toBe("function");
		const should = fn as (
			cfg: AppConfig | null,
			errorKind?: string,
		) => boolean;
		expect(
			should(
				{ provider: "webllm", model: WEB_LLM_MODEL_ID, apiKey: "" } as AppConfig,
				"no-webgpu",
			),
		).toBe(true);
		expect(
			should(
				{
					provider: "nextain",
					model: NEXTAIN_DEFAULT_MODEL,
					apiKey: "",
					llmRoles: {
						main: { provider: "webllm", model: WEB_LLM_MODEL_ID },
					},
				} as unknown as AppConfig,
				"no-webgpu",
			),
		).toBe(true);
		expect(
			should(
				{
					provider: "webllm",
					model: WEB_LLM_MODEL_ID,
					apiKey: "",
					llmRoles: {
						main: { provider: "nextain", model: NEXTAIN_DEFAULT_MODEL },
					},
				} as unknown as AppConfig,
				"no-webgpu",
			),
		).toBe(false);
		expect(
			should(
				{ provider: "webllm", model: WEB_LLM_MODEL_ID, apiKey: "" } as AppConfig,
				"load-failed",
			),
		).toBe(false);
		expect(should(null, "no-webgpu")).toBe(false);
	});

	it("W3-7b: no-webgpu fallback persists cloud defaults and restarts the bridge", async () => {
		const restartMock = vi.fn();
		const writeSpy = vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.stubGlobal(
			"fetch",
			vi.fn().mockRejectedValue(new Error("gateway offline")),
		);
		try {
			const mod = await import("../web-cloud-fallback");
			const fn = (mod as unknown as Record<string, unknown>)
				.applyNoWebgpuCloudFallback;
			expect(typeof fn).toBe("function");
			const apply = fn as (
				cfg: AppConfig,
				opts?: { restartAgentBridge?: () => void },
			) => Promise<AppConfig>;
			saveConfig({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				apiKey: "",
			} as AppConfig);
			const before = loadConfig();
			expect(before).not.toBeNull();
			const next = await apply(before as AppConfig, {
				restartAgentBridge: restartMock,
			});
			expect(next.provider).toBe("nextain");
			expect(next.model).not.toBe(WEB_LLM_MODEL_ID);
			expect(effectiveMainRole(next).provider).toBe("nextain");
			expect(effectiveMainRole(next).model).not.toBe(WEB_LLM_MODEL_ID);
			expect(loadConfig()?.provider).toBe("nextain");
			expect(writeSpy).toHaveBeenCalled();
			expect(restartMock).toHaveBeenCalledTimes(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("W3-7c: no-webgpu fallback adopts the served catalog model when reachable", async () => {
		const restartMock = vi.fn();
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					new Response(
						JSON.stringify([
							{ model_key: "test-cloud-7", capabilities: ["llm"] },
						]),
						{ status: 200 },
					),
				),
		);
		try {
			const mod = await import("../web-cloud-fallback");
			const apply = (
				mod as unknown as Record<string, unknown>
			).applyNoWebgpuCloudFallback as (
				cfg: AppConfig,
				opts?: { restartAgentBridge?: () => void },
			) => Promise<AppConfig>;
			expect(typeof apply).toBe("function");
			saveConfig({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				apiKey: "",
			} as AppConfig);
			const next = await apply(loadConfig() as AppConfig, {
				restartAgentBridge: restartMock,
			});
			expect(next.provider).toBe("nextain");
			expect(next.model).toBe("test-cloud-7");
			expect(effectiveMainRole(next)).toMatchObject({
				provider: "nextain",
				model: "test-cloud-7",
			});
			expect(restartMock).toHaveBeenCalledTimes(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("W3-7d: bridge session restart starts with no pinned model", () => {
		expect(typeof restartAgentBridgeSession).toBe("function");
		const startMock = vi.fn();
		restartAgentBridgeSession({
			start: startMock,
			sendLine: vi.fn(),
		} as unknown as Parameters<typeof restartAgentBridgeSession>[0]);
		expect(startMock).toHaveBeenCalledWith({ model: null });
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

	it("W3-6: loadWebThemeBackgroundUrl resolves a cached OPFS scene to a blob URL", async () => {
		const mod = await import("../../character-theme");
		const fn = (mod as unknown as Record<string, unknown>)
			.loadWebThemeBackgroundUrl;
		expect(typeof fn).toBe("function");
		const load = fn as (
			requested: string,
			extra?: readonly string[],
		) => Promise<string>;
		const readSpy = vi
			.spyOn(webSettingsAssets, "readWebSettingsAssetBlob")
			.mockResolvedValue(new Blob(["scene-bytes"], { type: "video/mp4" }));
		const originalCreateObjectURL = URL.createObjectURL;
		(URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(
			() => "blob:opfs-scene1",
		);
		try {
			const sceneRef = "opfs://naia-adk/naia-settings/background/scene1.mp4";
			const url = await load(sceneRef);
			expect(readSpy).toHaveBeenCalledWith(sceneRef);
			expect(url).toBe("blob:opfs-scene1");
			expect(url).not.toContain("/backgrounds/");
		} finally {
			URL.createObjectURL = originalCreateObjectURL;
		}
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
