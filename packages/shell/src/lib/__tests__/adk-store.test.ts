// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── Tauri mocks ───────────────────────────────────────────────────────────────
// vi.mock is hoisted, so factory vars must be declared with vi.hoisted().

const { mockInvoke, mockConvertFileSrc } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
	mockConvertFileSrc: vi.fn(
		(path: string) => `asset://localhost/${path.replace(/\\/g, "/")}`,
	),
}));
const secureState = vi.hoisted(() => ({
	naiaKey: null as string | null,
	deleted: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: mockConvertFileSrc,
}));

vi.mock("../secure-store", () => ({
	getSecretKey: (name: string) =>
		Promise.resolve(name === "naiaKey" ? secureState.naiaKey : null),
	deleteSecretKey: (name: string) => {
		secureState.deleted.push(name);
		return Promise.resolve();
	},
	SECRET_KEYS: ["apiKey", "naiaKey", "memoryLlmApiKey"],
}));

import {
	bootstrapAdkPath,
	applyModelSelectionToConfig,
	applyWorkspaceConfigToLocal,
	beginNaiaConfigHydration,
	buildNaiaConfigEnv,
	clearAdkPath,
	completeNaiaConfigHydration,
	copyBundledAssets,
	getAdkPath,
	isAdkInitialized,
	listNaiaAssets,
	readNaiaConfig,
	readNaiaUiConfig,
	resetNaiaPersistedSettings,
	setAdkPath,
	toAssetUrl,
	toLocalBlobUrl,
	writeAgentKeyStrict,
	writeNaiaConfig,
	writeNaiaConfigAtPath,
	writeNaiaConfigJsonOnlyUnlocked,
	writeNaiaConfigPreservingUiPreferences,
	writeNaiaUiConfig,
	withWebConfigLock,
} from "../adk-store";
import { mergeBootConfig } from "../config";
import { buildSystemPrompt } from "../persona";
import {
	WEB_BACKGROUND_ASSETS,
	WEB_NVA_ASSETS,
	WEB_VRM_ASSETS,
	setWebAssetsModeForTests,
} from "../web-runtime/web-assets";

// ── UC-MODEL-SELECT cross-seam contract ─────────────────────────────────────────
// Regression guard for 2026-06-17: UI model selection MUST become the agent's
// persisted config (model field + NAIA_MAIN_MODEL env). The bug was a stale omni
// model surviving a chat-model selection because the selection never persisted.
describe("applyModelSelectionToConfig (UI selection → persisted agent config)", () => {
	it("overrides a stale omni model with the freshly-selected chat model", () => {
		const stale = {
			provider: "nextain",
			model: "gemini-2.5-flash-live",
			naiaKey: "naia-x",
			NAIA_MAIN_MODEL: "gemini-2.5-flash-live",
		};
		const out = applyModelSelectionToConfig(
			stale,
			"nextain",
			"gemini-3.1-flash-lite",
		);
		expect(out.model).toBe("gemini-3.1-flash-lite");
		expect(out.NAIA_MAIN_MODEL).toBe("gemini-3.1-flash-lite");
		expect(out.NAIA_MAIN_PROVIDER).toBe("naia"); // nextain → "naia" env
		expect(out.llmRoles).toEqual({
			main: { provider: "nextain", model: "gemini-3.1-flash-lite" },
		});
	});
	it("carries a provider switch through to NAIA_MAIN_PROVIDER/MODEL", () => {
		const out = applyModelSelectionToConfig(
			{ provider: "nextain", model: "gemini-3.1-flash-lite" },
			"zai",
			"glm-5.1",
		);
		expect(out.provider).toBe("zai");
		expect(out.model).toBe("glm-5.1");
		expect(out.NAIA_MAIN_MODEL).toBe("glm-5.1");
		expect(out.NAIA_MAIN_PROVIDER).toBe("zai");
	});
	it("handles a null current config", () => {
		const out = applyModelSelectionToConfig(
			null,
			"nextain",
			"gemini-3.1-flash-lite",
		);
		expect(out.model).toBe("gemini-3.1-flash-lite");
		expect(out.NAIA_MAIN_MODEL).toBe("gemini-3.1-flash-lite");
	});
});

// ── helpers ───────────────────────────────────────────────────────────────────

const WIN_ADK = "C:\\work\\naia-adk";
const UNIX_ADK = "/home/user/naia-adk";

beforeEach(() => {
	localStorage.clear();
	mockInvoke.mockReset();
	// Native read commands return an empty string for a missing file. Keep that
	// contract in the default mock while other commands resolve without a value.
	mockInvoke.mockImplementation(async (command: string) => {
		if (command === "read_naia_config" || command === "read_naia_ui_config") {
			return "";
		}
		return undefined;
	});
	mockConvertFileSrc.mockClear();
	secureState.naiaKey = null;
	secureState.deleted = [];
});

afterEach(() => {
	localStorage.clear();
});

// ── getAdkPath / setAdkPath / clearAdkPath ────────────────────────────────────

describe("getAdkPath", () => {
	it("returns null when not set", () => {
		expect(getAdkPath()).toBeNull();
	});

	it("returns the stored path after setAdkPath", async () => {
		await setAdkPath(WIN_ADK);
		expect(getAdkPath()).toBe(WIN_ADK);
	});

	it("strips trailing backslash on Windows path", async () => {
		await setAdkPath("C:\\work\\naia-adk\\");
		expect(getAdkPath()).toBe(WIN_ADK);
	});

	it("strips trailing slash on Unix path", async () => {
		await setAdkPath("/home/user/naia-adk/");
		expect(getAdkPath()).toBe(UNIX_ADK);
	});
});

describe("setAdkPath native binding", () => {
	it("waits for the native agent workspace rebind", async () => {
		await setAdkPath(WIN_ADK);

		expect(mockInvoke).toHaveBeenCalledWith("write_naia_path_cache", {
			adkPath: WIN_ADK,
		});
		expect(getAdkPath()).toBe(WIN_ADK);
	});

	it("surfaces a native rebind failure while retaining the existing path and settings", async () => {
		const existingPath = "D:\\existing\\naia-adk";
		await setAdkPath(existingPath);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				workspaceRoot: existingPath,
				provider: "ollama",
				model: "existing-model",
			}),
		);
		mockInvoke.mockClear();
		mockInvoke.mockRejectedValueOnce(new Error("agent restart failed"));
		const pathChanged = vi.fn();
		window.addEventListener("naia-adk-path-changed", pathChanged);

		try {
			await expect(setAdkPath(WIN_ADK)).rejects.toThrow("agent restart failed");
			expect(getAdkPath()).toBe(existingPath);
			expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}")).toEqual({
				workspaceRoot: existingPath,
				provider: "ollama",
				model: "existing-model",
			});
			expect(pathChanged).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("naia-adk-path-changed", pathChanged);
		}
	});

	it("keeps the existing path and settings until native rebind succeeds", async () => {
		const existingPath = "D:\\existing\\naia-adk";
		await setAdkPath(existingPath);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				workspaceRoot: existingPath,
				provider: "ollama",
				model: "existing-model",
			}),
		);
		mockInvoke.mockClear();
		let resolveRebind!: () => void;
		const pendingRebind = new Promise<void>((resolve) => {
			resolveRebind = resolve;
		});
		mockInvoke.mockReturnValue(pendingRebind);
		const pathChanged = vi.fn();
		window.addEventListener("naia-adk-path-changed", pathChanged);

		try {
			const rebinding = setAdkPath(WIN_ADK);
			await Promise.resolve();
			expect(getAdkPath()).toBe(existingPath);
			expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}")).toEqual({
				workspaceRoot: existingPath,
				provider: "ollama",
				model: "existing-model",
			});
			expect(pathChanged).not.toHaveBeenCalled();

			resolveRebind();
			await rebinding;
			expect(getAdkPath()).toBe(WIN_ADK);
			expect(
				JSON.parse(localStorage.getItem("naia-config") ?? "{}"),
			).toMatchObject({
				workspaceRoot: WIN_ADK,
				provider: "ollama",
				model: "existing-model",
			});
			expect(pathChanged).toHaveBeenCalledOnce();
		} finally {
			window.removeEventListener("naia-adk-path-changed", pathChanged);
		}
	});

	// #447-6 regression: config.workspaceRoot is an adkPath mirror. A stale
	// workspaceRoot that survived a partial reset used to outrank the freshly
	// selected adk path (WorkspaceCenterArea prefers config.workspaceRoot), so the
	// old repo kept being opened. setAdkPath must re-sync the mirror.
	it("re-syncs a stale config.workspaceRoot to the selected adk path", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ workspaceRoot: "D:\\naia-workspace", provider: "nextain" }),
		);

		await setAdkPath(WIN_ADK);

		const cfg = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(cfg.workspaceRoot).toBe(WIN_ADK);
		expect(cfg.provider).toBe("nextain"); // other fields untouched
	});
});

