// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAvatarStore } from "../../../stores/avatar";
import * as adkStore from "../../adk-store";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import {
	hydrateUiPreferences,
	resetUiPreferencesForTests,
} from "../../ui-preferences";
import { setWebAssetsModeForTests } from "../web-assets";
import * as webFs from "../web-fs";
import * as webNvaArchive from "../web-nva-archive";
import * as webSettingsAssets from "../web-settings-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
	readBoundedResponseBytes,
	writeVoiceRefToOpfs,
} from "../web-studio-handoff";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));

function makeNvaZip(label: string, extraPad = 0): Uint8Array<ArrayBuffer> {
	const manifest = {
		nva_version: "0.2",
		meta: { name: label, author: "ut", license: "test" },
		canvas: { width: 720, height: 1280, fps: 24 },
		background: { type: "transparent" },
		animations: {
			idle: {
				clip: "clips/idle.webm",
				loop: true,
				can_talk: false,
				label: "idle",
			},
			talking: {
				clip: "clips/idle.webm",
				loop: true,
				can_talk: true,
				label: "talking",
			},
		},
		expressions: {
			neutral: "idle",
			speaking: "talking",
			idle: "idle",
			talking: "talking",
		},
		scenario: {
			nodes: {
				start: { type: "start" },
				idle: { type: "scene", animation: "idle" },
			},
			edges: [{ from: "start", to: "idle" }],
		},
	};
	const clip = new Uint8Array(readFileSync("public/nva/minho-anime/clips/idle.webm"));
	// Distinguish revisions using metadata without corrupting a validated WebM.
	Object.assign(manifest.meta, { revision: extraPad });
	const raw = zipSync(
		{
			"manifest.json": strToU8(JSON.stringify(manifest)),
			"clips/idle.webm": clip,
		},
		{ level: 0, mtime: new Date("2026-12-20T00:00:00Z") },
	);
	const out = new Uint8Array(new ArrayBuffer(raw.byteLength));
	out.set(raw);
	return out;
}

function makeStudioCard(name: string, naiaStudio: Record<string, unknown>) {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: `${name} desc`,
			personality: "Warm",
			scenario: "Tx unit test",
			first_mes: `Hi ${name}`,
			extensions: { naia_studio: naiaStudio },
		},
	};
}

function setAccount(userId: string) {
	const cfg = loadConfig() ?? ({} as AppConfig);
	localStorage.setItem("naia-remote-user-id", userId);
	saveConfig({
		...cfg,
		naiaUserId: userId,
		agentName: userId,
		persona: `${userId} persona`,
	});
}

async function seedWorkspace(
	fs: webFs.WebFs,
	userId = "reviewA",
	extraUi: Record<string, unknown> = {},
	extraPrefs: Record<string, unknown> = {},
) {
	const prefs = {
		b2cCardLibrary: [],
		b2cNvaThemes: [],
		workspaceRailCollapsed: false,
		chatMode: "workspace",
		unknownField: { keep: "ok" },
		...extraPrefs,
	};
	const cfgJson = {
		provider: "nextain",
		model: "gpt-5.6-luna",
		onboardingComplete: true,
		ttsEnabled: true,
		agentName: userId,
		persona: `${userId} persona`,
	};
	const uiJson = {
		avatarProvider: "naia-video-avatar",
		...extraUi,
		uiPreferences: prefs,
	};
	await fs.writeBytes(
		"naia-adk/naia-settings/config.json",
		JSON.stringify(cfgJson, null, 2),
	);
	await fs.writeBytes(
		"naia-adk/naia-settings/ui-config.json",
		JSON.stringify(uiJson, null, 2),
	);
	localStorage.setItem("naia-adk-path", "opfs://naia-adk");
	localStorage.setItem("naia-remote-user-id", userId);
	saveConfig({
		provider: "nextain",
		model: "gpt-5.6-luna",
		apiKey: "",
		onboardingComplete: true,
		avatarProvider: "naia-video-avatar",
		ttsEnabled: true,
		naiaUserId: userId,
		agentName: userId,
		persona: `${userId} persona`,
		uiPreferences: prefs,
	} as AppConfig);
	await hydrateUiPreferences(uiJson, {
		adkPath: "opfs://naia-adk",
		canPersist: true,
	});
	return { cfgText: JSON.stringify(cfgJson, null, 2), uiText: JSON.stringify(uiJson, null, 2) };
}

