// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../lib/i18n";
import { LocalBridgeSettingsSection } from "../LocalBridgeSettingsSection";
import {
	fetchLocalBridgeModels,
	loadLocalBridgeConfig,
	normalizeLoopbackEndpointInput,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
	clearLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
import {
	localizeBridgeError,
	sanitizeBridgeErrorDetails,
} from "../../lib/web-runtime/local-bridge-error-i18n";
import en from "../../lib/locales/en";
import ko from "../../lib/locales/ko";
import ja from "../../lib/locales/ja";
import zh from "../../lib/locales/zh";
import es from "../../lib/locales/es";
import fr from "../../lib/locales/fr";
import de from "../../lib/locales/de";
import pt from "../../lib/locales/pt";
import ru from "../../lib/locales/ru";
import viLocale from "../../lib/locales/vi";
import idLocale from "../../lib/locales/id";
import ar from "../../lib/locales/ar";
import hi from "../../lib/locales/hi";
import bn from "../../lib/locales/bn";

const MOCK_CATALOG = {
	catalogVersion: "2026.12.23",
	recommendedTier: "12_16gb" as const,
	recommendedModelId: "qwen3-14b-q4",
	models: [
		{
			id: "qwen3-8b-q4",
			alias: "qwen3:8b",
			label: "Qwen 3 8B",
			tier: "8gb_fallback" as const,
			defaultForTier: true,
			minFreeVramMb: 5500,
			minTotalVramMb: 8192,
			minSystemRamGb: 16,
			numCtx: 8192,
			summary: "Fast 8GB fallback model",
			installed: true,
			totalBytes: 5 * 1024 ** 3,
		},
		{
			id: "gemma3-4b-q4",
			alias: "gemma3:4b",
			label: "Gemma 3 4B",
			tier: "8gb_fallback" as const,
			minFreeVramMb: 3500,
			minTotalVramMb: 6144,
			minSystemRamGb: 8,
			multimodal: true,
			numCtx: 8192,
			summary: "Compact multimodal 8GB model",
			installed: false,
			totalBytes: 3 * 1024 ** 3,
		},
		{
			id: "qwen3-14b-q4",
			alias: "qwen3:14b",
			label: "Qwen 3 14B",
			tier: "12_16gb" as const,
			defaultForTier: true,
			minFreeVramMb: 10000,
			minTotalVramMb: 12288,
			minSystemRamGb: 16,
			speculativeDflash: true,
			numCtx: 16384,
			summary: "Balanced 16GB model",
			installed: false,
			totalBytes: 9 * 1024 ** 3,
		},
		{
			id: "qwen3-32b-q4",
			alias: "qwen3:32b",
			label: "Qwen 3 32B",
			tier: "24gb_plus" as const,
			defaultForTier: true,
			minFreeVramMb: 20000,
			minTotalVramMb: 24576,
			minSystemRamGb: 32,
			numCtx: 32768,
			summary: "High-capacity 24GB+ model",
			installed: false,
			totalBytes: 19 * 1024 ** 3,
		},
	],
};

function jsonRes(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("LocalBridgeSettingsSection Managed Local LLM & Zero-Friction UX", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:41999",
			adapter: "local-openai",
			persistToken: true,
		});
		setLocalBridgeToken("test-token", true, "http|http://127.0.0.1:41999");
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	it("renders N models per tier, starts a model, polls downloading -> ready, auto-binds endpoint/model, and stops cleanly", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let phase: "idle" | "downloading" | "ready" = "idle";
		let statusPolls = 0;

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/health") || url.endsWith("/v1/health")) {
				return jsonRes({ ok: true, version: "2.0.0" });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({ gpus: [], gpuCount: 0, voiceEngine: { reachable: false, ttsReady: false, url: "" } });
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({
					adapters: [{ id: "local-openai", available: true, displayName: "Local OpenAI" }],
				});
			}
			if (url.includes("/v1/models")) {
				return jsonRes({
					source: phase === "ready" ? "live" : "fallback",
					models: phase === "ready" ? [{ id: "qwen3:14b", label: "qwen3:14b" }] : [],
				});
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(MOCK_CATALOG);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				statusPolls += 1;
				if (phase === "downloading" && statusPolls >= 2) {
					phase = "ready";
				}
				return jsonRes({
					phase,
					activeModelId: phase === "idle" ? null : "qwen3-14b-q4",
					activeAlias: phase === "idle" ? null : "qwen3:14b",
					endpoint: phase === "ready" ? "http://127.0.0.1:18080/v1" : null,
					port: phase === "ready" ? 18080 : null,
					gpuIndex: null,
					pid: phase === "ready" ? 12345 : null,
					downloadProgress:
						phase === "downloading"
							? { artifact: "qwen3-14b.gguf", bytesDownloaded: 450, totalBytes: 1000, percent: 45 }
							: null,
					lastError: null,
				});
			}
			if (url.endsWith("/v1/local-llm/managed/start") && init?.method === "POST") {
				phase = "downloading";
				statusPolls = 0;
				return jsonRes({
					status: {
						phase: "downloading",
						activeModelId: "qwen3-14b-q4",
						activeAlias: "qwen3:14b",
						endpoint: null,
						port: null,
						gpuIndex: null,
						pid: null,
						downloadProgress: {
							artifact: "qwen3-14b.gguf",
							bytesDownloaded: 100,
							totalBytes: 1000,
							percent: 10,
						},
						lastError: null,
					},
				});
			}
			if (url.endsWith("/v1/local-llm/managed/stop") && init?.method === "POST") {
				phase = "idle";
				return jsonRes({
					status: {
						phase: "idle",
						activeModelId: null,
						activeAlias: null,
						endpoint: null,
						port: null,
						gpuIndex: null,
						pid: null,
						downloadProgress: null,
						lastError: null,
					},
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-llm-panel")).toBeTruthy();
		});

		// Header is decluttered: no Ollama mention, no catalogVersion date suffix, no refresh button in header
		const panelText = screen.getByTestId("local-bridge-managed-llm-panel").textContent ?? "";
		expect(panelText).toMatch(/Local AI Models|내 PC AI 모델/);
		expect(panelText).not.toMatch(/ollama/i);
		expect(panelText).not.toContain("2026.12.23");
		expect(screen.getByTestId("local-bridge-connected-pill")).toBeTruthy();
		expect(
			(screen.getByTestId("local-bridge-hardware-panel") as HTMLDetailsElement).open,
		).toBe(false);

		// Default recommended tier (12_16gb) shows qwen3-14b-q4 without verbose summary paragraph
		const modelRow = screen.getByTestId("local-bridge-managed-model-qwen3-14b-q4");
		expect(modelRow).toBeTruthy();
		expect(modelRow.textContent).not.toContain("Balanced 16GB model");
		expect(modelRow.getAttribute("title")).toBe("Balanced 16GB model");

		// Switch to 8gb_fallback tier: shows all N=2 models
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-8gb_fallback"));
		expect(screen.getByTestId("local-bridge-managed-model-qwen3-8b-q4")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-managed-model-gemma3-4b-q4")).toBeTruthy();

		// Switch back to 12_16gb and click Download & Start
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-12_16gb"));
		await act(async () => {
			fireEvent.click(screen.getByTestId("local-bridge-managed-start-qwen3-14b-q4"));
		});

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-status").textContent).toContain("10%");
		});

		// Advance timers for polling -> downloading (45%) -> ready
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2100);
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2100);
		});

		await waitFor(() => {
			const readyBanner = screen.getByTestId("local-bridge-managed-status").textContent ?? "";
			expect(readyBanner).toContain("qwen3:14b");
			expect(readyBanner).not.toContain("http://127.0.0.1:18080/v1");
		});

		// Auto-bound endpoint & model in config
		const saved = loadLocalBridgeConfig();
		expect(saved.endpoint).toBe("http://127.0.0.1:18080/v1");
		expect(saved.model).toBe("qwen3:14b");

		// Stop cleans up
		await act(async () => {
			fireEvent.click(screen.getByTestId("local-bridge-managed-stop-btn"));
		});
		await waitFor(() => {
			expect(screen.queryByTestId("local-bridge-managed-status")).toBeNull();
		});
	});

	it("hides managed panel gracefully when older bridge returns 404", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({ gpus: [], gpuCount: 0, voiceEngine: { reachable: false, ttsReady: false, url: "" } });
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: [] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({
					adapters: [{ id: "local-openai", available: true, displayName: "Local OpenAI" }],
				});
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ models: [] });
			}
			if (url.includes("/v1/local-llm/managed/")) {
				return jsonRes({ error: "not_found" }, 404);
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-local-openai-empty-hint")).toBeTruthy();
		});
		expect(screen.queryByTestId("local-bridge-managed-llm-panel")).toBeNull();
	});

	it("does not render static fallback presets for local-openai when live models are empty, and re-fetches /v1/models on Probe", async () => {
		let modelsCallCount = 0;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/health") || url.endsWith("/v1/health")) {
				return jsonRes({ ok: true, version: "2.0.0", adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({ gpus: [], gpuCount: 0, voiceEngine: { reachable: false, ttsReady: false, url: "" } });
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: [] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({
					adapters: [{ id: "local-openai", available: true, displayName: "Local OpenAI" }],
				});
			}
			if (url.includes("/v1/models")) {
				modelsCallCount += 1;
				if (modelsCallCount === 1) {
					return jsonRes({ source: "fallback", models: [] });
				}
				return jsonRes({ source: "live", models: [{ id: "qwen2.5-coder:7b", label: "qwen2.5-coder:7b" }] });
			}
			if (url.includes("/v1/local-llm/managed/")) {
				return jsonRes({}, 404);
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-local-openai-empty-hint")).toBeTruthy();
		});

		const selectEl = screen.getByTestId("local-bridge-model") as HTMLSelectElement;
		const initialOptionValues = Array.from(selectEl.options).map((o) => o.value);
		expect(initialOptionValues).not.toContain("Inkling-2-Mini-Uncensored");
		expect(initialOptionValues).not.toContain("llama3.3");
		expect(initialOptionValues).toEqual(["", "__custom__"]);

		// Clicking Probe immediately refreshes /v1/models without page reload
		await act(async () => {
			fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
		});

		await waitFor(() => {
			const updatedValues = Array.from(
				(screen.getByTestId("local-bridge-model") as HTMLSelectElement).options,
			).map((o) => o.value);
			expect(updatedValues).toContain("qwen2.5-coder:7b");
		});
		expect(screen.queryByTestId("local-bridge-local-openai-empty-hint")).toBeNull();
	});

	it("normalizes bare loopback endpoint URLs on blur and in fetchLocalBridgeModels", async () => {
		expect(normalizeLoopbackEndpointInput("127.0.0.1:11434/v1")).toBe("http://127.0.0.1:11434/v1");
		expect(normalizeLoopbackEndpointInput("localhost:8080/v1")).toBe("http://localhost:8080/v1");
		expect(normalizeLoopbackEndpointInput("[::1]:11434/v1")).toBe("http://[::1]:11434/v1");
		expect(normalizeLoopbackEndpointInput("https://api.openai.com/v1")).toBe("https://api.openai.com/v1");
		expect(normalizeLoopbackEndpointInput("   ")).toBeUndefined();

		const capturedUrls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			capturedUrls.push(url);
			if (url.includes("/v1/models")) {
				return jsonRes({ models: [] });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({ gpus: [], gpuCount: 0, voiceEngine: { reachable: false, ttsReady: false, url: "" } });
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: [] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			return jsonRes({}, 404);
		});

		await fetchLocalBridgeModels("http://127.0.0.1:41999", "local-openai", {
			endpoint: "127.0.0.1:11434/v1",
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		expect(
			capturedUrls.some((u) =>
				u.includes("endpoint=http%3A%2F%2F127.0.0.1%3A11434%2Fv1"),
			),
		).toBe(true);

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);
		const endpointInput = screen.getByTestId("local-bridge-endpoint") as HTMLInputElement;
		fireEvent.change(endpointInput, { target: { value: "127.0.0.1:11434/v1" } });
		fireEvent.blur(endpointInput);

		await waitFor(() => {
			expect(loadLocalBridgeConfig().endpoint).toBe("http://127.0.0.1:11434/v1");
		});
	});

	it("normalizes live nested naia-bridge v2 catalog & status payloads, GPU picker passes gpuIndex, and lastError object renders safely", async () => {
		let startBody: Record<string, unknown> | null = null;
		let statusCall = 0;

		const nestedCatalog = {
			catalogVersion: "2026.12.23-live",
			recommendedTier: "24gb_plus",
			recommendedModelId: "qwen3-32b-q4",
			detectedGpus: [
				{ index: 0, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 8396, memoryUsedMb: 16180 },
				{ index: 1, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 20500, memoryUsedMb: 4076 },
			],
			models: [
				{
					spec: {
						id: "qwen3-32b-q4",
						alias: "qwen3:32b",
						label: "Qwen 3 32B",
						tier: "24gb_plus",
						defaultForTier: true,
						minFreeVramMb: 20000,
						minTotalVramMb: 24576,
						minSystemRamGb: 32,
						numCtx: 32768,
						summary: "Live 24GB+ model",
						artifacts: [{ expectedBytes: 18 * 1024 ** 3 }],
					},
					installed: false,
					missingArtifacts: ["qwen3-32b.gguf"],
					totalBytesOnDisk: 0,
					fitsGpu: false,
					gpuWarning: "Free VRAM 8.2 GB is below 19.5 GB required on GPU 0",
				},
				{
					spec: {
						id: "qwen3-14b-q4",
						alias: "qwen3:14b",
						label: "Qwen 3 14B",
						tier: "12_16gb",
						defaultForTier: true,
						minFreeVramMb: 10000,
						minTotalVramMb: 12288,
						minSystemRamGb: 16,
						numCtx: 16384,
						summary: "Live 16GB model",
						artifacts: [{ expectedBytes: 9 * 1024 ** 3 }],
					},
					installed: true,
					missingArtifacts: [],
					totalBytesOnDisk: 9 * 1024 ** 3,
					fitsGpu: true,
					gpuWarning: null,
				},
				{
					spec: {
						id: "qwen3-8b-q4",
						alias: "qwen3:8b",
						label: "Qwen 3 8B",
						tier: "8gb_fallback",
						defaultForTier: true,
						minFreeVramMb: 5500,
						minTotalVramMb: 8192,
						minSystemRamGb: 16,
						numCtx: 8192,
						summary: "Live 8GB model",
						artifacts: [{ expectedBytes: 5 * 1024 ** 3 }],
					},
					installed: true,
					missingArtifacts: [],
					totalBytesOnDisk: 5 * 1024 ** 3,
					fitsGpu: true,
					gpuWarning: null,
				},
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/health") || url.endsWith("/v1/health")) {
				return jsonRes({ ok: true, version: "2.0.0" });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: nestedCatalog.detectedGpus,
					gpuCount: 2,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({
					adapters: [{ id: "local-openai", available: true, displayName: "Local OpenAI" }],
				});
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "fallback", models: [] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(nestedCatalog);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				statusCall += 1;
				if (statusCall === 1) {
					return jsonRes({
						ok: true,
						status: {
							phase: "error",
							activeModelId: "qwen3-32b-q4",
							activeAlias: "qwen3:32b",
							endpoint: null,
							port: null,
							gpuIndex: 0,
							pid: null,
							downloadProgress: null,
							lastError: { code: "VRAM_OOM", message: "Insufficient VRAM on GPU 0" },
						},
					});
				}
				return jsonRes({
					ok: true,
					status: {
						phase: "downloading",
						activeModelId: "qwen3-32b-q4",
						activeAlias: "qwen3:32b",
						endpoint: null,
						port: null,
						gpuIndex: 1,
						pid: null,
						downloadProgress: {
							filename: "qwen3-32b.gguf",
							downloadedBytes: 5 * 1024 ** 3,
							totalBytes: 18 * 1024 ** 3,
							percent: 28,
							bytesPerSec: 120 * 1024 ** 2,
							etaSec: 108,
						},
						lastError: null,
					},
				});
			}
			if (url.endsWith("/v1/local-llm/managed/start") && init?.method === "POST") {
				startBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
				return jsonRes({
					ok: true,
					status: {
						phase: "downloading",
						activeModelId: "qwen3-32b-q4",
						activeAlias: "qwen3:32b",
						endpoint: null,
						port: null,
						gpuIndex: 1,
						pid: null,
						downloadProgress: {
							filename: "qwen3-32b.gguf",
							downloadedBytes: 5 * 1024 ** 3,
							totalBytes: 18 * 1024 ** 3,
							percent: 28,
							bytesPerSec: 120 * 1024 ** 2,
							etaSec: 108,
						},
						lastError: null,
					},
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-llm-panel")).toBeTruthy();
		});

		// Friendly error message rendered (no raw stack trace on main screen) + 16GB fallback button
		const statusEl = screen.getByTestId("local-bridge-managed-status");
		expect(statusEl.textContent).toMatch(/Could not load the model|모델을 불러오지 못했어요/);
		expect(screen.getByTestId("local-bridge-managed-try-16gb-btn")).toBeTruthy();

		// All 3 tiers render unwrapped nested models
		const card32b = screen.getByTestId("local-bridge-managed-model-qwen3-32b-q4");
		expect(card32b).toBeTruthy();
		expect(card32b.textContent).not.toContain("Live 24GB+ model");
		expect(screen.queryByTestId("local-bridge-managed-warning-qwen3-32b-q4")).toBeNull();
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-12_16gb"));
		expect(screen.getByTestId("local-bridge-managed-model-qwen3-14b-q4")).toBeTruthy();
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-8gb_fallback"));
		expect(screen.getByTestId("local-bridge-managed-model-qwen3-8b-q4")).toBeTruthy();

		// Select GPU 1 in managed GPU picker & start 24GB+ model
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-24gb_plus"));
		const gpuSelect = screen.getByTestId("local-bridge-managed-gpu-select") as HTMLSelectElement;
		fireEvent.change(gpuSelect, { target: { value: "1" } });
		expect(loadLocalBridgeConfig().llmGpuIndex).toBe(1);

		await act(async () => {
			fireEvent.click(screen.getByTestId("local-bridge-managed-start-qwen3-32b-q4"));
		});

		expect(startBody).toEqual({ modelId: "qwen3-32b-q4", gpuIndex: 1 });
		const statusText = screen.getByTestId("local-bridge-managed-status").textContent ?? "";
		expect(statusText).toContain("28%");
		expect(statusText).toContain("120.0 MB/s");
		expect(statusText).toContain("ETA 108s");
	});

	it("hides VRAM warning pill when the model is active and ready", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: [{ index: 0, name: "NVIDIA GeForce RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 4000 }],
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "live", models: [{ id: "qwen3:32b", label: "qwen3:32b" }] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes({
					catalogVersion: "2026.12.23",
					recommendedTier: "24gb_plus",
					recommendedModelId: "qwen3-32b-q4",
					models: [
						{
							...MOCK_CATALOG.models[3],
							fitsGpu: false,
							gpuWarning: "Free VRAM 4.0 GB is below 19.5 GB required on GPU 0",
						},
					],
				});
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "ready",
					activeModelId: "qwen3-32b-q4",
					activeAlias: "qwen3:32b",
					endpoint: "http://127.0.0.1:18080/v1",
					port: 18080,
					gpuIndex: 0,
					pid: 12345,
					downloadProgress: null,
					lastError: null,
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);
		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-model-qwen3-32b-q4")).toBeTruthy();
		});
		expect(screen.queryByTestId("local-bridge-managed-warning-qwen3-32b-q4")).toBeNull();
		// Running card shows single Stop button (no redundant disabled Running button)
		expect(screen.getByTestId("local-bridge-managed-stop-qwen3-32b-q4")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-managed-start-qwen3-32b-q4")).toBeNull();
	});

	it("disables oversized GPU tiers, auto-selects highest fitting tier, and updates on GPU switch", async () => {
		const catalog = {
			catalogVersion: "2026.12.23",
			recommendedTier: "24gb_plus" as const,
			recommendedModelId: "qwen3-32b-q4",
			detectedGpus: [
				{ index: 0, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 8364, memoryUsedMb: 16212 },
				{ index: 1, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 15400, memoryUsedMb: 9176 },
			],
			models: [
				{
					...MOCK_CATALOG.models[3],
					minFreeVramMb: 18500,
				},
				{
					...MOCK_CATALOG.models[2],
					minFreeVramMb: 10000,
				},
				{
					...MOCK_CATALOG.models[0],
					minFreeVramMb: 5500,
				},
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: catalog.detectedGpus,
					gpuCount: 2,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "fallback", models: [] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(catalog);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "idle",
					activeModelId: null,
					activeAlias: null,
					endpoint: null,
					port: null,
					gpuIndex: null,
					pid: null,
					downloadProgress: null,
					lastError: null,
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection viewMode="brain-only" fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-llm-panel")).toBeTruthy();
		});

		// No "Manage bridge connection in General tab" button in brain-only view
		expect(screen.queryByTestId("local-bridge-open-general-btn")).toBeNull();
		// Disconnect button lives inside collapsed Advanced details
		expect(screen.getByTestId("local-bridge-brain-revoke-btn")).toBeTruthy();

		// GPU 1 (15400 MiB free < 18500 MiB): 24 GB+ is disabled, 16 GB auto-selected and enabled
		const tier24 = screen.getByTestId("local-bridge-managed-tier-24gb_plus") as HTMLButtonElement;
		const tier16 = screen.getByTestId("local-bridge-managed-tier-12_16gb") as HTMLButtonElement;
		const tier8 = screen.getByTestId("local-bridge-managed-tier-8gb_fallback") as HTMLButtonElement;
		expect(tier24.disabled).toBe(true);
		expect(tier24.getAttribute("aria-disabled")).toBe("true");
		expect(tier16.disabled).toBe(false);
		expect(tier16.getAttribute("aria-selected")).toBe("true");
		expect(tier8.disabled).toBe(false);
		expect(
			(screen.getByTestId("local-bridge-managed-start-qwen3-14b-q4") as HTMLButtonElement).disabled,
		).toBe(false);

		// Switch GPU dropdown to GPU 0 (8364 MiB free): both 24 GB+ and 16 GB disable, auto-switches to 8 GB
		const gpuSelect = screen.getByTestId("local-bridge-managed-gpu-select") as HTMLSelectElement;
		fireEvent.change(gpuSelect, { target: { value: "0" } });

		await waitFor(() => {
			expect(tier24.disabled).toBe(true);
			expect(tier16.disabled).toBe(true);
			expect(tier8.disabled).toBe(false);
			expect(tier8.getAttribute("aria-selected")).toBe("true");
		});
		expect(
			(screen.getByTestId("local-bridge-managed-start-qwen3-8b-q4") as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it("compensates effectiveFreeVramMb for currently running model on the same GPU so sibling 16 GB models stay enabled", async () => {
		const catalog = {
			catalogVersion: "2026.12.23",
			recommendedTier: "12_16gb" as const,
			recommendedModelId: "qwen3-14b-q4",
			detectedGpus: [
				{ index: 1, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 2700, memoryUsedMb: 21876 },
			],
			models: [
				{
					...MOCK_CATALOG.models[2],
					minFreeVramMb: 10000,
				},
				{
					id: "gemma3-12b-q4",
					alias: "gemma3:12b",
					label: "Gemma 3 12B",
					tier: "12_16gb" as const,
					minFreeVramMb: 9500,
					minTotalVramMb: 12288,
					minSystemRamGb: 16,
					numCtx: 16384,
					summary: "Sibling 16GB model",
					installed: true,
					totalBytes: 8 * 1024 ** 3,
				},
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: catalog.detectedGpus,
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "live", models: [{ id: "qwen3:14b", label: "qwen3:14b" }] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(catalog);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "ready",
					activeModelId: "qwen3-14b-q4",
					activeAlias: "qwen3:14b",
					endpoint: "http://127.0.0.1:18080/v1",
					port: 18080,
					gpuIndex: 1,
					pid: 4321,
					downloadProgress: null,
					lastError: null,
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection viewMode="brain-only" fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-model-gemma3-12b-q4")).toBeTruthy();
		});

		// 2700 free + 10000 active model minFreeVramMb = 12700 >= 9500 -> sibling 16GB model stays enabled!
		expect(
			(screen.getByTestId("local-bridge-managed-tier-12_16gb") as HTMLButtonElement).disabled,
		).toBe(false);
		expect(
			(screen.getByTestId("local-bridge-managed-start-gemma3-12b-q4") as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it("localizeBridgeError maps technical errors cleanly across ko, en, and ja without leaking paths or stack traces", () => {
		const tables = [
			{ locale: "ko", dict: ko },
			{ locale: "en", dict: en },
			{ locale: "ja", dict: ja },
		] as const;

		const rawSamples = [
			"llama-server failed to load model: CUDA error: out of memory at /home/alice/models/qwen.gguf\n    at Object.start (/home/alice/bridge/server.js:42:9)",
			"ECONNREFUSED 127.0.0.1:3940 Failed to fetch",
			"HTTP 401 unauthorized: invalid_token",
			"invalid_code",
			"pairing code expired",
			"unknown_model: foo-bar",
			"download_failed: sha256 mismatch at /home/alice/.cache/naia/x.gguf",
			"cancelled by user",
			"request timeout after 30000ms",
			"HTTP 503 service_unavailable",
		];

		for (const { dict } of tables) {
			const table = dict as Record<string, string>;
			const tMock = (key: string) => table[key] ?? key;
			for (const raw of rawSamples) {
				const msg = localizeBridgeError(raw, tMock as Parameters<typeof localizeBridgeError>[1]);
				expect(msg.length).toBeGreaterThan(0);
				expect(msg).not.toContain("/home/");
				expect(msg).not.toContain("at Object.start");
				expect(msg).not.toContain("ECONNREFUSED");
				expect(msg).not.toContain("invalid_code");
			}
			const tBridge = tMock as Parameters<typeof localizeBridgeError>[1];
			expect(localizeBridgeError(rawSamples[0], tBridge)).toBe(dict["localBridge.managedErrorOom"]);
			expect(localizeBridgeError(rawSamples[1], tBridge)).toBe(dict["localBridge.bridgeErrorConnection"]);
			expect(localizeBridgeError(rawSamples[3], tBridge)).toBe(dict["localBridge.bridgeErrorPairInvalid"]);
		}

		const sanitized = sanitizeBridgeErrorDetails(rawSamples[0]);
		expect(sanitized).not.toContain("/home/alice");
		expect(sanitized).not.toContain("at Object.start");
	});

	it("shows immediate Stopping state on stop click and refreshes hardware & catalog immediately and after 1500ms", async () => {
		let resolveStop: ((v: Response) => void) | null = null;
		let hardwareCalls = 0;
		let catalogCalls = 0;

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/health") || url.endsWith("/v1/health")) {
				return jsonRes({ ok: true, version: "2.0.0" });
			}
			if (url.endsWith("/v1/hardware")) {
				hardwareCalls += 1;
				return jsonRes({
					gpus: [{ index: 0, name: "NVIDIA GeForce RTX 4090", memoryTotalMb: 24576, memoryFreeMb: hardwareCalls >= 2 ? 23000 : 4000 }],
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "live", models: [{ id: "qwen3:14b", label: "qwen3:14b" }] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				catalogCalls += 1;
				return jsonRes(MOCK_CATALOG);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "ready",
					activeModelId: "qwen3-14b-q4",
					activeAlias: "qwen3:14b",
					endpoint: "http://127.0.0.1:18080/v1",
					port: 18080,
					gpuIndex: 0,
					pid: 4321,
					downloadProgress: null,
					lastError: null,
				});
			}
			if (url.endsWith("/v1/local-llm/managed/stop") && init?.method === "POST") {
				return new Promise<Response>((resolve) => {
					resolveStop = resolve;
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection viewMode="brain-only" fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-stop-qwen3-14b-q4")).toBeTruthy();
		});

		const baselineHw = hardwareCalls;
		const baselineCat = catalogCalls;
		vi.useFakeTimers();
		try {
			const stopBtn = screen.getByTestId("local-bridge-managed-stop-qwen3-14b-q4") as HTMLButtonElement;
			act(() => {
				fireEvent.click(stopBtn);
			});

			// Immediate Stopping state before POST /stop resolves
			expect(screen.getByTestId("local-bridge-managed-status").textContent).toMatch(/Stopping…|중지 중…/);
			expect(stopBtn.disabled).toBe(true);
			expect(stopBtn.textContent).toMatch(/Stopping…|중지 중…/);

			await act(async () => {
				resolveStop?.(jsonRes({
					ok: true,
					status: {
						phase: "idle",
						activeModelId: null,
						activeAlias: null,
						endpoint: null,
						port: null,
						gpuIndex: null,
						pid: null,
						downloadProgress: null,
						lastError: null,
					},
				}));
				await Promise.resolve();
			});

			// Immediate post-stop refresh
			expect(hardwareCalls).toBeGreaterThan(baselineHw);
			expect(catalogCalls).toBeGreaterThan(baselineCat);
			const afterImmediateHw = hardwareCalls;
			const afterImmediateCat = catalogCalls;

			// Delayed 1500ms follow-up refresh
			await act(async () => {
				vi.advanceTimersByTime(1500);
				await Promise.resolve();
			});

			expect(hardwareCalls).toBeGreaterThan(afterImmediateHw);
			expect(catalogCalls).toBeGreaterThan(afterImmediateCat);
		} finally {
			vi.useRealTimers();
		}
	});

	it("compensates active GPU VRAM before picking the highest-free GPU in Auto mode", async () => {
		const catalog = {
			catalogVersion: "2026.12.23",
			recommendedTier: "24gb_plus" as const,
			recommendedModelId: "qwen3-32b-q4",
			detectedGpus: [
				{ index: 0, name: "NVIDIA GeForce RTX 4090", memoryTotalMb: 24576, memoryFreeMb: 2500 },
				{ index: 1, name: "NVIDIA GeForce RTX 4060", memoryTotalMb: 8192, memoryFreeMb: 7000 },
			],
			models: [
				{
					id: "qwen3-32b-q4",
					alias: "qwen3:32b",
					label: "Qwen 3 32B",
					tier: "24gb_plus" as const,
					defaultForTier: true,
					minFreeVramMb: 19500,
					minTotalVramMb: 24576,
					minSystemRamGb: 32,
					numCtx: 16384,
					summary: "Active 24GB+ model on GPU 0",
					installed: true,
					totalBytes: 18 * 1024 ** 3,
				},
				{
					id: "llama3-33b-q4",
					alias: "llama3:33b",
					label: "Llama 3 33B",
					tier: "24gb_plus" as const,
					defaultForTier: false,
					minFreeVramMb: 20000,
					minTotalVramMb: 24576,
					minSystemRamGb: 32,
					numCtx: 16384,
					summary: "Sibling 24GB+ model",
					installed: true,
					totalBytes: 19 * 1024 ** 3,
				},
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: catalog.detectedGpus,
					gpuCount: 2,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "live", models: [{ id: "qwen3:32b", label: "qwen3:32b" }] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(catalog);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "ready",
					activeModelId: "qwen3-32b-q4",
					activeAlias: "qwen3:32b",
					endpoint: "http://127.0.0.1:18080/v1",
					port: 18080,
					gpuIndex: 0,
					pid: 4321,
					downloadProgress: null,
					lastError: null,
				});
			}
			return jsonRes({}, 404);
		});

		render(<LocalBridgeSettingsSection viewMode="brain-only" fetchImpl={fetchMock as unknown as typeof fetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-model-llama3-33b-q4")).toBeTruthy();
		});

		// GPU 0 (2500 + 19500 = 22000 MB) must beat GPU 1 (7000 MB) in Auto mode -> sibling 20000 MB model stays enabled!
		expect(
			(screen.getByTestId("local-bridge-managed-start-llama3-33b-q4") as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it("renders Delete button only for installed non-active models, confirms, calls /delete, refreshes catalog, and handles unsupported 404", async () => {
		let deleted = false;
		let returnUnsupported = false;
		const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/health") || url.endsWith("/v1/health")) {
				return jsonRes({ ok: true, version: "2.0.0" });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: [{ index: 0, name: "NVIDIA GeForce RTX 4090", memoryTotalMb: 24576, memoryFreeMb: 22000 }],
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "live", models: [{ id: "qwen3:14b", label: "qwen3:14b" }] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes({
					...MOCK_CATALOG,
					models: MOCK_CATALOG.models.map((m) =>
						m.id === "qwen3-8b-q4" ? { ...m, installed: !deleted } : m,
					),
				});
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "ready",
					activeModelId: "qwen3-14b-q4",
					activeAlias: "qwen3:14b",
					endpoint: "http://127.0.0.1:18080/v1",
					port: 18080,
					gpuIndex: 0,
					pid: 4321,
					downloadProgress: null,
					lastError: null,
				});
			}
			if (url.endsWith("/v1/local-llm/managed/delete") && init?.method === "POST") {
				if (returnUnsupported) {
					return new Response("Not Found", { status: 404 });
				}
				deleted = true;
				return jsonRes({ ok: true, deletedFiles: ["qwen3-8b.gguf"], freedBytes: 5 * 1024 ** 3 });
			}
			return jsonRes({}, 404);
		});

		try {
			render(<LocalBridgeSettingsSection viewMode="brain-only" fetchImpl={fetchMock as unknown as typeof fetch} />);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-managed-stop-qwen3-14b-q4")).toBeTruthy();
			});

			// Active model (qwen3-14b-q4) must NOT show Delete button
			expect(screen.queryByTestId("local-bridge-managed-delete-qwen3-14b-q4")).toBeNull();

			// Switch to 8GB tier where qwen3-8b-q4 is installed & inactive
			fireEvent.click(screen.getByTestId("local-bridge-managed-tier-8gb_fallback"));
			expect(screen.getByTestId("local-bridge-managed-delete-qwen3-8b-q4")).toBeTruthy();

			// First test unsupported 404 fallback notice
			returnUnsupported = true;
			await act(async () => {
				fireEvent.click(screen.getByTestId("local-bridge-managed-delete-qwen3-8b-q4"));
			});
			expect(confirmSpy).toHaveBeenCalled();
			expect(screen.getByTestId("local-bridge-managed-notice").textContent).toMatch(
				/naia-bridge/,
			);

			// Now test successful delete + catalog refresh (Delete button disappears)
			returnUnsupported = false;
			await act(async () => {
				fireEvent.click(screen.getByTestId("local-bridge-managed-delete-qwen3-8b-q4"));
			});
			await waitFor(() => {
				expect(screen.queryByTestId("local-bridge-managed-delete-qwen3-8b-q4")).toBeNull();
			});
		} finally {
			confirmSpy.mockRestore();
		}
	});

	it("includes all new localBridge keys and managedStopping across all 14 locales", () => {
		const locales = [
			{ name: "ko", dict: ko },
			{ name: "en", dict: en },
			{ name: "ja", dict: ja },
			{ name: "zh", dict: zh },
			{ name: "es", dict: es },
			{ name: "fr", dict: fr },
			{ name: "de", dict: de },
			{ name: "pt", dict: pt },
			{ name: "ru", dict: ru },
			{ name: "vi", dict: viLocale },
			{ name: "id", dict: idLocale },
			{ name: "ar", dict: ar },
			{ name: "hi", dict: hi },
			{ name: "bn", dict: bn },
		];
		const requiredKeys = [
			"localBridge.managedStopping",
			"localBridge.managedDelete",
			"localBridge.managedDeleting",
			"localBridge.managedDeleteConfirm",
			"localBridge.managedDeleteUnsupported",
			"localBridge.managedRefreshGpu",
			"localBridge.bridgeErrorModelInUse",
			"localBridge.unreachablePill",
			"localBridge.checkingPill",
		] as const;

		for (const { name, dict } of locales) {
			const table = dict as Record<string, string>;
			for (const key of requiredKeys) {
				expect(table[key], `${name} missing ${key}`).toBeTruthy();
			}
			expect(table["localBridge.managedDeleteConfirm"]).toContain("{label}");
		}
	});

	it("keeps 24gb_plus tab selected and badged recommended when a 24gb_plus model is active/starting/downloading on GPU 1 even if raw recommendedTier is 8gb_fallback", async () => {
		for (const phase of ["ready", "starting", "downloading"] as const) {
			cleanup();
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/hardware")) {
					return jsonRes({
						gpus: [
							{ index: 0, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: 8200 },
							{ index: 1, name: "RTX 3090", memoryTotalMb: 24576, memoryFreeMb: phase === "ready" ? 2100 : 22500 },
						],
						gpuCount: 2,
						voiceEngine: { reachable: false, ttsReady: false, url: "" },
					});
				}
				if (url.endsWith("/v1/capabilities")) {
					return jsonRes({ capabilities: ["local_llm"] });
				}
				if (url.endsWith("/v1/adapters")) {
					return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
				}
				if (url.includes("/v1/models")) {
					return jsonRes({ models: [] });
				}
				if (url.endsWith("/v1/local-llm/managed/catalog")) {
					return jsonRes({
						...MOCK_CATALOG,
						recommendedTier: "8gb_fallback",
						recommendedModelId: "qwen3-8b-q4",
					});
				}
				if (url.endsWith("/v1/local-llm/managed/status")) {
					return jsonRes({
						phase,
						activeModelId: "qwen3-32b-q4",
						activeAlias: "qwen3:32b",
						gpuIndex: 1,
						...(phase === "downloading"
							? { downloadProgress: { percent: 42, downloadedBytes: 420, totalBytes: 1000 } }
							: {}),
					});
				}
				return jsonRes({});
			});

			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:41999",
				adapter: "local-openai",
				persistToken: true,
				llmGpuIndex: 1,
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="brain-only"
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				const tab24 = screen.getByTestId("local-bridge-managed-tier-24gb_plus");
				expect(tab24.getAttribute("aria-selected")).toBe("true");
				expect(tab24.hasAttribute("disabled")).toBe(false);
				expect(tab24.textContent).toContain("Recommended");
				const tab8 = screen.getByTestId("local-bridge-managed-tier-8gb_fallback");
				expect(tab8.getAttribute("aria-selected")).toBe("false");
			});
		}
	});

	it("does not render duplicate local-bridge-managed-notice in viewMode='full'", async () => {
		let returnUnsupported = false;
		const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
		try {
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith("/v1/hardware")) {
					return jsonRes({ gpus: [], gpuCount: 0, voiceEngine: { reachable: false, ttsReady: false, url: "" } });
				}
				if (url.endsWith("/v1/capabilities")) {
					return jsonRes({ capabilities: ["local_llm"] });
				}
				if (url.endsWith("/v1/adapters")) {
					return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
				}
				if (url.includes("/v1/models")) {
					return jsonRes({ models: [] });
				}
				if (url.endsWith("/v1/local-llm/managed/catalog")) {
					return jsonRes(MOCK_CATALOG);
				}
				if (url.endsWith("/v1/local-llm/managed/status")) {
					return jsonRes({ phase: "idle" });
				}
				if (url.endsWith("/v1/local-llm/managed/delete") && init?.method === "POST") {
					return returnUnsupported ? new Response("Not Found", { status: 404 }) : jsonRes({ ok: true });
				}
				return jsonRes({});
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-managed-tier-8gb_fallback")).toBeTruthy();
			});

			fireEvent.click(screen.getByTestId("local-bridge-managed-tier-8gb_fallback"));
			returnUnsupported = true;
			await act(async () => {
				fireEvent.click(screen.getByTestId("local-bridge-managed-delete-qwen3-8b-q4"));
			});

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-pair-status")).toBeTruthy();
			});
			expect(screen.queryByTestId("local-bridge-managed-notice")).toBeNull();
		} finally {
			confirmSpy.mockRestore();
		}
	});

	it("R12 B7: delayed startManagedLocalLlm ready response after unpair does not reactivate bridge or overwrite model", async () => {
		let resolveStart!: (res: Response) => void;
		const startGate = new Promise<Response>((resolve) => {
			resolveStart = resolve;
		});
		const onBridgeActivated = vi.fn();
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: [],
					gpuCount: 0,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ models: [] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(MOCK_CATALOG);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({ phase: "idle" });
			}
			if (url.endsWith("/v1/local-llm/managed/start") && init?.method === "POST") {
				return startGate;
			}
			if (url.endsWith("/v1/pair/revoke") && init?.method === "POST") {
				return jsonRes({ ok: true });
			}
			return jsonRes({});
		});

		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:41999",
			adapter: "local-openai",
			model: "initial-model",
			persistToken: true,
		});
		setLocalBridgeToken("tok_managed_b7", true, "http|http://127.0.0.1:41999");

		render(
			<LocalBridgeSettingsSection
				viewMode="full"
				onBridgeActivated={onBridgeActivated}
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-tier-8gb_fallback")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-8gb_fallback"));
		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-start-qwen3-8b-q4")).toBeTruthy();
		});

		// Start managed model (held in-flight)
		fireEvent.click(screen.getByTestId("local-bridge-managed-start-qwen3-8b-q4"));
		await waitFor(() => {
			expect(
				fetchMock.mock.calls.some(([u]) =>
					String(u).endsWith("/v1/local-llm/managed/start"),
				),
			).toBe(true);
		});

		// Unpair / revoke before start resolves
		fireEvent.click(screen.getByTestId("local-bridge-revoke-btn"));
		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-disconnected-pill")).toBeTruthy();
		});

		// Now resolve the stale managed start with phase="ready"
		resolveStart(
			jsonRes({
				ok: true,
				status: {
					phase: "ready",
					activeModelId: "qwen3-8b-q4",
					activeAlias: "qwen3:8b",
					endpoint: "http://127.0.0.1:41999/v1/local-llm/v1",
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 40));

		// Must NOT reactivate bridge or overwrite model with stale qwen3:8b
		expect(onBridgeActivated).not.toHaveBeenCalled();
		expect(loadLocalBridgeConfig().model).toBe("initial-model");
		expect(screen.getByTestId("local-bridge-disconnected-pill")).toBeTruthy();
	});

	it("R13 B5: stale handleRefreshManagedCatalog cannot overwrite new bridge catalog or busy state", async () => {
		let resolveRefreshA!: (res: Response) => void;
		let refreshCalls = 0;

		const catalogB = {
			...MOCK_CATALOG,
			recommendedTier: "8gb_fallback" as const,
			recommendedModelId: "bridge-b-model",
			models: [
				{
					...MOCK_CATALOG.models[0]!,
					id: "bridge-b-model",
					alias: "bridge-b:8b",
					label: "Bridge B Model",
					tier: "8gb_fallback" as const,
					defaultForTier: true,
				},
			],
		};

		const staleCatalogA = {
			...MOCK_CATALOG,
			recommendedTier: "8gb_fallback" as const,
			recommendedModelId: "stale-bridge-a-model",
			models: [
				{
					...MOCK_CATALOG.models[0]!,
					id: "stale-bridge-a-model",
					alias: "stale-bridge-a:8b",
					label: "Stale Bridge A Model",
					tier: "8gb_fallback" as const,
					defaultForTier: true,
				},
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange") && init?.method === "POST") {
				return jsonRes({
					token: "tok_cat_b",
					tokenId: "tid-b5-2",
					expiresAt: Date.now() + 60_000,
				});
			}
			if (url.includes("/v1/local-llm/managed/catalog?refresh=1")) {
				refreshCalls += 1;
				return new Promise<Response>((resolve) => {
					resolveRefreshA = resolve;
				});
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(url.includes("42002") ? catalogB : MOCK_CATALOG);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({ phase: "idle" });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: [
						{
							index: 0,
							name: "NVIDIA GeForce RTX 4090",
							memoryTotalMb: 24576,
							memoryFreeMb: 20000,
						},
					],
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			return jsonRes({ ok: true, models: [] });
		});

		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:42001",
			adapter: "local-openai",
			persistToken: true,
		});
		setLocalBridgeToken("tok_cat_a", true, "http|http://127.0.0.1:42001");

		render(
			<LocalBridgeSettingsSection
				viewMode="full"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		await waitFor(() => {
			expect(
				screen.getByTestId("local-bridge-managed-refresh-btn"),
			).toBeTruthy();
		});

		// Trigger catalog refresh on Bridge A (held in-flight)
		fireEvent.click(screen.getByTestId("local-bridge-managed-refresh-btn"));
		await waitFor(() => expect(refreshCalls).toBe(1));

		// Switch URL to Bridge B and pair cleanly through the real pairing flow
		fireEvent.change(screen.getByTestId("local-bridge-url"), {
			target: { value: "http://127.0.0.1:42002" },
		});
		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "123456" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

		// Ensure Bridge B's distinct catalog model loads and renders
		await waitFor(() => {
			expect(screen.getByText("Bridge B Model")).toBeTruthy();
		});

		// Resolve stale Bridge A refresh with 404/unsupported and bogus error
		resolveRefreshA(jsonRes({ error: "stale_a_error" }, 404));
		await new Promise((r) => setTimeout(r, 30));

		// Assert all 3 invariants after stale 404 settles:
		// 1. Bridge B's distinct catalog model remains rendered and stale error/model is absent
		expect(screen.getByTestId("local-bridge-managed-model-bridge-b-model")).toBeTruthy();
		expect(screen.getByText("Bridge B Model")).toBeTruthy();
		expect(screen.queryByText(/stale_a_error/)).toBeNull();
		expect(screen.queryByText("Stale Bridge A Model")).toBeNull();
		// 2. Managed LLM section stays supported/rendered
		expect(screen.getByTestId("local-bridge-managed-llm-panel")).toBeTruthy();
		// 3. Refresh button is NOT disabled
		expect(
			screen.getByTestId("local-bridge-managed-refresh-btn"),
		).not.toBeDisabled();

		// Also verify stale catalog payload (200 OK with stale model) cannot overwrite Bridge B
		fireEvent.click(screen.getByTestId("local-bridge-managed-refresh-btn"));
		await waitFor(() => expect(refreshCalls).toBe(2));

		// Re-pair on Bridge B while refresh #2 is in flight so refresh #2 becomes stale
		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "654321" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
		await waitFor(() => {
			expect(screen.getByText("Bridge B Model")).toBeTruthy();
			expect(
				screen.getByTestId("local-bridge-managed-refresh-btn"),
			).not.toBeDisabled();
		});

		resolveRefreshA(jsonRes(staleCatalogA, 200));
		await new Promise((r) => setTimeout(r, 30));

		expect(screen.getByTestId("local-bridge-managed-model-bridge-b-model")).toBeTruthy();
		expect(screen.getByText("Bridge B Model")).toBeTruthy();
		expect(screen.queryByText("Stale Bridge A Model")).toBeNull();
		expect(screen.getByTestId("local-bridge-managed-llm-panel")).toBeTruthy();
		expect(
			screen.getByTestId("local-bridge-managed-refresh-btn"),
		).not.toBeDisabled();
	});

	it("R13 B6: same-target re-pair resets stuck managed busy state and restarts status polling", async () => {
		let resolveStaleStart!: (res: Response) => void;
		let repaired = false;
		let statusPollCount = 0;

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange") && init?.method === "POST") {
				repaired = true;
				return jsonRes({
					token: "tok_repair_gen2",
					tokenId: "tid-b6-2",
					expiresAt: Date.now() + 60_000,
				});
			}
			if (url.endsWith("/v1/local-llm/managed/start") && init?.method === "POST") {
				return new Promise<Response>((resolve) => {
					resolveStaleStart = resolve;
				});
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(MOCK_CATALOG);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				statusPollCount += 1;
				return jsonRes(
					repaired
						? {
								phase: "starting",
								activeModelId: "qwen3-8b-q4",
								activeAlias: "qwen3:8b",
								endpoint: null,
								port: null,
								gpuIndex: 0,
								pid: 9001,
								downloadProgress: null,
								lastError: null,
							}
						: {
								phase: "idle",
								activeModelId: null,
								activeAlias: null,
								endpoint: null,
								port: null,
								gpuIndex: null,
								pid: null,
								downloadProgress: null,
								lastError: null,
							},
				);
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({ adapters: [{ id: "local-openai", available: true }] });
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: [
						{
							index: 0,
							name: "NVIDIA GeForce RTX 4090",
							memoryTotalMb: 24576,
							memoryFreeMb: 20000,
						},
					],
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			return jsonRes({ ok: true, models: [] });
		});

		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:42010",
			adapter: "local-openai",
			persistToken: true,
		});
		setLocalBridgeToken("tok_repair_gen1", true, "http|http://127.0.0.1:42010");

		render(
			<LocalBridgeSettingsSection
				viewMode="full"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		await waitFor(() => {
			expect(
				screen.getByTestId("local-bridge-managed-refresh-btn"),
			).toBeTruthy();
		});

		// Trigger a managed start that stays in-flight (sets managedBusy=true)
		fireEvent.click(screen.getByTestId("local-bridge-managed-tier-8gb_fallback"));
		await waitFor(() => {
			expect(
				screen.getByTestId("local-bridge-managed-start-qwen3-8b-q4"),
			).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("local-bridge-managed-start-qwen3-8b-q4"));
		await waitFor(() => {
			expect(
				(
					screen.getByTestId(
						"local-bridge-managed-refresh-btn",
					) as HTMLButtonElement
				).disabled,
			).toBe(true);
		});

		// Re-pair against the SAME target while the prior-session start is still in-flight
		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "654321" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

		// Same-target re-pair must clear stuck managedBusy (Refresh button re-enabled)
		await waitFor(() => {
			expect(
				(
					screen.getByTestId(
						"local-bridge-managed-refresh-btn",
					) as HTMLButtonElement
				).disabled,
			).toBe(false);
		});

		// Resolve stale start after re-pair; it must not break the new session
		resolveStaleStart(jsonRes({ ok: true, status: { phase: "idle" } }));

		// Verify status polling restarts cleanly with the new token generation
		const pollsAfterRepair = statusPollCount;
		await waitFor(
			() => {
				expect(statusPollCount).toBeGreaterThan(pollsAfterRepair);
			},
			{ timeout: 4000 },
		);
	});

	it("R14 N4: mode tabs and managed tier tabs support WAI-ARIA keyboard navigation, roving tabIndex, and tabpanel associations", async () => {
		const catalog = {
			catalogVersion: "2026.12.23",
			recommendedTier: "12_16gb" as const,
			recommendedModelId: "qwen3-14b-q4",
			detectedGpus: [
				{
					index: 0,
					name: "RTX 4070 Ti",
					memoryTotalMb: 16384,
					memoryFreeMb: 15000,
					memoryUsedMb: 1384,
				},
			],
			models: [
				{ ...MOCK_CATALOG.models[3], minFreeVramMb: 18500 },
				{ ...MOCK_CATALOG.models[2], minFreeVramMb: 10000 },
				{ ...MOCK_CATALOG.models[0], minFreeVramMb: 5500 },
			],
		};

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/hardware")) {
				return jsonRes({
					gpus: catalog.detectedGpus,
					gpuCount: 1,
					voiceEngine: { reachable: false, ttsReady: false, url: "" },
				});
			}
			if (url.endsWith("/v1/capabilities")) {
				return jsonRes({ capabilities: ["local_llm"] });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonRes({
					adapters: [{ id: "local-openai", available: true }],
				});
			}
			if (url.includes("/v1/models")) {
				return jsonRes({ source: "fallback", models: [] });
			}
			if (url.endsWith("/v1/local-llm/managed/catalog")) {
				return jsonRes(catalog);
			}
			if (url.endsWith("/v1/local-llm/managed/status")) {
				return jsonRes({
					phase: "idle",
					activeModelId: null,
					activeAlias: null,
					endpoint: null,
					port: null,
					gpuIndex: null,
					pid: null,
					downloadProgress: null,
					lastError: null,
				});
			}
			return jsonRes({}, 404);
		});

		render(
			<LocalBridgeSettingsSection
				viewMode="brain-only"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-managed-llm-panel")).toBeTruthy();
		});

		// 1. Mode tabs: ARIA attributes, roving tabIndex, and ArrowRight / ArrowLeft / Home / End
		const managedTab = screen.getByTestId(
			"local-bridge-mode-managed-tab",
		) as HTMLButtonElement;
		const cliTab = screen.getByTestId(
			"local-bridge-mode-cli-tab",
		) as HTMLButtonElement;
		const managedPanel = screen.getByTestId("local-bridge-managed-llm-panel");

		expect(managedTab.id).toBe("local-bridge-mode-managed-tab");
		expect(managedTab.getAttribute("aria-controls")).toBe(
			"local-bridge-mode-managed-panel",
		);
		expect(managedTab.tabIndex).toBe(0);
		expect(cliTab.tabIndex).toBe(-1);
		expect(managedPanel.getAttribute("role")).toBe("tabpanel");
		expect(managedPanel.id).toBe("local-bridge-mode-managed-panel");
		expect(managedPanel.getAttribute("aria-labelledby")).toBe(
			"local-bridge-mode-managed-tab",
		);

		managedTab.focus();
		fireEvent.keyDown(managedTab, { key: "ArrowRight" });
		expect(cliTab.getAttribute("aria-selected")).toBe("true");
		expect(cliTab.tabIndex).toBe(0);
		expect(managedTab.tabIndex).toBe(-1);
		expect(document.activeElement).toBe(cliTab);
		const cliPanel = document.getElementById("local-bridge-mode-cli-panel");
		expect(cliPanel?.getAttribute("role")).toBe("tabpanel");
		expect(cliPanel?.getAttribute("aria-labelledby")).toBe(
			"local-bridge-mode-cli-tab",
		);

		fireEvent.keyDown(cliTab, { key: "Home" });
		expect(managedTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(managedTab);

		fireEvent.keyDown(managedTab, { key: "End" });
		expect(cliTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(cliTab);

		fireEvent.keyDown(cliTab, { key: "ArrowLeft" });
		expect(managedTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(managedTab);

		// 2. Managed tier tabs: skips disabled 24gb_plus, roving tabIndex, tabpanel association
		const tier24 = screen.getByTestId(
			"local-bridge-managed-tier-24gb_plus",
		) as HTMLButtonElement;
		const tier16 = screen.getByTestId(
			"local-bridge-managed-tier-12_16gb",
		) as HTMLButtonElement;
		const tier8 = screen.getByTestId(
			"local-bridge-managed-tier-8gb_fallback",
		) as HTMLButtonElement;
		const tierPanel = document.getElementById(
			"local-bridge-managed-tier-panel",
		);

		expect(tier24.disabled).toBe(true);
		expect(tier16.getAttribute("aria-selected")).toBe("true");
		expect(tier16.tabIndex).toBe(0);
		expect(tier8.tabIndex).toBe(-1);
		expect(tier16.getAttribute("aria-controls")).toBe(
			"local-bridge-managed-tier-panel",
		);
		expect(tierPanel?.getAttribute("role")).toBe("tabpanel");
		expect(tierPanel?.getAttribute("aria-labelledby")).toBe(
			"local-bridge-managed-tier-tab-12_16gb",
		);

		tier16.focus();
		fireEvent.keyDown(tier16, { key: "ArrowRight" });
		expect(tier8.getAttribute("aria-selected")).toBe("true");
		expect(tier8.tabIndex).toBe(0);
		expect(tier16.tabIndex).toBe(-1);
		expect(document.activeElement).toBe(tier8);
		expect(tierPanel?.getAttribute("aria-labelledby")).toBe(
			"local-bridge-managed-tier-tab-8gb_fallback",
		);

		// ArrowRight from 8gb_fallback wraps around to 12_16gb (skipping disabled 24gb_plus)
		fireEvent.keyDown(tier8, { key: "ArrowRight" });
		expect(tier16.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(tier16);

		fireEvent.keyDown(tier16, { key: "End" });
		expect(tier8.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(tier8);

		fireEvent.keyDown(tier8, { key: "Home" });
		expect(tier16.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(tier16);

		// R15 NB#3 + Nit#2: Both mode tabpanels stay mounted with hidden on inactive,
		// aria-controls resolves for BOTH active and inactive tabs, both tablists have
		// accessible aria-label, and mode + tier tabs expose data-track-id.
		const modeTablist = screen.getByTestId("local-bridge-mode-tabs");
		expect(modeTablist.getAttribute("aria-label")).toBe(
			t("localBridge.modeTabsLabel"),
		);
		expect(managedTab.getAttribute("data-track-id")).toBe(
			"settings.local-bridge.mode-managed-tab",
		);
		expect(cliTab.getAttribute("data-track-id")).toBe(
			"settings.local-bridge.mode-cli-tab",
		);
		const managedPanelEl = document.getElementById(
			managedTab.getAttribute("aria-controls") ?? "",
		);
		const cliPanelEl = document.getElementById(
			cliTab.getAttribute("aria-controls") ?? "",
		);
		expect(managedPanelEl).not.toBeNull();
		expect(cliPanelEl).not.toBeNull();
		expect(managedPanelEl?.getAttribute("role")).toBe("tabpanel");
		expect(cliPanelEl?.getAttribute("role")).toBe("tabpanel");
		expect(managedPanelEl?.hasAttribute("hidden")).toBe(false);
		expect(cliPanelEl?.hasAttribute("hidden")).toBe(true);

		fireEvent.click(cliTab);
		expect(managedPanelEl?.hasAttribute("hidden")).toBe(true);
		expect(cliPanelEl?.hasAttribute("hidden")).toBe(false);

		fireEvent.click(managedTab);
		expect(managedPanelEl?.hasAttribute("hidden")).toBe(false);
		expect(cliPanelEl?.hasAttribute("hidden")).toBe(true);

		const tierTablist = tier16.closest('[role="tablist"]');
		expect(tierTablist?.getAttribute("aria-label")).toBe(
			t("localBridge.managedTierTabsLabel"),
		);
		expect(tier24.getAttribute("data-track-id")).toBe(
			"settings.local-bridge.managed-tier-24gb_plus",
		);
		expect(tier16.getAttribute("data-track-id")).toBe(
			"settings.local-bridge.managed-tier-12_16gb",
		);
		expect(tier8.getAttribute("data-track-id")).toBe(
			"settings.local-bridge.managed-tier-8gb_fallback",
		);
	});
});