describe("isAdkInitialized", () => {
	it("returns false when path not set", () => {
		expect(isAdkInitialized()).toBe(false);
	});

	it("returns true after setAdkPath", async () => {
		await setAdkPath(WIN_ADK);
		expect(isAdkInitialized()).toBe(true);
	});
});

describe("clearAdkPath", () => {
	it("removes stored path", async () => {
		await setAdkPath(WIN_ADK);
		clearAdkPath();
		expect(getAdkPath()).toBeNull();
		expect(isAdkInitialized()).toBe(false);
	});
});

describe("resetNaiaPersistedSettings", () => {
	it("removes file-backed config and secure keys before clearing the bootstrap cache", async () => {
		await setAdkPath(WIN_ADK);
		localStorage.setItem("naia-config", JSON.stringify({ provider: "ollama" }));

		await resetNaiaPersistedSettings();

		expect(mockInvoke).toHaveBeenCalledWith("reset_naia_config_files", {
			adkPath: WIN_ADK,
		});
		expect(secureState.deleted).toEqual([
			"apiKey",
			"naiaKey",
			"memoryLlmApiKey",
		]);
		expect(localStorage.getItem("naia-config")).toBeNull();
		expect(getAdkPath()).toBeNull();
	});

	it("keeps the bootstrap cache retryable when native reset fails", async () => {
		await setAdkPath(WIN_ADK);
		localStorage.setItem("naia-config", "{}");
		mockInvoke.mockImplementation((command: string) => {
			if (command === "reset_naia_config_files") {
				return Promise.reject(new Error("locked"));
			}
			return Promise.resolve(undefined);
		});

		await expect(resetNaiaPersistedSettings()).rejects.toThrow("locked");
		expect(getAdkPath()).toBe(WIN_ADK);
		expect(localStorage.getItem("naia-config")).toBe("{}");
		expect(secureState.deleted).toEqual([]);
	});
});

describe("writeAgentKeyStrict", () => {
	// #602: 타사 직결 클라우드 LLM 공급자(gemini/openai/…)는 제거됐다. 남는 공급자 중
	// 키를 저장하는 건 OpenAI 호환 클라이언트를 쓰는 원격 ollama 뿐이다.
	it("persists a remote Ollama credential under OPENAI_API_KEY", async () => {
		await setAdkPath(WIN_ADK);

		await writeAgentKeyStrict("ollama", "apiKey", "remote-ollama-key");

		expect(mockInvoke).toHaveBeenCalledWith("write_agent_key", {
			adkPath: WIN_ADK,
			envKey: "OPENAI_API_KEY",
			value: "remote-ollama-key",
		});
	});

	// 제거된 직결 공급자에는 저장 키 매핑이 남지 않았다(흔적 제거 가드).
	it("does not persist a credential for a removed third-party provider", async () => {
		await setAdkPath(WIN_ADK);

		for (const removed of ["gemini", "openai", "anthropic", "xai", "zai"]) {
			await writeAgentKeyStrict(removed, "apiKey", "dead-key");
		}

		expect(
			mockInvoke.mock.calls.filter((c) => c[0] === "write_agent_key"),
		).toHaveLength(0);
	});
});

// ── toAssetUrl ─────────────────────────────────────────────────────────────────

describe("toAssetUrl", () => {
	it("converts a Windows absolute path to an asset:// URL", () => {
		const url = toAssetUrl(
			"C:\\work\\naia-adk\\naia-settings\\background\\bg.png",
		);
		expect(url).toContain("asset://");
		expect(url).toContain("bg.png");
	});

	it("converts a Unix absolute path to an asset:// URL", () => {
		const url = toAssetUrl(
			"/home/user/naia-adk/naia-settings/vrm-files/naia.vrm",
		);
		expect(url).toContain("asset://");
		expect(url).toContain("naia.vrm");
	});
});

// ── listNaiaAssets ─────────────────────────────────────────────────────────────

describe("listNaiaAssets", () => {
	it("returns empty array when adk path not set", async () => {
		const result = await listNaiaAssets("vrm-files");
		expect(result).toEqual([]);
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("calls invoke with correct args and maps filenames to absolute paths (Windows)", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValue(["01-OL_Woman.vrm", "02-Hood_Boy.vrm"]);

		const result = await listNaiaAssets("vrm-files");

		expect(mockInvoke).toHaveBeenCalledWith("list_naia_assets", {
			adkPath: WIN_ADK,
			subdir: "vrm-files",
		});
		expect(result).toHaveLength(2);
		expect(result[0]).toContain("naia-settings");
		expect(result[0]).toContain("vrm-files");
		expect(result[0]).toContain("01-OL_Woman.vrm");
	});

	it("calls invoke with correct args and maps filenames to absolute paths (Unix)", async () => {
		await setAdkPath(UNIX_ADK);
		mockInvoke.mockResolvedValue([
			"background-space.png",
			"anime-rainbow-landscape.jpg",
		]);

		const result = await listNaiaAssets("background");

		expect(result[0]).toContain("naia-settings");
		expect(result[0]).toContain("background");
		expect(result[0]).toContain("background-space.png");
	});

	it("returns empty array on invoke error", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockRejectedValue(new Error("Permission denied"));

		const result = await listNaiaAssets("background");
		expect(result).toEqual([]);
	});

	it("works for bgm-musics subdir", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValue(["Afternoon Whispers.mp3", "lounge.mp3"]);

		const result = await listNaiaAssets("bgm-musics");
		expect(result[0]).toContain("bgm-musics");
		expect(result[0]).toContain("Afternoon Whispers.mp3");
	});
});

// ── listNaiaAssets / toLocalBlobUrl (웹판: dist 번들 카탈로그) ─────────────────
// 데스크톱 invoke 경로를 타지 않고 번들 URL을 그대로 돌려준다.