function wrapFs(
	inner: webFs.WebFs,
	hooks: {
		onAfterWrite?: (path: string, data: string | Uint8Array, hit: number) => Promise<void> | void;
		onBeforeWrite?: (path: string, data: string | Uint8Array, hit: number) => Promise<void> | void;
	},
): webFs.WebFs {
	const hits = new Map<string, number>();
	return {
		readText: (p) => inner.readText(p),
		readBytes: inner.readBytes ? (p) => inner.readBytes!(p) : undefined,
		exists: (p) => inner.exists(p),
		ensureDir: (p) => inner.ensureDir(p),
		listEntries: inner.listEntries ? (p) => inner.listEntries!(p) : undefined,
		listItems: inner.listItems ? (p) => inner.listItems!(p) : undefined,
		removeFile: inner.removeFile ? (p) => inner.removeFile!(p) : undefined,
		removeDir: inner.removeDir ? (p) => inner.removeDir!(p) : undefined,
		clearRoot: inner.clearRoot ? () => inner.clearRoot!() : undefined,
		async writeBytes(path, data, options) {
			const nextHit = (hits.get(path) ?? 0) + 1;
			hits.set(path, nextHit);
			await hooks.onBeforeWrite?.(path, data, nextHit);
			await inner.writeBytes(path, data, options);
			await hooks.onAfterWrite?.(path, data, nextHit);
		},
	};
}

