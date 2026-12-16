// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ModelType,
	postInitAndCheckFieldsChatCompletion,
	prebuiltAppConfig,
} from "@mlc-ai/web-llm";
import { setLocale } from "../../i18n";
import { unregisterLlmProvider } from "../../llm/registry";
import { setWebAssetsModeForTests } from "../web-assets";
import { registerWebLlmProvider } from "../llm-provider";
import { resetWebModelStatusForTests, setWebModelStatus } from "../web-model-status";
import * as webllmModel from "../webllm-model";

const startWebModelSpy = vi.fn(async (..._args: unknown[]) => {});
const writeNaiaConfigSpy = vi.fn(async (..._args: unknown[]) => {});

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async () => () => {}),
	emit: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async () => []),
}));

vi.mock("../model-start", () => ({
	startWebModel: (...args: unknown[]) => startWebModelSpy(...args),
}));

vi.mock("../agent-bridge", () => ({
	getStartableAgentBridge: () => ({ start: vi.fn(), restart: vi.fn() }),
}));

vi.mock("../../config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../config")>();
	return {
		...actual,
		writeNaiaConfig: (...args: unknown[]) => writeNaiaConfigSpy(...args),
		isNaiaConfigHydrationPending: () => false,
	};
});

import { SettingsTab } from "../../../components/SettingsTab";

function gotoBrainTab() {
	const brainBtn = document.querySelector<HTMLButtonElement>(
		'[data-settings-tab="brain"], button[data-tab="brain"]',
	);
	if (brainBtn) {
		fireEvent.click(brainBtn);
		return;
	}
	const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
	const target = buttons.find((b) => /AI|브레인|Brain|모델/i.test(b.textContent ?? ""));
	if (target) fireEvent.click(target);
}