describe("web bundled assets (WO-03)", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
	});

	it("lists bundled VRM URLs without invoke in web mode", async () => {
		setWebAssetsModeForTests(true);
		const result = await listNaiaAssets("vrm-files");
		expect(result).toEqual(WEB_VRM_ASSETS.map((asset) => asset.url));
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("lists bundled background URLs (including live MP4 videos) without invoke in web mode", async () => {
		setWebAssetsModeForTests(true);
		const result = await listNaiaAssets("background");
		expect(result).toEqual(WEB_BACKGROUND_ASSETS.map((asset) => asset.url));
		expect(result).toContain("/backgrounds/naia-starlight-lake-live.mp4");
		expect(result).toContain("/backgrounds/naia-rainy-studio-live.mp4");
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("lists the five bundled NVA names without invoke in web mode", async () => {
		setWebAssetsModeForTests(true);
		const result = await listNaiaAssets("nva-files");
		expect(result).toEqual([
			"naia",
			"jina",
			"jina-anime",
			"minho",
			"minho-anime",
		]);
		expect(result).toEqual(WEB_NVA_ASSETS);
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("returns empty arrays for non-bundled subdirs in web mode", async () => {
		setWebAssetsModeForTests(true);
		await expect(listNaiaAssets("bgm-musics")).resolves.toEqual([]);
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("returns bundled/remote URLs as-is in web mode", async () => {
		setWebAssetsModeForTests(true);
		await expect(
			toLocalBlobUrl("/backgrounds/naia-dawn-city-uhd.webp"),
		).resolves.toBe("/backgrounds/naia-dawn-city-uhd.webp");
		await expect(toLocalBlobUrl("/avatars/03-OL_Woman.vrm")).resolves.toBe(
			"/avatars/03-OL_Woman.vrm",
		);
		await expect(toLocalBlobUrl("avatars/03-OL_Woman.vrm")).resolves.toBe(
			"/avatars/03-OL_Woman.vrm",
		);
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("propagates storage errors from the web background list instead of hiding them", async () => {
		setWebAssetsModeForTests(true);
		const quota = new DOMException("full", "QuotaExceededError");
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: async () => {
					throw quota;
				},
			},
		});
		try {
			await expect(listNaiaAssets("background")).rejects.toBe(quota);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("keeps the bundled list when the web background folder is simply absent", async () => {
		setWebAssetsModeForTests(true);
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: async () => {
					throw new DOMException("missing", "NotFoundError");
				},
			},
		});
		try {
			await expect(listNaiaAssets("background")).resolves.toEqual(
				WEB_BACKGROUND_ASSETS.map((asset) => asset.url),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

// ── readNaiaConfig / writeNaiaConfig ──────────────────────────────────────────

describe("readNaiaConfig", () => {
	it("returns null when adk path not set", async () => {
		expect(await readNaiaConfig()).toBeNull();
	});

	it("throws on invoke error", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockRejectedValue(new Error("File not found"));
		await expect(readNaiaConfig()).rejects.toThrow("File not found");
	});

	it("returns null for empty string response", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValue("");
		expect(await readNaiaConfig()).toBeNull();
	});

	it("throws for malformed and non-object responses", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValueOnce("not-json");
		await expect(readNaiaConfig()).rejects.toThrow();
		mockInvoke.mockResolvedValueOnce("[]");
		await expect(readNaiaConfig()).rejects.toThrow("invalid_json");
	});

	it("parses and returns config JSON", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValue(
			JSON.stringify({ provider: "nextain", apiKey: "key123" }),
		);

		const config = await readNaiaConfig();
		expect(config).not.toBeNull();
		expect(config?.provider).toBe("nextain");
		expect(config?.apiKey).toBe("key123");
	});
});

describe("writeNaiaConfig", () => {
	it("#602: no longer scopes OPENAI_BASE_URL to a direct openai provider", () => {
		// 타사 직결 openai 공급자는 제거됐다 — 로컬 ollama/vllm 만 OPENAI_BASE_URL 을 낸다.
		expect(
			buildNaiaConfigEnv({
				provider: "ollama",
				ollamaHost: "http://gpu:11435/v1/",
			}),
		).toMatchObject({ OPENAI_BASE_URL: "http://gpu:11435/v1" });
		expect(buildNaiaConfigEnv({ provider: "nextain" })).not.toHaveProperty(
			"OPENAI_BASE_URL",
		);
	});
	it("does nothing when adk path not set", async () => {
		await writeNaiaConfig({ provider: "gemini" });
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("calls invoke with serialized JSON", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) =>
			command === "read_naia_ui_config" ? "" : undefined,
		);

		await writeNaiaConfig({
			provider: "openai",
			model: "gpt-4o",
			locale: "en",
		});

		expect(mockInvoke).toHaveBeenCalledWith("write_naia_config", {
			adkPath: WIN_ADK,
			json: JSON.stringify(
				{
					provider: "openai",
					model: "gpt-4o",
					locale: "en",
					NAIA_MAIN_PROVIDER: "openai",
					NAIA_MAIN_MODEL: "gpt-4o",
					NAIA_LOCALE: "en",
				},
				null,
				2,
			),
		});
	});

	it("migrates a stale locale out of ui-config when saving agent locale", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return '{"locale":"ko"}';
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		await writeNaiaConfig({ provider: "gemini", locale: "en" });

		const configCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_config",
		)!;
		const uiCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_ui_config",
		)!;
		expect(JSON.parse((configCall[1] as { json: string }).json).locale).toBe(
			"en",
		);
		expect(JSON.parse((uiCall[1] as { json: string }).json)).not.toHaveProperty(
			"locale",
		);
	});

	it("keeps the legacy UI locale until an agent locale replaces it", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return '{"locale":"ko"}';
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		await writeNaiaConfig({ provider: "gemini" });

		const uiCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_ui_config",
		)!;
		expect(JSON.parse((uiCall[1] as { json: string }).json).locale).toBe("ko");
	});

	it("removes a legacy UI locale only when the agent config has its locale", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_config") return '{"locale":"en"}';
			if (command === "read_naia_ui_config") return '{"locale":"ko"}';
			return undefined;
		});

		await writeNaiaUiConfig({ theme: "dark" });

		const uiCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_ui_config",
		)!;
		expect(JSON.parse((uiCall[1] as { json: string }).json)).not.toHaveProperty(
			"locale",
		);
	});

	it("round-trips the locale save payload through boot merge and persona language", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return '{"locale":"ko"}';
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		await writeNaiaConfig({ provider: "gemini", locale: "en" });

		const writeCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_config",
		)!;
		const persistedPayload = JSON.parse(
			(writeCall[1] as { json: string }).json,
		) as Record<string, unknown>;
		const boot = mergeBootConfig(null, persistedPayload, { locale: "ko" });
		expect(boot?.locale).toBe("en");
		expect(
			buildSystemPrompt(undefined, { locale: String(boot?.locale) }),
		).toContain("IMPORTANT: Respond in English.");
	});

	it("persists config, UI config, slots manifest, then reloads the agent in order", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockClear();
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return "{}";
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		await writeNaiaConfig({
			provider: "openai",
			model: "gpt-4o",
			theme: "ocean",
		});

		const transactionStages = mockInvoke.mock.calls
			.map(([command]) => command)
			.filter((command) =>
				[
					"write_naia_config",
					"write_naia_ui_config",
					"write_slots_manifest",
					"reload_agent_settings",
				].includes(command),
			);
		expect(transactionStages).toEqual([
			"write_naia_config",
			"write_naia_ui_config",
			"write_slots_manifest",
			"reload_agent_settings",
		]);
		expect(mockInvoke).toHaveBeenCalledWith("reload_agent_settings");
	});

	it("reports running-agent reload failure after committing the config", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return "{}";
			if (command === "detect_gpu_vram") return null;
			if (command === "reload_agent_settings") {
				throw new Error("previous memory retained: invalid memory role");
			}
			return undefined;
		});

		await expect(
			writeNaiaConfig({ provider: "openai", model: "gpt-4o" }),
		).rejects.toThrow(
			"Settings were saved, but the running Agent could not reload them",
		);
		expect(mockInvoke).toHaveBeenCalledWith(
			"write_naia_config",
			expect.objectContaining({
				json: expect.stringContaining('"model": "gpt-4o"'),
			}),
		);
	});

	it("treats native available:false as a normal stopped-agent state", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return "{}";
			if (command === "detect_gpu_vram") return null;
			if (command === "reload_agent_settings")
				return {
					available: false,
					memoryReloaded: false,
					memoryStatus: "next_start",
				};
			return undefined;
		});

		await expect(
			writeNaiaConfig({ provider: "gemini", locale: "en" }),
		).resolves.toBeUndefined();
		const configWrite = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_config",
		);
		const persisted = JSON.parse(
			(configWrite?.[1] as { json: string }).json,
		) as Record<string, unknown>;
		expect(persisted.locale).toBe("en");
		// The next Agent spawn reads this file through the same boot merge path.
		expect(mergeBootConfig(null, persisted, null)?.locale).toBe("en");
		expect(mockInvoke).toHaveBeenCalledWith("reload_agent_settings");
	});

	it("rejects visibly when the primary config write fails and stops the transaction", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockClear();
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "write_naia_config") {
				throw new Error("config disk full");
			}
			return undefined;
		});

		await expect(
			writeNaiaConfig({ provider: "openai", model: "gpt-4o" }),
		).rejects.toThrow("config disk full");
		expect(
			mockInvoke.mock.calls
				.filter(([command]) => command !== "write_naia_path_cache")
				.map(([command]) => command),
		).toEqual(["write_naia_config"]);
	});

	it("keeps the committed config when the paired UI config write fails", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") return "";
			if (command === "write_naia_ui_config") {
				throw new Error("ui disk full");
			}
			return undefined;
		});

		await expect(
			writeNaiaConfig({ provider: "openai", model: "gpt-4o" }),
		).resolves.toBeUndefined();
		expect(
			mockInvoke.mock.calls
				.filter(([command]) => command !== "write_naia_path_cache")
				.map(([command]) => command),
		).toEqual([
			"write_naia_config",
			"read_naia_ui_config",
			"write_naia_ui_config",
			"frontend_log",
			"detect_gpu_vram",
			"write_slots_manifest",
			"reload_agent_settings",
		]);
	});

	it("pins the request path and config snapshot for queued writes", async () => {
		await setAdkPath(WIN_ADK);
		let releaseFirst!: () => void;
		const firstWriteFinished = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		mockInvoke.mockImplementation(async (command: string, args?: unknown) => {
			if (command === "write_naia_config") {
				const json = (args as { json: string }).json;
				if (JSON.parse(json).model === "first") await firstWriteFinished;
			}
			if (command === "read_naia_ui_config") return "";
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		const first = { provider: "openai", model: "first" };
		const second = { provider: "openai", model: "second" };
		const firstWrite = writeNaiaConfig(first);
		const secondWrite = writeNaiaConfig(second);
		second.model = "mutated-after-enqueue";
		localStorage.setItem("naia-adk-path", UNIX_ADK);
		releaseFirst();
		await Promise.all([firstWrite, secondWrite]);

		const configWrites = mockInvoke.mock.calls.filter(
			([command]) => command === "write_naia_config",
		);
		expect(configWrites).toHaveLength(2);
		expect(
			configWrites.map(([, args]) => (args as { adkPath: string }).adkPath),
		).toEqual([WIN_ADK, WIN_ADK]);
		expect(
			configWrites.map(
				([, args]) => JSON.parse((args as { json: string }).json).model,
			),
		).toEqual(["first", "second"]);

		const pairedWrites = mockInvoke.mock.calls.filter(
			([command]) =>
				command === "write_naia_ui_config" ||
				command === "write_slots_manifest",
		);
		expect(pairedWrites).toHaveLength(4);
		expect(
			pairedWrites.map(([, args]) => (args as { adkPath: string }).adkPath),
		).toEqual([WIN_ADK, WIN_ADK, WIN_ADK, WIN_ADK]);
	});

	it("does not write a config queued during hydration after the gate opens", async () => {
		await setAdkPath(WIN_ADK);
		beginNaiaConfigHydration();
		const pendingWrite = writeNaiaConfig({
			provider: "openai",
			model: "stale-before-hydration",
		});
		completeNaiaConfigHydration();
		await pendingWrite;
		expect(
			mockInvoke.mock.calls.some(
				([command]) => command === "write_naia_config",
			),
		).toBe(false);
	});

	it("allows setup to persist the selected ADK while ordinary hydration writes stay gated", async () => {
		await setAdkPath(WIN_ADK);
		beginNaiaConfigHydration();

		const selectedWrite = writeNaiaConfigAtPath(
			{ provider: "openai", model: "selected-adk-model" },
			WIN_ADK,
		);
		const blockedWrite = writeNaiaConfig({
			provider: "openai",
			model: "stale-local-cache",
		});

		await selectedWrite;
		await blockedWrite;
		completeNaiaConfigHydration();

		const configWrites = mockInvoke.mock.calls.filter(
			([command]) => command === "write_naia_config",
		);
		expect(configWrites).toHaveLength(1);
		expect(configWrites[0]?.[1]).toEqual(
			expect.objectContaining({ adkPath: WIN_ADK }),
		);
		expect(
			JSON.parse((configWrites[0]?.[1] as { json: string }).json).model,
		).toBe("selected-adk-model");
	});

	it("keeps max thinking levels when persisting the agent config", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaConfigAtPath(
			{
				provider: "nextain",
				model: "deepseek-v4.1-flash",
				llmRoles: {
					main: {
						provider: "nextain",
						model: "gpt-6-luna",
						thinkingLevel: "max",
					},
					sub: {
						provider: "nextain",
						model: "deepseek-v4.1-flash",
						thinkingLevel: "low",
					},
				},
				mainModelThinkingLevels: {
					'["nextain","gpt-6-luna"]': "max",
				},
			},
			WIN_ADK,
		);

		const configWrites = mockInvoke.mock.calls.filter(
			([command]) => command === "write_naia_config",
		);
		expect(configWrites).toHaveLength(1);
		const agentJson = JSON.parse(
			(configWrites[0]?.[1] as { json: string }).json,
		);
		expect(agentJson.llmRoles?.main?.thinkingLevel).toBe("max");
		expect(agentJson.llmRoles?.sub?.thinkingLevel).toBe("low");
		expect(agentJson.mainModelThinkingLevels).toEqual({
			'["nextain","gpt-6-luna"]': "max",
		});
	});

	it("does not borrow the newly selected ADK credential for a queued old-path manifest", async () => {
		await setAdkPath(WIN_ADK);
		secureState.naiaKey = "credential-from-new-selection";
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "write_naia_config") {
				// Simulate a workspace switch while the old path is awaiting native I/O.
				localStorage.setItem("naia-adk-path", UNIX_ADK);
			}
			if (command === "read_naia_ui_config") return "";
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		await writeNaiaConfigAtPath(
			{ provider: "nextain", model: "old-workspace-model" },
			WIN_ADK,
		);

		const manifestCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_slots_manifest",
		);
		const manifest = JSON.parse((manifestCall?.[1] as { json: string }).json);
		expect(manifest.gate.naiaAccount).toBe(false);
	});

	it("completes an approved write when hydration starts while it waits", async () => {
		await setAdkPath(WIN_ADK);
		let releaseFirst!: () => void;
		const firstWriteFinished = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let firstWriteStarted!: () => void;
		const firstWriteStartedPromise = new Promise<void>((resolve) => {
			firstWriteStarted = resolve;
		});
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "write_naia_config") {
				firstWriteStarted();
				await firstWriteFinished;
			}
			if (command === "read_naia_ui_config") return "";
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		const firstWrite = writeNaiaConfig({
			provider: "openai",
			model: "approved-before-hydration",
		});
		await firstWriteStartedPromise;
		beginNaiaConfigHydration();
		const secondWrite = writeNaiaConfig({
			provider: "openai",
			model: "blocked-during-hydration",
		});

		releaseFirst();
		try {
			await firstWrite;
			await secondWrite;

			const configWrites = mockInvoke.mock.calls.filter(
				([command]) => command === "write_naia_config",
			);
			expect(configWrites).toHaveLength(1);
			expect(
				JSON.parse((configWrites[0]?.[1] as { json: string }).json).model,
			).toBe("approved-before-hydration");
			const uiWrites = mockInvoke.mock.calls.filter(
				([command]) => command === "write_naia_ui_config",
			);
			expect(uiWrites).toHaveLength(1);
		} finally {
			completeNaiaConfigHydration();
		}
	});

	it("serializes direct UI patches behind a full config write", async () => {
		await setAdkPath(WIN_ADK);
		let releaseConfigWrite!: () => void;
		const configWriteStarted = new Promise<void>((resolve) => {
			releaseConfigWrite = resolve;
		});
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "write_naia_config") await configWriteStarted;
			if (command === "read_naia_ui_config") return "";
			if (command === "detect_gpu_vram") return null;
			return undefined;
		});

		const fullWrite = writeNaiaConfig({
			provider: "openai",
			model: "full-config",
		});
		const uiWrite = writeNaiaUiConfig({ theme: "dark" });
		await Promise.resolve();
		expect(
			mockInvoke.mock.calls.filter(
				([command]) => command === "write_naia_ui_config",
			),
		).toHaveLength(0);
		releaseConfigWrite();
		await Promise.all([fullWrite, uiWrite]);

		const uiWrites = mockInvoke.mock.calls.filter(
			([command]) => command === "write_naia_ui_config",
		);
		expect(uiWrites).toHaveLength(2);
		expect(JSON.parse((uiWrites[0]?.[1] as { json: string }).json)).toEqual({});
		expect(JSON.parse((uiWrites[1]?.[1] as { json: string }).json)).toEqual({
			theme: "dark",
		});
	});

	it("writes the current flat memory contract to config.json and strips secrets", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaConfig({
			provider: "openai",
			model: "gpt-4o",
			memoryAdapter: "qdrant",
			memoryEmbeddingProvider: "vllm",
			memoryEmbeddingBaseUrl: "http://127.0.0.1:8000/v1",
			memoryEmbeddingModel: "nomic-embed-text",
			memoryEmbeddingApiKey: "must-stay-in-keychain",
			qdrantUrl: "http://127.0.0.1:6333",
			qdrantApiKey: "must-stay-in-keychain",
		});

		const call = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_config",
		);
		const written = JSON.parse((call?.[1] as { json: string }).json);
		expect(written).toMatchObject({
			memoryAdapter: "qdrant",
			memoryEmbeddingProvider: "vllm",
			memoryEmbeddingBaseUrl: "http://127.0.0.1:8000/v1",
			memoryEmbeddingModel: "nomic-embed-text",
			qdrantUrl: "http://127.0.0.1:6333",
			NAIA_EMBED_PROVIDER: "vllm",
			NAIA_EMBED_MODEL: "nomic-embed-text",
			NAIA_EMBED_BASE_URL: "http://127.0.0.1:8000/v1",
		});
		expect(written).not.toHaveProperty("memoryEmbeddingApiKey");
		expect(written).not.toHaveProperty("qdrantApiKey");
		expect(JSON.stringify(written)).not.toContain("must-stay-in-keychain");
	});

	it("drops stale derived env aliases and regenerates only current values", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) =>
			command === "read_naia_ui_config" ? "" : undefined,
		);

		await writeNaiaConfig({
			provider: "nextain",
			model: "gemini-3.5-flash",
			OPENAI_BASE_URL: "http://stale-ollama.test/v1",
			NAIA_LLM_PROVIDER: "ollama",
			NAIA_LLM_MODEL: "stale-memory-model",
		});

		const call = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_config",
		);
		const written = JSON.parse((call?.[1] as { json: string }).json);
		expect(written).not.toHaveProperty("OPENAI_BASE_URL");
		expect(written).not.toHaveProperty("NAIA_LLM_PROVIDER");
		expect(written).not.toHaveProperty("NAIA_LLM_MODEL");
		expect(written.NAIA_MAIN_PROVIDER).toBe("naia");
		expect(written.NAIA_MAIN_MODEL).toBe("gemini-3.5-flash");
	});

	it("preserves the member slots gate when the public config omits the secure Naia key", async () => {
		await setAdkPath(WIN_ADK);
		secureState.naiaKey = "secure-member-key";
		mockInvoke.mockImplementation(async (command: string) =>
			command === "read_naia_ui_config" ? "" : undefined,
		);

		await writeNaiaConfig({
			provider: "nextain",
			model: "gemini-2.5-flash-live",
			localGpuTier: "laptop-4060-8g",
			local8gFocus: "both",
		});

		const call = mockInvoke.mock.calls.find(
			([name]) => name === "write_slots_manifest",
		);
		const manifest = JSON.parse((call?.[1] as { json: string }).json);
		expect(manifest.gate).toEqual({ naiaAccount: true, mode: "naia" });
		expect(JSON.stringify(manifest)).not.toContain("secure-member-key");
	});

	it("llmRoles는 opaque credentialRef만 보존하고 중첩 token/apiKey를 제거한다", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) =>
			command === "read_naia_ui_config" ? "" : undefined,
		);
		await writeNaiaConfig({
			provider: "codex",
			model: "gpt-5.4",
			llmRoles: {
				main: {
					provider: "codex",
					model: "gpt-5.4",
					credentialRef: "codex-login",
					apiKey: "must-not-write",
					token: "must-not-write",
				},
			},
		});
		const call = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_config",
		);
		const written = JSON.parse((call?.[1] as { json: string }).json);
		expect(written.llmRoles.main).toEqual({
			provider: "codex",
			model: "gpt-5.4",
			credentialRef: "codex-login",
		});
		expect(JSON.stringify(written)).not.toContain("must-not-write");
	});
});