describe("Studio handoff unified import transaction", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(true);
		webFs.setLocalBridgeWebFs(null);
		webFs.setWebFsForTests(null);
		useAvatarStore.getState().setSceneBackgrounds([]);
		useAvatarStore.getState().setActiveSceneId("");
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		vi.spyOn(
			webNvaArchive,
			"preflightWebNvaArchive",
		).mockImplementation(webNvaArchive.validateWebNvaArchiveIntegrity);
		vi.spyOn(adkStore, "getAdkPath").mockReturnValue("opfs://naia-adk");
		Object.defineProperty(globalThis.navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: vi.fn(async () => ({})),
			},
		});
	});

	afterEach(() => {
		webFs.setLocalBridgeWebFs(null);
		webFs.setWebFsForTests(null);
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("rolls back top-level ttsVoice, nvaModel, config.json, and assets when account changes during 2nd ui-config.json close", async () => {
		const rawFs = webFs.createMemoryWebFs();
		const { cfgText, uiText } = await seedWorkspace(rawFs, "reviewA");
		const archB = makeNvaZip("ThemeB", 32);

		const hookedFs = wrapFs(rawFs, {
			onAfterWrite(path, _data, hit) {
				if (path.endsWith("ui-config.json") && hit === 2) {
					// Simulates account change landing during writable.close() AFTER bytes hit OPFS.
					setAccount("reviewB");
				}
			},
		});
		webFs.setWebFsForTests(hookedFs);

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabLunaClose", {
					apply_mode: "add_slot",
					theme_id: "luna-close",
					asset_id: "b",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);

		const mockFetch = vi.fn().mockImplementation(
			async () => new Response(archB, { status: 200 }),
		);

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: {
					pathname: "/app",
					search: "",
					hash: "",
					origin: "https://www.naia.land",
				},
			}),
		).rejects.toThrow("account_changed");

		const finalUi = JSON.parse(
			(await rawFs.readText("naia-adk/naia-settings/ui-config.json")) ?? "{}",
		);
		const finalCfg = JSON.parse(
			(await rawFs.readText("naia-adk/naia-settings/config.json")) ?? "{}",
		);
		expect(finalUi.ttsVoice).toBeUndefined();
		expect(finalUi.nvaModel).toBeUndefined();
		expect(finalUi).toEqual(JSON.parse(uiText));
		expect(finalCfg).toEqual(JSON.parse(cfgText));
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/nva-files")).toEqual([]);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
		expect(loadConfig()?.naiaUserId).toBe("reviewB");
		expect(loadConfig()?.ttsVoice).toBeUndefined();
	});

	it("restores original NVA bytes on reimport cancellation and leaves no .handoff-tx backups", async () => {
		const rawFs = webFs.createMemoryWebFs();
		await seedWorkspace(rawFs, "reviewA");
		const archA = makeNvaZip("ThemeA", 16);
		const archB = makeNvaZip("ThemeB", 256);
		let currentArch = archA;
		const mockFetch = vi.fn().mockImplementation(async () => new Response(currentArch, { status: 200 }));

		// Initial valid import succeeds with archA.
		webFs.setWebFsForTests(rawFs);
		const card = makeStudioCard("TabReimport", {
			apply_mode: "add_slot",
			theme_id: "luna-re",
			asset_id: "b",
			asset_revision: "v1",
			tts_voice: "naia-voice:tpl-jina",
			nva_url: "/api/studio/avatars/b/download?inline=1",
		});
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));
		const first = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		expect(first.ok).toBe(true);
		const nvaRel = `naia-adk/naia-settings/nva-files/${first.nvaModel}`;
		expect(await rawFs.readBytes?.(nvaRel)).toEqual(archA);
		const preReimportUi = await rawFs.readText("naia-adk/naia-settings/ui-config.json");
		const preReimportCfg = await rawFs.readText("naia-adk/naia-settings/config.json");

		// Reimport with archB, cancel after NVA close() inside ui-config.json write.
		currentArch = archB;
		const hookedFs = wrapFs(rawFs, {
			onBeforeWrite(path) {
				if (path.endsWith("ui-config.json")) {
					setAccount("reviewB");
				}
			},
		});
		webFs.setWebFsForTests(hookedFs);
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");

		expect(await rawFs.readBytes?.(nvaRel)).toEqual(archA);
		expect(await rawFs.readText("naia-adk/naia-settings/ui-config.json")).toBe(preReimportUi);
		expect(await rawFs.readText("naia-adk/naia-settings/config.json")).toBe(preReimportCfg);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
	});

	it("does not overwrite newer NVA or concurrent tab fields during reimport rollback", async () => {
		const rawFs = webFs.createMemoryWebFs();
		await seedWorkspace(rawFs, "reviewA");
		const archA = makeNvaZip("ThemeA", 16);
		const archB = makeNvaZip("ThemeB", 128);
		const archNewer = makeNvaZip("ThemeZ", 64);
		let currentArch = archA;
		const mockFetch = vi.fn().mockImplementation(async () => new Response(currentArch, { status: 200 }));

		webFs.setWebFsForTests(rawFs);
		const card = makeStudioCard("TabConcurrent", {
			apply_mode: "add_slot",
			theme_id: "luna-cc",
			asset_id: "b",
			asset_revision: "v1",
			tts_voice: "naia-voice:tpl-jina",
			nva_url: "/api/studio/avatars/b/download?inline=1",
		});
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));
		const first = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		const nvaRel = `naia-adk/naia-settings/nva-files/${first.nvaModel}`;

		// Simulate another tab writing newer NVA bytes and newer chatMode + ttsVoice before rollback runs.
		currentArch = archB;
		const hookedFs = wrapFs(rawFs, {
			async onAfterWrite(path, _data, hit) {
				if (path.endsWith("ui-config.json") && hit === 2) {
					await rawFs.writeBytes(nvaRel, archNewer);
					const ui = JSON.parse(
						(await rawFs.readText("naia-adk/naia-settings/ui-config.json")) ?? "{}",
					);
					ui.ttsVoice = "naia-voice:other-tab";
					ui.uiPreferences = { ...(ui.uiPreferences ?? {}), chatMode: "app" };
					await rawFs.writeBytes(
						"naia-adk/naia-settings/ui-config.json",
						JSON.stringify(ui, null, 2),
					);
					setAccount("reviewB");
				}
			},
		});
		webFs.setWebFsForTests(hookedFs);
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");

		// Newer concurrent NVA and newer concurrent UI fields must remain intact.
		expect(await rawFs.readBytes?.(nvaRel)).toEqual(archNewer);
		const afterUi = JSON.parse(
			(await rawFs.readText("naia-adk/naia-settings/ui-config.json")) ?? "{}",
		);
		expect(afterUi.ttsVoice).toBe("naia-voice:other-tab");
		expect(afterUi.uiPreferences?.chatMode).toBe("app");
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
	});

	it("cleans up only the captured original storage adapter when adapter switches mid-import (and on ABA)", async () => {
		const fs1 = webFs.createMemoryWebFs();
		const fs2 = webFs.createMemoryWebFs();
		await seedWorkspace(fs1, "reviewA");
		const sentinel = makeNvaZip("SentinelOtherAdapter", 8);
		const sentinelPath = "naia-adk/naia-settings/nva-files/luna-sw__v1.nva";
		await fs2.writeBytes(sentinelPath, sentinel);

		const archB = makeNvaZip("ThemeB", 32);
		const hookedFs1 = wrapFs(fs1, {
			onAfterWrite(path) {
				if (path === sentinelPath) {
					// Switch active global adapter to fs2 (same path exists there!).
					webFs.setLocalBridgeWebFs(fs2);
				}
			},
		});
		webFs.setLocalBridgeWebFs(hookedFs1);

		const mockFetch = vi.fn().mockImplementation(
			async () => new Response(archB, { status: 200 }),
		);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabSwitch", {
					apply_mode: "add_slot",
					theme_id: "luna-sw",
					asset_id: "b",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("storage_namespace_changed");

		// Original adapter cleaned up; switched-to adapter's identical path is untouched.
		expect(await fs1.exists(sentinelPath)).toBe(false);
		expect(await fs2.readBytes?.(sentinelPath)).toEqual(sentinel);

		// Also verify storage adapter ABA (fs1 -> fs2 -> fs1).
		const abaFs1 = wrapFs(fs1, {
			onAfterWrite(path) {
				if (path === sentinelPath) {
					webFs.setLocalBridgeWebFs(fs2);
					webFs.setLocalBridgeWebFs(abaFs1);
				}
			},
		});
		webFs.setLocalBridgeWebFs(abaFs1);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabSwitch", {
					apply_mode: "add_slot",
					theme_id: "luna-sw",
					asset_id: "b",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("storage_namespace_changed");
		expect(await fs1.exists(sentinelPath)).toBe(false);
		expect(await fs2.readBytes?.(sentinelPath)).toEqual(sentinel);
	});

	it("aborts on cross-tab account ABA and workspace binding ABA", async () => {
		// 1. Account ABA via cross-tab storage event.
		const fs1 = webFs.createMemoryWebFs();
		const { uiText } = await seedWorkspace(fs1, "reviewA");
		const archB = makeNvaZip("ThemeB", 32);
		const hookedAccountAba = wrapFs(fs1, {
			onAfterWrite(path, _data, hit) {
				if (path.endsWith("ui-config.json") && hit === 2) {
					window.dispatchEvent(
						new StorageEvent("storage", {
							key: "naia-remote-user-id",
							oldValue: "reviewA",
							newValue: "reviewB",
						}),
					);
					window.dispatchEvent(
						new StorageEvent("storage", {
							key: "naia-remote-user-id",
							oldValue: "reviewB",
							newValue: "reviewA",
						}),
					);
				}
			},
		});
		webFs.setWebFsForTests(hookedAccountAba);
		const mockFetch = vi.fn().mockImplementation(
			async () => new Response(archB, { status: 200 }),
		);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabAbaAcct", {
					apply_mode: "add_slot",
					theme_id: "luna-aba",
					asset_id: "b",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");
		expect(await fs1.readText("naia-adk/naia-settings/ui-config.json")).toBe(uiText);
		expect(await fs1.listEntries?.("naia-adk/naia-settings/nva-files")).toEqual([]);

		// 2. Workspace ABA via clearAdkPath / setAdkPath revision bump returning to same path.
		const fs2 = webFs.createMemoryWebFs();
		const seed2 = await seedWorkspace(fs2, "reviewA");
		const hookedWsAba = wrapFs(fs2, {
			onAfterWrite(path, _data, hit) {
				if (path.endsWith("ui-config.json") && hit === 2) {
					adkStore.clearAdkPath();
					localStorage.setItem("naia-adk-path", "opfs://naia-adk");
				}
			},
		});
		webFs.setWebFsForTests(hookedWsAba);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabAbaWs", {
					apply_mode: "add_slot",
					theme_id: "luna-ws-aba",
					asset_id: "b",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("workspace_changed");
		expect(await fs2.readText("naia-adk/naia-settings/ui-config.json")).toBe(seed2.uiText);
		expect(await fs2.listEntries?.("naia-adk/naia-settings/nva-files")).toEqual([]);
	});

	it("rolls back cards, voice, NVA, and configs when account changes during backup cleanup", async () => {
		const rawFs = webFs.createMemoryWebFs();
		const { cfgText, uiText } = await seedWorkspace(rawFs, "reviewA");
		const archB = makeNvaZip("ThemeB", 32);

		let switched = false;
		const hookedFs: webFs.WebFs = {
			...rawFs,
			async removeFile(path: string) {
				if (!switched && path.endsWith(".bak")) {
					switched = true;
					setAccount("reviewB");
				}
				await rawFs.removeFile?.(path);
			},
		};
		webFs.setWebFsForTests(hookedFs);

		const mockFetch = vi.fn().mockImplementation(
			async () => new Response(archB, { status: 200 }),
		);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabCleanupCancel", {
					apply_mode: "add_slot",
					theme_id: "luna-cleanup",
					asset_id: "b",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");

		expect(switched).toBe(true);
		expect(await rawFs.readText("naia-adk/naia-settings/ui-config.json")).toBe(uiText);
		expect(await rawFs.readText("naia-adk/naia-settings/config.json")).toBe(cfgText);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/nva-files")).toEqual([]);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
		expect(loadConfig()?.naiaUserId).toBe("reviewB");
		expect(loadConfig()?.ttsVoice).toBeUndefined();
		expect(loadConfig()?.uiPreferences?.b2cCardLibrary).toEqual([]);
	});

	it("aborts and rolls back on same-tab account ABA (setItem, removeItem, and clear)", async () => {
		const archB = makeNvaZip("ThemeB", 32);
		const mockFetch = vi.fn().mockImplementation(
			async () => new Response(archB, { status: 200 }),
		);

		const runAbaCase = async (
			themeId: string,
			mutate: () => void,
		) => {
			const rawFs = webFs.createMemoryWebFs();
			const { cfgText, uiText } = await seedWorkspace(rawFs, "reviewA");
			const hookedFs = wrapFs(rawFs, {
				onAfterWrite(path, _data, hit) {
					if (path.endsWith("ui-config.json") && hit === 2) {
						mutate();
					}
				},
			});
			webFs.setWebFsForTests(hookedFs);
			localStorage.setItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
				JSON.stringify(
					makeStudioCard(`TabSameAba-${themeId}`, {
						apply_mode: "add_slot",
						theme_id: themeId,
						asset_id: "b",
						asset_revision: "v1",
						tts_voice: "naia-voice:tpl-jina",
						nva_url: "/api/studio/avatars/b/download?inline=1",
					}),
				),
			);

			await expect(
				consumePendingStudioCharacterCard({
					fetchImpl: mockFetch as unknown as typeof fetch,
					location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
				}),
			).rejects.toThrow("account_changed");

			expect(await rawFs.readText("naia-adk/naia-settings/ui-config.json")).toBe(uiText);
			expect(await rawFs.readText("naia-adk/naia-settings/config.json")).toBe(cfgText);
			expect(await rawFs.listEntries?.("naia-adk/naia-settings/nva-files")).toEqual([]);
			expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
		};

		// 1) A -> B -> A via setItem on both remote-user-id and naia-config
		await runAbaCase("aba-setitem", () => {
			const prevId = localStorage.getItem("naia-remote-user-id");
			const prevCfg = localStorage.getItem("naia-config")!;
			localStorage.setItem("naia-remote-user-id", "reviewB");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({ ...JSON.parse(prevCfg), naiaUserId: "reviewB" }),
			);
			if (prevId === null) localStorage.removeItem("naia-remote-user-id");
			else localStorage.setItem("naia-remote-user-id", prevId);
			localStorage.setItem("naia-config", prevCfg);
		});

		// 2) A -> null -> A via removeItem + restore
		await runAbaCase("aba-remove", () => {
			const prevId = localStorage.getItem("naia-remote-user-id")!;
			localStorage.removeItem("naia-remote-user-id");
			localStorage.setItem("naia-remote-user-id", prevId);
		});

		// 3) clear() + immediate restore
		await runAbaCase("aba-clear", () => {
			const prevId = localStorage.getItem("naia-remote-user-id")!;
			const prevCfg = localStorage.getItem("naia-config")!;
			const prevPath = localStorage.getItem("naia-adk-path")!;
			const prevSeq = localStorage.getItem("naia-web-studio-handoff-seq");
			localStorage.clear();
			localStorage.setItem("naia-remote-user-id", prevId);
			localStorage.setItem("naia-config", prevCfg);
			localStorage.setItem("naia-adk-path", prevPath);
			if (prevSeq !== null) {
				localStorage.setItem("naia-web-studio-handoff-seq", prevSeq);
			}
		});
	});

	it("never deletes or overwrites a concurrent identical-byte file when canceled before own commit", async () => {
		const rawFs = webFs.createMemoryWebFs();
		await seedWorkspace(rawFs, "reviewA");
		const archA = makeNvaZip("ThemeA", 64);
		const archB = makeNvaZip("ThemeB", 96);
		const nvaRel = "naia-adk/naia-settings/nva-files/luna-ident__v1.nva";

		// 1) New-file case: Tab 1 saves IDENTICAL archA bytes right before Tab 2 aborts
		//    inside writeBytes (before Tab 2's own commit). Rollback must NOT delete it.
		const mockFetchA = vi.fn().mockImplementation(async () => new Response(archA, { status: 200 }));
		const abortBeforeCommitNew: webFs.WebFs = {
			...rawFs,
			async writeBytes(path, data, options) {
				if (path === nvaRel) {
					await rawFs.writeBytes(path, new Uint8Array(archA));
					setAccount("reviewB");
					options?.assertBeforeCommit?.();
					throw new Error("account_changed");
				}
				return rawFs.writeBytes(path, data, options);
			},
		};
		webFs.setWebFsForTests(abortBeforeCommitNew);
		const card = makeStudioCard("TabIdent", {
			apply_mode: "add_slot",
			theme_id: "luna-ident",
			asset_id: "a",
			asset_revision: "v1",
			tts_voice: "naia-voice:tpl-jina",
			nva_url: "/api/studio/avatars/a/download?inline=1",
		});
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetchA as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");
		expect(await rawFs.readBytes?.(nvaRel)).toEqual(archA);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);

		// 2) Reimport case: existing file is archA; Tab 2 attempts reimport with archB;
		//    Tab 1 concurrently commits IDENTICAL archB bytes right before Tab 2 aborts.
		//    Rollback must NOT overwrite Tab 1's archB with stale archA.
		const reimportCard = makeStudioCard("TabIdentRe", {
			apply_mode: "add_slot",
			theme_id: "luna-ident-re",
			asset_id: "a",
			asset_revision: "v1",
			tts_voice: "naia-voice:tpl-jina",
			nva_url: "/api/studio/avatars/a/download?inline=1",
		});
		setAccount("reviewA");
		webFs.setWebFsForTests(rawFs);
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(reimportCard));
		const first = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetchA as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		expect(first.ok).toBe(true);
		const reimportNvaRel = `naia-adk/naia-settings/nva-files/${first.nvaModel}`;
		expect(await rawFs.readBytes?.(reimportNvaRel)).toEqual(archA);

		const mockFetchB = vi.fn().mockImplementation(async () => new Response(archB, { status: 200 }));
		const abortBeforeCommitReimport: webFs.WebFs = {
			...rawFs,
			async writeBytes(path, data, options) {
				if (path === reimportNvaRel) {
					await rawFs.writeBytes(path, new Uint8Array(archB));
					setAccount("reviewB");
					options?.assertBeforeCommit?.();
					throw new Error("account_changed");
				}
				return rawFs.writeBytes(path, data, options);
			},
		};
		webFs.setWebFsForTests(abortBeforeCommitReimport);
		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(reimportCard));

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetchB as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");
		expect(await rawFs.readBytes?.(reimportNvaRel)).toEqual(archB);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
	});

	it("still rolls back a newly created file when assertBeforeCommit throws right after commit", async () => {
		const rawFs = webFs.createMemoryWebFs();
		await seedWorkspace(rawFs, "reviewA");
		const archA = makeNvaZip("ThemePostCommit", 48);
		const nvaRel = "naia-adk/naia-settings/nva-files/luna-post__v1.nva";

		const postCommitAbortFs: webFs.WebFs = {
			...rawFs,
			async writeBytes(path, data, options) {
				await rawFs.writeBytes(path, data, options);
				if (path === nvaRel) {
					setAccount("reviewB");
					options?.assertBeforeCommit?.();
				}
			},
		};
		webFs.setWebFsForTests(postCommitAbortFs);
		const mockFetch = vi.fn().mockImplementation(async () => new Response(archA, { status: 200 }));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabPostCommit", {
					apply_mode: "add_slot",
					theme_id: "luna-post",
					asset_id: "a",
					asset_revision: "v1",
					tts_voice: "naia-voice:tpl-jina",
					nva_url: "/api/studio/avatars/a/download?inline=1",
				}),
			),
		);

		await expect(
			consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			}),
		).rejects.toThrow("account_changed");
		expect(await rawFs.exists(nvaRel)).toBe(false);
		expect(await rawFs.listEntries?.("naia-adk/naia-settings/.handoff-tx")).toEqual([]);
	});

	it("writeVoiceRefToOpfs without onBeforeWrite preserves identical concurrent file on uncommitted abort", async () => {
		const rawFs = webFs.createMemoryWebFs();
		const voiceBytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
		const voiceRel = "naia-adk/naia-settings/voice-ref/luna__voice-ref.wav";
		const abortFs: webFs.WebFs = {
			...rawFs,
			async writeBytes(path, data, options) {
				if (path === voiceRel) {
					await rawFs.writeBytes(path, new Uint8Array(voiceBytes));
					throw new Error("aborted_before_commit");
				}
				return rawFs.writeBytes(path, data, options);
			},
		};
		await expect(
			writeVoiceRefToOpfs("luna__voice-ref.wav", voiceBytes, undefined, { fs: abortFs }),
		).rejects.toThrow("aborted_before_commit");
		expect(await rawFs.readBytes?.(voiceRel)).toEqual(voiceBytes);
	});

	it("readBoundedResponseBytes cancels mid-stream when decoded chunks exceed maxBytes despite small gzip Content-Length", async () => {
		const maxBytes = 5 * 1024 * 1024;
		const chunkSize = 2 * 1024 * 1024;
		let pulledCount = 0;
		let cancelled = false;

		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulledCount += 1;
				if (pulledCount <= 20) {
					controller.enqueue(new Uint8Array(chunkSize).fill(pulledCount));
				} else {
					controller.close();
				}
			},
			cancel() {
				cancelled = true;
			},
		});

		const res = new Response(stream, {
			status: 200,
			headers: {
				"content-length": "6145",
				"content-encoding": "gzip",
			},
		});

		const result = await readBoundedResponseBytes(res, maxBytes);
		expect(result).toBeNull();
		expect(cancelled).toBe(true);
		// 3rd chunk crosses 5 MiB (2+2+2 = 6 MiB > 5 MiB); at most 1 queued chunk may be pre-pulled,
		// and remaining chunks (5..20) must NOT be read.
		expect(pulledCount).toBeLessThanOrEqual(4);
	});

	it("readBoundedResponseBytes concatenates a normal stream within maxBytes cleanly", async () => {
		const chunk1 = new Uint8Array([10, 20, 30]);
		const chunk2 = new Uint8Array([40, 50]);
		const chunk3 = new Uint8Array([60, 70, 80, 90]);
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(chunk1);
				controller.enqueue(chunk2);
				controller.enqueue(chunk3);
				controller.close();
			},
		});
		const res = new Response(stream, {
			status: 200,
			headers: {
				"content-length": "9",
				"content-encoding": "gzip",
			},
		});

		const result = await readBoundedResponseBytes(res, 1024);
		expect(result).toEqual(new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90]));
	});

	it("readBoundedResponseBytes rethrows genuine mid-stream read errors instead of returning null", async () => {
		let pulled = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulled += 1;
				if (pulled === 1) {
					controller.enqueue(new Uint8Array([1, 2, 3, 4]));
				} else {
					controller.error(new TypeError("network_stream_reset"));
				}
			},
		});
		const res = new Response(stream, {
			status: 200,
			headers: { "content-length": "4096" },
		});

		await expect(readBoundedResponseBytes(res, 1024 * 1024)).rejects.toThrow(
			"network_stream_reset",
		);
	});
});
