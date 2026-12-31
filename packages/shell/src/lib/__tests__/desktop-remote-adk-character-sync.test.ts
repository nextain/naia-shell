// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke, mockConvertFileSrc } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
	mockConvertFileSrc: vi.fn(
		(path: string) => `asset://localhost/${path.replace(/\\/g, "/")}`,
	),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: mockConvertFileSrc,
}));

vi.mock("../secure-store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../secure-store")>();
	return {
		...actual,
		getSecretKey: vi.fn(async () => null),
		deleteSecretKey: vi.fn(async () => undefined),
	};
});

import {
	applyWorkspaceConfigToLocal,
	listNaiaAssets,
	readLocalBlob,
	readNaiaConfig,
	readNaiaUiConfig,
	setAdkPath,
	toLocalBlobUrl,
	writeAgentKeyStrict,
	writeNaiaConfig,
	writeNaiaConfigJsonOnlyUnlocked,
	writeNaiaUiConfig,
	writeSlotsManifest,
} from "../adk-store";
import type { AppConfig } from "../config";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../web-runtime/local-bridge-client";
import { createLocalBridgeWebFs } from "../web-runtime/local-bridge-fs";
import { subscribeAdkFsSwitch } from "../web-runtime/local-bridge-fs-refresh";
import {
	REMOTE_ADK_SWITCHED_EVENT,
	activateLocalBridgeEngine,
	deactivateLocalBridgeEngine,
	getActiveBridgeAdkMode,
	refreshDesktopAdkOnBridgeSwitch,
} from "../web-runtime/local-bridge-lifecycle";
import {
	applyCharacterThemeAndPersonaToRemoteAdk,
	isLoopbackBridgeUrl,
	isRemoteBridgeAdkActive,
	readRemoteBridgeJsonFile,
	setActiveRemoteBridgeTargetHint,
	setDesktopRemoteBridgeAdkEnabled,
	useWebOrRemoteBridgeAdkFs,
	writeRemoteBridgeJsonFile,
} from "../web-runtime/remote-adk-bridge";
import { setWebAssetsModeForTests } from "../web-runtime/web-assets";
import { WEB_BGM_MUSIC_CHANGED_EVENT } from "../web-runtime/web-bgm-music";
import {
	isLocalBridgeWebFsActive,
	setLocalBridgeWebFs,
	setWebFsForTests,
} from "../web-runtime/web-fs";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../web-runtime/web-nva-archive";

/**
 * In-memory mock of Master PC A's `naia-bridge` `/v1/fs/*` HTTP server.
 * Both `LocalBridgeWebFs` (used by Desktop PC B `2070`) and direct Master PC A
 * ADK helpers read/write the exact same backing `files` map.
 */