// ── ui-config 분리(FR-WS.2) + 워크스페이스 전환 복원(FR-WS.1/.3) ─────────────────

describe("writeNaiaUiConfig (UI 정체성만 ui-config.json 으로 분리)", () => {
	it("does nothing when adk path not set", async () => {
		await writeNaiaUiConfig({ vrmModel: "a.vrm" });
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("persists modelSortMode only in ui-config", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaConfig({
			provider: "openai",
			model: "gpt-4o",
			modelSortMode: "performance",
		});

		const configCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_config",
		);
		const uiCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_ui_config",
		);
		expect(
			JSON.parse((configCall?.[1] as { json: string }).json),
		).not.toHaveProperty("modelSortMode");
		expect(
			JSON.parse((uiCall?.[1] as { json: string }).json).modelSortMode,
		).toBe("performance");
	});

	// FR-CONFIG-SOT.4 — ui-config.json 은 UI_ONLY 전체를 저장한다(세션/휘발 상태만 제외).
	//   이전 계약은 UI_IDENTITY 9개만 저장 → theme·vllmTtsHost 등이 어느 파일에도 SoT 가 없어 부팅 리셋.
	it("writes ALL UI settings (not just identity), dropping provider/secret keys", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaUiConfig({
			provider: "openai", // agent 키(config.json) → 제외
			naiaKey: "secret", // 시크릿 → 제외
			vrmModel: "a.vrm", // UI 정체성 → 저장
			theme: "ocean", // UI 설정 → 이제 저장됨(이전엔 제외됐다)
			uiFontScale: "xlarge", // 글자 크기(UC-UI-FONT-SCALE-20261105) → 저장
			vllmTtsHost: "http://localhost:22600", // 로컬 보이스 호스트 → 저장(회귀 대상)
			appPosition: "left", // 앱 레이아웃 → 저장
			bgmVolume: 0.5, // BGM 볼륨 → 저장
			locale: "ko", // agent config 에서 관리
			uiPreferences: { chatMode: "app" }, // grouped shell preferences → 저장
		});
		const [, arg] = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_ui_config",
		)!;
		const written = JSON.parse((arg as { json: string }).json);
		// 저장돼야 할 UI 설정 (회귀 방지 핵심)
		expect(written.vrmModel).toBe("a.vrm");
		expect(written.theme).toBe("ocean");
		expect(written.uiFontScale).toBe("xlarge");
		expect(written.vllmTtsHost).toBe("http://localhost:22600");
		expect(written.appPosition).toBe("left");
		expect(written.bgmVolume).toBe(0.5);
		expect(written).not.toHaveProperty("locale");
		expect(written.uiPreferences).toEqual({ chatMode: "app" });
		// agent 키·시크릿은 ui-config 에 안 들어간다
		expect(written).not.toHaveProperty("provider");
		expect(written).not.toHaveProperty("naiaKey");
	});

	it("does NOT persist volatile session state (bgmPlaying)", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaUiConfig({
			theme: "ocean",
			bgmPlaying: true, // 휘발 재생상태 → 제외
		});
		const [, arg] = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_ui_config",
		)!;
		const written = JSON.parse((arg as { json: string }).json);
		expect(written.theme).toBe("ocean");
		expect(written).not.toHaveProperty("bgmPlaying");
	});

	it("restores durable YouTube track metadata and volume without resuming playback", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaUiConfig({
			bgmSource: "youtube",
			bgmYoutubeVideoId: "video-123",
			bgmYoutubeTitle: "Saved track",
			bgmYoutubeChannel: "Saved channel",
			bgmYoutubeThumbnail: "https://i.ytimg.com/vi/video-123/default.jpg",
			bgmVolume: 0.35,
			bgmPlaying: true,
		});
		const writeCall = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_ui_config",
		);
		const persistedJson = (writeCall?.[1] as { json: string }).json;
		expect(JSON.parse(persistedJson)).not.toHaveProperty("bgmPlaying");

		mockInvoke.mockReset();
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_config") {
				return JSON.stringify({ provider: "openai", model: "gpt-4o" });
			}
			if (command === "read_naia_ui_config") return persistedJson;
			return undefined;
		});
		await applyWorkspaceConfigToLocal();

		const restored = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(restored).toMatchObject({
			bgmSource: "youtube",
			bgmYoutubeVideoId: "video-123",
			bgmYoutubeTitle: "Saved track",
			bgmYoutubeChannel: "Saved channel",
			bgmYoutubeThumbnail: "https://i.ytimg.com/vi/video-123/default.jpg",
			bgmVolume: 0.35,
		});
		expect(restored).not.toHaveProperty("bgmPlaying");
	});

	it("preserves unowned persisted choices when a boot-time UI patch is partial", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") {
				return JSON.stringify({
					avatarProvider: "naia-video-avatar",
					nvaModel: "naia",
					vllmTtsHost: "http://127.0.0.1:8910",
				});
			}
			return undefined;
		});

		await writeNaiaUiConfig({ bgmVolume: 0.3, ttsEnabled: false });

		const [, arg] = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_ui_config",
		)!;
		expect(JSON.parse((arg as { json: string }).json)).toEqual({
			avatarProvider: "naia-video-avatar",
			nvaModel: "naia",
			vllmTtsHost: "http://127.0.0.1:8910",
			bgmVolume: 0.3,
			ttsEnabled: false,
		});
	});

	it("removes a choice only when the caller explicitly provides undefined", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config")
				return JSON.stringify({ vrmModel: "selected.vrm", theme: "ocean" });
			return undefined;
		});

		await writeNaiaUiConfig({ vrmModel: undefined });

		const [, arg] = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_ui_config",
		)!;
		expect(JSON.parse((arg as { json: string }).json)).toEqual({
			theme: "ocean",
		});
	});

	// 회귀 방지 — 로컬 보이스 호스트가 write→read 왕복에서 살아남는가 (루크 발견 버그).
	it("round-trips vllmTtsHost through ui-config (regression: local voice host reset)", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaUiConfig({
			vllmTtsHost: "http://tts.example.invalid:22600",
		});
		const [, arg] = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_ui_config",
		)!;
		const written = (arg as { json: string }).json;
		// 그 JSON 을 read 가 그대로 파싱해 돌려준다.
		mockInvoke.mockResolvedValue(written);
		expect((await readNaiaUiConfig())?.vllmTtsHost).toBe(
			"http://tts.example.invalid:22600",
		);
	});
});