describe("WebGPU local model upgrade (Qwen3.5-4B + Gemma + 10GB single-cache eviction + multimodal notice)", () => {
	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		unregisterLlmProvider("webllm");
		resetWebModelStatusForTests();
		setWebAssetsModeForTests(true);
		await setLocale("ko");
		startWebModelSpy.mockClear();
		writeNaiaConfigSpy.mockClear();
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("uses verified Qwen3.5-4B default, f32 fallback, and verified Gemma model from @mlc-ai/web-llm prebuiltAppConfig", () => {
		expect(webllmModel.WEB_LLM_MODEL_ID).toBe("Qwen3.5-4B-q4f16_1-MLC");
		expect(webllmModel.WEB_LLM_FALLBACK_F32).toBe("Qwen3.5-4B-q4f32_1-MLC");
		expect((webllmModel as Record<string, unknown>).WEB_LLM_GEMMA_MODEL_ID).toBe(
			"gemma3-1b-it-q4f16_1-MLC",
		);
		expect(webllmModel.WEB_LLM_MODEL_IDS).toEqual([
			"Qwen3.5-4B-q4f16_1-MLC",
			"Qwen3.5-4B-q4f32_1-MLC",
			"gemma3-1b-it-q4f16_1-MLC",
		]);

		const prebuiltIds = new Set(prebuiltAppConfig.model_list.map((m) => m.model_id));
		for (const id of webllmModel.WEB_LLM_MODEL_IDS) {
			expect(prebuiltIds.has(id)).toBe(true);
		}

		expect(webllmModel.formatWebLlmModelLabel("Qwen3.5-4B-q4f16_1-MLC")).toBe(
			"Qwen3.5 4B (4bit f16)",
		);
		expect(webllmModel.formatWebLlmModelLabel("Qwen3.5-4B-q4f32_1-MLC")).toBe(
			"Qwen3.5 4B (4bit f32)",
		);
		expect(webllmModel.formatWebLlmModelLabel("gemma3-1b-it-q4f16_1-MLC")).toBe(
			"Gemma 3 1B (4bit f16)",
		);
	});

	it("evictWebLlmModelCache deletes old model via web-llm API, cleans Cache Storage, and clears cached-model key", async () => {
		const evictFn = (webllmModel as Record<string, unknown>).evictWebLlmModelCache as
			| ((
					modelId: string,
					deps?: {
						deleteModelAllInfoInCache?: (id: string) => Promise<void>;
						caches?: CacheStorage | null;
						storage?: Pick<Storage, "getItem" | "removeItem"> | null;
					},
			  ) => Promise<{ deletedViaWebLlm: boolean; deletedCacheEntries: number }>)
			| undefined;
		expect(typeof evictFn).toBe("function");

		const cachedKey = (webllmModel as Record<string, unknown>)
			.WEB_LLM_CACHED_MODEL_KEY as string;
		expect(typeof cachedKey).toBe("string");
		localStorage.setItem(cachedKey, "Qwen3.5-4B-q4f16_1-MLC");

		const deletedUrls: string[] = [];
		const fakeCache = {
			keys: vi.fn(async () => [
				{ url: "https://huggingface.co/mlc-ai/Qwen3.5-4B-q4f16_1-MLC/resolve/main/params_shard_0.bin" },
				{ url: "https://huggingface.co/mlc-ai/gemma3-1b-it-q4f16_1-MLC/resolve/main/params_shard_0.bin" },
			]),
			delete: vi.fn(async (req: { url: string }) => {
				deletedUrls.push(req.url);
				return true;
			}),
		};
		const fakeCaches = {
			keys: vi.fn(async () => ["webllm/model", "unrelated-cache"]),
			open: vi.fn(async () => fakeCache),
			delete: vi.fn(async () => true),
		} as unknown as CacheStorage;
		const deleteAllSpy = vi.fn(async () => {});

		const result = await evictFn!("Qwen3.5-4B-q4f16_1-MLC", {
			deleteModelAllInfoInCache: deleteAllSpy,
			caches: fakeCaches,
			storage: localStorage,
		});

		expect(deleteAllSpy).toHaveBeenCalledWith("Qwen3.5-4B-q4f16_1-MLC");
		expect(deletedUrls).toEqual([
			"https://huggingface.co/mlc-ai/Qwen3.5-4B-q4f16_1-MLC/resolve/main/params_shard_0.bin",
		]);
		expect(result.deletedViaWebLlm).toBe(true);
		expect(result.deletedCacheEntries).toBe(1);
		expect(localStorage.getItem(cachedKey)).toBeNull();
	});

	it("evictWebLlmModelCache clears both the Cache Storage and IndexedDB backends", async () => {
		const evictFn = (
			webllmModel as Record<string, unknown>
		).evictWebLlmModelCache as (
			modelId: string,
			deps?: {
				deleteModelAllInfoInCache?: (
					id: string,
					appConfig?: unknown,
				) => Promise<void>;
				caches?: CacheStorage | null;
				storage?: Pick<Storage, "getItem" | "removeItem"> | null;
			},
		) => Promise<{ deletedViaWebLlm: boolean; deletedCacheEntries: number }>;

		const deleteAllSpy = vi.fn(async (_id: string, _appConfig?: unknown) => {});
		const result = await evictFn!("Qwen3.5-4B-q4f16_1-MLC", {
			deleteModelAllInfoInCache: deleteAllSpy,
			caches: null,
			storage: null,
		});

		expect(result.deletedViaWebLlm).toBe(true);
		expect(deleteAllSpy).toHaveBeenCalledTimes(2);
		expect(deleteAllSpy).toHaveBeenNthCalledWith(
			1,
			"Qwen3.5-4B-q4f16_1-MLC",
		);
		expect(deleteAllSpy).toHaveBeenNthCalledWith(
			2,
			"Qwen3.5-4B-q4f16_1-MLC",
			expect.objectContaining({ cacheBackend: "indexeddb" }),
		);
	});

	it("evictWebLlmModelCache still reports Cache Storage cleanup when the IndexedDB pass fails", async () => {
		const evictFn = (
			webllmModel as Record<string, unknown>
		).evictWebLlmModelCache as (
			modelId: string,
			deps?: {
				deleteModelAllInfoInCache?: (
					id: string,
					appConfig?: unknown,
				) => Promise<void>;
				caches?: CacheStorage | null;
				storage?: Pick<Storage, "getItem" | "removeItem"> | null;
			},
		) => Promise<{
			deletedViaWebLlm: boolean;
			deletedCacheEntries: number;
			errors?: string[];
		}>;

		const deleteAllSpy = vi.fn(
			async (_id: string, appConfig?: unknown) => {
				if (appConfig !== undefined) {
					throw new Error("indexeddb unavailable");
				}
			},
		);
		const result = await evictFn!("Qwen3.5-4B-q4f16_1-MLC", {
			deleteModelAllInfoInCache: deleteAllSpy,
			caches: null,
			storage: null,
		});

		expect(result.deletedViaWebLlm).toBe(true);
		expect(deleteAllSpy).toHaveBeenCalledTimes(2);
		expect(result.errors).toEqual(["indexeddb unavailable"]);
	});

	it("shows 10GB cache-eviction warning on WebGPU model switch; cancel keeps old model, confirm evicts old cache and loads new model", async () => {
		registerWebLlmProvider();
		const oldModel = "Qwen3.5-4B-q4f16_1-MLC";
		const newModel = "gemma3-1b-it-q4f16_1-MLC";
		const cachedKey =
			((webllmModel as Record<string, unknown>).WEB_LLM_CACHED_MODEL_KEY as string) ??
			"naia-web-llm-cached-model";

		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: oldModel,
				llmRoles: { main: { provider: "webllm", model: oldModel } },
			}),
		);
		localStorage.setItem(webllmModel.WEB_LLM_MODEL_PREF_KEY, oldModel);
		localStorage.setItem(cachedKey, oldModel);
		setWebModelStatus({ phase: "ready", progress: 1, model: oldModel as webllmModel.WebLlmModelId });

		const evictSpy = vi
			.spyOn(
				webllmModel as unknown as {
					evictWebLlmModelCache: (id: string) => Promise<{
						deletedViaWebLlm: boolean;
						deletedCacheEntries: number;
					}>;
				},
				"evictWebLlmModelCache",
			)
			.mockResolvedValue({ deletedViaWebLlm: true, deletedCacheEntries: 1 });

		render(<SettingsTab />);
		gotoBrainTab();

		const select = document.getElementById("model-select") as HTMLSelectElement;
		expect(select).toBeTruthy();
		expect(select.value).toBe(oldModel);

		// 1. Trigger switch -> warning confirmation appears, nothing persisted or evicted yet
		fireEvent.change(select, { target: { value: newModel } });
		const confirmBox = screen.getByTestId("web-model-switch-confirm");
		expect(confirmBox.textContent).toContain("10GB");
		expect(confirmBox.textContent).toContain("Qwen3.5 4B (4bit f16)");
		expect(confirmBox.textContent).toContain("Gemma 3 1B (4bit f16)");
		expect(evictSpy).not.toHaveBeenCalled();
		expect(startWebModelSpy).not.toHaveBeenCalled();
		expect(localStorage.getItem(webllmModel.WEB_LLM_MODEL_PREF_KEY)).toBe(oldModel);

		// 2. Cancel -> keeps old model untouched
		fireEvent.click(screen.getByTestId("web-model-switch-cancel-btn"));
		expect(screen.queryByTestId("web-model-switch-confirm")).toBeNull();
		expect(select.value).toBe(oldModel);
		expect(evictSpy).not.toHaveBeenCalled();
		expect(startWebModelSpy).not.toHaveBeenCalled();
		expect(localStorage.getItem(webllmModel.WEB_LLM_MODEL_PREF_KEY)).toBe(oldModel);

		// 3. Switch again and Confirm -> evicts old model cache, saves pref, starts new model
		fireEvent.change(select, { target: { value: newModel } });
		fireEvent.click(screen.getByTestId("web-model-switch-confirm-btn"));

		await waitFor(() => expect(evictSpy).toHaveBeenCalledWith(oldModel));
		await waitFor(() =>
			expect(startWebModelSpy).toHaveBeenCalledWith(
				expect.objectContaining({ preferredModel: newModel }),
			),
		);
		expect(localStorage.getItem(webllmModel.WEB_LLM_MODEL_PREF_KEY)).toBe(newModel);
		expect(localStorage.getItem(cachedKey)).toBe(newModel);
		expect(screen.queryByTestId("web-model-switch-confirm")).toBeNull();
	});

	it("renders multimodal upcoming notice in WebGPU model selector UI for KO and EN locales", async () => {
		registerWebLlmProvider();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: webllmModel.WEB_LLM_MODEL_ID,
				llmRoles: { main: { provider: "webllm", model: webllmModel.WEB_LLM_MODEL_ID } },
			}),
		);
		setWebModelStatus({ phase: "ready", progress: 1, model: webllmModel.WEB_LLM_MODEL_ID });

		// KO locale
		await setLocale("ko");
		const { unmount } = render(<SettingsTab />);
		gotoBrainTab();
		const koNotice = screen.getByTestId("web-model-multimodal-notice");
		expect(koNotice.textContent).toContain(
			"이미지 입력 등 멀티모달 기능은 웹 셸에서 추후 지원 예정입니다.",
		);
		unmount();

		// EN locale
		await setLocale("en");
		render(<SettingsTab />);
		gotoBrainTab();
		const enNotice = screen.getByTestId("web-model-multimodal-notice");
		expect(enNotice.textContent).toContain(
			"Multimodal features such as image input will be supported in the Web Shell in a future update.",
		);
	});

	it("Finding #2: warns with saveFailed when cache eviction deletes 0 entries and catches switch errors keeping old selection", async () => {
		registerWebLlmProvider();
		const oldModel = "Qwen3.5-4B-q4f16_1-MLC";
		const newModel = "gemma3-1b-it-q4f16_1-MLC";
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: oldModel,
				llmRoles: { main: { provider: "webllm", model: oldModel } },
			}),
		);
		localStorage.setItem(webllmModel.WEB_LLM_MODEL_PREF_KEY, oldModel);
		localStorage.setItem(webllmModel.WEB_LLM_CACHED_MODEL_KEY, oldModel);
		setWebModelStatus({ phase: "ready", progress: 1, model: oldModel });

		// 1. Evict returns 0 deletions -> warns user with saveFailed
		const evictSpy = vi
			.spyOn(webllmModel, "evictWebLlmModelCache")
			.mockResolvedValueOnce({
				deletedViaWebLlm: false,
				deletedCacheEntries: 0,
				errors: ["IDB unavailable"],
			} as webllmModel.EvictWebLlmCacheResult);

		const { unmount } = render(<SettingsTab />);
		gotoBrainTab();
		const select = document.getElementById("model-select") as HTMLSelectElement;
		fireEvent.change(select, { target: { value: newModel } });
		fireEvent.click(screen.getByTestId("web-model-switch-confirm-btn"));

		await waitFor(() => expect(evictSpy).toHaveBeenCalledWith(oldModel));
		await waitFor(() => {
			expect(document.body.textContent).toContain("설정을 저장하지 못했습니다");
		});
		unmount();

		// 2. Evict rejects -> caught cleanly, keeps old model selection and shows saveFailed
		localStorage.setItem(webllmModel.WEB_LLM_MODEL_PREF_KEY, oldModel);
		localStorage.setItem(webllmModel.WEB_LLM_CACHED_MODEL_KEY, oldModel);
		setWebModelStatus({ phase: "ready", progress: 1, model: oldModel });
		startWebModelSpy.mockClear();
		evictSpy.mockRejectedValueOnce(new Error("cache storage failure"));

		render(<SettingsTab />);
		gotoBrainTab();
		const select2 = document.getElementById("model-select") as HTMLSelectElement;
		fireEvent.change(select2, { target: { value: newModel } });
		fireEvent.click(screen.getByTestId("web-model-switch-confirm-btn"));

		await waitFor(() => {
			expect(document.body.textContent).toContain("설정을 저장하지 못했습니다");
		});
		expect(select2.value).toBe(oldModel);
		expect(startWebModelSpy).not.toHaveBeenCalled();
		expect(localStorage.getItem(webllmModel.WEB_LLM_MODEL_PREF_KEY)).toBe(oldModel);
	});

	it("Finding #3: treats legacy Qwen3-4B-* pref as previous model, warns, and evicts legacy cache on confirm", async () => {
		registerWebLlmProvider();
		const legacyModel = "Qwen3-4B-q4f16_1-MLC";
		const newModel = "gemma3-1b-it-q4f16_1-MLC";
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: legacyModel,
				llmRoles: { main: { provider: "webllm", model: legacyModel } },
			}),
		);
		localStorage.setItem(webllmModel.WEB_LLM_MODEL_PREF_KEY, legacyModel);
		// No WEB_LLM_CACHED_MODEL_KEY yet (existing user upgrading from Wave 4)
		setWebModelStatus({ phase: "checking", progress: 0, model: webllmModel.WEB_LLM_MODEL_ID });

		const evictSpy = vi
			.spyOn(webllmModel, "evictWebLlmModelCache")
			.mockResolvedValue({ deletedViaWebLlm: true, deletedCacheEntries: 1 });

		render(<SettingsTab />);
		gotoBrainTab();
		const select = document.getElementById("model-select") as HTMLSelectElement;
		fireEvent.change(select, { target: { value: newModel } });

		const confirmBox = screen.getByTestId("web-model-switch-confirm");
		expect(confirmBox.textContent).toContain("Qwen3 4B (4bit f16)");
		expect(confirmBox.textContent).toContain("Gemma 3 1B (4bit f16)");

		fireEvent.click(screen.getByTestId("web-model-switch-confirm-btn"));
		await waitFor(() => expect(evictSpy).toHaveBeenCalledWith(legacyModel));
		await waitFor(() =>
			expect(startWebModelSpy).toHaveBeenCalledWith(
				expect.objectContaining({ preferredModel: newModel }),
			),
		);
	});

	it("Finding #4: writes WEB_LLM_CACHED_MODEL_KEY when setWebModelStatus reaches ready even without SettingsTab mounted", () => {
		expect(localStorage.getItem(webllmModel.WEB_LLM_CACHED_MODEL_KEY)).toBeNull();
		setWebModelStatus({
			phase: "ready",
			progress: 1,
			model: "Qwen3.5-4B-q4f32_1-MLC",
		});
		expect(localStorage.getItem(webllmModel.WEB_LLM_CACHED_MODEL_KEY)).toBe(
			"Qwen3.5-4B-q4f32_1-MLC",
		);
	});

	it("requires @mlc-ai/web-llm >= 0.2.89 with all WEB_LLM_MODEL_IDS in prebuiltAppConfig and safe long-prompt (>= 200,000 chars) handling", () => {
		const parseSemver = (raw: string): [number, number, number] => {
			const cleaned = raw.trim().replace(/^[~^>=<\s]+/, "");
			const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)/);
			if (!match) {
				throw new Error(`Invalid semver version: ${raw}`);
			}
			return [Number(match[1]), Number(match[2]), Number(match[3])];
		};
		const isAtLeast = (
			actual: [number, number, number],
			min: [number, number, number],
		): boolean => {
			for (let i = 0; i < 3; i++) {
				if (actual[i] !== min[i]) return actual[i] > min[i];
			}
			return true;
		};

		const shellPkgPath = resolve(process.cwd(), "package.json");
		const shellPkg = JSON.parse(readFileSync(shellPkgPath, "utf8")) as {
			dependencies?: Record<string, string>;
		};
		const declaredVersion = shellPkg.dependencies?.["@mlc-ai/web-llm"];
		expect(declaredVersion).toBeTruthy();
		expect(isAtLeast(parseSemver(declaredVersion!), [0, 2, 89])).toBe(true);

		const require = createRequire(import.meta.url);
		const installedPkgPath = require.resolve("@mlc-ai/web-llm/package.json");
		const installedPkg = JSON.parse(readFileSync(installedPkgPath, "utf8")) as {
			version: string;
		};
		expect(isAtLeast(parseSemver(installedPkg.version), [0, 2, 89])).toBe(true);

		// Verify every configured WebLLM model exists in 0.2.89+ prebuiltAppConfig with model/model_lib
		const prebuiltById = new Map(
			prebuiltAppConfig.model_list.map((entry) => [entry.model_id, entry]),
		);
		for (const modelId of webllmModel.WEB_LLM_MODEL_IDS) {
			const record = prebuiltById.get(modelId);
			expect(record, `${modelId} must exist in prebuiltAppConfig.model_list`).toBeDefined();
			expect(record?.model).toBeTruthy();
			expect(record?.model_lib).toBeTruthy();
		}

		// Verify 0.2.89 long-prompt fix: no unbounded curTokens.push(...encoded) spread
		const webLlmEntryPath = require.resolve("@mlc-ai/web-llm");
		const webLlmBundle = readFileSync(webLlmEntryPath, "utf8");
		expect(webLlmBundle).not.toMatch(/curTokens\.push\(\.\.\.encoded\)/);

		// Verify 200,000+ character prompt passes chat-completion request validation without stack overflow
		const longSystemPrompt = "A".repeat(205_000);
		expect(() =>
			postInitAndCheckFieldsChatCompletion(
				{
					model: webllmModel.WEB_LLM_MODEL_ID,
					stream: true,
					messages: [
						{ role: "system", content: longSystemPrompt },
						{ role: "user", content: "안녕, Qwen3.5 긴 프롬프트 테스트야." },
					],
				},
				webllmModel.WEB_LLM_MODEL_ID,
				ModelType.LLM,
			),
		).not.toThrow();
	});
});
