// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transferMocks = vi.hoisted(() => ({
	moduleLoaded: vi.fn(),
	loadTransfer: vi.fn().mockResolvedValue({}),
	downloadWebTransfer: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/transfer/entry", () => {
	transferMocks.moduleLoaded();
	return transferMocks;
});

const secureStoreMock = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue(null),
	set: vi.fn().mockResolvedValue(undefined),
	delete: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../apps/projects/project-agent-runtime", () => ({
	stopOpenCodeProjectAgentSessions: vi.fn(async () => {}),
}));
vi.mock("../../lib/llm/logged-out-default", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/llm/logged-out-default")>()),
	resolveLoggedOutLlm: vi.fn(async () => ({ provider: "", model: "" })),
}));
vi.mock("../../lib/voice/host-profile", () => ({
	voiceHostProfile: () =>
		Promise.resolve({
			profile: "windows_trt_6g",
			gpus: [{ index: 0, freeMib: 8192, totalMib: 8192 }],
			gpuChoiceIsMeaningful: false,
			defaultGpuIndex: 0,
		}),
	resetVoiceHostProfileCache: () => {},
}));
vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn().mockResolvedValue(secureStoreMock),
}));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (command: string) => {
		if (command === "secure_store_get") return null;
		if (command === "secure_store_set" || command === "secure_store_delete")
			return undefined;
		if (command === "read_naia_ui_config" || command === "read_naia_config")
			return "";
		if (command === "cli_detect_refresh")
			return { results: [], detectedAt: Date.now() };
		return [];
	},
	convertFileSrc: vi.fn((path: string) => `file://${path}`),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: vi.fn().mockResolvedValue(undefined),
	openPath: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/chat-service", () => ({
	activateNaiaLlm: vi.fn().mockResolvedValue({
		available: true,
		loaded: true,
		provider: "nextain",
		model: "gpt-6-luna",
		llm: "naia",
	}),
	directToolCall: vi.fn().mockResolvedValue({ success: false }),
	reloadAgentSettings: vi.fn().mockResolvedValue(undefined),
	sendAuthUpdate: vi.fn().mockResolvedValue(undefined),
	sendAuthUpdateStrict: vi.fn().mockResolvedValue(undefined),
	sendNotifyConfig: vi.fn().mockResolvedValue(undefined),
	sendCredsUpdate: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/web-runtime/model-start", () => ({
	startWebModel: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/web-runtime/agent-bridge", () => ({
	getStartableAgentBridge: () => ({ start: vi.fn(), sendLine: vi.fn() }),
}));

import { SettingsTab } from "../SettingsTab";