describe("readNaiaUiConfig", () => {
	it("returns null when adk path not set", async () => {
		expect(await readNaiaUiConfig()).toBeNull();
	});

	it("parses ui-config JSON", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValue(JSON.stringify({ vrmModel: "b.vrm" }));
		expect((await readNaiaUiConfig())?.vrmModel).toBe("b.vrm");
	});

	it("throws on I/O, malformed, and non-object responses", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockRejectedValueOnce(new Error("permission denied"));
		await expect(readNaiaUiConfig()).rejects.toThrow("permission denied");
		mockInvoke.mockResolvedValueOnce("not-json");
		await expect(readNaiaUiConfig()).rejects.toThrow();
		mockInvoke.mockResolvedValueOnce("null");
		await expect(readNaiaUiConfig()).rejects.toThrow("invalid_json");
	});
});

describe("writeNaiaConfig also persists ui-config (FR-WS.2)", () => {
	it("calls both write_naia_config (stripped) and write_naia_ui_config (ALL UI settings)", async () => {
		await setAdkPath(WIN_ADK);
		await writeNaiaConfig({
			provider: "openai",
			model: "gpt-4o",
			vrmModel: "a.vrm",
			theme: "ocean",
			uiFontScale: "large",
			vllmTtsHost: "http://localhost:22600",
		});
		// config.json: UI keys stripped (vrmModel/theme/vllmTtsHost gone — stripForAgent)
		expect(mockInvoke).toHaveBeenCalledWith("write_naia_config", {
			adkPath: WIN_ADK,
			json: JSON.stringify(
				{
					provider: "openai",
					model: "gpt-4o",
					NAIA_MAIN_PROVIDER: "openai",
					NAIA_MAIN_MODEL: "gpt-4o",
				},
				null,
				2,
			),
		});
		// ui-config.json: ALL UI settings (FR-CONFIG-SOT.4 — theme·vllmTtsHost 도 저장,
		//   이전엔 UI_IDENTITY 9개만 저장해 이들이 어느 파일에도 SoT 가 없었다).
		const [, arg] = mockInvoke.mock.calls.find(
			([name]) => name === "write_naia_ui_config",
		)!;
		const written = JSON.parse((arg as { json: string }).json);
		expect(written.vrmModel).toBe("a.vrm");
		expect(written.theme).toBe("ocean");
		expect(written.uiFontScale).toBe("large");
		expect(written.vllmTtsHost).toBe("http://localhost:22600");
		// agent 키는 ui-config 에 안 들어간다
		expect(written).not.toHaveProperty("provider");
		expect(written).not.toHaveProperty("model");
	});
});