function createMockMasterBridgeServer() {
	const files = new Map<string, Uint8Array>();

	const normalize = (raw: string): string =>
		raw.replace(/^\/+/, "").replace(/\/+$/, "");

	const setText = (relPath: string, text: string) => {
		files.set(normalize(relPath), new TextEncoder().encode(text));
	};

	const setBytes = (relPath: string, bytes: Uint8Array) => {
		files.set(normalize(relPath), new Uint8Array(bytes));
	};

	const getText = (relPath: string): string | null => {
		const bytes = files.get(normalize(relPath));
		return bytes ? new TextDecoder().decode(bytes) : null;
	};

	const getJson = <T = Record<string, unknown>>(relPath: string): T | null => {
		const text = getText(relPath);
		return text ? (JSON.parse(text) as T) : null;
	};

	const toBase64 = (bytes: Uint8Array): string => {
		let bin = "";
		for (const b of bytes) bin += String.fromCharCode(b);
		return btoa(bin);
	};

	const fromBase64 = (b64: string): Uint8Array => {
		const bin = atob(b64);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	};

	const fetchImpl = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const url = new URL(
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url,
			);
			const method = (init?.method ?? "GET").toUpperCase();
			const pathname = url.pathname;

			if (method === "GET" && pathname === "/v1/fs/read") {
				const rel = normalize(url.searchParams.get("path") ?? "");
				const format = url.searchParams.get("format");
				const bytes = files.get(rel);
				if (format === "raw") {
					if (!bytes) {
						return new Response(
							JSON.stringify({ error: "file_not_found" }),
							{
								status: 404,
								headers: { "Content-Type": "application/json" },
							},
						);
					}
					const copy = new Uint8Array(bytes.byteLength);
					copy.set(bytes);
					return new Response(copy, {
						status: 200,
						headers: { "Content-Type": "application/octet-stream" },
					});
				}
				if (!bytes) {
					return new Response(JSON.stringify({ ok: true, found: false }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(
					JSON.stringify({
						ok: true,
						found: true,
						dataBase64: toBase64(bytes),
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}

			if (method === "POST" && pathname === "/v1/fs/write") {
				const contentType =
					new Headers(init?.headers).get("content-type") ?? "";
				if (contentType.includes("application/octet-stream")) {
					const rel = normalize(url.searchParams.get("path") ?? "");
					const body = init?.body;
					const bytes =
						body instanceof Uint8Array
							? new Uint8Array(body)
							: new Uint8Array(
									await new Response(body as BodyInit).arrayBuffer(),
								);
					files.set(rel, bytes);
				} else {
					const parsed = JSON.parse(String(init?.body ?? "{}")) as {
						path: string;
						dataBase64: string;
					};
					files.set(normalize(parsed.path), fromBase64(parsed.dataBase64));
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			if (method === "GET" && pathname === "/v1/fs/list") {
				const dir = normalize(url.searchParams.get("path") ?? "");
				const prefix = dir ? `${dir}/` : "";
				const seen = new Map<string, "file" | "directory">();
				for (const key of files.keys()) {
					if (!key.startsWith(prefix)) continue;
					const rest = key.slice(prefix.length);
					if (!rest) continue;
					const slash = rest.indexOf("/");
					if (slash === -1) {
						seen.set(rest, "file");
					} else {
						const childDir = rest.slice(0, slash);
						if (!seen.has(childDir)) seen.set(childDir, "directory");
					}
				}
				const items = Array.from(seen.entries())
					.map(([name, kind]) => ({ name, kind }))
					.sort((a, b) => a.name.localeCompare(b.name));
				return new Response(
					JSON.stringify({
						ok: true,
						entries: items.map((i) => i.name),
						items,
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}

			if (method === "GET" && pathname === "/v1/fs/exists") {
				const rel = normalize(url.searchParams.get("path") ?? "");
				const exists =
					files.has(rel) ||
					Array.from(files.keys()).some((k) => k.startsWith(`${rel}/`));
				return new Response(JSON.stringify({ ok: true, exists }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			if (method === "POST" && pathname === "/v1/fs/mkdir") {
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			if (method === "POST" && pathname === "/v1/fs/remove-file") {
				const parsed = JSON.parse(String(init?.body ?? "{}")) as {
					path: string;
				};
				files.delete(normalize(parsed.path));
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			return new Response(JSON.stringify({ error: "not_found" }), {
				status: 404,
				headers: { "Content-Type": "application/json" },
			});
		},
	);

	return { files, setText, setBytes, getText, getJson, fetchImpl };
}

function createMockMasterWebFs(
	master: ReturnType<typeof createMockMasterBridgeServer>,
) {
	const toRel = (raw: string): string =>
		raw
			.replace(/^opfs:\/\/naia-adk\/?/, "")
			.replace(/^naia-adk\/?/, "")
			.replace(/^\/+/, "")
			.replace(/\/+$/, "");

	return {
		async readText(path: string): Promise<string | null> {
			return master.getText(toRel(path));
		},
		async readBytes(path: string): Promise<Uint8Array | null> {
			const bytes = master.files.get(toRel(path));
			return bytes ? new Uint8Array(bytes) : null;
		},
		async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
			const rel = toRel(path);
			if (typeof data === "string") {
				master.setText(rel, data);
			} else {
				master.setBytes(rel, data);
			}
		},
		async exists(path: string): Promise<boolean> {
			const rel = toRel(path);
			return (
				master.files.has(rel) ||
				Array.from(master.files.keys()).some((k) => k.startsWith(`${rel}/`))
			);
		},
		async ensureDir(_path: string): Promise<void> {},
		async listItems(
			path: string,
		): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const dir = toRel(path);
			const prefix = dir ? `${dir}/` : "";
			const seen = new Map<string, "file" | "directory">();
			for (const key of master.files.keys()) {
				if (!key.startsWith(prefix)) continue;
				const rest = key.slice(prefix.length);
				if (!rest) continue;
				const slash = rest.indexOf("/");
				if (slash === -1) seen.set(rest, "file");
				else if (!seen.has(rest.slice(0, slash))) {
					seen.set(rest.slice(0, slash), "directory");
				}
			}
			return Array.from(seen.entries())
				.map(([name, kind]) => ({ name, kind }))
				.sort((a, b) => a.name.localeCompare(b.name));
		},
		async removeFile(path: string): Promise<void> {
			master.files.delete(toRel(path));
		},
	};
}

const LOCAL_WIN_ADK = "C:\\Users\\alice\\naia-adk";
const REMOTE_MASTER_URL = "http://100.64.0.10:3940";

describe("Desktop Remote Master Bridge ADK routing & character/avatar/theme/NVA sync", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setWebAssetsModeForTests(false);
		setDesktopRemoteBridgeAdkEnabled(null);
		setActiveRemoteBridgeTargetHint(null);
		setWebFsForTests(null);
		setLocalBridgeWebFs(null);
		clearLocalBridgeToken();
		deactivateLocalBridgeEngine();
		mockInvoke.mockReset();
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_config" || cmd === "read_naia_ui_config") {
				return "";
			}
			return undefined;
		});
		mockConvertFileSrc.mockClear();
	});

	afterEach(() => {
		deactivateLocalBridgeEngine();
		setLocalBridgeWebFs(null);
		setWebFsForTests(null);
		setActiveRemoteBridgeTargetHint(null);
		setDesktopRemoteBridgeAdkEnabled(null);
		setWebAssetsModeForTests(null);
		clearLocalBridgeToken();
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	describe("isLoopbackBridgeUrl & safety invariant for local loopback sidecar", () => {
		it("classifies loopback vs remote bridge URLs accurately", () => {
			expect(isLoopbackBridgeUrl("http://127.0.0.1:3940")).toBe(true);
			expect(isLoopbackBridgeUrl("http://localhost:3940")).toBe(true);
			expect(isLoopbackBridgeUrl("http://[::1]:3940")).toBe(true);
			expect(isLoopbackBridgeUrl("https://127.0.0.1:3940")).toBe(true);
			expect(isLoopbackBridgeUrl("127.0.0.1:3940")).toBe(true);
			expect(isLoopbackBridgeUrl("")).toBe(true);

			expect(isLoopbackBridgeUrl(REMOTE_MASTER_URL)).toBe(false);
			expect(isLoopbackBridgeUrl("http://192.168.1.50:3940")).toBe(false);
			expect(isLoopbackBridgeUrl("https://bazzite.tailnet.ts.net:3940")).toBe(
				false,
			);
		});

		it("preserves local Tauri invoke path 100% when Desktop uses local loopback sidecar", async () => {
			await setAdkPath(LOCAL_WIN_ADK);
			mockInvoke.mockClear();
			mockInvoke.mockImplementation(async (cmd: string) => {
				if (cmd === "read_naia_config") {
					return JSON.stringify({ agentName: "LocalNaia", provider: "ollama" });
				}
				if (cmd === "read_naia_ui_config") {
					return JSON.stringify({ nvaModel: "naia", theme: "espresso" });
				}
				if (cmd === "list_naia_assets") {
					return ["local-avatar.vrm"];
				}
				return undefined;
			});

			const master = createMockMasterBridgeServer();
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok-loopback", true);
			setLocalBridgeWebFs(
				createLocalBridgeWebFs({
					fetchImpl: master.fetchImpl as unknown as typeof fetch,
				}),
			);

			expect(isLocalBridgeWebFsActive()).toBe(true);
			expect(isRemoteBridgeAdkActive()).toBe(false);
			expect(useWebOrRemoteBridgeAdkFs()).toBe(false);
			expect(getActiveBridgeAdkMode()).toBe("desktop-local-adk");

			const cfg = await readNaiaConfig();
			expect(cfg?.agentName).toBe("LocalNaia");
			expect(mockInvoke).toHaveBeenCalledWith("read_naia_config", {
				adkPath: LOCAL_WIN_ADK,
			});

			await writeNaiaConfigJsonOnlyUnlocked(
				{ agentName: "UpdatedLocal", provider: "ollama", model: "qwen3" },
				LOCAL_WIN_ADK,
			);
			expect(mockInvoke).toHaveBeenCalledWith(
				"write_naia_config",
				expect.objectContaining({ adkPath: LOCAL_WIN_ADK }),
			);

			await writeNaiaUiConfig({ theme: "ocean" });
			expect(mockInvoke).toHaveBeenCalledWith(
				"write_naia_ui_config",
				expect.objectContaining({ adkPath: LOCAL_WIN_ADK }),
			);

			const vrms = await listNaiaAssets("vrm-files");
			expect(vrms).toEqual([
				`${LOCAL_WIN_ADK}\\naia-settings\\vrm-files\\local-avatar.vrm`,
			]);
			const bridgePaths = master.fetchImpl.mock.calls.map(([u]) => String(u));
			expect(
				bridgePaths.filter(
					(u) =>
						u.includes("config.json") ||
						u.includes("ui-config.json") ||
						u.includes("slots-manifest.json") ||
						u.includes("/v1/fs/write") ||
						u.includes("/v1/fs/list"),
				),
			).toEqual([]);
		});
	});

	describe("Desktop remote Master Bridge routing (Tailscale/LAN URL & relay mode)", () => {
		it.each([
			{
				label: "remote Tailscale/LAN HTTP URL",
				useRelayMockFs: false,
				config: {
					baseUrl: REMOTE_MASTER_URL,
					adapter: "agy",
					persistToken: true,
					transportMode: "http" as const,
				},
			},
			{
				label: "WSS relay transportMode",
				useRelayMockFs: true,
				config: {
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "relay" as const,
					relayUrl: "wss://relay.naia.land/ws",
					bridgeId: "pc-master-home",
				},
			},
		])(
			"routes config, ui-config, and slots-manifest reads/writes via LocalBridgeWebFs ($label)",
			async ({ config, useRelayMockFs }) => {
				await setAdkPath(LOCAL_WIN_ADK);
				mockInvoke.mockClear();

				const master = createMockMasterBridgeServer();
				master.setText(
					"naia-settings/config.json",
					JSON.stringify({
						provider: "ollama",
						model: "qwen3:32b",
						agentName: "MasterNaia",
						persona: "Master PC A persona",
					}),
				);
				master.setText(
					"naia-settings/ui-config.json",
					JSON.stringify({
						theme: "espresso",
						nvaModel: "naia",
						avatarProvider: "naia-video-avatar",
						backgroundVideo: "opfs://naia-adk/naia-settings/background/studio.mp4",
					}),
				);

				saveLocalBridgeConfig(config);
				setLocalBridgeToken("tok-remote-master", true);
				setLocalBridgeWebFs(
					useRelayMockFs
						? createMockMasterWebFs(master)
						: createLocalBridgeWebFs({
								baseUrl: () => REMOTE_MASTER_URL,
								fetchImpl: master.fetchImpl as unknown as typeof fetch,
							}),
				);

				expect(isRemoteBridgeAdkActive()).toBe(true);
				expect(useWebOrRemoteBridgeAdkFs()).toBe(true);
				expect(getActiveBridgeAdkMode()).toBe("desktop-remote-bridge");

				// 1. Read remote config & ui-config
				const readCfg = await readNaiaConfig();
				expect(readCfg).toMatchObject({
					provider: "ollama",
					model: "qwen3:32b",
					agentName: "MasterNaia",
				});
				const readUi = await readNaiaUiConfig();
				expect(readUi).toMatchObject({
					theme: "espresso",
					nvaModel: "naia",
				});

				// 2. Write config-only via writeNaiaConfigJsonOnlyUnlocked
				await writeNaiaConfigJsonOnlyUnlocked(
					{
						provider: "ollama",
						model: "qwen3:32b",
						agentName: "Luna",
						speechStyle: "casual",
						persona: "Warm creative partner",
					},
					LOCAL_WIN_ADK,
				);
				expect(master.getJson("naia-settings/config.json")).toMatchObject({
					agentName: "Luna",
					NAIA_AGENT_NAME: "Luna",
					speechStyle: "casual",
					NAIA_SPEECH_STYLE: "casual",
					persona: "Warm creative partner",
				});

				// 3. Merge UI-config via writeNaiaUiConfig (preserving existing backgroundVideo)
				const uiSaved = await writeNaiaUiConfig({
					theme: "midnight",
					nvaModel: "luna.nva",
					avatarProvider: "naia-video-avatar",
					bgmTrack: "opfs://naia-adk/naia-settings/bgm-musics/lofi.mp3",
				});
				expect(uiSaved).toBe(true);
				expect(master.getJson("naia-settings/ui-config.json")).toMatchObject({
					theme: "midnight",
					nvaModel: "luna.nva",
					avatarProvider: "naia-video-avatar",
					backgroundVideo: "opfs://naia-adk/naia-settings/background/studio.mp4",
					bgmTrack: "opfs://naia-adk/naia-settings/bgm-musics/lofi.mp3",
				});

				// 4. Write slots-manifest via writeSlotsManifest
				const manifest = await writeSlotsManifest(
					{
						provider: "ollama",
						model: "qwen3:32b",
						apiKey: "",
						ttsProvider: "naia-local-voice",
					} as unknown as AppConfig,
					24,
				);
				expect(manifest).not.toBeNull();
				const remoteManifest = master.getJson("naia-settings/slots-manifest.json");
				expect(remoteManifest).not.toBeNull();

				// ZERO local Tauri disk config/ui/manifest/reload invoke calls!
				const invokedCommands = mockInvoke.mock.calls.map((c) => c[0]);
				expect(invokedCommands).not.toContain("read_naia_config");
				expect(invokedCommands).not.toContain("write_naia_config");
				expect(invokedCommands).not.toContain("read_naia_ui_config");
				expect(invokedCommands).not.toContain("write_naia_ui_config");
				expect(invokedCommands).not.toContain("write_slots_manifest");
				expect(invokedCommands).not.toContain("reload_agent_settings");
				expect(invokedCommands).not.toContain("detect_gpu_vram");
			},
		);

		it("lists remote VRM, background, BGM, and NVA assets even when isWebMode() is false and navigator.storage is absent", async () => {
			// Simulate Desktop WebView2 / Node runtime without navigator.storage.getDirectory
			const originalNavigator = globalThis.navigator;
			vi.stubGlobal("navigator", {
				userAgent: originalNavigator?.userAgent ?? "Windows WebView2",
			});

			const master = createMockMasterBridgeServer();
			master.setBytes(
				"naia-settings/vrm-files/luna-master.vrm",
				new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
			);
			master.setBytes(
				"naia-settings/background/aurora-night.png",
				new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
			);
			master.setBytes(
				"naia-settings/bgm-musics/rainy-jazz.mp3",
				new Uint8Array([0x49, 0x44, 0x33, 0x03]),
			);
			master.setBytes(
				"naia-settings/nva-files/luna-custom.nva",
				new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
			);

			saveLocalBridgeConfig({
				baseUrl: REMOTE_MASTER_URL,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok-assets", true);
			setLocalBridgeWebFs(
				createLocalBridgeWebFs({
					fetchImpl: master.fetchImpl as unknown as typeof fetch,
				}),
			);

			const [vrms, backgrounds, bgms, nvas] = await Promise.all([
				listNaiaAssets("vrm-files"),
				listNaiaAssets("background"),
				listNaiaAssets("bgm-musics"),
				listNaiaAssets("nva-files"),
			]);

			expect(vrms).toContain(
				"opfs://naia-adk/naia-settings/vrm-files/luna-master.vrm",
			);
			expect(backgrounds).toContain(
				"opfs://naia-adk/naia-settings/background/aurora-night.png",
			);
			expect(bgms).toEqual([
				"opfs://naia-adk/naia-settings/bgm-musics/rainy-jazz.mp3",
			]);
			expect(nvas).toContain("luna-custom.nva");
			expect(mockInvoke).not.toHaveBeenCalledWith(
				"list_naia_assets",
				expect.anything(),
			);

			// Verify blob reading & URL resolution for both opfs://naia-adk/naia-settings/* and naia-settings/*
			const createObjUrl = vi
				.spyOn(URL, "createObjectURL")
				.mockReturnValue("blob:remote-master-asset");
			const bgBlob = await readLocalBlob(
				"naia-settings/background/aurora-night.png",
			);
			expect(bgBlob.size).toBe(4);
			const bgmUrl = await toLocalBlobUrl(
				"opfs://naia-adk/naia-settings/bgm-musics/rainy-jazz.mp3",
			);
			expect(bgmUrl).toBe("blob:remote-master-asset");
			const vrmUrl = await toLocalBlobUrl(
				"naia-settings/vrm-files/luna-master.vrm",
			);
			expect(vrmUrl).toBe("blob:remote-master-asset");
			const nvaUrl = await toLocalBlobUrl(
				"opfs://naia-adk/naia-settings/nva-files/luna-custom.nva",
			);
			expect(nvaUrl).toBe("blob:remote-master-asset");
			expect(createObjUrl).toHaveBeenCalledTimes(3);
			expect(mockConvertFileSrc).not.toHaveBeenCalled();
			expect(mockInvoke).not.toHaveBeenCalledWith(
				"read_local_binary",
				expect.anything(),
			);
		});
	});

	describe("Bidirectional PC A (AI PC) ↔ PC B (2070 Desktop) character/persona/avatar/theme/NVA roundtrip", () => {
		it("persists changes made on PC B to PC A ADK and reads PC A updates back on PC B identically", async () => {
			const master = createMockMasterBridgeServer();
			// Seed initial Master PC A ADK
			master.setText(
				"naia-settings/config.json",
				JSON.stringify({
					provider: "ollama",
					model: "qwen3:32b",
					agentName: "Naia",
					persona: "Default Naia persona",
				}),
			);
			master.setText(
				"naia-settings/ui-config.json",
				JSON.stringify({
					theme: "espresso",
					nvaModel: "naia",
					avatarProvider: "naia-video-avatar",
					backgroundVideo: "/backgrounds/naia-starlight-lake-live.mp4",
				}),
			);

			// Connect PC B (2070 Desktop) to Master PC A
			saveLocalBridgeConfig({
				baseUrl: REMOTE_MASTER_URL,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok-pc-b", true);
			const pcBBridgeFs = createLocalBridgeWebFs({
				fetchImpl: master.fetchImpl as unknown as typeof fetch,
			});
			setLocalBridgeWebFs(pcBBridgeFs);

			// Step 1: PC B updates character name, persona, NVA avatar, background, BGM, and theme
			const patchRes = await applyCharacterThemeAndPersonaToRemoteAdk({
				characterName: "지나",
				persona: {
					prompt: "당신은 따뜻한 정원사 지나입니다.",
					speechStyle: "formal",
					honorific: "대표님",
					locale: "ko",
				},
				nvaPath: "opfs://naia-adk/naia-settings/nva-files/jina-custom.nva",
				backgroundPath:
					"opfs://naia-adk/naia-settings/background/greenhouse.png",
				bgmPath: "opfs://naia-adk/naia-settings/bgm-musics/morning-dew.mp3",
				themeId: "forest",
			});
			expect(patchRes).toEqual({ configUpdated: true, uiConfigUpdated: true });

			// Verify PC A reads the exact updated character/persona/avatar/background/BGM/theme immediately
			const pcAConfig = master.getJson<Record<string, unknown>>(
				"naia-settings/config.json",
			);
			const pcAUiConfig = master.getJson<Record<string, unknown>>(
				"naia-settings/ui-config.json",
			);
			expect(pcAConfig).toMatchObject({
				provider: "ollama",
				model: "qwen3:32b",
				agentName: "지나",
				NAIA_AGENT_NAME: "지나",
				persona: "당신은 따뜻한 정원사 지나입니다.",
				speechStyle: "formal",
				NAIA_SPEECH_STYLE: "formal",
				honorific: "대표님",
				locale: "ko",
				NAIA_LOCALE: "ko",
				personaProfile: {
					prompt: "당신은 따뜻한 정원사 지나입니다.",
					speechStyle: "formal",
					honorific: "대표님",
					locale: "ko",
				},
			});
			expect(pcAUiConfig).toMatchObject({
				avatarProvider: "naia-video-avatar",
				nvaModel: "opfs://naia-adk/naia-settings/nva-files/jina-custom.nva",
				backgroundVideo:
					"opfs://naia-adk/naia-settings/background/greenhouse.png",
				backgroundImage:
					"opfs://naia-adk/naia-settings/background/greenhouse.png",
				bgmTrack: "opfs://naia-adk/naia-settings/bgm-musics/morning-dew.mp3",
				bgmSource: "local",
				theme: "forest",
			});

			// Step 2: PC A updates character, persona, avatar, background, and custom character theme on its own ADK
			const pcACharacterUpdate =
				await applyCharacterThemeAndPersonaToRemoteAdk(
					{
						characterName: "민호",
						persona: {
							prompt: "당신은 명쾌한 엔지니어 민호입니다.",
							speechStyle: "casual",
						},
						avatarPath: "opfs://naia-adk/naia-settings/vrm-files/minho.vrm",
						backgroundPath:
							"opfs://naia-adk/naia-settings/background/lab-night.mp4",
						themeId: "minho-lab-theme",
					},
					pcBBridgeFs,
				);
			expect(pcACharacterUpdate).toEqual({
				configUpdated: true,
				uiConfigUpdated: true,
			});

			// Verify PC B reads back PC A's exact changes via adk-store APIs & hydrates localStorage
			const pcBReadConfig = await readNaiaConfig();
			const pcBReadUi = await readNaiaUiConfig();
			expect(pcBReadConfig).toMatchObject({
				agentName: "민호",
				persona: "당신은 명쾌한 엔지니어 민호입니다.",
				speechStyle: "casual",
			});
			expect(pcBReadUi).toMatchObject({
				avatarProvider: "vrm",
				vrmModel: "opfs://naia-adk/naia-settings/vrm-files/minho.vrm",
				backgroundVideo:
					"opfs://naia-adk/naia-settings/background/lab-night.mp4",
				uiPreferences: { b2cActiveThemeId: "minho-lab-theme" },
			});
			expect(pcBReadUi?.backgroundImage).toBeUndefined();

			await applyWorkspaceConfigToLocal();
			const hydrated = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(hydrated).toMatchObject({
				agentName: "민호",
				persona: "당신은 명쾌한 엔지니어 민호입니다.",
				vrmModel: "opfs://naia-adk/naia-settings/vrm-files/minho.vrm",
				backgroundVideo:
					"opfs://naia-adk/naia-settings/background/lab-night.mp4",
			});
		});
	});

	describe("Secret-key rejection and local-only credential isolation", () => {
		it("rejects secret keys in writeRemoteBridgeJsonFile and applyCharacterThemeAndPersonaToRemoteAdk without mutating remote files", async () => {
			const master = createMockMasterBridgeServer();
			saveLocalBridgeConfig({
				baseUrl: REMOTE_MASTER_URL,
				adapter: "agy",
				persistToken: true,
			});
			setLocalBridgeToken("tok-sec", true);
			setLocalBridgeWebFs(
				createLocalBridgeWebFs({
					fetchImpl: master.fetchImpl as unknown as typeof fetch,
				}),
			);

			await expect(
				writeRemoteBridgeJsonFile("naia-settings/ui-config.json", {
					theme: "ocean",
					apiKey: "sk-live-secret-1234",
				}),
			).rejects.toThrow("remote_adk_secret_key_forbidden:apiKey");

			await expect(
				writeRemoteBridgeJsonFile("naia-settings/config.json", {
					agentName: "Naia",
					nested: { gatewayToken: "tok-super-secret" },
				}),
			).rejects.toThrow("remote_adk_secret_key_forbidden:nested.gatewayToken");

			await expect(
				applyCharacterThemeAndPersonaToRemoteAdk({
					characterName: "ShouldNotWrite",
					persona: {
						prompt: "hello",
						clientSecret: "sec-999",
					},
					themeId: "midnight",
				}),
			).rejects.toThrow("remote_adk_secret_key_forbidden:persona.clientSecret");

			// Zero files written on rejected attempts
			expect(master.files.size).toBe(0);
		});

		it("strips all secret fields when persisting full AppConfig via writeNaiaConfig and keeps writeAgentKeyStrict local-only", async () => {
			await setAdkPath(LOCAL_WIN_ADK);
			mockInvoke.mockClear();

			const master = createMockMasterBridgeServer();
			saveLocalBridgeConfig({
				baseUrl: REMOTE_MASTER_URL,
				adapter: "agy",
				persistToken: true,
			});
			setLocalBridgeToken("tok-strip", true);
			setLocalBridgeWebFs(
				createLocalBridgeWebFs({
					fetchImpl: master.fetchImpl as unknown as typeof fetch,
				}),
			);

			await writeNaiaConfig({
				provider: "ollama",
				model: "qwen3:32b",
				agentName: "NaiaRemote",
				apiKey: "sk-must-not-sync",
				naiaKey: "naia-key-must-not-sync",
				gatewayToken: "gw-tok-must-not-sync",
				memoryLlmApiKey: "mem-key-must-not-sync",
				broadcastStreamKey: "rtmp-secret",
				broadcastRestoreToken: "restore-secret-tok",
				theme: "ocean",
				nvaModel: "jina",
			});

			const remoteCfg = await readRemoteBridgeJsonFile<Record<string, unknown>>(
				"naia-settings/config.json",
			);
			const remoteUi = await readRemoteBridgeJsonFile<Record<string, unknown>>(
				"naia-settings/ui-config.json",
			);
			const remoteManifest = await readRemoteBridgeJsonFile<
				Record<string, unknown>
			>("naia-settings/slots-manifest.json");

			expect(remoteCfg).toMatchObject({ agentName: "NaiaRemote" });
			expect(remoteUi).toMatchObject({ theme: "ocean", nvaModel: "jina" });
			expect(remoteManifest).not.toBeNull();

			const serializedAll = JSON.stringify({
				remoteCfg,
				remoteUi,
				remoteManifest,
			});
			expect(serializedAll).not.toContain("sk-must-not-sync");
			expect(serializedAll).not.toContain("naia-key-must-not-sync");
			expect(serializedAll).not.toContain("gw-tok-must-not-sync");
			expect(serializedAll).not.toContain("mem-key-must-not-sync");
			expect(serializedAll).not.toContain("rtmp-secret");
			expect(serializedAll).not.toContain("restore-secret-tok");

			// Explicit credential storage stays local-only via OS keychain invoke
			const writeCallsBefore = master.fetchImpl.mock.calls.filter(
				([u]) => String(u).includes("/v1/fs/write"),
			).length;
			await writeAgentKeyStrict("ollama", "apiKey", "local-only-key");
			expect(mockInvoke).toHaveBeenCalledWith("write_agent_key", {
				adkPath: LOCAL_WIN_ADK,
				envKey: "OPENAI_API_KEY",
				value: "local-only-key",
			});
			const writeCallsAfter = master.fetchImpl.mock.calls.filter(
				([u]) => String(u).includes("/v1/fs/write"),
			).length;
			expect(writeCallsAfter).toBe(writeCallsBefore);
		});
	});

	describe("activateLocalBridgeEngine / deactivateLocalBridgeEngine ADK refresh without stale cache bleed", () => {
		it("refreshes ADK space, config cache, and asset listeners cleanly on bridge connect and disconnect", async () => {
			await setAdkPath(LOCAL_WIN_ADK);
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					agentName: "StaleLocalBot",
					theme: "espresso",
					nvaModel: "naia",
				}),
			);
			mockInvoke.mockImplementation(async (cmd: string) => {
				if (cmd === "read_naia_config") {
					return JSON.stringify({ agentName: "RestoredLocalBot" });
				}
				if (cmd === "read_naia_ui_config") {
					return JSON.stringify({ theme: "latte", nvaModel: "naia" });
				}
				return undefined;
			});

			const master = createMockMasterBridgeServer();
			master.setText("AGENTS.md", "# Remote Master ADK");
			master.setText(
				"naia-settings/config.json",
				JSON.stringify({ agentName: "RemoteMasterLuna" }),
			);
			master.setText(
				"naia-settings/ui-config.json",
				JSON.stringify({ theme: "midnight", nvaModel: "luna.nva" }),
			);

			saveLocalBridgeConfig({
				baseUrl: REMOTE_MASTER_URL,
				adapter: "agy",
				persistToken: true,
			});
			setLocalBridgeToken("tok-lifecycle", true);

			const fsModes: string[] = [];
			const unsubFs = subscribeAdkFsSwitch((_seq, mode) => fsModes.push(mode));
			const switchedEvents: Array<{ mode: string; remoteAdkActive: boolean }> =
				[];
			const onSwitched = (ev: Event) => {
				switchedEvents.push(
					(ev as CustomEvent<{ mode: string; remoteAdkActive: boolean }>)
						.detail,
				);
			};
			let assetRefreshCount = 0;
			let bgmRefreshCount = 0;
			const onAsset = () => {
				assetRefreshCount += 1;
			};
			const onBgm = () => {
				bgmRefreshCount += 1;
			};
			window.addEventListener(REMOTE_ADK_SWITCHED_EVENT, onSwitched);
			window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, onAsset);
			window.addEventListener(WEB_BGM_MUSIC_CHANGED_EVENT, onBgm);

			try {
				activateLocalBridgeEngine({
					baseUrl: REMOTE_MASTER_URL,
					fetchImpl: master.fetchImpl as unknown as typeof fetch,
				});
				expect(isRemoteBridgeAdkActive()).toBe(true);
				expect(getActiveBridgeAdkMode()).toBe("desktop-remote-bridge");

				await refreshDesktopAdkOnBridgeSwitch("bridge");
				expect(fsModes).toContain("bridge");
				expect(
					JSON.parse(localStorage.getItem("naia-config") ?? "{}"),
				).toMatchObject({
					agentName: "RemoteMasterLuna",
					theme: "midnight",
					nvaModel: "luna.nva",
				});
				expect(switchedEvents.at(-1)).toEqual({
					mode: "bridge",
					remoteAdkActive: true,
				});
				expect(assetRefreshCount).toBeGreaterThanOrEqual(1);
				expect(bgmRefreshCount).toBeGreaterThanOrEqual(1);

				// Disconnect back to local Desktop ADK
				deactivateLocalBridgeEngine();
				expect(isRemoteBridgeAdkActive()).toBe(false);
				expect(getActiveBridgeAdkMode()).toBe("desktop-local-adk");

				await refreshDesktopAdkOnBridgeSwitch("local");
				expect(fsModes).toContain("opfs");
				expect(
					JSON.parse(localStorage.getItem("naia-config") ?? "{}"),
				).toMatchObject({
					agentName: "RestoredLocalBot",
					theme: "latte",
				});
				expect(switchedEvents.at(-1)).toEqual({
					mode: "local",
					remoteAdkActive: false,
				});
			} finally {
				unsubFs();
				window.removeEventListener(REMOTE_ADK_SWITCHED_EVENT, onSwitched);
				window.removeEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, onAsset);
				window.removeEventListener(WEB_BGM_MUSIC_CHANGED_EVENT, onBgm);
			}
		});

		it("supports explicit desktop-remote-ADK opt-in flag even over loopback tunnels", () => {
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeWebFs(createLocalBridgeWebFs());
			expect(isRemoteBridgeAdkActive()).toBe(false);

			setDesktopRemoteBridgeAdkEnabled(true);
			expect(isRemoteBridgeAdkActive()).toBe(true);

			setDesktopRemoteBridgeAdkEnabled(false);
			expect(isRemoteBridgeAdkActive()).toBe(false);
		});
	});
});