const LIVE_12_MODELS: ReadonlyArray<{
	model_key: string;
	id: string;
	label: string;
	input: number;
	output: number;
}> = [
	{ model_key: "azure:gpt-6-luna", id: "gpt-6-luna", label: "GPT-6 Luna", input: 0.11, output: 0.55 },
	{ model_key: "azure:gpt-6.1-terra", id: "gpt-6.1-terra", label: "GPT-6.1 Terra", input: 1.1, output: 4.4 },
	{ model_key: "azure:gpt-6.2-sol", id: "gpt-6.2-sol", label: "GPT-6.2 Sol", input: 2.5, output: 10.0 },
	{ model_key: "azure:gpt-6.2-astra", id: "gpt-6.2-astra", label: "GPT-6.2 Astra", input: 5.0, output: 20.0 },
	{ model_key: "anthropic:claude-haiku-5-5", id: "claude-haiku-5-5", label: "Claude Haiku 5.5", input: 1.0, output: 5.0 },
	{ model_key: "anthropic:claude-sonnet-5-5", id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", input: 3.0, output: 15.0 },
	{ model_key: "anthropic:claude-opus-5-5", id: "claude-opus-5-5", label: "Claude Opus 5.5", input: 5.0, output: 25.0 },
	{ model_key: "anthropic:claude-fable-5-2", id: "claude-fable-5-2", label: "Claude Fable 5.2", input: 2.0, output: 10.0 },
	{ model_key: "azure:deepseek-v4.1-flash", id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", input: 0.33, output: 1.32 },
	{ model_key: "azure:deepseek-v4-pro", id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", input: 1.2, output: 3.6 },
	{ model_key: "azure:grok-4.7", id: "grok-4.7", label: "Grok 4.7", input: 2.2, output: 8.8 },
	{ model_key: "upstage:solar-pro4", id: "solar-pro4", label: "Solar Pro 4", input: 0.33, output: 1.32 },
];

const RETIRED_PRICING_ONLY_MODELS = [
	"vertexai:gemini-2.5-flash",
	"vertexai:gemini-3.1-flash-lite",
	"vertexai:gemini-3.5-flash",
	"vertexai:gemini-3.6-flash",
	"vertexai:gemini-3.7-flash",
	"azure:gpt-5.6-sol",
	"azure:gpt-5.6-luna",
	"azure:gpt-5.6-terra",
	"azure:gpt-5.5",
	"azure:gpt-5.4-nano",
	"clova:HCX-007",
	"clova:HCX-DASH-002",
	"motif:motif-3",
	"upstage:solar-mini",
	"azure:grok-4.3",
	"azure:grok-4.5",
	"azure:grok-4.6",
	"anthropic:claude-sonnet-4-5",
	"anthropic:claude-sonnet-4-6",
	"anthropic:claude-haiku-4-5-20251001",
	"anthropic:claude-opus-4-8",
	"anthropic:claude-opus-5",
	"anthropic:claude-sonnet-5",
	"anthropic:claude-fable-5",
	"azure:deepseek-v4-flash",
	"azure:deepseek-v3",
	"azure:o3-mini",
	"azure:o4-mini",
	"vertexai:gemini-2.0-flash",
	"vertexai:gemini-2.5-pro",
	"upstage:solar-pro2",
	"upstage:solar-pro3",
	"azure:azure-realtime",
];

const PRICING_45_ROWS = [
	...LIVE_12_MODELS.map((m) => ({
		model_key: m.model_key,
		input_price_per_million: m.input,
		output_price_per_million: m.output,
		cached_price_per_million: null,
	})),
	...RETIRED_PRICING_ONLY_MODELS.map((model_key, i) => ({
		model_key,
		input_price_per_million: 0.5 + i * 0.1,
		output_price_per_million: 2.0 + i * 0.2,
		cached_price_per_million: null,
	})),
];

const MODELS_12_PAYLOAD = LIVE_12_MODELS.map((m) => ({
	model_key: m.model_key,
	capabilities: ["llm"],
	supports_tools: true,
	operational_status: "live",
}));

const RETIRED_IDS_TO_EXCLUDE = [
	"gemini-2.5-flash",
	"gpt-5.6-sol",
	"HCX-007",
	"motif-3",
	"solar-mini",
	"grok-4.3",
	"claude-sonnet-4-5",
	"deepseek-v4-flash",
];

function createDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function gotoBrainTab() {
	const btn = document.querySelector('[data-settings-tab="brain"]') as HTMLButtonElement | null;
	expect(btn).toBeTruthy();
	fireEvent.click(btn!);
}

function getModelSelectOptions() {
	const select = document.getElementById("model-select") as HTMLSelectElement | null;
	expect(select).toBeTruthy();
	return [...select!.options].map((o) => ({ value: o.value, text: o.text }));
}

describe("SettingsTab nextain model catalog race & /v1/models single-SoT", () => {
	beforeEach(() => {
		localStorage.clear();
		localStorage.setItem("naia-remote-key", "test-naia-key");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-6-luna",
				apiKey: "",
				llmRoles: { main: { provider: "nextain", model: "gpt-6-luna" } },
			}),
		);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.unstubAllGlobals();
	});

	it("Case 1: /v1/models (12 live) resolves BEFORE /v1/pricing (45 legacy rows) — shows exact 12 live models with friendly labels & pricing and 0 retired models", async () => {
		const modelsGate = createDeferred<void>();
		const naiaPricingGate = createDeferred<void>();
		const catalogPricingGate = createDeferred<void>();
		let pricingCallCount = 0;

		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const u = String(url);
				if (u.includes("/v1/models")) {
					await modelsGate.promise;
					return new Response(JSON.stringify(MODELS_12_PAYLOAD), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (u.includes("/v1/pricing")) {
					// Effect #1 (fetchGatewayModelCatalog) fires first, Effect #2 (fetchNaiaPricing) fires second.
					// Delay Effect #1 strictly after Effect #2 so a missing naiaMetadataRef guard in Effect #1
					// would leak all 33 retired rows into #model-select.
					const callIdx = ++pricingCallCount;
					await (callIdx === 1 ? catalogPricingGate.promise : naiaPricingGate.promise);
					return new Response(JSON.stringify(PRICING_45_ROWS), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			}),
		);

		render(<SettingsTab />);
		gotoBrainTab();

		// 1. Resolve /v1/models FIRST
		await act(async () => {
			modelsGate.resolve();
			await Promise.resolve();
		});

		await waitFor(() => {
			const opts = getModelSelectOptions();
			expect(opts.map((o) => o.value)).toContain("gpt-6.2-sol");
			expect(opts.map((o) => o.value)).toContain("gpt-6.2-astra");
		});

		// 2. Resolve Effect #2's /v1/pricing (fetchNaiaPricing)
		await act(async () => {
			naiaPricingGate.resolve();
			await Promise.resolve();
		});

		// 3. Resolve Effect #1's /v1/pricing (fetchGatewayModelCatalog) STRICTLY LAST
		await act(async () => {
			catalogPricingGate.resolve();
			await Promise.resolve();
		});

		await waitFor(() => {
			const select = document.getElementById("model-select") as HTMLSelectElement;
			fireEvent.change(select, { target: { value: "gpt-6.2-sol" } });
			const pricingLabel =
				document.querySelector(".settings-model-selected-label")?.textContent ?? "";
			expect(pricingLabel).toMatch(/2\.5K|2,500/);
			expect(pricingLabel).toMatch(/10K|10,000/);
		});

		const options = getModelSelectOptions();
		const values = options.map((o) => o.value);
		expect(values).toHaveLength(12);
		for (const expected of LIVE_12_MODELS) {
			const opt = options.find((o) => o.value === expected.id);
			expect(opt, `missing live model ${expected.id}`).toBeDefined();
			expect(opt!.text).toBe(expected.label);
		}
		for (const retiredId of RETIRED_IDS_TO_EXCLUDE) {
			expect(values, `retired model leaked: ${retiredId}`).not.toContain(retiredId);
		}
	});

	it("Case 2: /v1/pricing (45 legacy rows) resolves BEFORE /v1/models (12 live) — shows exact 12 live models with friendly labels & pricing and 0 retired models", async () => {
		const modelsGate = createDeferred<void>();
		const pricingGate = createDeferred<void>();

		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					await pricingGate.promise;
					return new Response(JSON.stringify(PRICING_45_ROWS), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (u.includes("/v1/models")) {
					await modelsGate.promise;
					return new Response(JSON.stringify(MODELS_12_PAYLOAD), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			}),
		);

		render(<SettingsTab />);
		gotoBrainTab();

		// Resolve /v1/pricing FIRST
		await act(async () => {
			pricingGate.resolve();
			await Promise.resolve();
		});

		await waitFor(() => {
			const values = getModelSelectOptions().map((o) => o.value);
			expect(values).toContain("gpt-6.2-sol");
		});

		// Now resolve /v1/models AFTER /v1/pricing
		await act(async () => {
			modelsGate.resolve();
			await Promise.resolve();
		});

		await waitFor(() => {
			const values = getModelSelectOptions().map((o) => o.value);
			expect(values).toHaveLength(12);
			expect(values).not.toContain("gemini-2.5-flash");
		});

		const options = getModelSelectOptions();
		const values = options.map((o) => o.value);
		for (const expected of LIVE_12_MODELS) {
			const opt = options.find((o) => o.value === expected.id);
			expect(opt, `missing live model ${expected.id}`).toBeDefined();
			expect(opt!.text).toBe(expected.label);
		}
		for (const retiredId of RETIRED_IDS_TO_EXCLUDE) {
			expect(values, `retired model leaked: ${retiredId}`).not.toContain(retiredId);
		}

		const select = document.getElementById("model-select") as HTMLSelectElement;
		fireEvent.change(select, { target: { value: "gpt-6.2-astra" } });
		await waitFor(() => {
			const pricingLabel =
				document.querySelector(".settings-model-selected-label")?.textContent ?? "";
			expect(pricingLabel).toMatch(/5K|5,000/);
			expect(pricingLabel).toMatch(/20K|20,000/);
		});
	});

	it("Case 3a: /v1/pricing fails (503) while /v1/models returns 12 live models — still displays all 12 live models with friendly labels and 0 retired models", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					return new Response(null, { status: 503 });
				}
				if (u.includes("/v1/models")) {
					return new Response(JSON.stringify(MODELS_12_PAYLOAD), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			}),
		);

		render(<SettingsTab />);
		gotoBrainTab();

		await waitFor(() => {
			const values = getModelSelectOptions().map((o) => o.value);
			expect(values).toContain("gpt-6.2-sol");
			expect(values).toContain("gpt-6.2-astra");
			expect(values).toHaveLength(12);
		});

		const options = getModelSelectOptions();
		for (const expected of LIVE_12_MODELS) {
			const opt = options.find((o) => o.value === expected.id);
			expect(opt, `missing live model ${expected.id}`).toBeDefined();
			expect(opt!.text).toBe(expected.label);
		}
		for (const retiredId of RETIRED_IDS_TO_EXCLUDE) {
			expect(options.map((o) => o.value)).not.toContain(retiredId);
		}
	});

	it("Case 3b: /v1/pricing is slow (pending) while /v1/models returns 12 live models — immediately displays all 12 live models with friendly labels", async () => {
		const neverResolvingPricing = createDeferred<void>();

		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					await neverResolvingPricing.promise;
					return new Response(JSON.stringify(PRICING_45_ROWS), { status: 200 });
				}
				if (u.includes("/v1/models")) {
					return new Response(JSON.stringify(MODELS_12_PAYLOAD), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			}),
		);

		render(<SettingsTab />);
		gotoBrainTab();

		await waitFor(() => {
			const values = getModelSelectOptions().map((o) => o.value);
			expect(values).toContain("gpt-6.2-sol");
			expect(values).toContain("gpt-6.2-astra");
			expect(values).toHaveLength(12);
		});

		const options = getModelSelectOptions();
		for (const expected of LIVE_12_MODELS) {
			const opt = options.find((o) => o.value === expected.id);
			expect(opt, `missing live model ${expected.id}`).toBeDefined();
			expect(opt!.text).toBe(expected.label);
		}
	});
});