describe("applyWorkspaceConfigToLocal (전환 복원 FR-WS.1/.3)", () => {
	it("merges config.json + ui-config.json into localStorage naia-config", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_config")
				return JSON.stringify({
					persona: "P",
					provider: "nextain",
					model: "m",
					OPENAI_BASE_URL: "http://stale-ollama.test/v1",
					NAIA_LLM_PROVIDER: "ollama",
				});
			if (cmd === "read_naia_ui_config")
				return JSON.stringify({
					vrmModel: "ws.vrm",
					backgroundImage: "ws.png",
					modelSortMode: "performance",
				});
			return undefined;
		});
		await applyWorkspaceConfigToLocal();
		const stored = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(stored.persona).toBe("P"); // config.json 복원
		expect(stored.model).toBe("m");
		expect(stored.vrmModel).toBe("ws.vrm"); // ui-config.json 복원
		expect(stored.backgroundImage).toBe("ws.png");
		expect(stored.modelSortMode).toBe("performance");
		expect(stored.OPENAI_BASE_URL).toBeUndefined();
		expect(stored.NAIA_LLM_PROVIDER).toBeUndefined();
		expect(stored.workspaceRoot).toBe(WIN_ADK);
		expect(stored.onboardingComplete).toBe(true);
	});

	it("survives missing files — identity keys absent (bundle fallback)", async () => {
		await setAdkPath(WIN_ADK);
		mockInvoke.mockResolvedValue(""); // both reads empty
		await applyWorkspaceConfigToLocal();
		const stored = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(stored.vrmModel).toBeUndefined();
		expect(stored.workspaceRoot).toBe(WIN_ADK);
	});
});

// ── copyBundledAssets ─────────────────────────────────────────────────────────

describe("copyBundledAssets", () => {
	it("calls invoke copy_bundled_assets with adkPath", async () => {
		mockInvoke.mockResolvedValue(undefined);
		await copyBundledAssets(WIN_ADK);
		expect(mockInvoke).toHaveBeenCalledWith("copy_bundled_assets", {
			adkPath: WIN_ADK,
		});
	});

	it("throws copy errors so setup can surface them", async () => {
		mockInvoke.mockRejectedValue(
			new Error("Bundled assets directory not found"),
		);
		await expect(copyBundledAssets(WIN_ADK)).rejects.toThrow(
			"Bundled assets directory not found",
		);
	});
});
// #602: openai 커스텀 호스트(syncMainRoleOpenAiBaseUrl, #515)는 타사 직결 openai
// 공급자와 함께 제거됐다 — 관련 회귀 가드도 삭제한다.

// UC-B2C-026-R7: workspace binding must preserve original card bytes on failure.
describe("B2C card/theme ADK switch server regression", () => {
	it("keeps exact card/theme and locale bytes during pending and rejected rebind", async () => {
		await setAdkPath(UNIX_ADK);
		const config = {
			workspaceRoot: UNIX_ADK,
			provider: "ollama",
			model: "local",
			locale: "ko",
			persona: "gardener",
			uiPreferences: {
				b2cActiveCardId: "card-a",
				b2cCardLibrary: [
					{
						id: "card-a",
						sourceBase64: "eyJuYW1lIjoiQSJ9",
						rawJson: { name: "A", extension: { keep: true } },
					},
				],
				b2cNvaThemes: [{ id: "theme-a", nvaModel: "naia" }],
			},
		};
		const original = JSON.stringify(config);
		localStorage.setItem("naia-config", original);
		let release!: () => void;
		const wait = new Promise<void>((resolve) => {
			release = resolve;
		});
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "write_naia_path_cache") {
				await wait;
				throw new Error("rebind denied");
			}
			return "";
		});
		const next = setAdkPath(WIN_ADK);
		const rejection = expect(next).rejects.toThrow("rebind denied");
		await Promise.resolve();
		expect(getAdkPath()).toBe(UNIX_ADK);
		expect(localStorage.getItem("naia-config")).toBe(original);
		release();
		await rejection;
		expect(getAdkPath()).toBe(UNIX_ADK);
		expect(localStorage.getItem("naia-config")).toBe(original);
	});
});

describe("UC-B2C-026-R10 restore lifetime", () => {
	it.each(["switch", "roundtrip", "newer-restore"])(
		"discards stale reads after %s",
		async (mode) => {
			await setAdkPath(UNIX_ADK);
			let release!: (value: string) => void;
			let reads = 0;
			mockInvoke.mockImplementation(async (cmd: string) => {
				if (cmd === "read_naia_config" && reads++ === 0)
					return new Promise<string>((resolve) => {
						release = resolve;
					});
				if (cmd === "read_naia_config")
					return JSON.stringify({ persona: "new" });
				if (cmd === "read_naia_ui_config") return "{}";
			});
			const old = applyWorkspaceConfigToLocal();
			if (mode !== "newer-restore") {
				await setAdkPath(WIN_ADK);
				if (mode === "roundtrip") await setAdkPath(UNIX_ADK);
			}
			await applyWorkspaceConfigToLocal();
			const latest = localStorage.getItem("naia-config");
			release(
				JSON.stringify({
					persona: "stale",
					uiPreferences: { b2cActiveCardId: "old" },
				}),
			);
			await old;
			expect(localStorage.getItem("naia-config")).toBe(latest);
			expect(JSON.parse(latest!).persona).toBe("new");
		},
	);
	it("restores each workspace after cache loss and preserves cache on read failure", async () => {
		const cards = new Map(
			[UNIX_ADK, WIN_ADK].map((path, i) => [
				path,
				{
					b2cActiveCardId: `card-${i}`,
					b2cCardLibrary: [
						{
							sourceBase64: `original-${i}`,
							rawJson: { extension: { keep: i } },
						},
					],
					b2cNvaThemes: [{ id: `theme-${i}` }],
				},
			]),
		);
		mockInvoke.mockImplementation(
			async (cmd: string, args: { adkPath: string }) => {
				if (cmd === "read_naia_config")
					return JSON.stringify({ persona: args.adkPath });
				if (cmd === "read_naia_ui_config")
					return JSON.stringify({
						locale: "ko",
						uiPreferences: cards.get(args.adkPath),
					});
			},
		);
		for (const path of [UNIX_ADK, WIN_ADK, UNIX_ADK]) {
			await setAdkPath(path);
			localStorage.removeItem("naia-config");
			await applyWorkspaceConfigToLocal();
			const restored = JSON.parse(localStorage.getItem("naia-config")!);
			expect(restored.uiPreferences).toEqual(cards.get(path));
			expect(restored.workspaceRoot).toBe(path);
		}
		const prior = localStorage.getItem("naia-config");
		mockInvoke.mockRejectedValue(new Error("disk denied"));
		await expect(applyWorkspaceConfigToLocal()).rejects.toThrow("disk denied");
		expect(localStorage.getItem("naia-config")).toBe(prior);
	});
});

it("UC-B2C-026-R10 cannot resurrect settings after binding reset", async () => {
	await setAdkPath(UNIX_ADK);
	let release!: (value: string) => void;
	mockInvoke.mockImplementation(async (cmd: string) => {
		if (cmd === "read_naia_config")
			return new Promise<string>((resolve) => {
				release = resolve;
			});
		return "{}";
	});
	const restore = applyWorkspaceConfigToLocal();
	clearAdkPath();
	localStorage.removeItem("naia-config");
	release(JSON.stringify({ persona: "retired" }));
	await restore;
	expect(getAdkPath()).toBeNull();
	expect(localStorage.getItem("naia-config")).toBeNull();
});

describe("UC-B2C-026-R12 native bootstrap authority", () => {
	beforeEach(() => {
		localStorage.clear();
		mockInvoke.mockReset();
	});
	it("replaces home A webview state with home B before any config read/write", async () => {
		localStorage.setItem("naia-adk-path", "/home-a/adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ workspaceRoot: "/home-a/adk", agentName: "private A" }),
		);
		mockInvoke.mockResolvedValue("/home-b/adk");
		await bootstrapAdkPath();
		expect(getAdkPath()).toBe("/home-b/adk");
		expect(localStorage.getItem("naia-config")).toBeNull();
		expect(
			mockInvoke.mock.calls.filter(([command]) => command !== "frontend_log"),
		).toEqual([["read_naia_path_cache"]]);
	});
	it("empty isolated home never falls back to the webview path", async () => {
		localStorage.setItem("naia-adk-path", "/home-a/adk");
		mockInvoke.mockResolvedValue(null);
		await bootstrapAdkPath();
		expect(getAdkPath()).toBeNull();
	});
	it("read errors clear stale state and stop boot", async () => {
		localStorage.setItem("naia-adk-path", "/home-a/adk");
		mockInvoke.mockRejectedValue(new Error("denied"));
		await expect(bootstrapAdkPath()).rejects.toThrow("denied");
		expect(getAdkPath()).toBeNull();
	});
});

describe("cross-tab config persistence guards (alpha-theme-concurrent-1220)", () => {
	beforeEach(() => {
		localStorage.clear();
		mockInvoke.mockReset();
		completeNaiaConfigHydration();
	});

	it("writeNaiaConfigJsonOnlyUnlocked writes config.json without touching ui-config.json", async () => {
		await setAdkPath(UNIX_ADK);
		mockInvoke.mockClear();
		mockInvoke.mockResolvedValue(undefined);

		await writeNaiaConfigJsonOnlyUnlocked(
			{
				provider: "nextain",
				model: "gpt-5.6-luna",
				locale: "ko",
				uiPreferences: { b2cCardLibrary: [] },
			},
			UNIX_ADK,
		);

		const commands = mockInvoke.mock.calls.map(([cmd]) => cmd);
		expect(commands).toContain("write_naia_config");
		expect(commands).not.toContain("write_naia_ui_config");
	});

	it("writeNaiaConfigPreservingUiPreferences keeps newer persisted Studio cards/themes", async () => {
		await setAdkPath(UNIX_ADK);
		const persistedUi = {
			avatarProvider: "naia-video-avatar",
			uiPreferences: {
				b2cCardLibrary: [{ id: "tab1", name: "TabLunaSplit" }, { id: "tab2", name: "TabLunaBare" }],
				b2cNvaThemes: [{ id: "luna" }, { id: "luna__v1" }],
			},
		};
		const writtenUi: { value: Record<string, unknown> | null } = { value: null };
		mockInvoke.mockImplementation(async (cmd: string, args?: { json?: string }) => {
			if (cmd === "read_naia_ui_config") return JSON.stringify(persistedUi);
			if (cmd === "write_naia_ui_config" && args?.json) {
				writtenUi.value = JSON.parse(args.json) as Record<string, unknown>;
			}
			return undefined;
		});

		await writeNaiaConfigPreservingUiPreferences(
			() => ({
				provider: "nextain",
				model: "gpt-5.6-luna",
				bgmVolume: 0.42,
				uiPreferences: {
					b2cCardLibrary: [{ id: "tab1", name: "TabLunaSplit" }],
					b2cNvaThemes: [{ id: "luna" }],
				},
			}),
			UNIX_ADK,
		);

		expect(writtenUi.value).not.toBeNull();
		expect(writtenUi.value?.bgmVolume).toBe(0.42);
		expect(writtenUi.value?.uiPreferences).toEqual(persistedUi.uiPreferences);
	});

	it("readNaiaConfig and readNaiaUiConfig serialize through naia-web-config-write lock in web mode", async () => {
		const { setWebAssetsModeForTests } = await import("../web-runtime/web-assets");
		setWebAssetsModeForTests(true);
		const requestedLocks: string[] = [];
		const origLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, "locks");
		Object.defineProperty(globalThis.navigator, "locks", {
			configurable: true,
			value: {
				request: async (name: string, fn: () => Promise<unknown>) => {
					requestedLocks.push(name);
					return fn();
				},
			},
		});
		try {
			await setAdkPath(UNIX_ADK);
			mockInvoke.mockImplementation(async (cmd: string) => {
				if (cmd === "read_naia_config") return JSON.stringify({ onboardingComplete: true });
				if (cmd === "read_naia_ui_config") return JSON.stringify({ uiPreferences: {} });
				return undefined;
			});
			await readNaiaConfig(UNIX_ADK);
			await readNaiaUiConfig(UNIX_ADK);
			expect(requestedLocks).toEqual([
				"naia-web-config-write",
				"naia-web-config-write",
			]);
		} finally {
			setWebAssetsModeForTests(null);
			if (origLocks) {
				Object.defineProperty(globalThis.navigator, "locks", origLocks);
			} else {
				delete (globalThis.navigator as { locks?: unknown }).locks;
			}
		}
	});

	it("merges uiPreferences deltas onto fresh on-disk state, preserving cards, themes, active selection, voice, unknown fields, and explicit deletes", async () => {
		await setAdkPath(UNIX_ADK);
		let diskUi: Record<string, unknown> = {
			avatarProvider: "naia-video-avatar",
			futureTopLevel: { ok: true },
			uiPreferences: {
				b2cCardLibrary: [
					{ id: "c1", name: "TabLunaSplit" },
					{ id: "c2", name: "TabLunaBare" },
				],
				b2cNvaThemes: [
					{ id: "luna", ttsVoice: "naia-voice:tpl-jina" },
					{ id: "luna__v1", ttsVoice: "naia-voice:cc0-ko-male-02" },
				],
				b2cActiveCardId: "c2",
				unknownNested: { keep: 123 },
				avatarCamera: { x: 1, y: 2 },
			},
		};
		mockInvoke.mockImplementation(
			async (cmd: string, args?: { json?: string }) => {
				if (cmd === "read_naia_config") return JSON.stringify({ locale: "ko" });
				if (cmd === "read_naia_ui_config") return JSON.stringify(diskUi);
				if (cmd === "write_naia_ui_config" && args?.json) {
					diskUi = JSON.parse(args.json) as Record<string, unknown>;
				}
				return undefined;
			},
		);

		const [r1, r2] = await Promise.all([
			writeNaiaUiConfig({ uiPreferences: { workspaceRailCollapsed: true } }, UNIX_ADK),
			writeNaiaUiConfig(
				{ uiPreferences: { chatMode: "workspace", avatarCamera: undefined } },
				UNIX_ADK,
			),
		]);
		expect(r1).toBe(true);
		expect(r2).toBe(true);
		expect(diskUi).toEqual({
			avatarProvider: "naia-video-avatar",
			futureTopLevel: { ok: true },
			uiPreferences: {
				b2cCardLibrary: [
					{ id: "c1", name: "TabLunaSplit" },
					{ id: "c2", name: "TabLunaBare" },
				],
				b2cNvaThemes: [
					{ id: "luna", ttsVoice: "naia-voice:tpl-jina" },
					{ id: "luna__v1", ttsVoice: "naia-voice:cc0-ko-male-02" },
				],
				b2cActiveCardId: "c2",
				unknownNested: { keep: 123 },
				workspaceRailCollapsed: true,
				chatMode: "workspace",
			},
		});
	});

	it("fails closed when navigator.locks throws synchronously or rejects, never running unlocked writes", async () => {
		const { setWebAssetsModeForTests } = await import("../web-runtime/web-assets");
		setWebAssetsModeForTests(true);
		const origLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, "locks");
		let taskRan = false;
		let writes = 0;
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "write_naia_ui_config" || cmd === "write_naia_config") writes++;
			return JSON.stringify({ uiPreferences: { b2cCardLibrary: [{ id: "c1" }] } });
		});
		try {
			await setAdkPath(UNIX_ADK);
			Object.defineProperty(globalThis.navigator, "locks", {
				configurable: true,
				value: {
					request: () => {
						throw new Error("lock sync failure");
					},
				},
			});
			await expect(
				withWebConfigLock(async () => {
					taskRan = true;
				}),
			).rejects.toThrow("lock sync failure");
			expect(taskRan).toBe(false);
			await expect(
				writeNaiaUiConfig({ uiPreferences: { workspaceRailCollapsed: true } }, UNIX_ADK),
			).resolves.toBe(false);
			expect(writes).toBe(0);

			Object.defineProperty(globalThis.navigator, "locks", {
				configurable: true,
				value: {
					request: () => Promise.reject(new Error("lock async failure")),
				},
			});
			await expect(
				withWebConfigLock(async () => {
					taskRan = true;
				}),
			).rejects.toThrow("lock async failure");
			expect(taskRan).toBe(false);
			await expect(
				writeNaiaUiConfig({ uiPreferences: { workspaceRailCollapsed: true } }, UNIX_ADK),
			).resolves.toBe(false);
			expect(writes).toBe(0);
		} finally {
			setWebAssetsModeForTests(null);
			if (origLocks) {
				Object.defineProperty(globalThis.navigator, "locks", origLocks);
			} else {
				delete (globalThis.navigator as { locks?: unknown }).locks;
			}
		}
	});

	it("writeNaiaConfigPreservingUiPreferences skips writeback when ui-config.json is unreadable", async () => {
		await setAdkPath(UNIX_ADK);
		const writes: string[] = [];
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_ui_config") throw new Error("NotReadableError");
			if (cmd === "write_naia_config" || cmd === "write_naia_ui_config") writes.push(cmd);
			return undefined;
		});

		await writeNaiaConfigPreservingUiPreferences(
			() => ({ provider: "nextain", model: "gpt-5.6-luna", uiPreferences: {} }),
			UNIX_ADK,
		);
		expect(writes).toEqual([]);
	});
});

describe("web handoff write epoch guard", () => {
	beforeEach(() => {
		localStorage.clear();
		mockInvoke.mockReset();
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
	});

	it("skips queued stale writeNaiaConfig and writeNaiaUiConfig after committedWriteSeq advances", async () => {
		await setAdkPath("opfs://naia-adk");
		localStorage.setItem(
			"naia-web-studio-handoff-seq",
			JSON.stringify({ nextSeq: 1, activeCommittedSeq: 1, committedWriteSeq: 1, targetCommittedSeq: {} }),
		);
		let releaseLock!: () => void;
		let entered!: () => void;
		const lockHeld = new Promise<void>((r) => {
			releaseLock = r;
		});
		const lockEntered = new Promise<void>((r) => {
			entered = r;
		});
		mockInvoke.mockImplementation(async (command: string) => {
			if (command === "read_naia_ui_config") {
				entered();
				await lockHeld;
				return "";
			}
			return undefined;
		});

		const first = writeNaiaConfig({ provider: "nextain", model: "gpt-5.6-luna", ttsVoice: "naia-voice:init" });
		const staleCfg = writeNaiaConfig({ provider: "nextain", model: "gpt-5.6-luna", ttsVoice: "naia-voice:stale" });
		const staleUi = writeNaiaUiConfig({ ttsVoice: "naia-voice:stale-ui" });

		await lockEntered;
		// Simulate a newer Studio handoff commit advancing committedWriteSeq while the earlier writes wait
		localStorage.setItem(
			"naia-web-studio-handoff-seq",
			JSON.stringify({ nextSeq: 2, activeCommittedSeq: 2, committedWriteSeq: 2, targetCommittedSeq: {} }),
		);
		releaseLock();
		await first;
		await staleCfg;
		const uiResult = await staleUi;

		expect(uiResult).toBe(false);
		const configWrites = mockInvoke.mock.calls.filter(([cmd]) => cmd === "write_naia_config");
		const uiWrites = mockInvoke.mock.calls.filter(([cmd]) => cmd === "write_naia_ui_config");
		expect(configWrites).toHaveLength(1);
		expect(uiWrites).toHaveLength(1);
		expect(JSON.parse((uiWrites[0]?.[1] as { json: string }).json).ttsVoice).toBe("naia-voice:init");

		// A fresh write started at the new epoch succeeds normally
		await writeNaiaConfig({ provider: "nextain", model: "gpt-5.6-luna", ttsVoice: "naia-voice:fresh" });
		const uiWritesAfter = mockInvoke.mock.calls.filter(([cmd]) => cmd === "write_naia_ui_config");
		expect(uiWritesAfter).toHaveLength(2);
		expect(JSON.parse((uiWritesAfter[1]?.[1] as { json: string }).json).ttsVoice).toBe("naia-voice:fresh");
	});
});
