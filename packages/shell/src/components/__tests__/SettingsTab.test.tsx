import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	beginNaiaConfigHydration,
	completeNaiaConfigHydration,
} from "../../lib/adk-store";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
} from "../../lib/web-runtime/web-studio-handoff";
import { useAppStore } from "../../stores/app";

const transferMocks = vi.hoisted(() => ({
	moduleLoaded: vi.fn(),
	loadTransfer: vi.fn().mockResolvedValue({}),
	downloadWebTransfer: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/transfer/entry", () => {
	transferMocks.moduleLoaded();
	return transferMocks;
});

const eventListeners = vi.hoisted(
	() =>
		new Map<string, (event: { payload: unknown }) => void | Promise<void>>(),
);

const secureStoreMock = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue(null),
	set: vi.fn().mockResolvedValue(undefined),
	delete: vi.fn().mockResolvedValue(undefined),
}));

// 이 테스트들이 흉내 내는 기계 (#537). 기본은 카드 한 장짜리 Windows 이고,
// 카드 개수가 문제인 테스트만 setHostMachine 으로 바꿔 끼운다. 프로파일
// 이름은 하드웨어 사실이라 화면이 아니라 여기서 정한다.
const ONE_CARD_WINDOWS = {
	profile: "windows_trt_6g",
	gpus: [{ index: 0, freeMib: 8192, totalMib: 8192 }],
	gpuChoiceIsMeaningful: false,
	defaultGpuIndex: 0,
};
let hostMachine: typeof ONE_CARD_WINDOWS = ONE_CARD_WINDOWS;
function setHostMachine(next: typeof ONE_CARD_WINDOWS) {
	hostMachine = next;
}
const loggedOutMocks = vi.hoisted(() => ({
	resolveLoggedOutLlm: vi.fn(async () => ({ provider: "", model: "" })),
}));
const projectAgentMocks = vi.hoisted(() => ({
	stopOpenCodeProjectAgentSessions: vi.fn(async () => {}),
}));
vi.mock("../../apps/projects/project-agent-runtime", () => projectAgentMocks);
vi.mock("../../lib/llm/logged-out-default", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("../../lib/llm/logged-out-default")
	>()),
	resolveLoggedOutLlm: loggedOutMocks.resolveLoggedOutLlm,
}));

vi.mock("../../lib/voice/host-profile", () => ({
	voiceHostProfile: () => Promise.resolve(hostMachine),
	resetVoiceHostProfileCache: () => {},
}));

vi.mock("@tauri-apps/plugin-store", () => {
	return { load: vi.fn().mockResolvedValue(secureStoreMock) };
});

const mockInvoke = vi.fn();
const nativeSecrets = new Map<string, string>();
beforeEach(() => nativeSecrets.clear());
vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (...call: [string, ...unknown[]]) => {
		const command = call[0];
		const args = call[1] as { name?: string; value?: string } | undefined;
		if (command === "secure_store_get")
			return (
				(await secureStoreMock.get(args?.name)) ??
				nativeSecrets.get(args?.name ?? "") ??
				null
			);
		if (command === "secure_store_set") {
			nativeSecrets.set(args!.name!, args!.value!);
			return secureStoreMock.set(args?.name, args?.value);
		}
		if (command === "secure_store_delete") {
			nativeSecrets.delete(args!.name!);
			return secureStoreMock.delete(args?.name);
		}
		const result = await mockInvoke(...call);
		if (command === "device_list" || command === "device_list_requests") {
			return Array.isArray(result) ? result : [];
		}
		// Older fixtures use [] as their catch-all. Native config reads return
		// JSON text; CLI discovery returns a snapshot, never a bare array.
		if (Array.isArray(result) && result.length === 0) {
			if (command === "read_naia_ui_config" || command === "read_naia_config")
				return "";
			if (command === "cli_detect_refresh")
				return { results: [], detectedAt: Date.now() };
		}
		return result;
	},
	convertFileSrc: vi.fn((path: string) => `file://${path}`),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(
		(event: string, callback: (event: { payload: unknown }) => void) => {
			eventListeners.set(event, callback);
			return Promise.resolve(() => eventListeners.delete(event));
		},
	),
}));

const { mockOpenUrl, mockOpenPath } = vi.hoisted(() => ({
	mockOpenUrl: vi.fn().mockResolvedValue(undefined),
	mockOpenPath: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: (...args: unknown[]) => mockOpenUrl(...args),
	openPath: (...args: unknown[]) => mockOpenPath(...args),
}));

const chatServiceMocks = vi.hoisted(() => ({
	activateNaiaLlm: vi.fn().mockResolvedValue({
		available: true,
		loaded: true,
		provider: "nextain",
		model: "deepseek-v4-flash",
		llm: "naia",
	}),
	directToolCall: vi.fn().mockResolvedValue({ success: false }),
	reloadAgentSettings: vi.fn().mockResolvedValue(undefined),
	sendAuthUpdate: vi.fn().mockResolvedValue(undefined),
	sendAuthUpdateStrict: vi.fn().mockResolvedValue(undefined),
	sendNotifyConfig: vi.fn().mockResolvedValue(undefined),
	sendCredsUpdate: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../lib/chat-service", () => chatServiceMocks);

// R33: web engine switches run in place; record them instead of starting a real worker.
const { startWebModelSpy, agentBridgeStart } = vi.hoisted(() => ({
	startWebModelSpy: vi.fn().mockResolvedValue(undefined),
	agentBridgeStart: vi.fn(),
}));
vi.mock("../../lib/web-runtime/model-start", () => ({ startWebModel: startWebModelSpy }));
vi.mock("../../lib/web-runtime/agent-bridge", () => ({
	getStartableAgentBridge: () => ({ start: agentBridgeStart, sendLine: vi.fn() }),
}));

// (gateway-sync mock 제거됨 2026-06-12 — 모듈 삭제)

import { resetDistributionChannelForTests } from "../../lib/distribution";
import { usage } from "../../lib/usage-runtime";
import {
	PulipTtsEngine,
	type PulipAudioContextLike,
	type PulipWorkerLike,
	resetPulipSessionForTest,
	setPulipEngineForTest,
	speakWithPulipTts,
} from "../../lib/tts/pulip-tts";
import { setLocale, t } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
import { clearCameraActions, registerCameraActions } from "../../lib/avatar/camera-actions";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import { registerWebLlmProvider } from "../../lib/web-runtime/llm-provider";
import { COMMAND_TABLE } from "../../lib/web-runtime/router";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../../lib/web-runtime/web-fs";
import { hasWebResetPendingOnboarding } from "../../lib/web-runtime/web-reset";
import {
	getWebModelStatus,
	resetWebModelStatusForTests,
	setWebModelStatus,
} from "../../lib/web-runtime/web-model-status";
import {
	WEB_LLM_FALLBACK_F32,
	WEB_LLM_MODEL_ID,
	WEB_LLM_MODEL_PREF_KEY,
	formatWebLlmModelLabel,
} from "../../lib/web-runtime/webllm-model";
import { SettingsTab } from "../SettingsTab";
import { WebModelStatusBar } from "../WebModelStatusBar";
import { appRegistry } from "../../lib/app-registry";
import { CHARCARD_APP_ID } from "../../lib/charcard-chat-start";

// SettingsTab order:
// profile | brain | voice | avatar | persona | memory | knowledge | skills | connections | general
// engine→profile, ai→brain, models→memory(병합), info→general(흡수).
// voice/avatar/persona/knowledge = 신규(Phase1 placeholder). Tests navigate via this helper.
const SETTINGS_TAB_INDEX = {
	display: 10,
	storage: 11,
	profile: 0,
	brain: 1,
	voice: 2,
	avatar: 3,
	persona: 4,
	memory: 5,
	knowledge: 6,
	skills: 7,
	connections: 8,
	general: 9,
} as const;
function gotoSettingsTab(name: keyof typeof SETTINGS_TAB_INDEX) {
	const btn = document.querySelector(
		`[data-settings-tab="${name}"]`,
	) as HTMLButtonElement | null;
	expect(btn).toBeTruthy();
	fireEvent.click(btn!);
	if (name === "avatar") {
		const types = document.querySelector('[data-avatar-page="type"]');
		if (types) fireEvent.click(types);
	}
}

/**
 * The avatar tab now defaults to the NVA (video) picker — GPU 없이 동작하는 NVA 를
 * 기본 아바타로 밀어주기 때문. VRM 피커는 avatarProvider 셀렉트를 "vrm" 으로 바꿔야
 * 렌더된다. VRM 관련 테스트는 이 헬퍼로 avatar 탭 진입 + VRM 선택을 함께 한다.
 */
function gotoAvatarVrm() {
	gotoSettingsTab("avatar");
	const select = (
		document.querySelector('option[value="vrm"]') as HTMLOptionElement | null
	)?.parentElement as HTMLSelectElement | null;
	expect(select).toBeTruthy();
	fireEvent.change(select!, { target: { value: "vrm" } });
}

describe("web provider switch persistence", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		registerWebLlmProvider();
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		startWebModelSpy.mockClear();
		agentBridgeStart.mockClear();
		chatServiceMocks.sendCredsUpdate.mockClear();
		mockInvoke.mockReset().mockResolvedValue([]);
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		resetWebModelStatusForTests();
		mockInvoke.mockReset();
		vi.unstubAllGlobals();
	});

	it.each(["ollama", "vllm", "codex", "claude-code-cli", "grok"])(
		"R1 hides the small-model UI on the web while preserving saved llmRoles.sub (%s)",
		async (provider) => {
			const smallRole = { provider, model: "saved-desktop-model" };
			localStorage.setItem("naia-config", JSON.stringify({
				provider: "nextain",
				model: "gpt-6.1-terra",
				llmRoles: { sub: smallRole },
			}));
			render(<SettingsTab />);
			gotoSettingsTab("brain");

			const main = document.getElementById("provider-select") as HTMLSelectElement;
			expect([...main.options].map((option) => option.value).sort()).toEqual(["local-bridge", "nextain", "webllm"]);
			expect(screen.queryByTestId("small-model-select")).toBeNull();
			expect(screen.queryByTestId("small-model-single")).toBeNull();
			expect(screen.queryByTestId("small-model-selected-label")).toBeNull();
			expect(document.getElementById("small-model-select")).toBeNull();
			expect(JSON.parse(localStorage.getItem("naia-config")!).llmRoles.sub).toEqual(smallRole);
		},
	);

	it("keeps an unpaired Brain local-bridge choice through background direct events and shows pairing inline", () => {
		setWebAssetsModeForTests(false);
		localStorage.removeItem("naia-local-bridge-token");
		sessionStorage.removeItem("naia-local-bridge-token");
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const select = document.getElementById("provider-select") as HTMLSelectElement;
		fireEvent.change(select, { target: { value: "local-bridge" } });
		expect(select).toHaveValue("local-bridge");
		expect(screen.getByTestId("local-bridge-pair-code")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-pair-btn")).toBeTruthy();
		act(() => {
			window.dispatchEvent(new CustomEvent("naia-web-chat-engine-changed", { detail: { engine: "direct" } }));
		});
		expect(select).toHaveValue("local-bridge");
	});

	it("R33 starts the saved local model after the workspace write", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra" }));
		localStorage.setItem(WEB_LLM_MODEL_PREF_KEY, WEB_LLM_FALLBACK_F32);
		let finishWrite!: () => void;
		const pendingWrite = new Promise<void>((resolve) => { finishWrite = resolve; });
		mockInvoke.mockImplementation((command: string) =>
			command === "write_naia_config" ? pendingWrite : Promise.resolve([]),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.change(document.getElementById("provider-select")!, { target: { value: "webllm" } });
		await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("write_naia_config", expect.anything()));
		expect(getWebModelStatus().phase).toBe("checking");
		expect(startWebModelSpy).not.toHaveBeenCalled();
		await act(async () => { finishWrite(); await pendingWrite; });
		await waitFor(() => expect(startWebModelSpy).toHaveBeenCalledOnce());
		expect(JSON.parse(localStorage.getItem("naia-config")!)).toMatchObject({
			provider: "webllm",
			model: WEB_LLM_FALLBACK_F32,
		});
	});

	it("R33 detaches the local model when switching to the Naia gateway", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "webllm", model: WEB_LLM_FALLBACK_F32 }));
		localStorage.setItem("naia-remote-key", "test-r33-fixture");
		localStorage.setItem("naia-web-nextain-model", "gpt-6.1-terra");
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.change(document.getElementById("provider-select")!, { target: { value: "nextain" } });
		await waitFor(() => expect(agentBridgeStart).toHaveBeenCalledWith({ model: null }));
		expect(JSON.parse(localStorage.getItem("naia-config")!)).toMatchObject({
			provider: "nextain",
			model: "gpt-6.1-terra",
		});
	});

	it("R33 keeps the previous engine and model when saving fails", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra" }));
		mockInvoke.mockImplementation((command: string) =>
			command === "write_naia_config" ? Promise.reject(new Error("write failed")) : Promise.resolve([]),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const select = document.getElementById("provider-select")!;
		fireEvent.change(select, { target: { value: "webllm" } });
		await screen.findByText(t("settings.saveFailed"));
		expect(select).toHaveValue("nextain");
		expect(JSON.parse(localStorage.getItem("naia-config")!)).toMatchObject({
			provider: "nextain",
			model: "gpt-6.1-terra",
		});
		expect(startWebModelSpy).not.toHaveBeenCalled();
		expect(agentBridgeStart).not.toHaveBeenCalled();
	});

	it.each(["espresso", "sakura"])("R2 keeps the Apply button legible in %s", (theme) => {
		const root = document.documentElement;
		const previousTheme = root.getAttribute("data-theme");
		const stylesheet = document.createElement("style");
		const css = ["display-themes.css", "global.css"]
			.map((name) => readFileSync(resolve(__dirname, "../../styles", name), "utf8"))
			.join("\n");
		// Restrict jsdom to the theme and button rules under test.
		stylesheet.textContent = css.match(
			/^(?:.*\.settings-save-btn,\n)?(?:\[data-theme="(?:espresso|sakura)"\](?: \.settings-save-btn)?|\.settings-save-btn)\s*\{[^}]*\}/gm,
		)?.join("\n") ?? "";
		document.head.appendChild(stylesheet);
		try {
			setWebAssetsModeForTests(false);
			render(<SettingsTab />);
			gotoSettingsTab("brain");
			root.setAttribute("data-theme", theme);
			const button = screen.getByRole("button", { name: t("settings.save") });
			const style = getComputedStyle(button);
			const luminance = (channels: number[]) => {
				const [r, g, b] = channels.map((channel) => {
					const value = channel / 255;
					return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
				});
				return 0.2126 * r + 0.7152 * g + 0.0722 * b;
			};
			const foreground = luminance(style.color.match(/\d+/g)!.map(Number));
			// jsdom retains the background's var() expression without resolving its color.
			expect(style.background).toBe("var(--wood)");
			const accent = getComputedStyle(root).getPropertyValue("--wood").trim();
			const background = luminance([1, 3, 5].map((start) => Number.parseInt(accent.slice(start, start + 2), 16)));
			expect((Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)).toBeGreaterThanOrEqual(4.5);
			expect(style.whiteSpace).toBe("nowrap");
			expect(style.borderRadius).toBe("8px");
			expect(style.minHeight).toBe("36px");
		} finally {
			stylesheet.remove();
			if (previousTheme === null) root.removeAttribute("data-theme");
			else root.setAttribute("data-theme", previousTheme);
		}
	});

	it.each([
		{ provider: "nextain", model: "gpt-6.1-terra", keys: {} },
		{ provider: "webllm", model: WEB_LLM_FALLBACK_F32, keys: { webllm: "" } },
	])("R45 sends only provider API keys on desktop Apply ($provider)", async ({ provider, model, keys }) => {
		setWebAssetsModeForTests(false);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider, model, naiaKey: "test-r45-fixture" }),
		);
		localStorage.setItem("naia-remote-key", "test-r45-fixture");
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.click(screen.getByRole("button", { name: t("settings.save") }));
		await screen.findByRole("button", { name: t("settings.saved") });
		expect(chatServiceMocks.sendCredsUpdate).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ keys }),
			"opfs://naia-adk",
		);
	});

	it("R45 asks for login when applying a Naia model while signed out", async () => {
		setWebAssetsModeForTests(false);
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra" }));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.click(screen.getByRole("button", { name: t("settings.save") }));
		expect(await screen.findByText(t("settings.naiaLoginRequiredBeforeSave"))).toBeVisible();
		expect(chatServiceMocks.sendCredsUpdate).not.toHaveBeenCalled();
	});
});

describe("webgpu model defaults (v2-20261124)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
		registerWebLlmProvider();
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		startWebModelSpy.mockClear();
		agentBridgeStart.mockClear();
		chatServiceMocks.sendCredsUpdate.mockClear();
		mockInvoke.mockReset().mockResolvedValue([]);
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		resetWebModelStatusForTests();
		mockInvoke.mockReset();
		vi.unstubAllGlobals();
	});

	it("W1/W2 hides the small-model selector in web mode and leaves saved llmRoles.sub intact", async () => {
		const savedSub = { provider: "nextain", model: "deepseek-v4.1-flash", thinkingLevel: "low" };
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-6.1-terra",
			llmRoles: { sub: savedSub },
		}));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		expect(screen.queryByTestId("small-model-select")).toBeNull();
		expect(screen.queryByTestId("small-model-single")).toBeNull();
		expect(screen.queryByTestId("small-model-selected-label")).toBeNull();
		expect(document.getElementById("small-model-select")).toBeNull();
		expect(JSON.parse(localStorage.getItem("naia-config")!).llmRoles.sub).toEqual(savedSub);
	});

	it("W3 applies the model default strength when a fresh web main model is picked", async () => {
		localStorage.setItem("naia-remote-key", "test-w3-fixture");
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra" } },
		}));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const main = document.getElementById("model-select") as HTMLSelectElement;
		await waitFor(() => {
			expect([...main.options].map((option) => option.value)).toContain("gpt-6-luna");
		});
		fireEvent.change(main, { target: { value: "gpt-6-luna" } });
		await waitFor(() => {
			expect(JSON.parse(localStorage.getItem("naia-config")!).llmRoles?.main).toMatchObject({
				provider: "nextain",
				model: "gpt-6-luna",
				thinkingLevel: "high",
			});
		});
	});

	it("W4 applies xhigh when fresh DeepSeek is picked as the web main model", async () => {
		localStorage.setItem("naia-remote-key", "test-w4-fixture");
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-6-luna",
			apiKey: "",
			llmRoles: { main: { provider: "nextain", model: "gpt-6-luna" } },
		}));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const main = document.getElementById("model-select") as HTMLSelectElement;
		await waitFor(() => {
			expect([...main.options].map((option) => option.value)).toContain("deepseek-v4.1-flash");
		});
		fireEvent.change(main, { target: { value: "deepseek-v4.1-flash" } });
		await waitFor(() => {
			expect(JSON.parse(localStorage.getItem("naia-config")!).llmRoles?.main).toMatchObject({
				provider: "nextain",
				model: "deepseek-v4.1-flash",
				thinkingLevel: "xhigh",
			});
		});
	});

	it("W5 exposes all available nextain models in web mode using desktop sort order", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra" }));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const main = document.getElementById("model-select") as HTMLSelectElement;
		await waitFor(() => {
			expect([...main.options].map((option) => option.value)).toContain("deepseek-v4.1-flash");
		});
		const values = [...main.options].map((option) => option.value);
		expect(values).toEqual([
			"deepseek-v4.1-flash",
			"gpt-6.1-terra",
			"gpt-6-luna",
			"solar-pro4",
			"gpt-5.6-luna",
			"motif-3",
			"deepseek-v4-flash",
		]);
		expect(values).not.toContain("naia-local");
	});

	it("W6 applies no thinking default when Solar Pro 4 is picked as the web main model", async () => {
		localStorage.setItem("naia-remote-key", "test-w6-fixture");
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra" } },
		}));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const main = document.getElementById("model-select") as HTMLSelectElement;
		await waitFor(() => {
			expect([...main.options].map((option) => option.value)).toContain("solar-pro4");
		});
		fireEvent.change(main, { target: { value: "solar-pro4" } });
		await waitFor(() => {
			expect(JSON.parse(localStorage.getItem("naia-config")!).llmRoles?.main).toMatchObject({
				provider: "nextain",
				model: "solar-pro4",
			});
		});
		expect(JSON.parse(localStorage.getItem("naia-config")!).llmRoles?.main.thinkingLevel).toBeUndefined();
	});

	it("W7 exposes all dynamic Naia gateway models including Claude and Grok in web mode and saves selection", async () => {
		localStorage.setItem("naia-remote-key", "test-w7-fixture");
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra" } },
		}));
		const pricingPayload = [
			{ model_key: "azure:deepseek-v4.1-flash", input_price_per_million: 0.25, output_price_per_million: 0.75, cached_price_per_million: null },
			{ model_key: "azure:gpt-6.1-terra", input_price_per_million: 1.0, output_price_per_million: 4.0, cached_price_per_million: null },
			{ model_key: "azure:gpt-6-luna", input_price_per_million: 0.5, output_price_per_million: 2.0, cached_price_per_million: null },
			{ model_key: "upstage:solar-pro4", input_price_per_million: 0.33, output_price_per_million: 0.33, cached_price_per_million: null },
			{ model_key: "azure:claude-opus-5-5", input_price_per_million: 5.0, output_price_per_million: 25.0, cached_price_per_million: null },
			{ model_key: "azure:fable-5-2", input_price_per_million: 3.0, output_price_per_million: 15.0, cached_price_per_million: null },
			{ model_key: "azure:haiku-5-5", input_price_per_million: 0.8, output_price_per_million: 4.0, cached_price_per_million: null },
			{ model_key: "azure:grok-4.7", input_price_per_million: 2.0, output_price_per_million: 10.0, cached_price_per_million: null },
			{ model_key: "azure:whisper-asr-test", input_price_per_million: 0.1, output_price_per_million: 0.1, cached_price_per_million: null },
		];
		const modelsPayload = [
			{ model_key: "azure:deepseek-v4.1-flash", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:gpt-6.1-terra", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:gpt-6-luna", capabilities: ["llm"], supports_tools: true },
			{ model_key: "upstage:solar-pro4", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:claude-opus-5-5", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:fable-5-2", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:haiku-5-5", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:grok-4.7", capabilities: ["llm"], supports_tools: true },
			{ model_key: "azure:whisper-asr-test", capabilities: ["asr"], supports_tools: false },
		];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					return new Response(JSON.stringify(pricingPayload), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (u.includes("/v1/models")) {
					return new Response(JSON.stringify(modelsPayload), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const expectedIds = [
			"deepseek-v4.1-flash",
			"gpt-6.1-terra",
			"gpt-6-luna",
			"solar-pro4",
			"claude-opus-5-5",
			"fable-5-2",
			"haiku-5-5",
			"grok-4.7",
		];
		await waitFor(() => {
			const main = document.getElementById("model-select") as HTMLSelectElement;
			const values = [...main.options].map((option) => option.value);
			for (const id of expectedIds) {
				expect(values).toContain(id);
			}
		});
		const main = document.getElementById("model-select") as HTMLSelectElement;
		const values = [...main.options].map((option) => option.value);
		expect(values).not.toContain("whisper-asr-test");

		fireEvent.change(main, { target: { value: "claude-opus-5-5" } });
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config")!);
			expect(saved.model).toBe("claude-opus-5-5");
			expect(saved.llmRoles?.main).toMatchObject({
				provider: "nextain",
				model: "claude-opus-5-5",
			});
		});
	});

	it("W8 exposes anthropic:-prefixed Azure Foundry Claude models in nextain dropdown and hides legacy models omitted from /v1/models", async () => {
		localStorage.setItem("naia-remote-key", "test-w8-fixture");
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra" } },
		}));
		const pricingPayload = [
			{ model_key: "azure:gpt-6.1-terra", input_price_per_million: 1.0, output_price_per_million: 4.0, cached_price_per_million: null },
			{ model_key: "anthropic:claude-opus-5-5", input_price_per_million: 5.0, output_price_per_million: 25.0, cached_price_per_million: 0.5 },
			{ model_key: "anthropic:claude-sonnet-5-5", input_price_per_million: 3.0, output_price_per_million: 15.0, cached_price_per_million: 0.3 },
			{ model_key: "anthropic:claude-haiku-5-5", input_price_per_million: 1.0, output_price_per_million: 5.0, cached_price_per_million: 0.1 },
			{ model_key: "anthropic:claude-fable-5-2", input_price_per_million: 2.0, output_price_per_million: 10.0, cached_price_per_million: 0.2 },
			{ model_key: "anthropic:claude-opus-5", input_price_per_million: 15.0, output_price_per_million: 75.0, cached_price_per_million: null },
		];
		const modelsPayload = [
			{ model_key: "azure:gpt-6.1-terra", capabilities: ["llm"], supports_tools: true, operational_status: "live" },
			{ model_key: "anthropic:claude-opus-5-5", capabilities: ["llm"], supports_tools: true, operational_status: "live" },
			{ model_key: "anthropic:claude-sonnet-5-5", capabilities: ["llm"], supports_tools: true, operational_status: "live" },
			{ model_key: "anthropic:claude-haiku-5-5", capabilities: ["llm"], supports_tools: true, operational_status: "live" },
			{ model_key: "anthropic:claude-fable-5-2", capabilities: ["llm"], supports_tools: true, operational_status: "live" },
		];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					return new Response(JSON.stringify(pricingPayload), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (u.includes("/v1/models")) {
					return new Response(JSON.stringify(modelsPayload), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const claudeIds = [
			"claude-opus-5-5",
			"claude-sonnet-5-5",
			"claude-haiku-5-5",
			"claude-fable-5-2",
		];
		await waitFor(() => {
			const main = document.getElementById("model-select") as HTMLSelectElement;
			const values = [...main.options].map((option) => option.value);
			for (const id of claudeIds) {
				expect(values).toContain(id);
			}
		});
		const main = document.getElementById("model-select") as HTMLSelectElement;
		const values = [...main.options].map((option) => option.value);
		expect(values).not.toContain("claude-opus-5");

		fireEvent.change(main, { target: { value: "claude-opus-5-5" } });
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config")!);
			expect(saved.model).toBe("claude-opus-5-5");
			expect(saved.llmRoles?.main).toMatchObject({
				provider: "nextain",
				model: "claude-opus-5-5",
			});
		});
		const pricingLabel = document.querySelector(".settings-model-selected-label")?.textContent ?? "";
		expect(pricingLabel).toMatch(/5,000/);
		expect(pricingLabel).toMatch(/25,000/);
	});
});

describe("SettingsTab", () => {
	it("applies the sole vLLM model after config hydration resets the empty selection", async () => {
		localStorage.setItem("naia-adk-path", "/tmp/test-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "vllm",
				model: "",
				vllmHost: "http://127.0.0.1:8031",
			}),
		);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({ data: [{ id: "Qwen3.6-27B-AWQ-INT4" }] }),
			})),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		await waitFor(() =>
			expect(screen.getByTestId("model-single")).toHaveTextContent(
				"Qwen3.6-27B-AWQ-INT4",
			),
		);
		await act(async () => {
			window.dispatchEvent(new Event("naia-config-changed"));
		});
		fireEvent.click(screen.getByRole("button", { name: "Apply" }));
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.model).toBe("Qwen3.6-27B-AWQ-INT4");
			expect(saved.llmRoles.main).toMatchObject({
				provider: "vllm",
				model: "Qwen3.6-27B-AWQ-INT4",
			});
		});
		vi.unstubAllGlobals();
	});

	it.each([
		{ ids: ["only-model"], initial: "", expected: "only-model", hidden: true },
		{
			ids: ["whisper-asr", "only-model"],
			initial: "",
			expected: "only-model",
			hidden: true,
		},
		{
			ids: ["first-model", "second-model"],
			initial: "second-model",
			expected: "second-model",
			hidden: false,
		},
	])(
		"saves discovered vLLM selection $expected with $ids",
		async ({ ids, initial, expected, hidden }) => {
			localStorage.setItem("naia-adk-path", "/tmp/test-adk");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					onboardingComplete: true,
					provider: "vllm",
					model: initial,
				}),
			);
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => ({
					ok: true,
					json: async () => ({ data: ids.map((id) => ({ id })) }),
				})),
			);
			render(<SettingsTab />);
			gotoSettingsTab("brain");
			await waitFor(() =>
				expect(screen.queryByTestId("model-single") !== null).toBe(hidden),
			);
			if (hidden)
				await waitFor(() =>
					expect(screen.getByTestId("model-single")).toHaveTextContent(
						expected,
					),
				);
			else
				await waitFor(() =>
					expect(document.querySelector("#model-select")).toHaveValue(expected),
				);
			fireEvent.click(screen.getByRole("button", { name: "Apply" }));
			await waitFor(() =>
				expect(
					JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main
						.model,
				).toBe(expected),
			);
		},
	);

	afterEach(async () => {
		cleanup();
		localStorage.clear();
		eventListeners.clear();
		vi.clearAllMocks();
		secureStoreMock.get.mockResolvedValue(null);
		vi.unstubAllGlobals();
		Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
		useCascadeAvatarStore.getState().setLocalFacadeUrl(null);
		await setLocale("en");
	});

	describe("logout LLM (FR-LLM-LOGOUT.1, #591)", () => {
		const seedLoggedIn = (provider: string, model: string) => {
			localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider,
					model,
					apiKey: "",
					naiaKey: "gw-logout-key",
					llmRoles: { main: { provider, model } },
				}),
			);
			// 설정 파일 읽기는 문자열을 돌려준다(빈 문자열 = 아직 없음).
			mockInvoke.mockImplementation((command: string) => {
				if (command === "read_naia_config" || command === "read_naia_ui_config")
					return Promise.resolve("");
				return Promise.resolve([]);
			});
		};
		const logout = async () => {
			render(<SettingsTab />);
			const openers = await screen.findAllByRole("button", { name: "Logout" });
			fireEvent.click(openers[0]);
			const confirm = document.querySelector(
				".reset-confirm-app .settings-reset-btn",
			) as HTMLButtonElement;
			await act(async () => {
				fireEvent.click(confirm);
			});
		};
		const saved = () => JSON.parse(localStorage.getItem("naia-config") || "{}");

		it("stores the local Ollama LLM instead of Gemini", async () => {
			seedLoggedIn("nextain", "deepseek-v4-flash");
			loggedOutMocks.resolveLoggedOutLlm.mockResolvedValueOnce({
				provider: "ollama",
				model: "qwen3:8b",
			});
			await logout();
			expect(
				projectAgentMocks.stopOpenCodeProjectAgentSessions,
			).toHaveBeenCalledTimes(1);
			await waitFor(() => expect(saved().naiaKey).toBeUndefined());
			expect(saved().provider).toBe("ollama");
			expect(saved().model).toBe("qwen3:8b");
			expect(saved().llmRoles.main).toMatchObject({
				provider: "ollama",
				model: "qwen3:8b",
			});
		});

		it("stores no LLM when no local LLM answers", async () => {
			seedLoggedIn("nextain", "deepseek-v4-flash");
			loggedOutMocks.resolveLoggedOutLlm.mockResolvedValueOnce({
				provider: "",
				model: "",
			});
			await logout();
			expect(
				projectAgentMocks.stopOpenCodeProjectAgentSessions,
			).toHaveBeenCalledTimes(1);
			await waitFor(() => expect(saved().naiaKey).toBeUndefined());
			expect(saved().provider).toBe("");
			expect(JSON.stringify(saved())).not.toContain('"gemini');
		});

		it("keeps a CLI provider the user already chose", async () => {
			seedLoggedIn("codex", "gpt-5.4");
			loggedOutMocks.resolveLoggedOutLlm.mockClear();
			await logout();
			await waitFor(() => expect(saved().naiaKey).toBeUndefined());
			expect(saved().provider).toBe("codex");
			expect(loggedOutMocks.resolveLoggedOutLlm).not.toHaveBeenCalled();
		});
	});

	it("keeps a Naia login entry point visible in Profile after logout", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		expect(screen.getByTestId("profile-naia-login")).toBeInTheDocument();
		expect(screen.getByTestId("profile-login-naia")).toBeEnabled();
	});

	it("shows the desktop idle editor only for live NVA actions, without manual controls", async () => {
		await setLocale("en");
		mockInvoke.mockResolvedValue([]);
		const store = useCascadeAvatarStore.getState();
		store.setRenderer({
			getIdleGestureActions: () => [],
			setIdleGestureKeys: vi.fn(),
		} as never);
		try {
			const { rerender, container } = render(<SettingsTab />);
			gotoSettingsTab("avatar");
			const editor = () => screen.queryByRole("button", { name: /Idle gestures/ });
			expect(editor()).toBeNull();
			registerCameraActions({
				getGestureActions: () => [{ key: "wave", label: "Wave" }],
			});
			rerender(<SettingsTab />);
			expect(editor()).toBeVisible();
			expect(container.querySelector("[data-nva-gesture-key]")).toBeNull();
			fireEvent.change(document.querySelector("#avatar-provider")!, {
				target: { value: "vrm" },
			});
			expect(editor()).toBeNull();
		} finally {
			clearCameraActions();
			act(() => store.setRenderer(null));
		}
	});

	it("opens the localized NVA creator from the Avatar tab", async () => {
		await setLocale("en");
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("avatar");

		const createAvatar = screen.getByRole("button", {
			name: "Create NVA avatar",
		});
		expect(createAvatar).toHaveAttribute("title", "Create NVA avatar");
		expect(
			screen.getByText("Make a personal video avatar in Avatars & Themes."),
		).toBeInTheDocument();
		fireEvent.click(createAvatar);

		await waitFor(() =>
			expect(mockOpenUrl).toHaveBeenCalledWith(
				expect.stringMatching(/\/en\/studio\/nva\/create$/),
			),
		);
	});

	it("R41 shows VRoid Hub for web VRM and the creator for web NVA", async () => {
		await setLocale("en");
		setWebAssetsModeForTests(true);
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: WEB_LLM_MODEL_ID, avatarProvider: "vrm" }),
		);
		try {
			render(<SettingsTab />);
			gotoSettingsTab("avatar");
			const creator = () => screen.queryByRole("button", { name: "Create NVA avatar" });
			const link = screen.getByRole("link", { name: "VRoid Hub" });
			expect(link).toHaveAttribute("href", "https://hub.vroid.com/");
			expect(link).toHaveAttribute("target", "_blank");
			expect(link).toHaveAttribute("rel", "noopener noreferrer");
			expect(creator()).not.toBeInTheDocument();

			fireEvent.change(document.querySelector("#avatar-provider")!, {
				target: { value: "naia-video-avatar" },
			});
			expect(creator()).toBeInTheDocument();
			expect(link).not.toBeInTheDocument();
		} finally {
			setWebAssetsModeForTests(null);
		}
	});

	it("shows VRoid Hub for desktop VRM, opens via Tauri opener, and hides Create NVA avatar", async () => {
		await setLocale("en");
		setWebAssetsModeForTests(false);
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ avatarProvider: "vrm" }),
		);
		try {
			render(<SettingsTab />);
			gotoSettingsTab("avatar");
			const creator = () =>
				screen.queryByRole("button", { name: "Create NVA avatar" });
			const link = screen.getByRole("link", { name: "VRoid Hub" });
			expect(link).toHaveAttribute("href", "https://hub.vroid.com/");
			expect(link).toHaveAttribute("target", "_blank");
			expect(link).toHaveAttribute("rel", "noopener noreferrer");
			expect(creator()).not.toBeInTheDocument();

			fireEvent.click(link);
			await waitFor(() =>
				expect(mockOpenUrl).toHaveBeenCalledWith("https://hub.vroid.com/"),
			);

			fireEvent.change(document.querySelector("#avatar-provider")!, {
				target: { value: "naia-video-avatar" },
			});
			expect(creator()).toBeInTheDocument();
			expect(link).not.toBeInTheDocument();
		} finally {
			setWebAssetsModeForTests(null);
		}
	});

	it("keeps the Avatar tab usable and logs an NVA creator opener failure", async () => {
		await setLocale("en");
		mockInvoke.mockResolvedValue([]);
		mockOpenUrl.mockRejectedValueOnce(new Error("opener unavailable"));
		const warn = vi.spyOn(Logger, "warn").mockImplementation(() => {});
		render(<SettingsTab />);
		gotoSettingsTab("avatar");
		fireEvent.click(screen.getByRole("button", { name: "Create NVA avatar" }));

		await waitFor(() =>
			expect(warn).toHaveBeenCalledWith(
				"SettingsTab",
				"Failed to open NVA avatar creator",
				expect.objectContaining({ error: "Error: opener unavailable" }),
			),
		);
		expect(
			screen.getByRole("button", { name: "Create NVA avatar" }),
		).toBeInTheDocument();
		warn.mockRestore();
	});

	it("loads the Naia credit balance after the StrictMode effect replay", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				apiKey: "",
				naiaKey: "strict-mode-key",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance") {
				return Promise.resolve({ balance: 5_204_139_000 });
			}
			return Promise.resolve([]);
		});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});

		render(
			<StrictMode>
				<SettingsTab />
			</StrictMode>,
		);

		const balanceEl = await screen.findByText(/52\.04K/);
		expect(balanceEl).toBeDefined();
		expect(balanceEl.getAttribute("title")).toContain("52,041.39");
		expect(mockInvoke).toHaveBeenCalledWith("fetch_naia_balance", {
			gatewayUrl: expect.any(String),
			naiaKey: "strict-mode-key",
		});
	});

	async function renderConnectedSettings(channel: "steam" | "standard") {
		resetDistributionChannelForTests();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				apiKey: "",
				naiaKey: "channel-key",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance") {
				return Promise.resolve({ balance: 5_204_139_000 });
			}
			if (command === "get_distribution_channel") {
				return Promise.resolve(channel);
			}
			return Promise.resolve([]);
		});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});
		render(<SettingsTab />);
		await screen.findByText(/52\.04K/);
		// Let the channel lookup settle before asserting either way.
		await new Promise((r) => setTimeout(r, 20));
	}

	it("shows the credit top-up and dashboard buttons on the standard build and calls openUrl on click (#727)", async () => {
		await renderConnectedSettings("standard");
		const chargeBtn = screen.queryByText("Charge Credits");
		const dashboardBtn = screen.queryByText("Dashboard");
		expect(chargeBtn).not.toBeNull();
		expect(dashboardBtn).not.toBeNull();
		mockOpenUrl.mockClear();

		fireEvent.click(chargeBtn!);
		expect(mockOpenUrl).toHaveBeenCalledWith(
			expect.stringContaining("/billing"),
		);

		fireEvent.click(dashboardBtn!);
		expect(mockOpenUrl).toHaveBeenCalledWith(
			expect.stringContaining("/dashboard"),
		);
	});

	it("hides the credit top-up and dashboard buttons on the Steam build, keeping the balance (#727)", async () => {
		await renderConnectedSettings("steam");
		expect(screen.queryByText(/52\.04K/)).not.toBeNull();
		expect(screen.queryByText("Charge Credits")).toBeNull();
		expect(screen.queryByText("Dashboard")).toBeNull();
	});

	it("says the balance lookup failed and offers a way to try again (#575)", async () => {
		// 실패해도 "잔액 조회 중…" 이 그대로 남으면 사용자는 기다리는 것과 실패한 것을
		// 가를 수 없다. 실패는 그 뜻을 말해야 하고, 알림에는 다음 행동이 있어야 한다.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				apiKey: "",
				naiaKey: "balance-failure-key",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance")
				return Promise.reject(new Error("gateway unreachable"));
			return Promise.resolve([]);
		});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});

		render(<SettingsTab />);

		const retry = await screen.findByTestId("lab-balance-retry");
		expect(retry).toBeInTheDocument();
		// 조회 중 문구가 남아 있으면 실패를 기다림으로 읽는다.
		expect(screen.queryByText(/Checking balance|잔액 조회 중/)).toBeNull();

		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance")
				return Promise.resolve({ balance: 1_000_000 });
			return Promise.resolve([]);
		});
		fireEvent.click(retry);
		expect(await screen.findByText(/10\.00/)).toBeDefined();
	});

	it("flips to a re-login state instead of staying connected when the key returns 401 (#402)", async () => {
		// #590 item 1 on win-rtx2070: a stale stored key returns 401 from the
		// balance endpoint but the UI kept showing "Connected" with just a
		// balance error. A 401 means the key itself is invalid, so the account
		// must move to a re-login state instead.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				apiKey: "",
				naiaKey: "stale-key",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance")
				return Promise.reject("Naia balance HTTP 401");
			return Promise.resolve([]);
		});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});

		render(<SettingsTab />);

		await screen.findByTestId("profile-naia-login");
		expect(screen.queryByTestId("profile-naia-account")).toBeNull();
		expect(
			screen.getByText("Naia login expired. Please log in again."),
		).toBeInTheDocument();
		expect(screen.getByTestId("profile-login-naia")).toBeEnabled();
	});

	it("keeps the connected account state for a non-401 balance failure (#402)", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				apiKey: "",
				naiaKey: "flaky-network-key",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance")
				return Promise.reject(new Error("gateway unreachable"));
			return Promise.resolve([]);
		});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});

		render(<SettingsTab />);

		await screen.findByTestId("profile-naia-account");
		expect(screen.queryByTestId("profile-naia-login")).toBeNull();
		expect(screen.getByTestId("lab-balance-retry")).toBeInTheDocument();
	});

	it("flips to a re-login state when a chat completion reports the key as unauthorized (#402)", async () => {
		// A 401 on a chat completion never reaches this component's own balance
		// fetch — ChatArea detects it from the agent's error chunk and broadcasts
		// `markNaiaKeyUnauthorized()` (lib/lab-balance.ts) instead. The account
		// must flip to a re-login state from that broadcast alone, the same as
		// a balance-endpoint 401.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash",
				apiKey: "",
				naiaKey: "good-key",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "fetch_naia_balance")
				return Promise.resolve({ balance: 1_000_000 });
			return Promise.resolve([]);
		});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});

		render(<SettingsTab />);

		await screen.findByTestId("profile-naia-account");

		const { markNaiaKeyUnauthorized } = await import("../../lib/lab-balance");
		act(() => {
			markNaiaKeyUnauthorized();
		});

		await screen.findByTestId("profile-naia-login");
		expect(screen.queryByTestId("profile-naia-account")).toBeNull();
		expect(
			screen.getByText("Naia login expired. Please log in again."),
		).toBeInTheDocument();
	});

	// #610 (dbcbb89f): Discord surfaces were intentionally removed from Shell.
	it("keeps the nine retained settings tabs without retired Connections", async () => {
		mockInvoke.mockImplementation((command: string) => {
			if (command === "discord_bot_token_available")
				return Promise.resolve(false);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		const tabs = [...document.querySelectorAll("[data-settings-tab]")].map(
			(element) => element.getAttribute("data-settings-tab"),
		);
		expect(tabs).toEqual([
			"profile",
			"brain",
			"voice",
			"avatar",
			"persona",
			"memory",
			"knowledge",
			"skills",
			"local",
			"general",
		]);
		const connections = document.querySelector(
			'[data-settings-tab="connections"]',
		);
		expect(connections).toBeNull();
		expect(screen.queryByTestId("discord-connections")).toBeNull();

		await act(async () => {
			gotoSettingsTab("general");
		});

		expect(
			document.querySelector('[data-settings-tab="general"]')?.className,
		).toContain("settings-tab-btn--active");
		// Retired Discord credentials must not reappear in the WebView.
		expect(document.querySelector('input[type="password"]')).toBeNull();
	});

	it("renders locale choices in the webview and applies Korean", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "",
				locale: "en",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "read_naia_ui_config") return Promise.resolve("");
			if (command === "detect_gpu_vram") return Promise.resolve(null);
			return Promise.resolve(undefined);
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");

		const picker = screen.getByLabelText("Language");
		expect(picker).toHaveTextContent("English");
		fireEvent.click(picker);
		fireEvent.click(screen.getByRole("button", { name: "한국어" }));

		await waitFor(() => expect(picker).toHaveTextContent("한국어"));
		expect(screen.getByText("언어")).toBeDefined();
		// The language picker has no Save action in General, so its locale is
		// persisted immediately with the previewed screen language.
		expect(
			JSON.parse(localStorage.getItem("naia-config") ?? "{}"),
		).toMatchObject({
			locale: "ko",
		});
	});

	it("keeps screen and config locale aligned when the secondary UI file write fails", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				locale: "ko",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "read_naia_ui_config") return Promise.resolve("");
			if (command === "write_naia_config") return Promise.resolve(undefined);
			if (command === "write_naia_ui_config")
				return Promise.reject(new Error("ui disk full"));
			if (command === "reload_agent_settings")
				return Promise.resolve({ available: false });
			if (command === "detect_gpu_vram") return Promise.resolve(null);
			return Promise.resolve(undefined);
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const picker = screen.getByLabelText("Language");
		fireEvent.click(picker);
		fireEvent.click(screen.getByRole("button", { name: "English" }));
		await waitFor(() => expect(picker).toHaveTextContent("English"));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}").locale).toBe(
			"en",
		);
		const configWrite = mockInvoke.mock.calls.find(
			([command]) => command === "write_naia_config",
		);
		expect(JSON.parse((configWrite?.[1] as { json: string }).json).locale).toBe(
			"en",
		);
	});

	it("uses a synchronous ref guard for two locale changes in one React tick", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				locale: "ko",
				llmRoles: { sub: { inherit: "main" } },
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "read_naia_ui_config") return Promise.resolve("");
			if (command === "detect_gpu_vram") return Promise.resolve(null);
			if (command === "reload_agent_settings")
				return Promise.resolve({ available: false });
			return Promise.resolve(undefined);
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const picker = screen.getByLabelText("Language");
		fireEvent.click(picker);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "English" }));
			fireEvent.click(screen.getByRole("button", { name: "日本語" }));
		});
		await waitFor(() => expect(picker).toHaveTextContent("English"));
		expect(
			mockInvoke.mock.calls.filter(
				([command]) => command === "write_naia_config",
			),
		).toHaveLength(1);
		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}").locale).toBe(
			"en",
		);
	});

	it("keeps a committed locale and exposes retry after a running-agent reload error", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				locale: "ko",
				llmRoles: { sub: { inherit: "main" } },
			}),
		);
		let reloadAttempts = 0;
		mockInvoke.mockImplementation((command: string) => {
			if (command === "read_naia_ui_config") return Promise.resolve("");
			if (command === "detect_gpu_vram") return Promise.resolve(null);
			if (command === "reload_agent_settings") {
				reloadAttempts += 1;
				return reloadAttempts === 1
					? Promise.reject(new Error("agent connection refused"))
					: Promise.resolve({ available: true });
			}
			return Promise.resolve(undefined);
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const picker = screen.getByLabelText("Language");
		fireEvent.click(picker);
		fireEvent.click(screen.getByRole("button", { name: "English" }));
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("running agent");
		expect(picker).toHaveTextContent("English");
		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}").locale).toBe(
			"en",
		);
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(reloadAttempts).toBe(2);
	});

	it("rejects a locale selection while config hydration is pending", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "",
				locale: "en",
			}),
		);
		mockInvoke.mockResolvedValue("");
		beginNaiaConfigHydration();
		try {
			render(<SettingsTab />);
			gotoSettingsTab("general");
			expect(screen.getByLabelText("Language")).toBeDisabled();
			expect(screen.getByLabelText("Language")).toHaveTextContent("English");
			expect(
				JSON.parse(localStorage.getItem("naia-config") ?? "{}").locale,
			).toBe("en");
			expect(mockInvoke).not.toHaveBeenCalledWith(
				"write_naia_config",
				expect.anything(),
			);
		} finally {
			completeNaiaConfigHydration();
		}
	});

	it("shows an error instead of dropping a locale when the render cache is empty", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.removeItem("naia-config");
		mockInvoke.mockResolvedValue("");
		render(<SettingsTab />);
		gotoSettingsTab("general");
		fireEvent.click(screen.getByLabelText("Language"));
		fireEvent.click(screen.getByRole("button", { name: "한국어" }));

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Could not save settings",
		);
		expect(screen.getByLabelText("Language")).toHaveTextContent("English");
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"write_naia_config",
			expect.anything(),
		);
	});

	// config(models) 정상화: 구 skill_config directToolCall → 게이트웨이 `GET /v1/pricing` 셸-직결(E1).
	const stubPricingFetch = (entries: unknown[]) =>
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) =>
				String(url).includes("/v1/pricing")
					? { ok: true, json: async () => entries }
					: { ok: false, json: async () => [] },
			),
		);

	it("renders gateway catalog models with pricing (/v1/pricing 셸-직결)", async () => {
		// #602: 이 테스트는 게이트웨이 전체 카탈로그(fetchGatewayModelCatalog)가
		// <provider>:<id> 를 파싱해 해당 그룹에 가격표와 함께 모델을 추가하는 경로를
		// 본다. 타사 직결 클라우드 공급자(gemini 등)는 제거됐고, 나이아 계정(nextain)
		// 그룹은 카탈로그와 라이브 가격을 병합한다.
		// 잔존 공급자(claude-code-cli, 스킬
		// 탭 CLI)로 파싱·가격 렌더를 관찰한다. (나이아 경로 vertexai/azure/upstage/clova →
		// nextain 그룹핑·가격은 별도 nextain 테스트가 이미 검증한다.)
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "claude-code-cli",
				model: "claude-sonnet-5",
				apiKey: "",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([
			{
				model_key: "claude-code-cli:test-model-1",
				input_price_per_million: 1.5,
				output_price_per_million: 2.5,
				cached_price_per_million: null,
			},
		]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		await vi.waitFor(() => {
			const select = document.getElementById("model-select") as HTMLSelectElement;
			const option = [...select.options].find(item => item.value === "test-model-1");
			expect(option?.text).toContain("test-model-1");
			expect(option?.text).not.toContain("$");
		});
	});

	it("parses gateway model_key provider prefix (<provider>:<id>)", async () => {
		// #602: 제거된 타사 공급자 대신 잔존 공급자(claude-code-cli)로 prefix 파싱을 본다.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "claude-code-cli",
				model: "claude-sonnet-5",
				apiKey: "",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([
			{
				model_key: "claude-code-cli:gemini-ultra-test",
				input_price_per_million: 0,
				output_price_per_million: 0,
				cached_price_per_million: null,
			},
		]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		await vi.waitFor(() => {
			const select = document.getElementById("model-select") as HTMLSelectElement;
			expect([...select.options].some(option => option.value === "gemini-ultra-test")).toBe(true);
		});
	});

	it("renders provider select and API key input", () => {
		// #602: BYO API 키 입력란은 이제 원격 ollama(OpenAI 호환)에만 남는다.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "ollama", model: "", apiKey: "" }),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const providerSelect = document.getElementById("provider-select");
		expect(providerSelect).toBeDefined();
		expect(screen.getByLabelText(/^API/i)).toBeDefined();
	});

	it("applies the remote Ollama API key to the Agent credential store before reload", async () => {
		// #602: 직결 gemini 는 제거됐다. 남은 BYO 키 경로(원격 ollama → OPENAI_API_KEY)로
		// 브레인 탭 키 입력 → agent 키체인 저장 → reload 흐름을 검증한다.
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				apiKey: "",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "read_naia_ui_config") return Promise.resolve("{}");
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.change(screen.getByLabelText(/^API/i), {
			target: { value: "store-review-key" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Apply" }));

		await waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("write_agent_key", {
				adkPath: "/home/user/naia-adk",
				envKey: "OPENAI_API_KEY",
				value: "store-review-key",
			}),
		);
		await waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("reload_agent_settings"),
		);
	});

	it("FR-SM.1: model setting names and guidance exist in all 14 locales", async () => {
		const locales = ["ar", "bn", "de", "en", "es", "fr", "hi", "id", "ja", "ko", "pt", "ru", "vi", "zh"] as const;
		const keys = ["settings.mainModel", "settings.smallModel", "settings.smallModelInherit", "settings.smallModelLocal", "settings.smallModelDesktopSelected", "settings.smallModelLocalHint"] as const;
		for (const locale of locales) {
			await setLocale(locale);
			for (const key of keys) expect(t(key), `${locale}: ${key}`).not.toBe(key);
		}
	});

	it("FR-SM.1: model details use the selected locale and show the price once", async () => {
		await setLocale("ko");
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", subLlmProvider: "nextain", subLlmModel: "gpt-5.6-luna" }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([{ model_key: "azure:gpt-5.6-luna", input_price_per_million: 0.1, output_price_per_million: 0.5, cached_price_per_million: null }]);
		render(<SettingsTab />); gotoSettingsTab("brain");
		await waitFor(() => expect(screen.getByTestId("small-model-selected-label")).toHaveTextContent("100만 토큰당 가격"));
		const label = screen.getByTestId("small-model-selected-label").textContent!;
		expect(label.match(/100만 토큰당 가격/g)).toHaveLength(1);
		expect(label).toContain("입력"); expect(label).toContain("출력"); expect(label).not.toContain("$");
	});

	it("IT-SM-11: keeps catalog Luna and preserves a legacy memory-only selection across resync", async () => {
		const legacy = { provider: "nextain", model: "gpt-6.1-terra", apiKey: "", memoryLlmProvider: "ollama", memoryLlmModel: "memory-model", memoryLlmBaseUrl: "http://localhost:11434", memoryLlmCredentialRef: "memory-key", memoryEnabled: false };
		localStorage.setItem("naia-config", JSON.stringify(legacy));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([{ model_key: "azure:gpt-5.6-luna", input_price_per_million: 0.1, output_price_per_million: 0.5, cached_price_per_million: null }]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const small = screen.getByTestId("small-model-select") as HTMLSelectElement;
		await waitFor(() => expect([...small.options].some(option => option.value === JSON.stringify(["nextain", "gpt-5.6-luna"]))).toBe(true));
		await waitFor(() => expect(small.value).toBe(JSON.stringify(["ollama", "memory-model"])));
		act(() => window.dispatchEvent(new CustomEvent("naia-config-changed")));
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}")).toMatchObject(legacy);
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").subLlmModel).toBeUndefined();
		fireEvent.change(small, { target: { value: JSON.stringify(["nextain", "gpt-5.6-luna"]) } });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}")).toMatchObject({ ...legacy, subLlmModel: "gpt-5.6-luna" });
		act(() => window.dispatchEvent(new CustomEvent("naia-config-changed")));
		expect(small.value).toBe(JSON.stringify(["nextain", "gpt-5.6-luna"]));
	});

	it("IT-SM-11: fills only an empty selection and retains an explicit choice on resync", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "" }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([{ model_key: "azure:gpt-5.6-luna", input_price_per_million: 0.1, output_price_per_million: 0.5, cached_price_per_million: null }]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		await waitFor(() => expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.sub).toMatchObject({ model: "gpt-5.6-luna", thinkingLevel: "low" }));
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", subLlmProvider: "nextain", subLlmModel: "chosen" }));
		act(() => window.dispatchEvent(new CustomEvent("naia-config-changed")));
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").subLlmModel).toBe("chosen");
	});

	it("NFR-SM.1: exposes keyboard-focusable selectors and the full chosen model label", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", naiaKey: "test-key", subLlmProvider: "nextain", subLlmModel: "gpt-5.6-luna" }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([{ model_key: "azure:gpt-5.6-luna", input_price_per_million: 0.1, output_price_per_million: 0.5, cached_price_per_million: null }]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const main = document.getElementById("model-select") as HTMLSelectElement;
		const small = screen.getByTestId("small-model-select") as HTMLSelectElement;
		await waitFor(() => expect([...main.options].some(o => o.value === "solar-pro4")).toBe(true));
		main.focus(); expect(document.activeElement).toBe(main);
		fireEvent.keyDown(main, { key: "ArrowDown" });
		// JSDOM does not perform the native select default action; dispatch the
		// resulting change separately. Browser keyboard behavior is checked in UI.
		fireEvent.change(main, { target: { value: "solar-pro4" } });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").model).toBe("solar-pro4");
		small.focus(); expect(document.activeElement).toBe(small);
		fireEvent.keyDown(small, { key: "ArrowDown" });
		fireEvent.change(small, { target: { value: JSON.stringify(["nextain", "solar-pro4"]) } });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").subLlmModel).toBe("solar-pro4");
		await waitFor(() => expect(screen.getByTestId("small-model-selected-label")).toHaveTextContent("Solar Pro 4"));
	});

	it("excludes Solar Mini from recommendations but offers it in price order", () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "" }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const small = screen.getByTestId("small-model-select") as HTMLSelectElement;
		expect([...small.options].some(option => option.text.includes("Solar Mini"))).toBe(false);
		fireEvent.change(document.getElementById("small-model-sort")!, { target: { value: "price" } });
		expect([...small.options].some(option => option.text.includes("Solar Mini"))).toBe(true);
	});

	it("persists the small model separately and retains memory settings", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", llmRoles: { memory: { provider: "ollama", model: "memory-model" } } }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const small = screen.getByTestId("small-model-select") as HTMLSelectElement;
		expect(document.getElementById("model-select")).toBeTruthy();
		fireEvent.change(small, { target: { value: JSON.stringify(["ollama", "huihui_ai/qwen3.5-abliterated:4B"]) } });
		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.llmRoles.sub).toMatchObject({ provider: "ollama", model: "huihui_ai/qwen3.5-abliterated:4B" });
		expect(saved.subLlmModel).toBe("huihui_ai/qwen3.5-abliterated:4B");
		expect(saved.llmRoles.memory.model).toBe("memory-model");
	});

	it("hides API key input for Naia (nextain) provider", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const providerSelect = document.getElementById(
			"provider-select",
		) as HTMLSelectElement;
		fireEvent.change(providerSelect, { target: { value: "nextain" } });
		// #313 rewrite: nextain reuses the logged-in Naia key, so the AI tab just
		// omits the API key input (the account login UI lives on the info tab).
		expect(screen.queryByLabelText(/^API/i)).toBeNull();
		expect(providerSelect.value).toBe("nextain");
	});

	it("defaults to weighted price ordering, reorders visibly, and hides unavailable models", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "solar-mini",
				apiKey: "",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([
			{
				model_key: "upstage:solar-mini",
				input_price_per_million: 0.165,
				output_price_per_million: 0.165,
				cached_price_per_million: null,
			},
			{
				model_key: "azure:deepseek-v4-flash",
				input_price_per_million: 0.209,
				output_price_per_million: 0.561,
				cached_price_per_million: 0.0308,
			},
		]);

		const { unmount } = render(<SettingsTab />);
		gotoSettingsTab("brain");

		await screen.findByText(
			/Price per 1M tokens: Input 165 credits · Output 165 credits/,
		);
		let modelSelect = document.getElementById(
			"model-select",
		) as HTMLSelectElement;
		const labels = [...modelSelect.options].map((option) => option.text);
		expect(labels).toContain("Solar Mini");
		expect(labels.some((label) => label.includes("(Naia)"))).toBe(false);
		expect(labels.some((label) => label.includes("Analysis only"))).toBe(false);
		expect([...modelSelect.options].map((option) => option.value)).toEqual([
			"deepseek-v4.1-flash", "gpt-6.1-terra", "gpt-6-luna", "solar-pro4", "gpt-5.6-luna", "motif-3", "deepseek-v4-flash", "solar-mini",
		]);
		expect(
			[...modelSelect.options].map((option) => option.value),
		).not.toContain("naia-local");
		expect(
			[...modelSelect.options].map((option) => option.value),
		).not.toContain("claude-opus-5");
		expect(
			[...modelSelect.options].map((option) => option.value),
		).not.toContain("naia-0.9-omni-24g");
		expect(
			[...modelSelect.options].map((option) => option.value),
		).not.toContain("grok-4.3");
		expect(
			[...modelSelect.options].map((option) => option.value),
		).not.toContain("gpt-5.6-sol");

		const sortSelect = screen.getByTestId(
			"model-sort-mode",
		) as HTMLSelectElement;
		expect(sortSelect.value).toBe("recommended");
		expect([...sortSelect.options].map((option) => option.value)).toEqual([
			"recommended", "price",
			"performance",
		]);
		fireEvent.change(sortSelect, { target: { value: "price" } });
		modelSelect = document.getElementById("model-select") as HTMLSelectElement;
		expect(screen.getByTestId("model-price-sort-basis").textContent).toContain(
			"3 uncached input tokens",
		);
		const pricedOptions = [...modelSelect.options].map(
			(option) => option.value,
		);
		expect(pricedOptions[0]).toBe("solar-mini");
		expect(modelSelect.value).toBe("solar-mini");

		fireEvent.change(sortSelect, { target: { value: "performance" } });
		expect(
			screen.getByTestId("model-performance-sort-basis").textContent,
		).toContain("public benchmarks");
		modelSelect = document.getElementById("model-select") as HTMLSelectElement;
		const performanceOptions = [...modelSelect.options].map(
			(option) => option.value,
		);
		expect(performanceOptions[0]).toBe("deepseek-v4-flash");
		expect(performanceOptions).not.toEqual(pricedOptions);
		expect(modelSelect.value).toBe("solar-mini");
		expect(
			JSON.parse(localStorage.getItem("naia-config") ?? "{}").modelSortMode,
		).toBe("performance");

		unmount();
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		expect(
			(screen.getByTestId("model-sort-mode") as HTMLSelectElement).value,
		).toBe("performance");
	});

	it("shows Korean domestic Solar models under Naia with live pricing", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "deepseek-v4-flash",
				apiKey: "",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([
			{
				model_key: "azure:deepseek-v4-flash",
				input_price_per_million: 0.209,
				output_price_per_million: 0.561,
				cached_price_per_million: null,
			},
			{
				model_key: "upstage:solar-pro4",
				input_price_per_million: 0.33,
				output_price_per_million: 1.32,
				cached_price_per_million: 0.066,
			},
			{
				model_key: "upstage:solar-mini",
				input_price_per_million: 0.165,
				output_price_per_million: 0.165,
				cached_price_per_million: null,
			},
			{
				model_key: "motif:motif-3",
				input_price_per_million: 0.26,
				output_price_per_million: 1.04,
				cached_price_per_million: 0.052,
			},
		]);

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		await screen.findByText(/Price per 1M tokens/, { selector: "span" });
		// Solar Mini is available under price ordering, rather than recommended.
		fireEvent.change(screen.getByTestId("model-sort-mode"), { target: { value: "price" } });

		const modelSelect = document.getElementById(
			"model-select",
		) as HTMLSelectElement;
		const labels = [...modelSelect.options].map((o) => o.text);
		expect(labels).toEqual(expect.arrayContaining(["Solar Pro 4", "Solar Mini", "Motif 3"]));
		for (const [value, price] of [["solar-pro4", "330 credits"], ["solar-mini", "165 credits"], ["motif-3", "260 credits"]]) {
			fireEvent.change(modelSelect, { target: { value } });
			expect(screen.getByText(new RegExp(price))).toBeDefined();
		}
		expect(labels.some((l) => l.includes("HCX-007"))).toBe(false);
		const values = [...modelSelect.options].map((o) => o.value);
		expect(values).toContain("solar-pro4");
		expect(values).toContain("solar-mini");
		expect(values).toContain("motif-3");
		expect(values).not.toContain("HCX-007");
	});

	it("preserves Naia live pricing on initial open regardless of catalog/pricing completion order", async () => {
		await setLocale("ko");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "motif-3",
				apiKey: "",
				locale: "ko",
			}),
		);
		mockInvoke.mockResolvedValue([]);

		const pricingPayload = [
			{
				model_key: "azure:deepseek-v4-flash",
				input_price_per_million: 0.209,
				output_price_per_million: 0.561,
				cached_price_per_million: null,
			},
			{
				model_key: "upstage:solar-pro4",
				input_price_per_million: 0.33,
				output_price_per_million: 1.32,
				cached_price_per_million: 0.066,
			},
			{
				model_key: "upstage:solar-mini",
				input_price_per_million: 0.165,
				output_price_per_million: 0.165,
				cached_price_per_million: null,
			},
			{
				model_key: "motif:motif-3",
				input_price_per_million: 0.26,
				output_price_per_million: 1.04,
				cached_price_per_million: 0.052,
			},
		];

		const modelsPayload = [
			{
				model_key: "deepseek-v4-flash",
				capabilities: ["llm"],
				supports_tools: true,
			},
			{ model_key: "solar-pro4", capabilities: ["llm"], supports_tools: true },
			{ model_key: "solar-mini", capabilities: ["llm"], supports_tools: true },
			{ model_key: "motif-3", capabilities: ["llm"], supports_tools: true },
			{
				model_key: "gpt-5.6-luna",
				capabilities: ["llm"],
				supports_tools: true,
			},
		];

		function makeDeferred<T>() {
			let resolve!: (val: T) => void;
			const promise = new Promise<T>((r) => {
				resolve = r;
			});
			return { promise, resolve };
		}

		// Case 1: Pricing response (2nd /v1/pricing call + /v1/models) resolves BEFORE catalog response (1st /v1/pricing call)
		const catalogResp1 = makeDeferred<{
			ok: boolean;
			json: () => Promise<unknown>;
		}>();
		const pricingResp1 = makeDeferred<{
			ok: boolean;
			json: () => Promise<unknown>;
		}>();
		const modelsResp1 = makeDeferred<{
			ok: boolean;
			json: () => Promise<unknown>;
		}>();
		let pricingCalls1 = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn((url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					pricingCalls1 += 1;
					return pricingCalls1 === 1
						? catalogResp1.promise
						: pricingResp1.promise;
				}
				if (u.includes("/v1/models")) {
					return modelsResp1.promise;
				}
				return Promise.resolve({ ok: false, json: async () => [] });
			}),
		);

		const { unmount } = render(<SettingsTab />);
		gotoSettingsTab("brain");

		// Resolve pricing + models first
		await act(async () => {
			pricingResp1.resolve({ ok: true, json: async () => pricingPayload });
			modelsResp1.resolve({
				ok: true,
				json: async () => modelsPayload,
			});
		});

		// Then resolve catalog (fetchGatewayModelCatalog)
		await act(async () => {
			catalogResp1.resolve({ ok: true, json: async () => pricingPayload });
		});

		await waitFor(() => {
			const modelSelect = document.getElementById(
				"model-select",
			) as HTMLSelectElement;
		expect([...modelSelect.options].map(o => o.text)).toContain("Motif 3");
			expect(screen.getByText(/입력 260 크레딧 · 출력 1\.04K 크레딧/)).toBeDefined();
		});
		expect(screen.queryByText("가격 정보를 불러올 수 없습니다.")).toBeNull();
		expect(
			screen.getByText(/입력 260 크레딧 · 출력 1\.04K 크레딧/),
		).toBeDefined();

		unmount();

		// Case 2: Catalog response resolves BEFORE pricing response
		const catalogResp2 = makeDeferred<{
			ok: boolean;
			json: () => Promise<unknown>;
		}>();
		const pricingResp2 = makeDeferred<{
			ok: boolean;
			json: () => Promise<unknown>;
		}>();
		const modelsResp2 = makeDeferred<{
			ok: boolean;
			json: () => Promise<unknown>;
		}>();
		let pricingCalls2 = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn((url: string) => {
				const u = String(url);
				if (u.includes("/v1/pricing")) {
					pricingCalls2 += 1;
					return pricingCalls2 === 1
						? catalogResp2.promise
						: pricingResp2.promise;
				}
				if (u.includes("/v1/models")) {
					return modelsResp2.promise;
				}
				return Promise.resolve({ ok: false, json: async () => [] });
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("brain");

		// Resolve catalog first
		await act(async () => {
			catalogResp2.resolve({ ok: true, json: async () => pricingPayload });
		});

		// Then resolve pricing + models
		await act(async () => {
			pricingResp2.resolve({ ok: true, json: async () => pricingPayload });
			modelsResp2.resolve({
				ok: true,
				json: async () => modelsPayload,
			});
		});

		await waitFor(() => {
			const modelSelect = document.getElementById(
				"model-select",
			) as HTMLSelectElement;
		expect([...modelSelect.options].map(o => o.text)).toContain("Motif 3");
			expect(screen.getByText(/입력 260 크레딧 · 출력 1\.04K 크레딧/)).toBeDefined();
		});
		expect(screen.queryByText("가격 정보를 불러올 수 없습니다.")).toBeNull();
		expect(
			screen.getByText(/입력 260 크레딧 · 출력 1\.04K 크레딧/),
		).toBeDefined();
	});

	it("replaces a stale unavailable Naia selection with the first usable priced model", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "claude-opus-5",
				naiaKey: "gw-member",
				apiKey: "",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([
			{
				model_key: "azure:gpt-6-luna",
				input_price_per_million: 0.11,
				output_price_per_million: 0.55,
				cached_price_per_million: null,
			},
			{
				model_key: "azure:deepseek-v4-flash",
				input_price_per_million: 0.209,
				output_price_per_million: 0.561,
				cached_price_per_million: null,
			},
		]);

		render(<SettingsTab />);
		gotoSettingsTab("brain");

		await vi.waitFor(() => {
			const modelSelect = document.getElementById(
				"model-select",
			) as HTMLSelectElement;
			expect(modelSelect.value).toBe("gpt-6-luna");
			expect(
				[...modelSelect.options].map((option) => option.value),
			).not.toContain("claude-opus-5");
		});
	});

	it("does not render the assistant/expert/memory role editors (single Naia model)", () => {
		// 에픽 #589 / #598: 나이아 로그인은 모델 하나만 알고, 두뇌 화면에는
		// 보조·전문가·기억 LLM 역할 편집기를 그리지 않는다.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "codex", model: "gpt-5.4", apiKey: "" }),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		for (const role of ["expert", "sub", "memory"]) {
			expect(screen.queryByTestId(`${role}-llm-role`)).toBeNull();
			expect(screen.queryByTestId(`${role}-llm-mode`)).toBeNull();
			expect(screen.queryByTestId(`${role}-llm-provider`)).toBeNull();
			expect(screen.queryByTestId(`${role}-llm-model`)).toBeNull();
		}
	});

	it("keeps the old sub/expert role fields untouched when saving the main brain", () => {
		// 역할 편집기는 사라졌지만 옛 config 의 역할 필드는 무손실로 보존한다(에이전트 호환).
		// 저장은 main 역할만 갱신하고 sub/expert 필드는 건드리지 않는다.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "codex",
				model: "gpt-5.4",
				apiKey: "",
				llmRoles: {
					sub: { provider: "gemini", model: "gemini-3.1-flash-lite" },
					expert: { provider: "openai", model: "gpt-5.4" },
				},
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		fireEvent.click(screen.getByRole("button", { name: "Apply" }));
		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.llmRoles.main).toMatchObject({
			provider: "codex",
			model: "gpt-5.6-sol",
		});
		// 옛 sub/expert 역할 필드는 그대로 남는다.
		expect(saved.llmRoles.sub).toMatchObject({
			provider: "gemini",
			model: "gemini-3.1-flash-lite",
		});
		expect(saved.llmRoles.expert).toMatchObject({
			provider: "openai",
			model: "gpt-5.4",
		});
	});

	it("UT-SM-04: shows xhigh and does not copy it to a different model", () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", naiaKey: "test-key", llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra", thinkingLevel: "xhigh" }, sub: { inherit: "main" } } }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		expect(screen.getByTestId("thinking-level-xhigh")).toHaveAttribute("aria-checked", "true");
		expect(screen.getByTestId("thinking-level-xhigh")).toHaveTextContent(/매우 높음|Very High/);
		fireEvent.change(document.getElementById("model-select")!, { target: { value: "solar-pro4" } });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main).toMatchObject({ model: "solar-pro4" });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main.thinkingLevel).toBeUndefined();
		fireEvent.click(screen.getByTestId("thinking-level-low"));
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main.thinkingLevel).toBe("low");
		fireEvent.change(document.getElementById("model-select")!, { target: { value: "gpt-6.1-terra" } });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main.thinkingLevel).toBe("xhigh");
		expect(screen.getByTestId("thinking-level-xhigh")).toHaveAttribute("aria-checked", "true");
		fireEvent.change(document.getElementById("model-select")!, { target: { value: "solar-pro4" } });
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main.thinkingLevel).toBe("low");
	});

	it("UT-SM-04: delayed catalog fills a fresh blank main with Terra xhigh", async () => {
		localStorage.setItem("naia-config", JSON.stringify({ provider: "", model: "", apiKey: "" }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([{ model_key: "azure:gpt-6.1-terra", input_price_per_million: 1, output_price_per_million: 2, cached_price_per_million: null }]);
		render(<SettingsTab />);
		await waitFor(() => expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.main).toMatchObject({ provider: "nextain", model: "gpt-6.1-terra", thinkingLevel: "xhigh" }));
	});

	it("IT-SM-14: defaults button and online merge retain legacy memory after catalog and notification", async () => {
		localStorage.setItem("naia-adk-path", "C:\\Users\\Public\\naia-adk");
		const legacy = { provider: "nextain", model: "gpt-6.1-terra", apiKey: "", naiaKey: "test-key", memoryLlmProvider: "ollama", memoryLlmModel: "memory-model", memoryLlmBaseUrl: "http://localhost:11434", memoryLlmCredentialRef: "ref", memoryEnabled: false };
		localStorage.setItem("naia-config", JSON.stringify(legacy));
		mockInvoke.mockResolvedValue([]);
		vi.stubGlobal("fetch", vi.fn(async (url: string) => {
			const u = String(url);
			if (u.includes("/v1/pricing")) return { ok: true, json: async () => [{ model_key: "azure:gpt-5.6-luna", input_price_per_million: 0.1, output_price_per_million: 0.5, cached_price_per_million: null }] };
			if (u.includes("api/gateway/config")) return { ok: true, json: async () => ({ config: { userName: "Online name" } }) };
			if (u.includes("balance")) return { ok: true, json: async () => ({ credits: 10 }) };
			return { ok: false, json: async () => [] };
		}));
		render(<SettingsTab />);
		await waitFor(() => expect(eventListeners.get("naia_auth_complete")).toBeDefined());
		gotoSettingsTab("brain");
		await waitFor(() => expect((screen.getByTestId("small-model-select") as HTMLSelectElement).value).toBe(JSON.stringify(["ollama", "memory-model"])));
		gotoSettingsTab("profile");
		fireEvent.click(screen.getByTestId("slot-apply-defaults"));
		act(() => window.dispatchEvent(new CustomEvent("naia-config-changed")));
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}")).toMatchObject(legacy);
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").subLlmModel).toBeUndefined();
		await act(async () => { await eventListeners.get("naia_auth_complete")?.({ payload: { naiaKey: "test-key", naiaUserId: "test-user" } }); });
		fireEvent.click(await screen.findByRole("button", { name: "Use Online" }));
		act(() => window.dispatchEvent(new CustomEvent("naia-config-changed")));
		const merged = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(merged).toMatchObject({ ...legacy, userName: "Online name" });
		expect(merged.subLlmModel).toBeUndefined();
	});

	it("IT-SM-14: Naia login preserves an explicitly selected main and legacy memory model", async () => {
		localStorage.setItem("naia-adk-path", "C:\\Users\\Public\\naia-adk");
		localStorage.setItem("naia-config", JSON.stringify({ provider: "ollama", model: "local-explicit", apiKey: "", memoryLlmProvider: "ollama", memoryLlmModel: "memory-model" }));
		mockInvoke.mockResolvedValue([]);
		stubPricingFetch([{ model_key: "azure:gpt-5.6-luna", input_price_per_million: 0.1, output_price_per_million: 0.5, cached_price_per_million: null }]);
		render(<SettingsTab />);
		await vi.waitFor(() => expect(eventListeners.get("naia_auth_complete")).toBeDefined());
		await act(async () => { await eventListeners.get("naia_auth_complete")?.({ payload: { naiaKey: "test-key", naiaUserId: "test-user" } }); });
		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved).toMatchObject({ provider: "ollama", model: "local-explicit", memoryLlmProvider: "ollama", memoryLlmModel: "memory-model" });
		expect(saved.subLlmModel).toBeUndefined();
	});
	it("records a successful settings login after balance lookup without a browser failure", async () => {
		localStorage.setItem("naia-adk-path", "C:\\Users\\Public\\naia-adk");
		mockInvoke.mockResolvedValue([]);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: () => Promise.resolve({ credits: 10 }),
			}),
		);
		const choice = vi
			.spyOn(usage, "choice")
			.mockReturnValue({ enabled: true, epoch: "test" });
		const record = vi.spyOn(usage, "record").mockImplementation(() => {});
		render(<SettingsTab />);
		await waitFor(() =>
			expect(eventListeners.get("naia_auth_complete")).toBeDefined(),
		);
		fireEvent.click(screen.getByTestId("profile-login-naia"));
		await waitFor(() =>
			expect(record).toHaveBeenCalledWith(
				"login.browser.start",
				"settings",
				expect.anything(),
			),
		);
		await act(async () => {
			await eventListeners.get("naia_auth_complete")?.({
				payload: { naiaKey: "gw-test-key" },
			});
		});
		expect(record).toHaveBeenCalledWith(
			"login.credentials.saved",
			"settings",
			expect.anything(),
		);
		expect(record).not.toHaveBeenCalledWith(
			"login.attempt.fail",
			"settings",
			expect.anything(),
		);
		choice.mockRestore();
		record.mockRestore();
	});

	it("persists Naia auth callback even when no config exists yet", async () => {
		localStorage.setItem("naia-adk-path", "C:\\Users\\Public\\naia-adk");
		mockInvoke.mockResolvedValue([]);
		const authReady = vi.fn();
		window.addEventListener("naia_auth_ready", authReady);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: () => Promise.resolve({ credits: 10 }),
			}),
		);

		render(<SettingsTab />);

		await vi.waitFor(() => {
			expect(eventListeners.get("naia_auth_complete")).toBeDefined();
		});

		await act(async () => {
			await eventListeners.get("naia_auth_complete")?.({
				payload: { naiaKey: "gw-test-key", naiaUserId: "user-123" },
			});
		});
		expect(
			projectAgentMocks.stopOpenCodeProjectAgentSessions,
		).toHaveBeenCalledTimes(1);

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.provider).toBe("nextain");
		expect(saved.model).toBe("");
		expect(saved.apiKey).toBe("");
		expect(saved.naiaKey).toBe("gw-test-key");
		expect(saved.naiaUserId).toBe("user-123");
		expect(mockInvoke).toHaveBeenCalledWith("write_agent_key", {
			adkPath: "C:\\Users\\Public\\naia-adk",
			envKey: "NAIA_ANYLLM_API_KEY",
			value: "gw-test-key",
		});
		expect(mockInvoke).toHaveBeenCalledWith(
			"write_naia_config",
			expect.objectContaining({
				adkPath: "C:\\Users\\Public\\naia-adk",
				json: expect.any(String),
			}),
		);
		expect(chatServiceMocks.sendAuthUpdateStrict).toHaveBeenCalledWith(
			"gw-test-key",
			"C:\\Users\\Public\\naia-adk",
		);
		expect(chatServiceMocks.activateNaiaLlm).toHaveBeenCalledWith(
			"gw-test-key",
			"nextain",
			expect.any(String),
		);
		expect(authReady).toHaveBeenCalledTimes(1);
		window.removeEventListener("naia_auth_ready", authReady);
	});

	it("continues Naia login when OpenCode sessions fail to stop", async () => {
		localStorage.setItem("naia-adk-path", "C:\\Users\\Public\\naia-adk");
		mockInvoke.mockResolvedValue([]);
		projectAgentMocks.stopOpenCodeProjectAgentSessions.mockRejectedValueOnce(
			new Error("stop failed"),
		);
		const authReady = vi.fn();
		window.addEventListener("naia_auth_ready", authReady);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: () => Promise.resolve({ credits: 10 }),
			}),
		);

		render(<SettingsTab />);

		await vi.waitFor(() => {
			expect(eventListeners.get("naia_auth_complete")).toBeDefined();
		});

		await act(async () => {
			await eventListeners.get("naia_auth_complete")?.({
				payload: { naiaKey: "gw-test-key", naiaUserId: "user-123" },
			});
		});

		expect(secureStoreMock.set).toHaveBeenCalledWith("naiaKey", "gw-test-key");
		expect(
			JSON.parse(localStorage.getItem("naia-config") || "{}").naiaKey,
		).toBe("gw-test-key");
		expect(authReady).toHaveBeenCalledTimes(1);
		window.removeEventListener("naia_auth_ready", authReady);
	});

	it("preserves a configured Gemini main role when logging in to Naia from Settings", async () => {
		localStorage.setItem("naia-adk-path", "C:\\Users\\Public\\naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-3.5-flash",
				apiKey: "",
				llmRoles: {
					main: { provider: "gemini", model: "gemini-3.5-flash" },
					sub: { provider: "openai", model: "gpt-5.4" },
				},
			}),
		);
		mockInvoke.mockResolvedValue([]);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: () => Promise.resolve({ credits: 10 }),
			}),
		);

		render(<SettingsTab />);
		await vi.waitFor(() => {
			expect(eventListeners.get("naia_auth_complete")).toBeDefined();
		});
		await act(async () => {
			await eventListeners.get("naia_auth_complete")?.({
				payload: { naiaKey: "gw-test-key", naiaUserId: "user-123" },
			});
		});
		expect(
			projectAgentMocks.stopOpenCodeProjectAgentSessions,
		).toHaveBeenCalledTimes(1);

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.provider).toBe("gemini");
		expect(saved.model).toBe("gemini-3.5-flash");
		expect(saved.llmRoles.main).toEqual({
			provider: "gemini",
			model: "gemini-3.5-flash",
		});
		expect(saved.llmRoles.sub).toEqual({
			provider: "openai",
			model: "gpt-5.4",
		});
		expect(chatServiceMocks.activateNaiaLlm).toHaveBeenCalledWith(
			"gw-test-key",
			"gemini",
			"gemini-3.5-flash",
		);
	});

	it("shows STT provider selector with vosk option", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("voice");

		// STT provider selector is in the voice tab
		const sttSelect = document
			.querySelector('select option[value="vosk"]')
			?.closest("select") as HTMLSelectElement;
		expect(sttSelect).toBeDefined();
		// Default is empty (no provider set) — vosk is an available option
		expect(sttSelect.querySelector('option[value="vosk"]')).toBeDefined();
	});

	it("does not require a local model for Web Speech STT", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				sttProvider: "web-speech",
				sttModel: "",
				ttsEnabled: true,
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("voice");

		expect(
			await screen.findByTestId("voice-status-summary"),
		).toBeInTheDocument();
		expect(
			screen.queryByText("STT model download and selection required."),
		).toBeNull();
		// Persisted `true` is honored on mount (voice defaults ON): the ready
		// notice shows without toggling. Toggling off hides it again.
		expect(screen.getByText("Voice chat ready!")).toBeInTheDocument();
		fireEvent.click(document.getElementById("tts-toggle") as HTMLInputElement);
		expect(screen.queryByText("Voice chat ready!")).toBeNull();
	});

	it("still requires a local model for offline STT providers", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				sttProvider: "vosk",
				sttModel: "",
				ttsEnabled: true,
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("voice");

		expect(
			await screen.findByText("STT model download and selection required."),
		).toBeInTheDocument();
	});

	it("hides API key input for Claude Code CLI provider", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const providerSelect = document.getElementById(
			"provider-select",
		) as HTMLSelectElement;
		fireEvent.change(providerSelect, { target: { value: "claude-code-cli" } });
		// #313 rewrite: claude-code-cli uses the local CLI login session, so the
		// AI tab omits the API key input (no separate hint text).
		expect(screen.queryByLabelText(/^API/i)).toBeNull();
		expect(providerSelect.value).toBe("claude-code-cli");
	});

	it("shows Codex in the main provider selector without an API key field", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const providerSelect = document.getElementById(
			"provider-select",
		) as HTMLSelectElement;
		expect(providerSelect.querySelector('option[value="codex"]')).toBeTruthy();

		fireEvent.change(providerSelect, { target: { value: "codex" } });

		expect(providerSelect.value).toBe("codex");
		expect(screen.queryByLabelText(/^API/i)).toBeNull();
		const modelSelect = document.getElementById(
			"model-select",
		) as HTMLSelectElement;
		expect(modelSelect.value).toBe("gpt-5.6-sol");
		expect([...modelSelect.options].map((option) => option.value)).toEqual([
			"gpt-5.6-sol",
			"gpt-5.6-terra",
			"gpt-5.6-luna",
			"gpt-5.5",
		]);
	});

	it("checks Codex readiness without rendering CLI output or changing credentials", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "codex",
				model: "gpt-5.4",
				apiKey: "",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "cli_detect_one") {
				return Promise.resolve({
					status: "ready",
					output: "Logged in as private@example.com",
				});
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const check = await screen.findByTestId("codex-readiness-check");
		expect(check.parentElement).toHaveClass("codex-readiness-actions");
		fireEvent.click(check);

		await vi.waitFor(() => {
			expect(
				screen.getByTestId("codex-readiness-status").textContent,
			).toContain("Ready");
		});
		expect(mockInvoke).toHaveBeenCalledWith("cli_detect_one", { id: "codex" });
		expect(screen.queryByText("private@example.com")).toBeNull();
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").apiKey).toBe(
			"",
		);
	});

	it("shows Grok in the main provider selector without an API key field", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const providerSelect = document.getElementById(
			"provider-select",
		) as HTMLSelectElement;
		expect(providerSelect.querySelector('option[value="grok"]')).toBeTruthy();

		fireEvent.change(providerSelect, { target: { value: "grok" } });

		expect(providerSelect.value).toBe("grok");
		expect(screen.queryByLabelText(/^API/i)).toBeNull();
		const modelSelect = document.getElementById(
			"model-select",
		) as HTMLSelectElement;
		expect(modelSelect.value).toBe("grok-4.6");
		expect([...modelSelect.options].map((option) => option.value)).toEqual([
			"grok-4.6",
			"grok-4.5",
		]);
	});

	it("checks Grok readiness without rendering CLI output or changing credentials", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "grok",
				model: "grok-4.6",
				apiKey: "",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "cli_detect_one") {
				return Promise.resolve({
					status: "ready",
					output: "You are logged in as private@example.com",
				});
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const check = await screen.findByTestId("grok-readiness-check");
		expect(check.parentElement).toHaveClass("grok-readiness-actions");
		fireEvent.click(check);

		await vi.waitFor(() => {
			expect(screen.getByTestId("grok-readiness-status").textContent).toContain(
				"Ready",
			);
		});
		expect(mockInvoke).toHaveBeenCalledWith("cli_detect_one", { id: "grok" });
		expect(screen.queryByText("private@example.com")).toBeNull();
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").apiKey).toBe(
			"",
		);
	});

	it.each([
		{
			name: "stale legacy mirror",
			// #602: 직결 gemini 는 제거됐다 — 무시돼야 할 낡은 레거시 값도 남는 공급자로 둔다.
			legacy: { provider: "nextain", model: "deepseek-v4-flash" },
		},
		{
			name: "role-only config",
			legacy: {},
		},
	])(
		"hydrates the authoritative main role and preserves metadata on save ($name)",
		async ({ legacy }) => {
			localStorage.setItem("naia-adk-path", "/tmp/settings-role-test-adk");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					onboardingComplete: true,
					// The legacy fields are stale or absent. The structured main role
					// is the persisted source of truth for the editable brain controls.
					...legacy,
					apiKey: "stored-api-key",
					llmRoles: {
						main: {
							provider: "codex",
							model: "gpt-5.4",
							credentialRef: "codex-cred",
							baseUrl: "https://proxy.example/v1",
						},
					},
				}),
			);
			mockInvoke.mockResolvedValue([]);
			render(<SettingsTab />);
			gotoSettingsTab("brain");

			await vi.waitFor(() => {
				expect(
					(document.getElementById("provider-select") as HTMLSelectElement)
						.value,
				).toBe("codex");
				expect(
					(document.getElementById("model-select") as HTMLSelectElement).value,
				).toBe("gpt-5.6-sol");
			});

			fireEvent.click(screen.getByRole("button", { name: "Apply" }));
			await vi.waitFor(() => {
				const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
				expect(saved.llmRoles?.main).toEqual(
					expect.objectContaining({
						provider: "codex",
						model: "gpt-5.6-sol",
						credentialRef: "codex-cred",
						baseUrl: "https://proxy.example/v1",
					}),
				);
			});
		},
	);

	it.each([
		{
			name: "same-provider model change",
			nextProvider: "codex",
			nextModel: "gpt-5.5",
			preservesMetadata: true,
		},
		{
			// #602: 직결 gemini/openai 는 제거됐다 — 공급자 전환은 남는 CLI 공급자끼리 검증한다.
			name: "provider change",
			nextProvider: "grok",
			nextModel: "grok-4.6",
			preservesMetadata: false,
		},
	])(
		"preserves connection metadata only when the provider stays the same ($name)",
		async ({ nextProvider, nextModel, preservesMetadata }) => {
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					onboardingComplete: true,
					provider: "codex",
					model: "gpt-5.4",
					apiKey: "stored-api-key",
					llmRoles: {
						main: {
							provider: "codex",
							model: "gpt-5.4",
							credentialRef: "codex-cred",
							baseUrl: "https://proxy.example/v1",
						},
					},
				}),
			);
			mockInvoke.mockResolvedValue([]);
			render(<SettingsTab />);
			gotoSettingsTab("brain");

			const providerSelect = () =>
				document.getElementById("provider-select") as HTMLSelectElement;
			const modelSelect = () =>
				document.getElementById("model-select") as HTMLSelectElement;
			await vi.waitFor(() => expect(providerSelect().value).toBe("codex"));

			if (nextProvider !== "codex") {
				fireEvent.change(providerSelect(), {
					target: { value: nextProvider },
				});
				await vi.waitFor(() =>
					expect(providerSelect().value).toBe(nextProvider),
				);
			}

			await vi.waitFor(() =>
				expect(
					[...modelSelect().options].map((option) => option.value),
				).toContain(nextModel),
			);
			fireEvent.change(modelSelect(), { target: { value: nextModel } });
			await vi.waitFor(() => expect(modelSelect().value).toBe(nextModel));
			fireEvent.click(screen.getByRole("button", { name: "Apply" }));

			await vi.waitFor(() => {
				const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
				expect(saved.llmRoles?.main).toEqual(
					expect.objectContaining({
						provider: nextProvider,
						model: nextModel,
					}),
				);
				if (preservesMetadata) {
					expect(saved.llmRoles.main).toEqual(
						expect.objectContaining({
							credentialRef: "codex-cred",
							baseUrl: "https://proxy.example/v1",
						}),
					);
				} else {
					expect(saved.llmRoles.main.credentialRef).toBeUndefined();
					expect(saved.llmRoles.main.baseUrl).toBeUndefined();
				}
			});
		},
	);

	it("saves the main brain as a role setting", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "codex",
				model: "gpt-5.4",
				apiKey: "",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		fireEvent.click(screen.getByRole("button", { name: "Apply" }));
		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.llmRoles).toEqual(
			expect.objectContaining({
				main: expect.objectContaining({
					provider: "codex",
					model: "gpt-5.6-sol",
				}),
			}),
		);
	});

	it.each([
		"deepseek-v4-flash",
		"solar-pro4",
		"solar-mini",
		"motif-3",
		"gpt-5.6-luna",
	])(
		"keeps the live Naia-account model %s selectable and persisted",
		async (modelId) => {
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					onboardingComplete: true,
					provider: "nextain",
					model: modelId,
					apiKey: "",
				}),
			);
			mockInvoke.mockResolvedValue([]);
			render(<SettingsTab />);
			gotoSettingsTab("brain");
			const select = screen.getByRole("combobox", {
				name: "Main model",
			}) as HTMLSelectElement;
			expect([...select.options].map((option) => option.value)).toContain(
				modelId,
			);
			expect(select.value).toBe(modelId);
			fireEvent.click(screen.getByRole("button", { name: "Apply" }));
			expect(
				JSON.parse(localStorage.getItem("naia-config") || "{}"),
			).toMatchObject({ provider: "nextain", model: modelId });
		},
	);

	it("shows a safe Codex login-required state and clears it on provider switch", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				onboardingComplete: true,
				provider: "codex",
				model: "gpt-5.4",
			}),
		);
		mockInvoke.mockImplementation((command: string) =>
			Promise.resolve(
				command === "cli_detect_one" ? { status: "login-required" } : [],
			),
		);

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.click(await screen.findByTestId("codex-readiness-check"));
		await vi.waitFor(() => {
			expect(
				screen.getByTestId("codex-readiness-status").textContent,
			).toContain("Login required");
		});

		fireEvent.change(document.getElementById("provider-select")!, {
			target: { value: "gemini" },
		});
		expect(screen.queryByTestId("codex-readiness")).toBeNull();
	});

	it("renders VRM model picker — shows empty state when no VRMs in naia-settings", () => {
		// No adkPath set → listNaiaAssets returns [] without calling invoke
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Empty state message is shown in the vrm-list
		gotoAvatarVrm();
		expect(screen.getByText(/vrm-files|VRM 파일을 추가/i)).toBeDefined();
	});

	it("renders VRM items from naia-settings when invoke returns filenames", async () => {
		// Set adkPath so listNaiaAssets actually calls invoke
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "list_naia_assets")
				return Promise.resolve(["01-OL_Woman.vrm", "02-Hood_Boy.vrm"]);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoAvatarVrm();

		await vi.waitFor(() => {
			// VRM items rendered with labels matching filenames (minus .vrm)
			expect(screen.getByText("01-OL_Woman")).toBeDefined();
			expect(screen.getByText("02-Hood_Boy")).toBeDefined();
		});
	});

	it("renders background image picker with 없음(기본) option", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Background is now a dropdown in general tab (under theme, #10)
		gotoSettingsTab("general");
		expect(screen.getByText(/없음 \(기본\)|None \(Default\)/i)).toBeDefined();
	});

	it("renders VRM import file button", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoAvatarVrm();
		expect(screen.getByText(/파일 추가|Add file/i)).toBeDefined();
	});

	it("preserves the configured NVA Host without forcing a local TRT profile", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				ollamaHost: "http://gpu-box.local:11434",
				naiaKey: "nk",
				localGpuTier: "auto",
				cascadeRuntimeUrl: "https://cascade.example.invalid:9449",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoSettingsTab("avatar");

		const option = document.querySelector(
			'option[value="naia-video-avatar"]',
		) as HTMLOptionElement;
		await vi.waitFor(() => expect(option.disabled).toBe(false));
		fireEvent.change(option.parentElement as HTMLSelectElement, {
			target: { value: "naia-video-avatar" },
		});

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.avatarProvider).toBe("naia-video-avatar");
		expect(saved.nvaModel).toBeTruthy();
		expect(saved.cascadeRuntimeUrl).toBeUndefined();
		expect(saved.local8gFocus).toBeUndefined();
	});

	it("selects VRM item from naia-settings and marks as active", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "list_naia_assets")
				return Promise.resolve(["01-OL_Woman.vrm"]);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoAvatarVrm();

		const vrmBtn = await screen.findByText("01-OL_Woman");
		// Click the parent button
		fireEvent.click(vrmBtn.closest("button")!);
		expect(vrmBtn.closest("button")!.className).toContain("active");
	});

	it("renders memory section with empty state", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Switch to the memory tab first (tab bar separates memory from settings)
		gotoSettingsTab("memory");
		// Multiple elements match /Memory/i (Memory Adapter, Memory LLM, etc.) — use getAllByText
		expect(screen.getAllByText(/기억|Memory/i).length).toBeGreaterThan(0);
		expect(screen.getByText(/저장된 기억이|No stored memories/i)).toBeDefined();
	});

	it("renders facts when available", async () => {
		mockInvoke.mockResolvedValue([
			{
				id: "f1",
				content: "favorite_lang is Rust",
				entities: ["Rust"],
				topics: ["programming"],
				createdAt: 1000,
				updatedAt: 1000,
				importance: 0.5,
				recallCount: 0,
				lastAccessed: 1000,
				strength: 1.0,
				sourceEpisodes: [],
			},
		]);
		render(<SettingsTab />);
		// Switch to the memory tab first
		gotoSettingsTab("memory");

		await vi.waitFor(() => {
			expect(screen.getByText("favorite_lang is Rust")).toBeDefined();
			expect(screen.getByText("Rust")).toBeDefined();
		});
	});

	it("saves config with VRM model from naia-settings", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "gemini", model: "gemini-3.5-flash" }),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "list_naia_assets")
				return Promise.resolve(["01-OL_Woman.vrm"]);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);

		// VRM picker lives on the avatar tab — select VRM (auto-applies via handleVrmSelect)
		gotoAvatarVrm();
		const vrmItem = await screen.findByText("01-OL_Woman");
		fireEvent.click(vrmItem.closest("button")!);

		// VRM auto-applied — verify immediately without Save
		const savedVrm = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(savedVrm.vrmModel).toContain("01-OL_Woman.vrm");
	});

	it("renders theme picker", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		expect(screen.getByTestId("appearance-espresso")).toBeDefined();
		expect(screen.getByTestId("appearance-midnight")).toBeDefined();
	});

	it("shows error for empty API key", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Provider/API key + the save error banner live on the AI tab.
		gotoSettingsTab("brain");
		const saveBtn = document.querySelector(".settings-save-btn") as HTMLElement;
		fireEvent.click(saveBtn);
		expect(screen.getByText(/입력해주세요|enter.*api/i)).toBeDefined();
	});

	it("keeps a saved config when the Agent is stopped during reload", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "codex", model: "gpt-5.4" }),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "reload_agent_settings") {
				return Promise.resolve({
					available: false,
					memoryStatus: "next_start",
				});
			}
			if (command === "read_naia_ui_config") return Promise.resolve("{}");
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		fireEvent.click(document.querySelector(".settings-save-btn")!);

		await waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith(
				"write_naia_config",
				expect.objectContaining({ adkPath: "/home/user/naia-adk" }),
			),
		);
		expect(mockInvoke).toHaveBeenCalledWith("reload_agent_settings");
		expect(screen.queryByText(/memory reload rejected/)).toBeNull();
	});

	it("shows a reset failure on the general tab", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		mockInvoke.mockImplementation((command: string) => {
			if (command === "reset_naia_config_files") {
				return Promise.reject(new Error("settings files are locked"));
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("general");
		fireEvent.click(
			document.querySelector(".settings-danger-zone .settings-reset-btn")!,
		);
		fireEvent.click(
			document.querySelector(".reset-confirm-app .settings-reset-btn")!,
		);

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"settings files are locked",
		);
	});

	it("clears OPFS + config, marks pending onboarding, and reloads when Reset is clicked in Web mode", async () => {
		setWebAssetsModeForTests(true);
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({ onboardingComplete: true, userName: "WebUser" }),
		);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ onboardingComplete: true, userName: "WebUser" }),
		);
		localStorage.setItem("naia-remote-key", "naia-web-key");

		const reloadSpy = vi.fn();
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...originalLocation, reload: reloadSpy },
		});

		try {
			render(<SettingsTab />);
			gotoSettingsTab("general");
			fireEvent.click(document.querySelector('[data-general-page="reset"]')!);
			fireEvent.click(
				document.querySelector(".settings-danger-zone .settings-reset-btn")!,
			);
			fireEvent.click(
				document.querySelector(".reset-confirm-app .settings-reset-btn")!,
			);

			await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
			expect(await fs.exists("naia-adk/naia-settings/config.json")).toBe(false);
			expect(localStorage.getItem("naia-config")).toBeNull();
			expect(localStorage.getItem("naia-remote-key")).toBe("naia-web-key");
			expect(hasWebResetPendingOnboarding()).toBe(true);
			expect(screen.queryByRole("alert")).toBeNull();
		} finally {
			Object.defineProperty(window, "location", {
				configurable: true,
				value: originalLocation,
			});
			setWebAssetsModeForTests(null);
			setWebFsForTests(null);
			sessionStorage.clear();
		}
	});
});

// ── UC-UI-FONT-SCALE-20261105: 글자 크기 ─────────────────────────────────────

describe("SettingsTab — UI font scale (UC-UI-FONT-SCALE-20261105)", () => {
	afterEach(async () => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
		document.documentElement.style.removeProperty("--ui-font-scale");
		delete document.documentElement.dataset.uiFontScale;
		await setLocale("en");
	});

	function fontScaleRadios() {
		const group = screen.getByRole("radiogroup", { name: "Font size" });
		return Array.from(
			group.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
		);
	}

	it("defaults to Normal when nothing is stored", () => {
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "gemini", model: "gemini-2.5-flash" }),
		);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const radios = fontScaleRadios();
		expect(radios.map((radio) => radio.textContent)).toEqual([
			"Small",
			"Normal",
			"Large",
			"Extra large",
		]);
		const checked = radios.filter(
			(radio) => radio.getAttribute("aria-checked") === "true",
		);
		expect(checked.map((radio) => radio.textContent)).toEqual(["Normal"]);
		// roving tabindex: only the selected option is in the tab order
		expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1, -1]);
	});

	it("shows the persisted choice and treats an unknown value as Normal", () => {
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "gemini", uiFontScale: "large" }),
		);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		expect(screen.getByTestId("ui-font-scale-large")).toHaveAttribute(
			"aria-checked",
			"true",
		);
		cleanup();

		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "gemini", uiFontScale: "gigantic" }),
		);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		expect(screen.getByTestId("ui-font-scale-normal")).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});

	it("applies immediately and saves without the Save button", () => {
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "gemini", model: "gemini-2.5-flash" }),
		);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		fireEvent.click(screen.getByTestId("ui-font-scale-xlarge"));

		const root = document.documentElement;
		expect(root.style.getPropertyValue("--ui-font-scale")).toBe("1.5");
		expect(root.dataset.uiFontScale).toBe("xlarge");
		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.uiFontScale).toBe("xlarge");
		// other settings survive the immediate save
		expect(saved.model).toBe("gemini-2.5-flash");
		expect(screen.getByTestId("ui-font-scale-xlarge")).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});

	it("moves the selection with arrow keys and Home/End", () => {
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem("naia-config", JSON.stringify({ provider: "gemini" }));
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const normal = screen.getByTestId("ui-font-scale-normal");
		normal.focus();
		fireEvent.keyDown(normal, { key: "ArrowLeft" });
		const small = screen.getByTestId("ui-font-scale-small");
		expect(small).toHaveAttribute("aria-checked", "true");
		expect(document.activeElement).toBe(small);
		expect(
			document.documentElement.style.getPropertyValue("--ui-font-scale"),
		).toBe("0.9");

		fireEvent.keyDown(small, { key: "End" });
		expect(screen.getByTestId("ui-font-scale-xlarge")).toHaveAttribute(
			"aria-checked",
			"true",
		);
		fireEvent.keyDown(screen.getByTestId("ui-font-scale-xlarge"), {
			key: "ArrowRight",
		});
		// wraps around
		expect(screen.getByTestId("ui-font-scale-small")).toHaveAttribute(
			"aria-checked",
			"true",
		);
		expect(
			JSON.parse(localStorage.getItem("naia-config") || "{}").uiFontScale,
		).toBe("small");
	});
});

// ── #298: SettingsTab Memory tab ─────────────────────────────────────────────

describe("SettingsTab — memory tab (#298)", () => {
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("renders the nine retained settings tabs", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		const tabBar = document.querySelector(".settings-tab-bar");
		expect(tabBar).toBeTruthy();
		// #610 removed Connections; the other nine tabs plus standalone local remain reachable.
		const tabBtns = document.querySelectorAll(".settings-tab-btn");
		expect(tabBtns.length).toBe(10);
	});

	it("keeps memory backup controls disabled until native support exists", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("memory");

		expect(
			screen.getByText("Backup feature is coming in a future version."),
		).toBeInTheDocument();
		const password = screen.getByPlaceholderText(
			"Backup password",
		) as HTMLInputElement;
		const exportButton = screen.getByRole("button", { name: "Export" });
		const importButton = screen.getByRole("button", { name: "Import" });
		const createElement = vi.spyOn(document, "createElement");

		expect(password).toBeDisabled();
		expect(exportButton).toBeDisabled();
		expect(importButton).toBeDisabled();

		fireEvent.click(exportButton);
		fireEvent.keyDown(exportButton, { key: "Enter", code: "Enter" });
		fireEvent.keyDown(exportButton, { key: " ", code: "Space" });
		fireEvent.click(importButton);
		fireEvent.keyDown(importButton, { key: "Enter", code: "Enter" });
		fireEvent.keyDown(importButton, { key: " ", code: "Space" });

		expect(mockInvoke).not.toHaveBeenCalledWith(
			"memory_export_backup",
			expect.anything(),
		);
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"memory_import_backup",
			expect.anything(),
		);
		expect(createElement).not.toHaveBeenCalledWith("input");
		expect(createElement).not.toHaveBeenCalledWith("a");
		expect(screen.queryByText("✓")).not.toBeInTheDocument();
		createElement.mockRestore();
	});

	it("keeps radio DJ parameters under skills and exhibition parameters under General", async () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("skills");
		const radioDjCard = await screen.findByTestId("youtube-bgm-skill-settings", {}, { timeout: 10000 });
		expect(radioDjCard).toBeDefined();
		expect(screen.getByText("Y Music Radio DJ")).toBeDefined();
		expect(screen.queryByText("skill_youtube_bgm")).toBeNull();
		expect(screen.queryByTestId("proactive-speech-profile")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /Y Music Radio DJ/ }));
		expect(screen.getByText("skill_youtube_bgm")).toBeDefined();
		const skillProfile = screen.getByTestId(
			"proactive-speech-profile",
		) as HTMLSelectElement;
		expect(
			Array.from(skillProfile.options).map((option) => option.value),
		).toEqual(["disabled", "personal_radio_dj"]);
		expect(screen.getByTestId("proactive-bgm-autoplay")).toBeDefined();
		expect(
			(screen.getByTestId("proactive-idle-ms") as HTMLInputElement).value,
		).toBe("120000");
		expect(
			(screen.getByTestId("proactive-interval-ms") as HTMLInputElement).value,
		).toBe("900000");
		expect(
			(screen.getByTestId("proactive-timezone") as HTMLInputElement).value,
		).not.toBe("");
		expect(screen.queryByTestId("proactive-knowledge-scope")).toBeNull();

		gotoSettingsTab("general");
		expect(screen.getByTestId("proactive-speech-settings")).toBeDefined();
		expect(screen.getByTestId("proactive-knowledge-scope")).toBeDefined();
		expect(screen.queryByTestId("proactive-bgm-autoplay")).toBeNull();
		expect(
			Array.from(
				(screen.getByTestId("proactive-speech-profile") as HTMLSelectElement)
					.options,
			).map((option) => option.value),
		).toEqual(["disabled", "exhibition_intro"]);
	});

	it("does not expose a GPU profile or start local voice from detection", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				avatarProvider: "naia-video-avatar",
				nvaModel: "naia",
				localGpuTier: "windows-voice-6g",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) =>
			cmd === "detect_gpu_vram" ? Promise.resolve(8) : Promise.resolve([]),
		);

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		await vi.waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("detect_gpu_vram"),
		);

		expect(document.getElementById("local-gpu-tier")).toBeNull();
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"start_voxcpm2",
			expect.anything(),
		);
		const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(saved.provider).toBe("ollama");
		expect(saved.model).toBe("qwen3:8b");
		expect(saved.avatarProvider).toBe("naia-video-avatar");
	});

	it("keeps the avatar runtime card out of Profile across config changes", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				avatarProvider: "vrm",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) =>
			cmd === "detect_gpu_vram" ? Promise.resolve(8) : Promise.resolve([]),
		);

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		expect(screen.queryByTestId("slot-group-avatar")).toBeNull();
		expect(screen.queryByTestId("slot-avatar")).toBeNull();

		// Something outside this tab (login hydration, another tab) switches the
		// live config to NVA and announces it — Settings must follow, not stay
		// stuck showing the stale VRM detail it had at mount.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				avatarProvider: "naia-video-avatar",
				nvaModel: "naia",
			}),
		);
		window.dispatchEvent(new CustomEvent("naia-config-changed"));

		await vi.waitFor(() => {
			expect(screen.queryByTestId("slot-group-avatar")).toBeNull();
			expect(screen.queryByTestId("slot-avatar")).toBeNull();
		});
	});

	it.skip("retired: selects the visible Windows TRT profile without replacing the external brain", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "nextain",
				// localhost raw /tts 잔재 — 로컬 티어 선택이 로컬 façade 기본(:8910)으로 교정해야 한다.
				vllmTtsHost: "http://localhost:8892",
				// 음성 전용 티어를 선택해도 독립적인 사전 생성 NVA 선택은 유지해야 한다.
				avatarProvider: "naia-video-avatar",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(16);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		await vi.waitFor(() => {
			expect(document.getElementById("local-gpu-tier")).toBeTruthy();
		});
		fireEvent.change(document.getElementById("local-gpu-tier") as HTMLElement, {
			target: { value: "windows-voice-6g" },
		});

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.provider).toBe("nextain");
		expect(saved.model).toBe("gemini-3.5-flash");
		// 음성: 로컬 음성으로 자동 전환 + 원격 호스트 잔재를 로컬 façade 기본으로 교정.
		expect(saved.ttsProvider).toBe("naia-local-voice");
		expect(saved.ttsEnabled).toBe(true);
		expect(saved.vllmTtsHost).toBe("http://127.0.0.1:8910");
		expect(saved.localGpuTier).toBe("windows-voice-6g");
		expect(saved.avatarProvider).toBe("naia-video-avatar");
	});

	it.skip("retired: GPU profile 8GB stages local voice while preserving the external LLM and VRM", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				ollamaHost: "http://gpu-box.local:11434",
				naiaKey: "nk",
				ttsProvider: "nextain",
				vllmTtsHost: "http://localhost:8892",
				avatarProvider: "vrm",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		await vi.waitFor(() => {
			expect(document.getElementById("local-gpu-tier")).toBeTruthy();
		});
		fireEvent.change(document.getElementById("local-gpu-tier") as HTMLElement, {
			target: { value: "windows-voice-6g" },
		});

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.localGpuTier).toBe("windows-voice-6g");
		expect(saved.provider).toBe("ollama");
		expect(saved.model).toBe("qwen3:8b");
		expect(saved.ollamaHost).toBe("http://gpu-box.local:11434");
		expect(saved.ollamaNumGpu).toBeUndefined();
		expect(saved.ttsProvider).toBe("naia-local-voice");
		expect(saved.ttsEnabled).toBe(true);
		expect(saved.vllmTtsHost).toBe("http://127.0.0.1:8910");
		expect(saved.avatarProvider).toBe("vrm");
	});

	it.skip("retired: describes local GPU profiles by capability without engine implementation names", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-2.5-flash-live",
				naiaKey: "nk",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) =>
			cmd === "detect_gpu_vram" ? Promise.resolve(8) : Promise.resolve([]),
		);
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		const select = await vi.waitFor(() => {
			const element = document.getElementById("local-gpu-tier");
			expect(element).toBeTruthy();
			return element as HTMLSelectElement;
		});
		const labels = Array.from(select.options).map(
			(option) => option.textContent ?? "",
		);
		expect(labels.some((label) => label.includes("NVIDIA GPU 6GB+"))).toBe(
			true,
		);
		expect(labels.join(" ")).not.toMatch(
			/VoxCPM2|Ditto|TensorRT|CUDA INT8|NVIDIA RTX/,
		);
	});

	it.skip("retired: GPU profile 6GB stages VoxCPM2 while preserving the external LLM and pre-baked NVA", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				ollamaHost: "http://gpu-box.local:11434",
				naiaKey: "nk",
				ttsProvider: "nextain",
				avatarProvider: "naia-video-avatar",
				nvaModel: "stale.nva",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(6);
			if (cmd === "start_voxcpm2") {
				return Promise.resolve(
					JSON.stringify({ facade_port: 8910, services: ["tts"] }),
				);
			}
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		const select = document.getElementById(
			"local-gpu-tier",
		) as HTMLSelectElement;
		const option = select.querySelector(
			'option[value="windows-voice-6g"]',
		) as HTMLOptionElement;
		await vi.waitFor(() => expect(option.disabled).toBe(false));
		fireEvent.change(select, { target: { value: "windows-voice-6g" } });

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.localGpuTier).toBe("windows-voice-6g");
		expect(saved.provider).toBe("ollama");
		expect(saved.model).toBe("qwen3:8b");
		expect(saved.ollamaHost).toBe("http://gpu-box.local:11434");
		expect(saved.ttsProvider).toBe("naia-local-voice");
		expect(saved.ttsEnabled).toBe(true);
		expect(saved.vllmTtsHost).toBe("http://127.0.0.1:8910");
		expect(saved.avatarProvider).toBe("naia-video-avatar");
		expect(saved.nvaModel).toBe("stale.nva");
	});

	it.skip("retired: blocks a hardware profile change without a Naia login", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "ollama", model: "qwen3:8b" }),
		);
		let localVoiceStarted = false;
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(6);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: localVoiceStarted ? "ready" : "ready-to-start",
					ready: localVoiceStarted,
					canStart: true,
					summary: "Ready",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				localVoiceStarted = true;
				return Promise.resolve(JSON.stringify({ facade_port: 8910 }));
			}
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		const select = document.getElementById(
			"local-gpu-tier",
		) as HTMLSelectElement;
		expect(select.disabled).toBe(true);
		fireEvent.change(select, { target: { value: "windows-voice-6g" } });

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.localGpuTier).toBeUndefined();
		expect(mockInvoke).not.toHaveBeenCalledWith("start_voxcpm2");
		expect(screen.getByTestId("local-profile-hint").textContent).toMatch(
			/registered Naia members.*log in/i,
		);
	});

	it("does not expose a separate installer button or install before user selection", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "edge",
				ttsEnabled: false,
				localVoiceEnabled: false,
			}),
		);
		let installed = false;
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_installation_status") {
				if (installed) {
					return Promise.resolve({
						phase: "ready-to-start",
						ready: false,
						canStart: true,
						summary: "VoxCPM2 runtime is ready.",
						steps: [],
					});
				}
				return Promise.resolve({
					phase: "blocked",
					ready: false,
					canStart: false,
					summary:
						"Local runtime installation is blocked because required package artifacts are missing.",
					steps: [
						{
							id: "cascade-service-bundle",
							label: "Cascade service bundle",
							state: "blocked",
							action: "install",
							actionAvailable: true,
							progressPercent: 0,
							retryable: true,
							failure: {
								code: "CASCADE_SERVICE_BUNDLE_MISSING",
								message:
									"VoxCPM2 or voice facade service files are not packaged.",
								retryable: true,
							},
						},
					],
				});
			}
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "install_voxcpm2_runtime") {
				installed = true;
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "VoxCPM2 runtime is ready.",
					steps: [],
				});
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		await vi.waitFor(() => {
			expect(screen.queryByText(/Cascade service bundle/i)).toBeNull();
			expect(screen.queryByText(/CASCADE_SERVICE_BUNDLE_MISSING/i)).toBeNull();
		});
		gotoSettingsTab("voice");
		expect(screen.queryByText(/Cascade service bundle/i)).toBeNull();
		expect(mockInvoke).not.toHaveBeenCalledWith("start_voxcpm2");
		expect(screen.queryByTestId("local-voice-install-runtime")).toBeNull();
		expect(mockInvoke).not.toHaveBeenCalledWith("install_voxcpm2_runtime");
	});

	it.skip("retired (VoxCPM2): selecting VoxCPM2 installs, starts, health-checks, then commits the provider", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "edge",
				ttsEnabled: false,
				localVoiceEnabled: false,
			}),
		);
		let installed = false;
		let started = false;
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: started ? "ready" : installed ? "ready-to-start" : "blocked",
					ready: started,
					canStart: installed,
					summary: installed ? "VoxCPM2 TensorRT ready" : "Install required",
					steps: installed
						? []
						: [
								{
									id: "trt-voice-service",
									label: "TensorRT voice service",
									state: "blocked",
									action: "install",
									actionAvailable: true,
									progressPercent: 0,
									retryable: true,
									failure: null,
								},
							],
				});
			if (command === "install_voxcpm2_runtime") {
				installed = true;
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "VoxCPM2 TensorRT ready",
					steps: [],
				});
			}
			if (command === "start_voxcpm2") {
				started = true;
				return Promise.resolve(JSON.stringify({ facade_port: 8910 }));
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith("install_voxcpm2_runtime", {
				gpuIndex: null,
			});
			expect(mockInvoke).toHaveBeenCalledWith("start_voxcpm2", {
				expectedLoaderProfile: "windows_trt_6g",
				// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
				gpuIndex: null,
			});
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("naia-local-voice");
			expect(saved.localVoiceEnabled).toBe(true);
			expect(saved.ttsEnabled).toBe(true);
		});
	});

	it.skip("retired (VoxCPM2): #507: selecting Local voice on an installed engine auto-starts without reverting", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "edge",
				ttsEnabled: false,
				localVoiceEnabled: false,
			}),
		);
		let started = false;
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: started ? "ready" : "ready-to-start",
					ready: started,
					canStart: true,
					summary: "Local runtime files are ready.",
					steps: [],
				});
			if (command === "start_voxcpm2") {
				started = true;
				return Promise.resolve(JSON.stringify({ facade_port: 8910 }));
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith("start_voxcpm2", {
				expectedLoaderProfile: "windows_trt_6g",
				// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
				gpuIndex: null,
			});
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("naia-local-voice");
			expect(saved.ttsEnabled).toBe(true);
			expect(saved.localVoiceEnabled).toBe(true);
		});
		// Already installed: the selection must start it, never reinstall.
		expect(mockInvoke).not.toHaveBeenCalledWith("install_voxcpm2_runtime");
	});

	it.skip("retired (VoxCPM2): #507: a failed Local voice start surfaces the reason and the explicit revert", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "edge",
				ttsEnabled: true,
				localVoiceEnabled: false,
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "Local runtime files are ready.",
					steps: [],
				});
			if (command === "start_voxcpm2")
				return Promise.reject(new Error("TRT service failed to start"));
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("edge");
			// The revert is explicit: reason + restored notice, visible on the
			// profile surface that hosted the selection (no silent snap-back).
			const status = screen.getByTestId("profile-voice-status");
			expect(status.textContent).toContain("TRT service failed to start");
			expect(status.textContent).toMatch(/restored/i);
		});
	});

	it.skip("retired (VoxCPM2): restores the exact prior TTS selection when VoxCPM2 start fails", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "edge",
				ttsEnabled: true,
				localVoiceEnabled: false,
				vllmTtsHost: "http://voice-before-selection.local",
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "VoxCPM2 TensorRT ready",
					steps: [],
				});
			if (command === "start_voxcpm2")
				return Promise.reject(new Error("TRT service failed to start"));
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("edge");
			expect(saved.ttsEnabled).toBe(true);
			expect(saved.localVoiceEnabled).toBe(false);
			expect(saved.vllmTtsHost).toBe("http://voice-before-selection.local");
			const writes = mockInvoke.mock.calls.filter(
				([command]) => command === "write_slots_manifest",
			);
			expect(writes.length).toBeGreaterThan(0);
			const manifest = JSON.parse(writes.at(-1)?.[1]?.json as string);
			expect(manifest.slots.tts.provider).toBe("edge");
			expect(secureStoreMock.delete).not.toHaveBeenCalledWith("naiaKey");
		});
	});

	it.skip("retired (VoxCPM2): clears only a rejected VoxCPM2 credential and asks the member to log in", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "gw-stale",
				ttsProvider: "edge",
				ttsEnabled: true,
				localVoiceEnabled: false,
			}),
		);
		secureStoreMock.get.mockImplementation((key: string) =>
			Promise.resolve(key === "naiaKey" ? "gw-stale" : null),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "VoxCPM2 TensorRT ready",
					steps: [],
				});
			if (command === "start_voxcpm2")
				return Promise.reject(new Error("voxcpm2_naia_member_login_required"));
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			expect(secureStoreMock.delete).toHaveBeenCalledWith("naiaKey");
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.naiaKey).toBeUndefined();
			expect(saved.naiaUserId).toBeUndefined();
			expect(saved.localVoiceEnabled).toBe(false);
			expect(saved.ttsEnabled).toBe(false);
			expect(screen.getAllByText(/Naia account/i).length).toBeGreaterThan(0);
		});
	});

	it.skip("retired (VoxCPM2): preserves the gateway credential when VoxCPM2 entitlement is rejected", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "gw-stale",
				naiaUserId: "member-1",
				ttsProvider: "edge",
				ttsEnabled: true,
				localVoiceEnabled: false,
			}),
		);
		secureStoreMock.get.mockImplementation((key: string) =>
			Promise.resolve(key === "naiaKey" ? "gw-stale" : null),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "read_naia_config")
				return Promise.resolve(localStorage.getItem("naia-config") ?? "{}");
			if (command === "read_naia_ui_config") return Promise.resolve("{}");
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "VoxCPM2 TensorRT ready",
					steps: [],
				});
			if (command === "start_voxcpm2")
				return Promise.reject(new Error("voxcpm2_entitlement_rejected"));
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith(
				"start_voxcpm2",
				expect.objectContaining({
					expectedLoaderProfile: "windows_trt_6g",
					gpuIndex: null,
				}),
			);
		});
		await vi.waitFor(() => {
			expect(screen.getByTestId("profile-voice-status")).toHaveTextContent(
				/Host voice engine error/i,
			);
			expect(secureStoreMock.delete).not.toHaveBeenCalledWith("naiaKey");
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.naiaKey).toBe("gw-stale");
			expect(saved.naiaUserId).toBe("member-1");
			expect(saved.localVoiceEnabled).toBe(false);
			expect(saved.ttsEnabled).toBe(true);
			expect(saved.ttsProvider).toBe("edge");
		});
	});

	it.skip("retired: restores an explicitly saved 8GB profile without replacing the external LLM", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				localGpuTier: "windows-voice-6g",
				local8gFocus: "llm",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary:
						"Local runtime files are ready. Services have not been started yet.",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				return Promise.resolve(
					JSON.stringify({ facade_port: 8910, services: [] }),
				);
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.provider).toBe("nextain");
			expect(saved.model).toBe("gemini-3.5-flash");
			expect(saved.ollamaNumGpu).toBeUndefined();
			expect(saved.ttsProvider).toBe("naia-local-voice");
			expect(saved.vllmTtsHost).toBe("http://127.0.0.1:8910");
			expect(saved.avatarProvider).toBe("vrm");
			expect(mockInvoke).toHaveBeenCalledWith("start_voxcpm2", {
				expectedLoaderProfile: "windows_trt_6g",
				// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
				gpuIndex: null,
			});
		});
	});

	it.skip("retired: restores a secret-backed 6GB profile and writes an account-gated voice manifest", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "codex",
				model: "gpt-5.4",
				localGpuTier: "windows-voice-6g",
				local8gFocus: "avatar",
			}),
		);
		secureStoreMock.get.mockImplementation((key: string) =>
			Promise.resolve(key === "naiaKey" ? "gw-restored-member" : null),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "Ready",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				return Promise.resolve(
					JSON.stringify({ facade_port: 8910, services: [] }),
				);
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);

		await vi.waitFor(() => {
			const profileWrites = mockInvoke.mock.calls
				.filter(([cmd]) => cmd === "write_slots_manifest")
				.map((call) => JSON.parse(call[1]?.json as string));
			const write = mockInvoke.mock.calls
				.filter(([cmd]) => cmd === "write_slots_manifest")
				.find((call) => {
					const value = JSON.parse(call[1]?.json as string);
					return (
						value.gate.naiaAccount === true &&
						value.gpu.loaderProfile === "windows_trt_6g" &&
						value.slots.avatar.provider === "vrm"
					);
				});
			expect(write).toBeDefined();
			const manifest = JSON.parse(write?.[1]?.json as string);
			expect(manifest.gate.naiaAccount).toBe(true);
			expect(manifest.gpu).toMatchObject({
				tier: "windows-voice-6g",
				loaderProfile: "windows_trt_6g",
			});
			expect(manifest.slots.main).toMatchObject({
				provider: "codex",
				model: "gpt-5.4",
			});
			expect(manifest.slots.tts.provider).toBe("naia-local-voice");
			expect(manifest.slots.avatar.provider).toBe("vrm");
			expect(mockInvoke).toHaveBeenCalledWith("start_voxcpm2", {
				expectedLoaderProfile: "windows_trt_6g",
				// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
				gpuIndex: null,
			});
			expect(profileWrites.at(-1)?.gate.naiaAccount).toBe(true);
		});
	});

	it.skip("retired: stops cascade and writes a dormant manifest when the member logs out", async () => {
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "gw-member",
				localGpuTier: "windows-voice-6g",
				ttsProvider: "naia-local-voice",
				avatarProvider: "vrm",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(true);
			if (cmd === "fetch_naia_balance") return Promise.resolve({ balance: 1 });
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		await vi.waitFor(() =>
			expect(document.querySelector(".lab-disconnect-btn")).toBeTruthy(),
		);
		fireEvent.click(document.querySelector(".lab-disconnect-btn")!);
		fireEvent.click(
			document.querySelector(".reset-confirm-app .settings-reset-btn")!,
		);

		await vi.waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith("stop_voxcpm2");
			const writes = mockInvoke.mock.calls.filter(
				([cmd]) => cmd === "write_slots_manifest",
			);
			const manifest = JSON.parse(writes.at(-1)?.[1]?.json as string);
			expect(manifest.gate.naiaAccount).toBe(false);
			expect(manifest.gpu.tier).toBeUndefined();
			expect(manifest.gpu.loaderProfile).toBeUndefined();
		});
	});

	it.skip("retired (VoxCPM2): renders local voice download/install progress from voxcpm2_install_progress events (#453 FR-VOICE.17)", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "gw-member",
				localGpuTier: "windows-voice-6g",
				ttsProvider: "naia-local-voice",
			}),
		);
		// naiaKey is sourced from the Tauri secure store, not plain config.
		secureStoreMock.get.mockImplementation((key: string) =>
			Promise.resolve(key === "naiaKey" ? "gw-member" : null),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "blocked",
					ready: false,
					canStart: false,
					summary: "",
					steps: [],
				});
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("voice");
		// The naia-local-voice section — where the install transaction and its
		// progress bar live — must be present.
		await screen.findByTestId("local-voice-toggle");
		// SettingsTab subscribes to the Rust `voxcpm2_install_progress` stream so
		// download (bytes) and install (labelled step) progress can be surfaced.
		await vi.waitFor(() =>
			expect(eventListeners.has("voxcpm2_install_progress")).toBe(true),
		);
		// Both progress phases the bar renders are exercised end-to-end by the
		// live `pnpm run tauri:dev` verification recorded in FR-VOICE.17; forwarding
		// either shape here must not throw.
		expect(() =>
			eventListeners.get("voxcpm2_install_progress")?.({
				payload: {
					phase: "download",
					downloaded: 2_100_000_000,
					total: 4_200_000_000,
				},
			}),
		).not.toThrow();
		expect(() =>
			eventListeners.get("voxcpm2_install_progress")?.({
				payload: {
					phase: "install",
					step: "engine",
					label: "Building the GPU engine",
					percent: 80,
				},
			}),
		).not.toThrow();
	});

	it.skip("retired (VoxCPM2): clears leftover 40% install progress and shows a runtime-exit reason instead of hanging (#672)", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "edge",
				ttsEnabled: true,
				localVoiceEnabled: false,
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "read_naia_ui_config") return Promise.resolve("{}");
			if (command === "write_naia_ui_config") return Promise.resolve();
			if (command === "write_naia_config") return Promise.resolve();
			if (command === "write_slots_manifest") return Promise.resolve();
			if (command === "fetch_naia_balance")
				return Promise.resolve({ balance: 1 });
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "Local runtime files are ready.",
					steps: [],
				});
			if (command === "start_voxcpm2")
				return Promise.reject(
					new Error(
						"Naia Host TensorRT runtime exited before readiness (still running, or the exit status could not be read). See C:/naia-test-home/logs/voxcpm2-stderr.log Windows Defender Application Control blocked a GPU runtime library (WDAC / os error 4551).\n[WinError 4551] Could not load voxcpm2_tensorrt.activation DLL",
					),
				);
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("profile");
		const selector = screen.getByTestId("profile-tts-provider");
		await vi.waitFor(() =>
			expect(
				(selector as HTMLSelectElement).querySelector(
					'option[value="naia-local-voice"]',
				),
			).not.toBeDisabled(),
		);
		await vi.waitFor(() =>
			expect(eventListeners.has("voxcpm2_install_progress")).toBe(true),
		);
		act(() => {
			eventListeners.get("voxcpm2_install_progress")?.({
				payload: {
					phase: "install",
					step: "reference-voice",
					label: "Host voice palette ready",
					percent: 40,
				},
			});
		});
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await vi.waitFor(() => {
			expect(screen.queryByTestId("voxcpm2-install-progress")).toBeNull();
			const status = screen.getByTestId("profile-voice-status");
			expect(status.textContent).toMatch(/WDAC|4551|activation DLL/i);
			expect(status.textContent).not.toMatch(/\(None\)/);
		});
	});

	it.skip("retired (VoxCPM2): clears install progress when Rust emits a failed phase (#672)", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "naia-local-voice",
				ttsEnabled: false,
				localVoiceEnabled: false,
			}),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "Local runtime files are ready.",
					steps: [],
				});
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("voice");
		await screen.findByTestId("local-voice-toggle");
		await vi.waitFor(() =>
			expect(eventListeners.has("voxcpm2_install_progress")).toBe(true),
		);
		act(() => {
			eventListeners.get("voxcpm2_install_progress")?.({
				payload: {
					phase: "install",
					step: "reference-voice",
					label: "Host voice palette ready",
					percent: 40,
				},
			});
		});
		expect(screen.getByTestId("voxcpm2-install-progress")).toBeTruthy();
		act(() => {
			eventListeners.get("voxcpm2_install_progress")?.({
				payload: {
					phase: "failed",
					step: "failed",
					label:
						"Naia Host TensorRT runtime exited before readiness (exit code 1). See C:/naia-test-home/logs/voxcpm2-stderr.log",
					percent: 0,
				},
			});
		});
		expect(screen.queryByTestId("voxcpm2-install-progress")).toBeNull();
		expect(
			screen.getByText(/exited before readiness \(exit code 1\)/),
		).toBeTruthy();
	});

	it.skip("retired (VoxCPM2): restores an explicitly enabled Naia Local runtime for preset playback", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "naia-local-voice",
				ttsEnabled: true,
				localVoiceEnabled: true,
				vllmTtsHost: "http://localhost:8910",
			}),
		);
		let started = false;
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: started ? "ready" : "ready-to-start",
					ready: started,
					canStart: true,
					summary: "Ready",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				started = true;
				return Promise.resolve(
					JSON.stringify({ facade_port: 8910, services: [{ id: "tts" }] }),
				);
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);

		await vi.waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith("start_voxcpm2", {
				expectedLoaderProfile: "windows_trt_6g",
				// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
				gpuIndex: null,
			});
			const write = mockInvoke.mock.calls.find(
				([cmd]) => cmd === "write_slots_manifest",
			);
			const manifest = JSON.parse(write?.[1]?.json as string);
			expect(manifest.gpu).toMatchObject({
				tier: "windows-voice-6g",
				loaderProfile: "windows_trt_6g",
			});
		});
	});

	it.skip("retired (VoxCPM2): persists Edge-to-local selection while the local engine is already running", async () => {
		localStorage.setItem("naia-adk-path", "D:\\test-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "test-key",
				ttsProvider: "edge",
				ttsEnabled: false,
				localVoiceEnabled: false,
				vllmTtsHost: "https://voice.example.test/tts",
			}),
		);
		useCascadeAvatarStore
			.getState()
			.setLocalFacadeUrl("https://voice.example.test/facade");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({
					ok: true,
					tts: true,
					avatar: true,
					tts_enabled: true,
					avatar_enabled: true,
				}),
			})),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(8);
			if (command === "voxcpm2_status") return Promise.resolve(true);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready",
					ready: true,
					canStart: true,
					summary: "Local runtime is running.",
					steps: [],
				});
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		gotoSettingsTab("voice");
		const selector = screen.getByTestId(
			"gateway-tts-provider",
		) as HTMLSelectElement;
		await vi.waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("voxcpm2_status"),
		);
		await act(async () => {
			await Promise.resolve();
		});
		await vi.waitFor(() =>
			expect(
				selector.querySelector('option[value="naia-local-voice"]'),
			).not.toBeDisabled(),
		);
		fireEvent.change(selector, { target: { value: "naia-local-voice" } });

		await waitFor(() => {
			expect(selector.value).toBe("naia-local-voice");
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved).toMatchObject({
				ttsProvider: "naia-local-voice",
				ttsEnabled: true,
				localVoiceEnabled: true,
				vllmTtsHost: "https://voice.example.test/tts",
			});
		});
		expect(mockInvoke).toHaveBeenCalledWith(
			"write_naia_ui_config",
			expect.objectContaining({
				json: expect.stringMatching(
					/"ttsEnabled": true[\s\S]*"ttsProvider": "naia-local-voice"/,
				),
			}),
		);
		const manifestWrite = mockInvoke.mock.calls
			.filter(([command]) => command === "write_slots_manifest")
			.at(-1);
		const manifest = JSON.parse(manifestWrite?.[1]?.json as string);
		expect(manifest.slots.tts.provider).toBe("naia-local-voice");
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"start_voxcpm2",
			expect.anything(),
		);
	});

	it.skip.each(["write_naia_config", "write_slots_manifest"] as const)(
		"retired (VoxCPM2): restores the prior voice selection if %s fails while the engine is running",
		async (failedCommand) => {
			localStorage.setItem("naia-adk-path", "D:\\test-adk");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider: "nextain",
					model: "gemini-3.5-flash",
					naiaKey: "test-key",
					ttsProvider: "edge",
					ttsEnabled: false,
					localVoiceEnabled: false,
					vllmTtsHost: "https://voice.example.test/tts",
				}),
			);
			useCascadeAvatarStore
				.getState()
				.setLocalFacadeUrl("https://voice.example.test/facade");
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => ({
					ok: true,
					json: async () => ({
						ok: true,
						tts: true,
						avatar: true,
						tts_enabled: true,
						avatar_enabled: true,
					}),
				})),
			);
			let failNextWrite = false;
			let failedOnce = false;
			let matchingWriteCount = 0;
			mockInvoke.mockImplementation((command: string) => {
				if (command === "detect_gpu_vram") return Promise.resolve(8);
				if (command === "voxcpm2_status") return Promise.resolve(true);
				if (command === "voxcpm2_installation_status")
					return Promise.resolve({
						phase: "ready",
						ready: true,
						canStart: true,
						summary: "Local runtime is running.",
						steps: [],
					});
				if (failNextWrite && command === failedCommand) {
					matchingWriteCount += 1;
					// writeNaiaConfig also attempts a best-effort manifest sync; fail
					// the explicit SettingsTab manifest write after that attempt.
					const failureAttempt =
						failedCommand === "write_slots_manifest" ? 2 : 1;
					if (matchingWriteCount === failureAttempt) {
						failedOnce = true;
						return Promise.reject(new Error("config persistence failed"));
					}
				}
				return Promise.resolve([]);
			});

			render(<SettingsTab />);
			gotoSettingsTab("voice");
			const selector = screen.getByTestId(
				"gateway-tts-provider",
			) as HTMLSelectElement;
			await vi.waitFor(() =>
				expect(mockInvoke).toHaveBeenCalledWith("voxcpm2_status"),
			);
			await vi.waitFor(() =>
				expect(
					selector.querySelector('option[value="naia-local-voice"]'),
				).not.toBeDisabled(),
			);
			failNextWrite = true;
			fireEvent.change(selector, { target: { value: "naia-local-voice" } });

			await waitFor(() => {
				const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
				expect(failedOnce).toBe(true);
				expect(selector.value).toBe("edge");
				expect(saved).toMatchObject({
					ttsProvider: "edge",
					ttsEnabled: false,
					localVoiceEnabled: false,
					vllmTtsHost: "https://voice.example.test/tts",
				});
				expect(
					(document.getElementById("tts-toggle") as HTMLInputElement).checked,
				).toBe(false);
				expect(screen.getByTestId("voxcpm2-install-error")).toHaveAttribute(
					"role",
					"alert",
				);
				expect(screen.getByTestId("voxcpm2-install-error")).toHaveTextContent(
					"config persistence failed",
				);
			});
			expect(mockInvoke).not.toHaveBeenCalledWith(
				"start_voxcpm2",
				expect.anything(),
			);
		},
	);

	it("does not auto-restore a local provider when voice is disabled", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				ttsProvider: "naia-local-voice",
				ttsEnabled: false,
				localVoiceEnabled: false,
				vllmTtsHost: "http://localhost:8910",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "Ready",
					steps: [],
				});
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		await vi.waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("voxcpm2_installation_status"),
		);
		expect(mockInvoke).not.toHaveBeenCalledWith("start_voxcpm2", {
			expectedLoaderProfile: "windows_trt_6g",
			// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
			gpuIndex: null,
		});
	});

	it.skip("retired (VoxCPM2): normalizes a blocked local voice config and manifest to browser voice", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				ttsProvider: "naia-local-voice",
				ttsEnabled: false,
				localVoiceEnabled: false,
				vllmTtsHost: "http://localhost:8910",
			}),
		);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: "blocked",
					ready: false,
					canStart: false,
					summary: "Local voice installation required.",
					steps: [],
				});
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("edge");
			expect(saved.ttsEnabled).toBe(false);
			expect(saved.localVoiceEnabled).toBe(false);
			const writes = mockInvoke.mock.calls.filter(
				([cmd]) => cmd === "write_slots_manifest",
			);
			const manifest = JSON.parse(writes.at(-1)?.[1]?.json as string);
			expect(manifest.slots.tts.provider).toBe("edge");
			expect(manifest.gpu.loaderProfile).toBeUndefined();
		});
		expect(mockInvoke).not.toHaveBeenCalledWith("start_voxcpm2", {
			expectedLoaderProfile: "windows_trt_6g",
			// 고르지 않은 기본 상태 — 런타임이 여유로 고른다 (#537).
			gpuIndex: null,
		});
	});

	it.skip("retired (VoxCPM2): rolls back provider and slots manifest when local voice start fails", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "naia-local-voice",
				ttsEnabled: true,
				localVoiceEnabled: true,
				vllmTtsHost: "http://localhost:8910",
			}),
		);
		let started = false;
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: started ? "blocked" : "ready-to-start",
					ready: false,
					canStart: !started,
					summary: started ? "Runtime failed verification." : "Ready",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				started = true;
				return Promise.resolve(JSON.stringify({ facade_port: 8910 }));
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("edge");
			expect(saved.ttsEnabled).toBe(false);
			expect(saved.localVoiceEnabled).toBe(false);
			const writes = mockInvoke.mock.calls.filter(
				([cmd]) => cmd === "write_slots_manifest",
			);
			const manifest = JSON.parse(writes.at(-1)?.[1]?.json as string);
			expect(manifest.slots.tts.provider).toBe("edge");
		});
	});

	it.skip("retired (VoxCPM2): FR-VOICE.13: shows the migration reason and recovers local voice in place", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				ttsProvider: "naia-local-voice",
				ttsEnabled: true,
				// Retired field: the safety migration disables local voice and
				// must record the reason instead of going silent.
				localGpuTier: "windows-voice-6g",
				vllmTtsHost: "http://localhost:8910",
			}),
		);
		let started = false;
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(8);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: started ? "ready" : "ready-to-start",
					ready: started,
					canStart: true,
					summary: "Ready",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				started = true;
				return Promise.resolve(
					JSON.stringify({ facade_port: 8910, services: [{ id: "tts" }] }),
				);
			}
			return Promise.resolve([]);
		});

		render(<SettingsTab />);
		fireEvent.click(
			document.querySelector('[data-settings-tab="voice"]') as HTMLElement,
		);

		await vi.waitFor(() => {
			expect(screen.getByTestId("local-voice-migration-notice")).toBeTruthy();
		});
		const restore = screen.getByTestId("local-voice-migration-restore");
		await vi.waitFor(() => expect(restore).not.toBeDisabled());
		fireEvent.click(restore);

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.localVoiceEnabled).toBe(true);
			expect(saved.localVoiceMigrationNotice).toBeUndefined();
		});
		await vi.waitFor(() => {
			expect(screen.queryByTestId("local-voice-migration-notice")).toBeNull();
		});
	});

	it("renders S-SLOT gate + Brain/Voice groups without moving canonical controls", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
				localGpuTier: "auto",
			}),
		);
		let profileVoiceStarted = false;
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(6);
			if (cmd === "voxcpm2_status") return Promise.resolve(false);
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: profileVoiceStarted ? "ready" : "ready-to-start",
					ready: profileVoiceStarted,
					canStart: true,
					summary: "Ready",
					steps: [],
				});
			}
			if (cmd === "start_voxcpm2") {
				profileVoiceStarted = true;
				return Promise.resolve(JSON.stringify({ facade_port: 8910 }));
			}
			return Promise.resolve([]);
		});
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		// FR-SLOT.1: gate section — naiaKey present → Naia account mode.
		expect(document.querySelector("[data-testid='slot-gate']")).toBeTruthy();
		expect(screen.getByTestId("slot-gate-mode").textContent).toContain(
			"Naia account",
		);
		expect(screen.getByTestId("slot-apply-defaults")).toBeTruthy();
		// Profile shows the user-configurable Brain/Voice groups only.
		expect(document.querySelector("[data-testid='slot-groups']")).toBeTruthy();
		expect(
			document.querySelector("[data-testid='slot-group-brain']"),
		).toBeTruthy();
		expect(
			document.querySelector("[data-testid='slot-group-voice']"),
		).toBeTruthy();
		expect(
			document.querySelector("[data-testid='slot-group-avatar']"),
		).toBeNull();
		expect(document.querySelector("[data-testid='slot-main']")).toBeTruthy();
		expect(document.querySelector("[data-testid='slot-sub']")).toBeTruthy();
		expect(
			document.querySelector("[data-testid='slot-embedding']"),
		).toBeTruthy();
		expect(document.querySelector("[data-testid='slot-stt']")).toBeTruthy();
		expect(document.querySelector("[data-testid='slot-tts']")).toBeTruthy();
		const profileTtsProvider = screen.getByTestId(
			"profile-tts-provider",
		) as HTMLSelectElement;
		expect(
			profileTtsProvider.querySelector('option[value="pulip"]'),
		).toBeTruthy();
		expect(
			profileTtsProvider.querySelector('option[value="naia-local-voice"]'),
		).toBeNull();
		fireEvent.change(profileTtsProvider, {
			target: { value: "pulip" },
		});
		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("pulip");
		});
		expect(document.querySelector("[data-testid='slot-avatar']")).toBeNull();
		// R1-7: 3-profile residue removed.
		expect(
			document.querySelector("[data-testid='engine-profile-summary']"),
		).toBeNull();
		expect(
			document.querySelector("[data-testid='engine-profile-naia']"),
		).toBeNull();
		expect(
			document.querySelector("[data-testid='engine-profile-byo']"),
		).toBeNull();
		expect(
			document.querySelector("[data-testid='engine-profile-local']"),
		).toBeNull();
		// engine-core-summary 제거(2026-06-30): slot-groups 두뇌 그룹과 100% 중복.
		// engine-gpu-summary·tier-recommendations 제거(2026-07-07): GPU 프로파일 드롭다운 +
		// 로컬 집중 + 슬롯 개요와 중복 → 자리 절약. capability 요약만 고유 정보로 유지.
		expect(
			document.querySelector("[data-testid='engine-core-summary']"),
		).toBeNull();
		expect(
			document.querySelector("[data-testid='engine-gpu-summary']"),
		).toBeNull();
		expect(
			document.querySelector("[data-testid='tier-recommendations']"),
		).toBeNull();
		expect(
			document.querySelector("[data-testid='engine-capability-summary']"),
		).toBeTruthy();
		// Canonical controls remain on ai tab, not engine.
		expect(document.getElementById("provider-select")).toBeNull();
		expect(document.getElementById("model-select")).toBeNull();
		gotoSettingsTab("brain");
		expect(document.getElementById("provider-select")).toBeTruthy();
		expect(document.getElementById("model-select")).toBeTruthy();
	});

	it("keeps the selected TTS provider when its default voice is persisted", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				locale: "ko",
				ttsProvider: "browser",
				ttsVoice: "old-browser-voice",
			}),
		);
		mockInvoke.mockResolvedValue([]);

		const rendered = render(<SettingsTab />);
		gotoSettingsTab("voice");

		const provider = screen.getByTestId(
			"gateway-tts-provider",
		) as HTMLSelectElement;
		fireEvent.change(provider, { target: { value: "edge" } });

		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.ttsProvider).toBe("edge");
		expect(saved.ttsVoice).toBe("ko-KR-SunHiNeural");

		rendered.unmount();
		render(<SettingsTab />);
		gotoSettingsTab("voice");
		expect(
			(screen.getByTestId("gateway-tts-provider") as HTMLSelectElement).value,
		).toBe("edge");
		expect(
			(screen.getByTestId("gateway-tts-voice") as HTMLSelectElement).value,
		).toBe("ko-KR-SunHiNeural");
	});

	it("first tab button is active by default", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		const activeBtn = document.querySelector(".settings-tab-btn--active");
		expect(activeBtn).toBeTruthy();
		// Profile & Engine is the entrypoint.
		const allBtns = document.querySelectorAll(".settings-tab-btn");
		expect(allBtns[0]?.classList.contains("settings-tab-btn--active")).toBe(
			true,
		);
		expect(allBtns[1]?.classList.contains("settings-tab-btn--active")).toBe(
			false,
		);
	});

	it("apply Naia defaults fills unset slots non-destructively (FR-SLOT.3)", async () => {
		localStorage.setItem("naia-adk-path", "D:\\alpha-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gemini-3.5-flash",
				naiaKey: "nk",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("profile");

		// 게이트 = naia → "Gemini 기본값 적용" 버튼. 클릭 시 미설정 슬롯에 기본값(R2-1, §9 #5).
		fireEvent.click(screen.getByTestId("slot-apply-defaults"));
		const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		// 이미 설정한 main 보존(비파괴).
		expect(saved.provider).toBe("nextain");
		expect(saved.model).toBe("gemini-3.5-flash");
		// 목록 도착 전 작은 역할은 대기하고 기억 설정을 자동으로 덮지 않는다.
		expect(saved.subLlmProvider).toBeUndefined();
		expect(saved.memoryLlmProvider).toBeUndefined();
		expect(saved.memoryEmbeddingProvider).toBe("offline");
		// 한국어 우선: 기본 오프라인 임베딩 = 다국어 e5 (2026-07-15 승인)
		expect(saved.memoryOfflineModel).toBe("multilingual-e5-large");
		expect(saved.ttsProvider).toBe("nextain");
		await vi.waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith(
				"write_naia_config",
				expect.objectContaining({ adkPath: "D:\\alpha-adk" }),
			);
		});
	});

	it("memory section is NOT visible on settings tab by default", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// memorySection divider only renders when memory tab is active
		// In English test env, t("settings.memorySection") returns "Memory"
		const dividerTexts = Array.from(
			document.querySelectorAll(".settings-section-divider span"),
		).map((el) => el.textContent);
		// No divider with "Memory"/"기억" when on settings tab
		const hasMemoryDivider = dividerTexts.some(
			(t) => t === "Memory" || t === "기억",
		);
		expect(hasMemoryDivider).toBe(false);
	});

	it("UT-TRANSFER-12 loads the transfer entry only after the web export click", async () => {
		vi.stubEnv("MODE", "web");
		mockInvoke.mockResolvedValue([]);
		try {
			render(<SettingsTab />);
			expect(document.querySelector('[data-settings-tab="memory"]')).not.toBeNull();
			expect(document.querySelector('[data-settings-tab="knowledge"]')).not.toBeNull();
			expect(document.querySelector('[data-settings-tab="overview"]')).toHaveClass("settings-tab-btn--active");
			expect(transferMocks.moduleLoaded).not.toHaveBeenCalled();
			expect(transferMocks.loadTransfer).not.toHaveBeenCalled();
			gotoSettingsTab("storage");
			fireEvent.click(screen.getByTestId("memory-transfer-export"));
			await waitFor(() => expect(transferMocks.moduleLoaded).toHaveBeenCalledOnce());
			await waitFor(() => expect(transferMocks.loadTransfer).toHaveBeenCalledOnce());
			await waitFor(() => expect(transferMocks.downloadWebTransfer).toHaveBeenCalledOnce());
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("clicking memory tab button shows memory section", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Click the memory tab button (index 3 in the 5-tab bar)
		gotoSettingsTab("memory");
		// The memory tab button is now active
		expect(
			document
				.querySelector('[data-settings-tab="memory"]')
				?.classList.contains("settings-tab-btn--active"),
		).toBe(true);
		// Memory section divider should now appear
		const dividerTexts = Array.from(
			document.querySelectorAll(".settings-section-divider span"),
		).map((el) => el.textContent);
		const hasMemoryDivider = dividerTexts.some(
			(t) => t === "Memory" || t === "기억",
		);
		expect(hasMemoryDivider).toBe(true);
	});

	it("switching to memory tab hides settings-danger-zone", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// #313 rewrite: the danger zone moved to the info tab.
		gotoSettingsTab("general");
		expect(document.querySelector(".settings-danger-zone")).toBeTruthy();
		// Switch to memory tab — danger zone hidden
		gotoSettingsTab("memory");
		expect(document.querySelector(".settings-danger-zone")).toBeNull();
	});

	it("switching back to info tab restores danger-zone and hides memory section", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Info tab → memory tab → back to info tab (danger zone lives on info).
		gotoSettingsTab("general");
		gotoSettingsTab("memory");
		gotoSettingsTab("general");
		// Danger zone back
		expect(document.querySelector(".settings-danger-zone")).toBeTruthy();
		// Memory section divider gone
		const dividerTexts = Array.from(
			document.querySelectorAll(".settings-section-divider span"),
		).map((el) => el.textContent);
		const hasMemoryDivider = dividerTexts.some(
			(t) => t === "Memory" || t === "기억",
		);
		expect(hasMemoryDivider).toBe(false);
	});

	it("clicking small-llm-choice-threshold stores memorySurfacingJudge and memorySurfacing on, and surfacing-level-less stores memorySurfacingLevel less", async () => {
		mockInvoke.mockResolvedValue([]);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "deepseek-v4-flash",
				memoryEmbeddingProvider: "offline",
				llmRoles: {
					memory: {
						provider: "ollama",
						model: "llama3",
						baseUrl: "http://localhost:11434/v1",
					},
				},
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("memory");

		const thresholdRadio = await screen.findByTestId(
			"small-llm-choice-threshold",
		);
		fireEvent.click(thresholdRadio);

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.memorySurfacingJudge).toBe("threshold");
			expect(saved.memorySurfacing).toBe("on");
		});

		const levelLess = await screen.findByTestId("surfacing-level-less");
		fireEvent.click(levelLess);

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.memorySurfacingLevel).toBe("less");
		});
	});
});

// ── #296: Agent health check app ───────────────────────────────────────────

describe("SettingsTab — agent health check (#296)", () => {
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("renders agent health section with check button", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		expect(
			document.querySelector("[data-testid='agent-health-section']"),
		).toBeTruthy();
		expect(
			document.querySelector("[data-testid='agent-health-check-btn']"),
		).toBeTruthy();
	});

	it("shows idle status initially", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const statusEl = document.querySelector(
			"[data-testid='agent-health-status']",
		) as HTMLElement;
		expect(statusEl).toBeTruthy();
		// In English test env, "Not checked" is shown
		expect(statusEl.classList.contains("agent-health-status--idle")).toBe(true);
	});

	it("clicking check button calls gateway_health invoke", async () => {
		mockInvoke.mockResolvedValue(true);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const btn = document.querySelector(
			"[data-testid='agent-health-check-btn']",
		) as HTMLButtonElement;
		fireEvent.click(btn);

		await vi.waitFor(() => {
			const healthCalls = (mockInvoke as any).mock.calls.filter(
				([cmd]: [string]) => cmd === "gateway_health",
			);
			expect(healthCalls.length).toBeGreaterThanOrEqual(1);
		});
	});

	it("shows healthy status when gateway_health returns true", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "gateway_health") return true;
			return [];
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const btn = document.querySelector(
			"[data-testid='agent-health-check-btn']",
		) as HTMLButtonElement;
		fireEvent.click(btn);

		await vi.waitFor(() => {
			const statusEl = document.querySelector(
				"[data-testid='agent-health-status']",
			) as HTMLElement;
			expect(statusEl.classList.contains("agent-health-status--healthy")).toBe(
				true,
			);
		});
	});

	it("shows unhealthy status when gateway_health returns false", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "gateway_health") return false;
			return [];
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const btn = document.querySelector(
			"[data-testid='agent-health-check-btn']",
		) as HTMLButtonElement;
		fireEvent.click(btn);

		await vi.waitFor(() => {
			const statusEl = document.querySelector(
				"[data-testid='agent-health-status']",
			) as HTMLElement;
			expect(
				statusEl.classList.contains("agent-health-status--unhealthy"),
			).toBe(true);
		});
	});

	it("agent-health-section is on the settings tab (not memory tab)", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		// By default on settings tab — health section should be visible
		expect(
			document.querySelector("[data-testid='agent-health-section']"),
		).toBeTruthy();
		// Switch to memory tab — health section should disappear
		gotoSettingsTab("memory");
		expect(
			document.querySelector("[data-testid='agent-health-section']"),
		).toBeNull();
	});

	it("shows unhealthy status when gateway_health throws", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "gateway_health") throw new Error("Agent not running");
			return [];
		});
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const btn = document.querySelector(
			"[data-testid='agent-health-check-btn']",
		) as HTMLButtonElement;
		fireEvent.click(btn);

		await vi.waitFor(() => {
			const statusEl = document.querySelector(
				"[data-testid='agent-health-status']",
			) as HTMLElement;
			expect(
				statusEl.classList.contains("agent-health-status--unhealthy"),
			).toBe(true);
		});
	});
});

// ── #297: Log viewer button ───────────────────────────────────────────────────

describe("SettingsTab — log viewer (#297)", () => {
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("renders log viewer button on info tab", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// #313 rewrite: the log viewer moved to the info tab.
		gotoSettingsTab("general");
		expect(
			document.querySelector("[data-testid='log-viewer-btn']"),
		).toBeTruthy();
	});

	it("log viewer button is on info tab only (not memory tab)", () => {
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		// Info tab: visible
		gotoSettingsTab("general");
		expect(
			document.querySelector("[data-testid='log-viewer-btn']"),
		).toBeTruthy();
		// Switch to memory tab: hidden
		gotoSettingsTab("memory");
		expect(document.querySelector("[data-testid='log-viewer-btn']")).toBeNull();
	});

	it("clicking log viewer button calls get_log_dir then openPath", async () => {
		const logDir = "/home/user/.naia/logs";
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "get_log_dir") return logDir;
			return [];
		});
		mockOpenPath.mockResolvedValue(undefined);

		render(<SettingsTab />);
		gotoSettingsTab("general");
		const btn = document.querySelector(
			"[data-testid='log-viewer-btn']",
		) as HTMLButtonElement;
		fireEvent.click(btn);

		await vi.waitFor(() => {
			const logDirCalls = (mockInvoke as any).mock.calls.filter(
				([cmd]: [string]) => cmd === "get_log_dir",
			);
			expect(logDirCalls.length).toBeGreaterThanOrEqual(1);
		});

		await vi.waitFor(() => {
			expect(mockOpenPath).toHaveBeenCalledWith(logDir);
		});
	});

	it("shows an error when Open Log fails (#646)", async () => {
		mockInvoke.mockImplementation(async (cmd: string) => {
			if (cmd === "get_log_dir") return "/home/user/.naia-dev/logs";
			return [];
		});
		mockOpenPath.mockRejectedValue(new Error("path not allowed"));

		render(<SettingsTab />);
		gotoSettingsTab("general");
		fireEvent.click(
			document.querySelector(
				"[data-testid='log-viewer-btn']",
			) as HTMLButtonElement,
		);

		await vi.waitFor(() => {
			expect(document.querySelector(".settings-error")?.textContent).toMatch(
				/Could not open the log folder|로그 폴더를 열 수 없습니다/,
			);
		});
	});
});

describe("SettingsTab — allowed tools list (#647)", () => {
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("lists allowed tool names and revokes one", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "m",
				apiKey: "k",
				allowedTools: ["skill_tab_screenshot", "memo_save"],
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");

		expect(
			document.querySelector("[data-testid='allowed-tools-section']"),
		).toBeTruthy();
		expect(
			document.querySelector(
				"[data-testid='allowed-tool-skill_tab_screenshot']",
			)?.textContent,
		).toContain("skill_tab_screenshot");
		expect(
			document.querySelector("[data-testid='allowed-tool-memo_save']")
				?.textContent,
		).toContain("memo_save");

		fireEvent.click(
			document.querySelector(
				"[data-testid='revoke-allowed-tool-skill_tab_screenshot']",
			) as HTMLButtonElement,
		);

		await vi.waitFor(() => {
			expect(
				document.querySelector(
					"[data-testid='allowed-tool-skill_tab_screenshot']",
				),
			).toBeNull();
		});
		expect(
			document.querySelector("[data-testid='allowed-tool-memo_save']"),
		).toBeTruthy();
		expect(
			JSON.parse(localStorage.getItem("naia-config") ?? "{}").allowedTools,
		).toEqual(["memo_save"]);
	});
});

describe("SettingsTab — ADK path reset (#642)", () => {
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("does not relaunch in the Vite/dev window; shows restart required", async () => {
		localStorage.setItem("naia-adk-path", "/work/naia-adk");
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		fireEvent.click(
			document.querySelector(
				"[data-testid='adk-reset-btn']",
			) as HTMLButtonElement,
		);

		await vi.waitFor(() => {
			expect(
				document.querySelector("[data-testid='adk-restart-required']"),
			).toBeTruthy();
		});
		const commands = (
			mockInvoke as unknown as { mock: { calls: [string][] } }
		).mock.calls.map(([cmd]) => cmd);
		expect(commands).not.toContain("prepare_app_relaunch");
		expect(document.querySelector("[data-testid='adk-reset-btn']")).toBeNull();
	});
});

/**
 * #537 — 로컬 음성을 어느 카드에 올릴지.
 *
 * 기본은 여유가 가장 많은 카드다. 사람이 고르는 것은 카드가 두 장 이상일
 * 때만 의미가 있다 — 한 장뿐인 기계에서 고르라고 물으면 답이 하나뿐인
 * 질문이 된다.
 */
describe("SettingsTab — 로컬 음성 카드 선택 (#537)", () => {
	const TWO_CARD_LINUX = {
		profile: "linux_trt_6g",
		gpus: [
			{ index: 0, freeMib: 20011, totalMib: 24576 },
			{ index: 1, freeMib: 24014, totalMib: 24576 },
		],
		gpuChoiceIsMeaningful: true,
		defaultGpuIndex: 1,
	};

	beforeEach(() => {
		// 이 블록이 보는 것은 카드 선택뿐이다. 나머지 명령은 조용히 답한다 —
		// 답이 없으면 화면이 뜨기 전에 터진다.
		secureStoreMock.get.mockImplementation((key: string) =>
			Promise.resolve(key === "naiaKey" ? "gw-member" : null),
		);
		mockInvoke.mockImplementation((command: string) => {
			if (command === "detect_gpu_vram") return Promise.resolve(24);
			if (command === "voxcpm2_status") return Promise.resolve(false);
			if (command === "voxcpm2_installation_status")
				return Promise.resolve({
					phase: "ready",
					ready: true,
					canStart: true,
					summary: "",
					steps: [],
				});
			return Promise.resolve([]);
		});
	});

	afterEach(() => {
		setHostMachine(ONE_CARD_WINDOWS);
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	function seedLocalVoice() {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				naiaKey: "nk",
				ttsEnabled: true,
				ttsProvider: "naia-local-voice",
				localVoiceEnabled: true,
			}),
		);
	}

	it.skip("retired (VoxCPM2): 카드가 한 장이면 고르라고 묻지 않는다", async () => {
		seedLocalVoice();
		render(<SettingsTab />);
		gotoSettingsTab("voice");
		// 블록 자체가 없어서 통과하면 아무것도 확인하지 못한 것이다. 로컬 음성
		// 구역이 실제로 떠 있는 상태에서만 없음을 단언한다.
		await screen.findByTestId("local-voice-toggle");
		expect(document.getElementById("local-voice-gpu")).toBeNull();
	});

	it.skip("retired (VoxCPM2): 카드가 두 장이면 여유와 함께 고를 수 있게 한다", async () => {
		setHostMachine(TWO_CARD_LINUX);
		seedLocalVoice();
		render(<SettingsTab />);
		gotoSettingsTab("voice");

		const select = await vi.waitFor(() => {
			const element = document.getElementById("local-voice-gpu");
			expect(element).toBeTruthy();
			return element as HTMLSelectElement;
		});
		const labels = Array.from(select.options).map((o) => o.textContent ?? "");
		// 자동 + 카드 두 장.
		expect(select.options).toHaveLength(3);
		expect(labels[1]).toContain("GPU 0");
		expect(labels[2]).toContain("GPU 1");
		// 고르지 않은 상태가 기본이다 — 값이 비어 있어야 런타임이 여유로 고른다.
		expect(select.value).toBe("");
	});

	it.skip("retired (VoxCPM2): 고른 카드가 설정에 남는다", async () => {
		setHostMachine(TWO_CARD_LINUX);
		seedLocalVoice();
		render(<SettingsTab />);
		gotoSettingsTab("voice");

		const select = await vi.waitFor(() => {
			const element = document.getElementById("local-voice-gpu");
			expect(element).toBeTruthy();
			return element as HTMLSelectElement;
		});
		fireEvent.change(select, { target: { value: "0" } });

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.localVoiceGpuIndex).toBe(0);
		});
	});

	it.skip("retired (VoxCPM2): 자동으로 되돌리면 설정에서 지워진다", async () => {
		setHostMachine(TWO_CARD_LINUX);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				naiaKey: "nk",
				ttsEnabled: true,
				ttsProvider: "naia-local-voice",
				localVoiceEnabled: true,
				localVoiceGpuIndex: 1,
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("voice");

		const select = await vi.waitFor(() => {
			const element = document.getElementById("local-voice-gpu");
			expect(element).toBeTruthy();
			return element as HTMLSelectElement;
		});
		expect(select.value).toBe("1");
		fireEvent.change(select, { target: { value: "" } });

		await vi.waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			// 남겨 두면 "자동" 이 아니라 "1번 고정" 이 된다.
			expect("localVoiceGpuIndex" in saved).toBe(false);
		});
	});
});

describe("thinkingLevel segmented radiogroup and persistence (#709 / FR-CHAT-THINKING.3)", () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it("renders segmented radiogroup with off by default and checks aria attributes", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		const radiogroup = await screen.findByRole("radiogroup", {
			name: /생각 세기|Thinking Level/i,
		});
		expect(radiogroup).toBeTruthy();

		const offRadio = screen.getByTestId("thinking-level-off");
		const lowRadio = screen.getByTestId("thinking-level-low");
		const highRadio = screen.getByTestId("thinking-level-high");

		expect(offRadio.getAttribute("role")).toBe("radio");
		expect(lowRadio.getAttribute("role")).toBe("radio");
		expect(highRadio.getAttribute("role")).toBe("radio");

		expect(offRadio.getAttribute("aria-checked")).toBe("true");
		expect(lowRadio.getAttribute("aria-checked")).toBe("false");
		expect(highRadio.getAttribute("aria-checked")).toBe("false");
	});

	it("persists thinkingLevel and enableThinking immediately on radio button click", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		const lowRadio = await screen.findByTestId("thinking-level-low");
		fireEvent.click(lowRadio);

		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("low");
			expect(saved.enableThinking).toBe(true);
		});

		const highRadio = screen.getByTestId("thinking-level-high");
		fireEvent.click(highRadio);

		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("high");
			expect(saved.enableThinking).toBe(true);
		});

		const offRadio = screen.getByTestId("thinking-level-off");
		fireEvent.click(offRadio);

		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("off");
			expect(saved.enableThinking).toBe(false);
		});
	});

	it("supports keyboard arrow navigation between radio buttons", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		const offRadio = await screen.findByTestId("thinking-level-off");
		expect(offRadio.getAttribute("aria-checked")).toBe("true");

		// ArrowRight from off -> low
		fireEvent.keyDown(offRadio, { key: "ArrowRight" });
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("low");
			expect(saved.enableThinking).toBe(true);
		});

		const lowRadio = screen.getByTestId("thinking-level-low");
		expect(lowRadio.getAttribute("aria-checked")).toBe("true");

		// ArrowRight from low -> high
		fireEvent.keyDown(lowRadio, { key: "ArrowRight" });
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("high");
			expect(saved.enableThinking).toBe(true);
		});

		const highRadio = screen.getByTestId("thinking-level-high");
		// ArrowLeft from high -> low
		fireEvent.keyDown(highRadio, { key: "ArrowLeft" });
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("low");
			expect(saved.enableThinking).toBe(true);
		});
	});

	it("retains thinkingLevel and enableThinking during full handleSave()", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		const highRadio = await screen.findByTestId("thinking-level-high");
		fireEvent.click(highRadio);

		// Click Save button
		const saveBtn = document.querySelector(
			".settings-save-btn",
		) as HTMLButtonElement;
		expect(saveBtn).toBeTruthy();
		fireEvent.click(saveBtn);

		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.thinkingLevel).toBe("high");
			expect(saved.enableThinking).toBe(true);
		});
	});

	it("immediately persists the selected screen locale to the agent config", async () => {
		await setLocale("ko");
		localStorage.setItem("naia-adk-path", "/home/user/naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
				locale: "ko",
			}),
		);
		mockInvoke.mockResolvedValue([]);
		render(<SettingsTab />);
		gotoSettingsTab("general");

		fireEvent.click(screen.getByRole("button", { name: "언어" }));
		fireEvent.click(screen.getByRole("button", { name: "English" }));
		await waitFor(() =>
			expect(document.getElementById("locale-select")).toHaveAttribute(
				"data-value",
				"en",
			),
		);

		await waitFor(() => {
			expect(
				JSON.parse(localStorage.getItem("naia-config") ?? "{}").locale,
			).toBe("en");
			const configWrite = mockInvoke.mock.calls.find(
				([command]) => command === "write_naia_config",
			);
			expect(configWrite).toBeTruthy();
			const payload = JSON.parse((configWrite?.[1] as { json: string }).json);
			expect(payload.locale).toBe("en");
			expect(payload.NAIA_LOCALE).toBe("en");
			const uiConfigWrite = mockInvoke.mock.calls.find(
				([command]) => command === "write_naia_ui_config",
			);
			expect(uiConfigWrite).toBeTruthy();
			expect(
				JSON.parse((uiConfigWrite?.[1] as { json: string }).json),
			).not.toHaveProperty("locale");
		});
	});

	it("shows Ollama runtime state, starts the default endpoint, and stops on provider switch", async () => {
		await setLocale("en");
		eventListeners.clear();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "qwen3:8b",
				ollamaHost: "http://localhost:11434",
			}),
		);
		const notInstalled = {
			state: "not_installed",
			serverState: "not_installed",
			ownership: "none",
			installedVersion: null,
			installedVersions: [],
			modelCount: null,
			reservation: {
				kind: null,
				status: "not_requested",
				bytes: null,
				reasonCode: null,
			},
			operationId: null,
			phase: null,
			error: null,
		};
		let runtimeStatus = notInstalled;
		mockInvoke.mockImplementation((command: string) => {
			if (command === "ollama_runtime_status")
				return Promise.resolve(runtimeStatus);
			if (command === "ollama_runtime_start") {
				runtimeStatus = { ...notInstalled, serverState: "starting" };
				return Promise.resolve("op-1");
			}
			return Promise.resolve([]);
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({ models: [] }),
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const providerSelect = document.getElementById(
			"provider-select",
		) as HTMLSelectElement;
		fireEvent.change(providerSelect, { target: { value: "ollama" } });
		await waitFor(() => {
			expect(screen.getByTestId("ollama-runtime-status").textContent).toContain(
				"Not installed",
			);
		});
		fireEvent.click(screen.getByTestId("ollama-runtime-start"));
		await waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith(
				"ollama_runtime_start",
				expect.objectContaining({
					host: "http://localhost:11434",
					deviceId: null,
				}),
			),
		);
		await expect(screen.getByTestId("ollama-runtime-start")).toBeDisabled();
		await waitFor(() => {
			expect(screen.getByTestId("ollama-runtime-status").textContent).toContain(
				"Starting",
			);
		});
		fireEvent.change(providerSelect, { target: { value: "gemini" } });
		await waitFor(() =>
			expect(mockInvoke).toHaveBeenCalledWith("ollama_runtime_stop"),
		);
	});

	describe("Qwen model pull settings (#759)", () => {
		const tag = "huihui_ai/qwen3.5-abliterated:2B";
		const policy = (decided: boolean) => ({
			candidates: [
				{
					id: "qwen35-abliterated-2b",
					displayName: "Qwen 3.5 Abliterated 2B",
					tag,
					publishedSize: "1.9 GB",
					publishedSizeBytes: decided ? 1_900_000_000 : null,
					minimumFreeBytes: decided ? 3_800_000_000 : null,
					quantization: "Q4_K_M",
					sourceUrl: `https://ollama.com/${tag}`,
					license: "Apache License 2.0",
					licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0",
					publishedContextTokens: 262144,
					parameterSize: "2B",
				},
			],
			defaultModelTag: decided ? tag : null,
			contextDefaultTokens: decided ? 8192 : null,
			pullStartPolicy: decided ? "user_confirmed_exact_tag" : null,
			modelStoreOverride: decided ? "/managed/ollama/models" : null,
			automaticSelectionPolicy: decided ? "manual_only_until_measured" : null,
			diskSpaceMultiplier: decided ? 2 : null,
			modelStoreAvailableBytes: decided ? 4_000_000_000 : null,
			showLicense: decided ? true : null,
			measuredPeakVramBytes: null,
			selectionHeadroomBytes: null,
		});
		const readyRuntime = {
			state: "ready",
			serverState: "ready_managed",
			ownership: "managed_child",
			installedVersion: "0.40.3",
			installedVersions: ["0.40.3"],
			modelCount: 1,
			reservation: {
				kind: "local_llm",
				status: "running",
				bytes: null,
				reasonCode: null,
			},
			operationId: null,
			phase: null,
			error: null,
		};
		const absentSnapshot = {
			operationId: null,
			tag,
			state: "absent",
			stage: "status",
			digest: null,
			error: null,
		};
		const baseConfig = (model = "llama3.2:8b") => ({
			provider: "ollama",
			model,
			llmRoles: { main: { provider: "ollama", model } },
			ollamaHost: "http://localhost:11434",
			locale: "en",
		});
		const chooseOllamaProvider = () =>
			fireEvent.change(document.getElementById("provider-select")!, {
				target: { value: "ollama" },
			});
		const mockCatalogAndRuntime = (
			pullPolicy: ReturnType<typeof policy>,
			pullStartSnapshot = {
				operationId: "pull-1",
				tag,
				state: "preflight",
				stage: "preflight",
				digest: null as string | null,
				error: null,
			},
		) => {
			mockInvoke.mockReset();
			mockInvoke.mockImplementation((command: string) => {
				if (command === "ollama_runtime_status")
					return Promise.resolve(readyRuntime);
				if (command === "ollama_model_catalog_list") {
					return Promise.resolve(pullPolicy);
				}
				if (command === "ollama_model_pull_status")
					return Promise.resolve(absentSnapshot);
				if (command === "ollama_model_pull_start")
					return Promise.resolve({
						operationId: "pull-1",
						snapshot: pullStartSnapshot,
					});
				if (command === "ollama_model_pull_cancel")
					return Promise.resolve({
						...absentSnapshot,
						operationId: "pull-1",
						state: "paused",
						stage: "cancelled",
					});
				if (command === "ollama_model_pull_retry")
					return Promise.resolve({
						operationId: "pull-2",
						snapshot: {
							...pullStartSnapshot,
							operationId: "pull-2",
							state: "failed",
							stage: "pull",
							error: {
								code: "pull_http_failed",
								stage: "pull",
								retryable: true,
							},
						},
					});
				return Promise.resolve([]);
			});
		};
		const stubModels = (initialModels: Array<{ name: string }>) => {
			let models = initialModels;
			const fetchMock = vi.fn(async () => ({
				ok: true,
				json: async () => ({ models }),
			}));
			vi.stubGlobal("fetch", fetchMock);
			return {
				fetchMock,
				setModels: (next: Array<{ name: string }>) => {
					models = next;
				},
			};
		};
		it("confirms one exact tag, filters events, then refreshes and saves that model", async () => {
			await setLocale("en");
			localStorage.setItem("naia-config", JSON.stringify(baseConfig()));
			mockCatalogAndRuntime(policy(true));
			const models = stubModels([{ name: "llama3.2:8b" }]);

			render(<SettingsTab />);
			gotoSettingsTab("brain");
			chooseOllamaProvider();
			await screen.findByTestId("ollama-pull-model-select");
			fireEvent.change(screen.getByTestId("ollama-pull-model-select"), {
				target: { value: tag },
			});
			await screen.findByTestId("ollama-pull-disk-requirement");
			await waitFor(
				() =>
					expect(
						screen.getByTestId("ollama-pull-request-confirmation"),
					).toBeEnabled(),
				{ timeout: 5_000 },
			);
			fireEvent.click(screen.getByTestId("ollama-pull-request-confirmation"));
			expect(screen.getByText(`Download exactly ${tag}?`)).toBeTruthy();
			fireEvent.click(screen.getByTestId("ollama-pull-confirm"));
			await waitFor(() =>
				expect(mockInvoke).toHaveBeenCalledWith("ollama_model_pull_start", {
					tag,
					confirmedTag: tag,
				}),
			);
			await waitFor(() =>
				expect(eventListeners.has("ollama_model_pull_progress")).toBe(true),
			);

			const progressListener = eventListeners.get("ollama_model_pull_progress");
			await act(async () => {
				await progressListener?.({
					payload: {
						operationId: "pull-1",
						tag,
						phase: "downloading",
						digest: null,
						completed: null,
						total: null,
						layerPercent: 32,
					},
				});
			});
			await waitFor(() => {
				expect(
					screen.getByTestId("ollama-pull-progress").textContent,
				).toContain("Current layer: 32%");
			});
			await act(async () => {
				await progressListener?.({
					payload: {
						operationId: "stale-operation",
						tag,
						phase: "downloading",
						digest: null,
						completed: null,
						total: null,
						layerPercent: 99,
					},
				});
			});
			expect(
				screen.getByTestId("ollama-pull-progress").textContent,
			).not.toContain("99%");

			models.setModels([{ name: "llama3.2:8b" }, { name: tag }]);
			const stateListener = eventListeners.get(
				"ollama_model_pull_state_changed",
			);
			await act(async () => {
				await stateListener?.({
					payload: {
						operationId: "pull-1",
						tag,
						state: "ready",
						stage: "ready",
						digest: "sha256:fixture",
						error: null,
					},
				});
			});
			await waitFor(() => {
				expect(
					(document.getElementById("model-select") as HTMLInputElement).value,
				).toBe(tag);
				expect(
					JSON.parse(localStorage.getItem("naia-config") ?? "{}").model,
				).toBe(tag);
				expect(
					JSON.parse(localStorage.getItem("naia-config") ?? "{}").llmRoles.main,
				).toMatchObject({ provider: "ollama", model: tag });
			});
			expect(models.fetchMock).toHaveBeenCalled();
		});

		it("does not let an older ready event overwrite a model changed during download", async () => {
			await setLocale("en");
			localStorage.setItem("naia-config", JSON.stringify(baseConfig()));
			mockCatalogAndRuntime(policy(true));
			const models = stubModels([{ name: "llama3.2:8b" }, { name: tag }]);

			render(<SettingsTab />);
			gotoSettingsTab("brain");
			chooseOllamaProvider();
			await screen.findByTestId("ollama-pull-model-select");
			fireEvent.change(screen.getByTestId("ollama-pull-model-select"), {
				target: { value: tag },
			});
			await screen.findByTestId("ollama-pull-disk-requirement");
			await waitFor(
				() =>
					expect(
						screen.getByTestId("ollama-pull-request-confirmation"),
					).toBeEnabled(),
				{ timeout: 5_000 },
			);
			fireEvent.click(screen.getByTestId("ollama-pull-request-confirmation"));
			fireEvent.click(screen.getByTestId("ollama-pull-confirm"));
			await waitFor(() =>
				expect(mockInvoke).toHaveBeenCalledWith("ollama_model_pull_start", {
					tag,
					confirmedTag: tag,
				}),
			);
			await screen.findByTestId("ollama-pull-state");
			fireEvent.change(document.getElementById("model-select")!, {
				target: { value: "custom-after-start" },
			});
			const stateListener = eventListeners.get(
				"ollama_model_pull_state_changed",
			);
			await act(async () => {
				await stateListener?.({
					payload: {
						operationId: "pull-1",
						tag,
						state: "ready",
						stage: "ready",
						digest: "sha256:fixture",
						error: null,
					},
				});
			});
			await waitFor(() => {
				expect(
					(document.getElementById("model-select") as HTMLInputElement).value,
				).toBe("custom-after-start");
				expect(
					JSON.parse(localStorage.getItem("naia-config") ?? "{}").model,
				).toBe("llama3.2:8b");
			});
			expect(models.fetchMock).toHaveBeenCalled();
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
		});

		it("does not save a ready pull after Settings unmounts during the model refresh", async () => {
			cleanup();
			eventListeners.clear();
			await setLocale("en");
			localStorage.setItem("naia-config", JSON.stringify(baseConfig()));
			mockCatalogAndRuntime(policy(true), {
				operationId: "pull-1",
				tag,
				state: "ready",
				stage: "ready",
				digest: "sha256:fixture",
				error: null,
			});
			type FakeResponse = {
				ok: boolean;
				json: () => Promise<{ models: Array<{ name: string }> }>;
			};
			let deferTagFetch = false;
			const pendingTagFetches: Array<(response: FakeResponse) => void> = [];
			const fetchMock = vi.fn((input: RequestInfo | URL) => {
				if (String(input).includes("/api/tags") && deferTagFetch) {
					return new Promise<FakeResponse>((resolve) =>
						pendingTagFetches.push(resolve),
					);
				}
				return Promise.resolve({
					ok: true,
					json: async () => ({ models: [{ name: "llama3.2:8b" }] }),
				});
			});
			vi.stubGlobal("fetch", fetchMock);

			const view = render(<SettingsTab />);
			gotoSettingsTab("brain");
			chooseOllamaProvider();
			await screen.findByTestId("ollama-pull-model-select");
			fireEvent.change(screen.getByTestId("ollama-pull-model-select"), {
				target: { value: tag },
			});
			await waitFor(() => expect(fetchMock).toHaveBeenCalled());
			await waitFor(() =>
				expect(
					screen.getByTestId("ollama-pull-request-confirmation"),
				).toBeEnabled(),
			);
			fireEvent.click(screen.getByTestId("ollama-pull-request-confirmation"));
			deferTagFetch = true;
			fireEvent.click(screen.getByTestId("ollama-pull-confirm"));
			await waitFor(() =>
				expect(mockInvoke).toHaveBeenCalledWith("ollama_model_pull_start", {
					tag,
					confirmedTag: tag,
				}),
			);
			await waitFor(() => expect(pendingTagFetches.length).toBeGreaterThan(0));
			const configWritesBeforeResolve = mockInvoke.mock.calls.filter(
				([command]) => command === "write_naia_config",
			).length;
			const modelBeforeResolve = JSON.parse(
				localStorage.getItem("naia-config") ?? "{}",
			).model;
			view.unmount();
			expect(modelBeforeResolve).toBe("llama3.2:8b");

			await act(async () => {
				for (const resolve of pendingTagFetches) {
					resolve({
						ok: true,
						json: async () => ({ models: [{ name: tag }] }),
					});
				}
				await Promise.resolve();
			});

			expect(
				JSON.parse(localStorage.getItem("naia-config") ?? "{}").model,
			).toBe("llama3.2:8b");
			expect(
				mockInvoke.mock.calls.filter(
					([command]) => command === "write_naia_config",
				),
			).toHaveLength(configWritesBeforeResolve);
		});

		it("shows undecided policy and sends no start or retry IPC", async () => {
			cleanup();
			await setLocale("en");
			localStorage.setItem("naia-config", JSON.stringify(baseConfig()));
			mockCatalogAndRuntime(policy(false));
			stubModels([{ name: "llama3.2:8b" }]);

			render(<SettingsTab />);
			gotoSettingsTab("brain");
			chooseOllamaProvider();

			await screen.findByTestId("ollama-pull-policy-pending");
			fireEvent.change(screen.getByTestId("ollama-pull-model-select"), {
				target: { value: tag },
			});
			await screen.findByTestId("ollama-pull-default-pending");
			expect(screen.getByTestId("ollama-pull-license-pending")).toBeTruthy();
			expect(screen.getByTestId("ollama-pull-vram-pending")).toBeTruthy();
			expect(
				screen.getByTestId("ollama-pull-request-confirmation"),
			).toBeDisabled();
			expect(
				mockInvoke.mock.calls.filter(([command]) =>
					["ollama_model_pull_start", "ollama_model_pull_retry"].includes(
						command as string,
					),
				),
			).toHaveLength(0);
		});

		it("uses the Rust default candidate without changing the Ollama default or starting a pull", async () => {
			cleanup();
			localStorage.clear();
			eventListeners.clear();
			await setLocale("en");
			localStorage.setItem("naia-config", JSON.stringify(baseConfig()));
			const fourBTag = "huihui_ai/qwen3.5-abliterated:4B";
			const decided = policy(true);
			const catalog = {
				...decided,
				candidates: [
					{
						...decided.candidates[0]!,
						id: "qwen35-abliterated-4b",
						displayName: "Qwen 3.5 Abliterated 4B",
						tag: fourBTag,
						publishedSize: "3.3 GB",
						publishedSizeBytes: 3_300_000_000,
						minimumFreeBytes: 6_600_000_000,
						parameterSize: "4B",
					},
				],
				defaultModelTag: fourBTag,
			};
			mockCatalogAndRuntime(catalog);
			stubModels([{ name: "llama3.2:8b" }]);

			render(<SettingsTab />);
			gotoSettingsTab("brain");
			chooseOllamaProvider();

			const selector = await screen.findByTestId("ollama-pull-model-select");
			await waitFor(() => expect(selector).toHaveValue(fourBTag));
			expect(screen.getByTestId("ollama-pull-exact-tag")).toHaveTextContent(
				fourBTag,
			);
			expect(
				screen.getByTestId("ollama-pull-candidate-details"),
			).toHaveTextContent("Apache License 2.0");
			expect(
				screen.getByTestId("ollama-pull-disk-requirement"),
			).toHaveTextContent("6,600,000,000");
			expect(
				mockInvoke.mock.calls.some(
					([command]) => command === "ollama_model_pull_start",
				),
			).toBe(false);
			expect(
				JSON.parse(localStorage.getItem("naia-config") ?? "{}").model,
			).toBe("llama3.2:8b");
		});
	});
});

describe("web mode brain tab (r4)", () => {
	beforeEach(() => {
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
		mockInvoke.mockResolvedValue([]);
		resetWebModelStatusForTests();
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		resetWebModelStatusForTests();
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("preserves a desktop Qwen selection without exposing its model on web", () => {
		setWebAssetsModeForTests(true);
		const local = { provider: "ollama", model: "huihui_ai/qwen3.5-abliterated:4B" };
		localStorage.setItem("naia-config", JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", apiKey: "", llmRoles: { sub: local } }));
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		expect(screen.queryByTestId("small-model-select")).toBeNull();
		expect(screen.queryByTestId("small-model-single")).toBeNull();
		expect(screen.queryByTestId("small-model-selected-label")).toBeNull();
		expect(JSON.parse(localStorage.getItem("naia-config") || "{}").llmRoles.sub).toEqual(local);
	});

	it("hides DevicePairingSection and does not call device_list in web mode, while keeping both in desktop mode", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
				enableTools: true,
			}),
		);

		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		expect(screen.queryByTestId("device-section")).toBeNull();
		expect(
			screen.queryByText(/디바이스 페어링|Device Pairing/i),
		).toBeNull();
		expect(mockInvoke).not.toHaveBeenCalledWith("device_list");
		expect(mockInvoke).not.toHaveBeenCalledWith("device_list_requests");

		cleanup();
		vi.clearAllMocks();

		setWebAssetsModeForTests(false);
		render(<SettingsTab />);
		gotoSettingsTab("brain");

		expect(await screen.findByTestId("device-section")).toBeTruthy();
		expect(
			await screen.findByText(/디바이스 페어링|Device Pairing/i),
		).toBeTruthy();
		await waitFor(() => {
			expect(mockInvoke).toHaveBeenCalledWith("device_list");
			expect(mockInvoke).toHaveBeenCalledWith("device_list_requests");
		});
	});

	it("derives both SettingsTab brain model label and WebModelStatusBar text from the single runtime getWebModelStatus().model source", async () => {
		registerWebLlmProvider();
		setWebAssetsModeForTests(true);
		// Seed initial config with the default f16 model ID, simulating bootstrap
		// before startWebModel auto-selects f32 on a GPU without shader-f16.
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				llmRoles: {
					main: {
						provider: "webllm",
						model: WEB_LLM_MODEL_ID,
					},
				},
			}),
		);
		setWebModelStatus({
			phase: "loading",
			progress: 0.05,
			model: WEB_LLM_FALLBACK_F32,
		});

		render(
			<>
				<WebModelStatusBar />
				<SettingsTab />
			</>,
		);
		gotoSettingsTab("brain");

		const activeSourceModel = getWebModelStatus().model;
		expect(activeSourceModel).toBe(WEB_LLM_FALLBACK_F32);
		const expectedF32Label = formatWebLlmModelLabel(activeSourceModel);
		expect(expectedF32Label).toBe("Qwen3.5 4B (4bit f32)");

		const modelSelect = document.getElementById(
			"model-select",
		) as HTMLSelectElement;
		expect(modelSelect).toBeTruthy();
		expect(modelSelect.value).toBe(activeSourceModel);
		expect(modelSelect.selectedOptions[0]?.textContent).toBe(expectedF32Label);

		const modelHint = modelSelect
			.closest(".settings-field")
			?.querySelector(".settings-hint");
		expect(modelHint?.textContent).toBe(expectedF32Label);

		const statusBar = screen.getByTestId("web-model-status");
		expect(statusBar.getAttribute("data-model")).toBe(activeSourceModel);
		const loadingSummary = statusBar.querySelector("summary")!;
		expect(loadingSummary).toHaveTextContent("5%");
		expect(loadingSummary.textContent).not.toContain(expectedF32Label);
		const loadingModel = screen.getByTestId("web-model-loading-details").querySelector("div");
		expect(loadingModel).toHaveTextContent(expectedF32Label);
		expect(loadingModel).not.toBeVisible();
		fireEvent.click(loadingSummary);
		expect(loadingModel).toBeVisible();

		// When the single runtime source changes to f16, both UI places update together.
		act(() => {
			setWebModelStatus({
				phase: "ready",
				progress: 1,
				model: WEB_LLM_MODEL_ID,
			});
		});

		const updatedSourceModel = getWebModelStatus().model;
		expect(updatedSourceModel).toBe(WEB_LLM_MODEL_ID);
		const expectedF16Label = formatWebLlmModelLabel(updatedSourceModel);
		expect(expectedF16Label).toBe("Qwen3.5 4B (4bit f16)");

		expect(modelSelect.value).toBe(updatedSourceModel);
		expect(modelSelect.selectedOptions[0]?.textContent).toBe(expectedF16Label);
		expect(modelHint?.textContent).toBe(expectedF16Label);
		expect(statusBar.getAttribute("data-model")).toBe(updatedSourceModel);
		const readySummary = statusBar.querySelector("summary")!;
		expect(readySummary).toHaveAttribute("title", expectedF16Label);
		expect(readySummary.textContent).not.toContain(expectedF16Label);
		const readyModel = screen.getByTestId("web-model-ready-details").querySelector("div");
		expect(readyModel).not.toBeVisible();
		fireEvent.click(readySummary);
		expect(readyModel).toHaveTextContent(expectedF16Label);
		expect(readyModel).toBeVisible();
	});

	it("R33 switches the running engine on web model select without a page reload", async () => {
		registerWebLlmProvider();
		setWebAssetsModeForTests(true);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				llmRoles: { main: { provider: "webllm", model: WEB_LLM_MODEL_ID } },
			}),
		);
		setWebModelStatus({ phase: "ready", progress: 1, model: WEB_LLM_FALLBACK_F32 });
		const originalLocation = window.location;
		const reload = vi.fn();
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...originalLocation, reload },
		});
		startWebModelSpy.mockClear();
		try {
			render(<SettingsTab />);
			gotoSettingsTab("brain");
			const modelSelect = document.getElementById(
				"model-select",
			) as HTMLSelectElement;
			expect(modelSelect.value).toBe(WEB_LLM_FALLBACK_F32);

			fireEvent.change(modelSelect, { target: { value: WEB_LLM_MODEL_ID } });
			fireEvent.click(screen.getByTestId("web-model-switch-confirm-btn"));

			// 실행 중 엔진은 아직 f32 이므로 상태를 미리 f16 으로 바꾸지 않는다.
			expect(getWebModelStatus().model).toBe(WEB_LLM_FALLBACK_F32);
			await waitFor(() => expect(startWebModelSpy).toHaveBeenCalledTimes(1));
			expect(localStorage.getItem(WEB_LLM_MODEL_PREF_KEY)).toBe(WEB_LLM_MODEL_ID);
			expect(startWebModelSpy).toHaveBeenCalledWith(expect.objectContaining({
				preferredModel: WEB_LLM_MODEL_ID,
			}));
			expect(reload).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(window, "location", {
				configurable: true,
				value: originalLocation,
			});
		}
	});
});



describe("web mode account login error (r6)", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("omits duplicate web-account-section from General tab (account management lives in Profile tab only)", () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		render(<SettingsTab />);
		gotoSettingsTab("general");

		expect(screen.queryByTestId("web-account-section")).toBeNull();
		expect(screen.queryByTestId("web-login-btn")).toBeNull();
		gotoSettingsTab("storage");
		expect(screen.getByTestId("web-storage-persist-section")).toBeTruthy();
	});
});

describe("web mode backgrounds and NVA (r7)", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.clearAllMocks();
	});

	it("renders Korean catalog labels in settings-bg-select in web mode and sets video media type when selecting a live MP4 background", async () => {
		await setLocale("ko");
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				backgroundVideo: "naia-autumn-office-live.mp4",
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("display");

		const bgSelect = (await screen.findByTestId(
			"settings-bg-select",
		)) as HTMLSelectElement;
		await waitFor(() => {
			expect(bgSelect.options.length).toBe(10); // None + 9 catalog entries
		});
		const labels = Array.from(bgSelect.options)
			.slice(1)
			.map((opt) => opt.textContent);
		expect(labels).toEqual([
			"가을 사무실 [MP4]",
			"오로라 별빛 호수 [MP4]",
			"비 오는 작업실 [MP4]",
			"하늘 정원 [MP4]",
			"가을 사무실 [WEBP]",
			"오로라 별빛 호수 [WEBP]",
			"비 오는 작업실 [WEBP]",
			"강변 해돋이 [WEBP]",
			"하늘 정원 [WEBP]",
		]);

		fireEvent.change(bgSelect, {
			target: { value: "/backgrounds/naia-starlight-lake-live.mp4" },
		});

		const { useAvatarStore } = await import("../../stores/avatar");
		await waitFor(() => {
			expect(useAvatarStore.getState().backgroundMediaType).toBe("video");
			expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
				"/backgrounds/naia-starlight-lake-live.mp4",
			);
		});
		const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(saved.backgroundVideo).toBe("naia-starlight-lake-live.mp4");
	});

	it("exposes naia-video-avatar option and four NVA bundles in web mode without calling desktop-only invoke commands", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				avatarProvider: "vrm",
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("avatar");

		const providerSelect = document.getElementById(
			"avatar-provider",
		) as HTMLSelectElement;
		expect(providerSelect).toBeTruthy();
		const optionValues = Array.from(providerSelect.options).map((o) => o.value);
		expect(optionValues).toEqual(["naia-video-avatar", "vrm"]);

		mockInvoke.mockClear();
		fireEvent.change(providerSelect, {
			target: { value: "naia-video-avatar" },
		});

		for (const label of [
			t("nva.preset.naia"),
			t("nva.preset.jina"),
			t("nva.preset.jinaAnime"),
			t("nva.preset.minho"),
			t("nva.preset.minhoAnime"),
		]) {
			expect(await screen.findByRole("button", { name: label })).toBeTruthy();
		}

		fireEvent.click(screen.getByRole("button", { name: t("nva.preset.jinaAnime") }));

		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.avatarProvider).toBe("naia-video-avatar");
			expect(saved.nvaModel).toBe("jina-anime");
			expect(mockInvoke).toHaveBeenCalledWith("reload_agent_settings");
		});

		const invokedCommands = mockInvoke.mock.calls.map(([cmd]) => String(cmd));
		const disallowedCommands = invokedCommands.filter(
			(c) => COMMAND_TABLE[c] !== "web" && COMMAND_TABLE[c] !== "stub",
		);
		expect(disallowedCommands).toEqual([]);
		expect(
			invokedCommands.every(
				(c) => COMMAND_TABLE[c] === "web" || COMMAND_TABLE[c] === "stub",
			),
			`Disallowed desktop-only commands invoked in web mode: ${disallowedCommands.join(", ")}`,
		).toBe(true);
		expect(invokedCommands).not.toContain("list_naia_assets");
		expect(invokedCommands).not.toContain("detect_gpu_vram");
		expect(invokedCommands).not.toContain("write_slots_manifest");
		expect(invokedCommands).not.toContain("read_local_binary");
	});

	it("locks #provider-select, #model-select, #tools-toggle, #thinking-level-select, and #environment-awareness as read-only and hides #environment-terminal-input in kiosk mode while preserving normal web and desktop controls", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		const { registerWebLlmProvider } = await import(
			"../../lib/web-runtime/llm-provider"
		);
		const { unregisterLlmProvider } = await import("../../lib/llm/registry");
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		registerWebLlmProvider();

		const { unmount } = render(<SettingsTab />);
		gotoSettingsTab("brain");
		const normalSelect = document.getElementById(
			"provider-select",
		) as HTMLSelectElement;
		expect(normalSelect.tagName).toBe("SELECT");
		expect(
			Array.from(normalSelect.options).map((o) => o.value),
		).toContain("webllm");
		const normalTools = document.getElementById(
			"tools-toggle",
		) as HTMLInputElement;
		expect(normalTools.tagName).toBe("INPUT");
		expect(normalTools.type).toBe("checkbox");
		expect(screen.getByTestId("thinking-level-low")).toBeTruthy();
		const normalEnvAwareness = document.getElementById(
			"environment-awareness",
		) as HTMLSelectElement;
		expect(normalEnvAwareness.tagName).toBe("SELECT");
		expect(
			Array.from(normalEnvAwareness.options).map((o) => o.value),
		).toEqual(["off", "auto", "always"]);
		const normalTerminalInput = document.getElementById(
			"environment-terminal-input",
		) as HTMLInputElement;
		expect(normalTerminalInput.tagName).toBe("INPUT");
		expect(normalTerminalInput.type).toBe("checkbox");
		unmount();

		setWebAssetsModeForTests(false);
		vi.stubEnv("MODE", "production");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		const { unmount: unmountDesktop } = render(<SettingsTab />);
		gotoSettingsTab("brain");
		const desktopEnvAwareness = document.getElementById(
			"environment-awareness",
		) as HTMLSelectElement;
		expect(desktopEnvAwareness.tagName).toBe("SELECT");
		const desktopTerminalInput = document.getElementById(
			"environment-terminal-input",
		) as HTMLInputElement;
		expect(desktopTerminalInput.tagName).toBe("INPUT");
		expect(desktopTerminalInput.type).toBe("checkbox");
		unmountDesktop();

		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-6.1-terra",
				apiKey: "",
				enableTools: false,
				thinkingLevel: "xhigh",
				enableThinking: false,
				environmentAwareness: "always",
				environmentTerminalInput: true,
				llmRoles: {
					main: {
						provider: "nextain",
						model: "gpt-6.1-terra",
						thinkingLevel: "xhigh",
					},
				},
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const kioskProvider = document.getElementById("provider-select")!;
		expect(kioskProvider.tagName).toBe("DIV");
		expect(kioskProvider.getAttribute("data-testid")).toBe("provider-single");
		expect(kioskProvider.textContent).toBe("Naia");
		const kioskModel = document.getElementById("model-select")!;
		expect(kioskModel.tagName).toBe("DIV");
		expect(kioskModel.getAttribute("data-testid")).toBe("model-single");
		expect(kioskModel.textContent).toContain("Naia Luna");
		expect(document.getElementById("small-model-select")).toBeNull();
		expect(screen.queryByTestId("small-model-single")).toBeNull();
		expect(screen.queryByTestId("small-model-select")).toBeNull();
		expect(screen.queryByTestId("small-model-selected-label")).toBeNull();
		const kioskTools = document.getElementById("tools-toggle")!;
		expect(kioskTools.tagName).toBe("DIV");
		expect(kioskTools.getAttribute("data-testid")).toBe("tools-single");
		expect(kioskTools.textContent).toMatch(/On|켬/);
		const kioskThinking = document.getElementById("thinking-level-select")!;
		expect(kioskThinking.tagName).toBe("DIV");
		expect(kioskThinking.getAttribute("data-testid")).toBe(
			"thinking-level-single",
		);
		expect(kioskThinking.textContent).toMatch(/low|낮음/i);
		expect(screen.queryByTestId("thinking-level-low")).toBeNull();
		expect(screen.queryByTestId("thinking-level-xhigh")).toBeNull();
		const kioskEnvAwareness = document.getElementById(
			"environment-awareness",
		)!;
		expect(kioskEnvAwareness.tagName).toBe("DIV");
		expect(kioskEnvAwareness.getAttribute("data-testid")).toBe(
			"environment-awareness-single",
		);
		expect(kioskEnvAwareness.textContent).toMatch(/Off|끔/);
		expect(document.getElementById("environment-terminal-input")).toBeNull();
		unregisterLlmProvider("webllm");
		vi.unstubAllEnvs();
	});

	it("keeps Naia Cloud TTS and the onboarding DragonHD voice in ordinary web mode", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-5.6-luna",
				apiKey: "",
				ttsEnabled: true,
				ttsProvider: "nextain",
				ttsVoice: "ko-KR-Hyunsu:DragonHDLatestNeural",
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("brain");
		const profileTtsSelect = screen.getByTestId(
			"profile-tts-provider",
		) as HTMLSelectElement;
		expect(Array.from(profileTtsSelect.options).map((o) => o.value)).toEqual([
			"pulip",
			"browser",
			"nextain",
		]);
		expect(profileTtsSelect.value).toBe("nextain");

		gotoSettingsTab("voice");
		expect(
			(screen.getByTestId("gateway-tts-provider") as HTMLSelectElement).value,
		).toBe("nextain");
		expect(
			(document.getElementById("tts-voice-select") as HTMLSelectElement).value,
		).toBe("ko-KR-Hyunsu:DragonHDLatestNeural");

		fireEvent.change(screen.getByTestId("gateway-tts-provider"), {
			target: { value: "browser" },
		});
		let saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.ttsProvider).toBe("browser");
		fireEvent.change(screen.getByTestId("gateway-tts-provider"), {
			target: { value: "nextain" },
		});
		saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
		expect(saved.ttsProvider).toBe("nextain");
		expect(saved.ttsVoice).toBe("ko-KR-SunHi:DragonHDLatestNeural");
		vi.unstubAllEnvs();
	});

	it("R16 updates an open web voice panel when Studio applies an unlisted voice", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		const previousTtsEnabled = useAppStore.getState().ttsEnabled;
		useAppStore.getState().setTtsEnabled(false);
		localStorage.setItem("naia-config", JSON.stringify({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			ttsProvider: "browser",
		}));
		try {
			render(<SettingsTab />);
			gotoSettingsTab("voice");
			expect(screen.getByTestId("gateway-tts-provider")).toHaveValue("browser");

			localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "Minho",
					extensions: {
						naia_studio: { avatar_id: "av-def-minho-anime", voice_id: "cc0-ko-male-02" },
					},
				},
			}));
			await act(async () => {
				expect(await consumePendingStudioCharacterCard()).toMatchObject({ ok: true });
			});

			expect(screen.getByTestId("gateway-tts-provider")).toHaveValue("nextain");
			expect(document.getElementById("tts-voice-select")).toHaveValue("naia-voice:cc0-ko-male-02");
			expect(screen.getByRole("option", { name: "cc0-ko-male-02" })).toBeInTheDocument();
			expect(useAppStore.getState().ttsEnabled).toBe(true);
		} finally {
			useAppStore.getState().setTtsEnabled(previousTtsEnabled);
		}
	});

	it("FR-WEB-KIOSK-R3.2, R3.4, R3.7 hides logout buttons, defaults to Naia Cloud TTS in both profile and voice tabs without local-voice starting badge, and shows knowledge tab in kiosk mode", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		localStorage.setItem("naia-remote-key", "test-kiosk-fixture-only");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-5.6-luna",
				apiKey: "",
				ttsEnabled: true,
				ttsProvider: "naia-local-voice",
			}),
		);

		render(<SettingsTab />);
		// Profile tab: no lab-disconnect-btn, no memory-transfer-export in kiosk mode, no local-voice starting badge, LLM main shows nextain / gpt-5.6-luna, profile-tts-provider defaults to nextain (Naia Cloud TTS) with browser fallback option
		expect(document.querySelector(".lab-disconnect-btn")).toBeNull();
		expect(screen.queryByTestId("memory-transfer-export")).toBeNull();
		expect(document.querySelector('[data-testid="slot-tts-live"]')).toBeNull();
		expect(screen.getByTestId("slot-main").textContent).toContain(
			"nextain / gpt-5.6-luna",
		);
		const profileTtsSelect = screen.getByTestId(
			"profile-tts-provider",
		) as HTMLSelectElement;
		expect(Array.from(profileTtsSelect.options).map((o) => o.value)).toEqual([
			"pulip",
			"browser",
			"nextain",
		]);
		expect(profileTtsSelect.value).toBe("nextain");

		// Knowledge tab is visible in kiosk mode
		expect(
			document.querySelector('[data-settings-tab="knowledge"]'),
		).not.toBeNull();

		// General tab: no web-logout-btn in kiosk mode
		gotoSettingsTab("general");
		expect(screen.queryByTestId("web-logout-btn")).toBeNull();

		// Voice tab: shows the same Naia Cloud TTS value and options
		gotoSettingsTab("voice");
		const voiceTtsSelect = document.getElementById(
			"tts-provider-select",
		) as HTMLSelectElement;
		expect(Array.from(voiceTtsSelect.options).map((o) => o.value)).toEqual([
			"pulip",
			"browser",
			"nextain",
		]);
		expect(voiceTtsSelect.value).toBe("nextain");
		const nextainVoiceSelect = document.getElementById(
			"tts-voice-select",
		) as HTMLSelectElement;
		expect(nextainVoiceSelect).not.toBeNull();
		expect(nextainVoiceSelect.value).toBe("naia-voice:tpl-jina");
		expect(nextainVoiceSelect.disabled).toBe(true);
		expect(
			Array.from(nextainVoiceSelect.options).map((o) => ({
				value: o.value,
				label: o.textContent,
			})),
		).toEqual([
			{
				value: "naia-voice:tpl-jina",
				label: "지나 목소리",
			},
		]);

		vi.unstubAllEnvs();
	});

	it("FR-WEB-KIOSK-FIX.10, R3.2 shows nextain / gpt-5.6-luna on profile tab in kiosk mode even without saved model and styles memory-transfer-export with voice-preview-btn in normal web mode", () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		localStorage.removeItem("naia-config");

		const { unmount } = render(<SettingsTab />);
		expect(screen.getByTestId("slot-main").textContent).toContain(
			"nextain / gpt-5.6-luna",
		);
		expect(screen.queryByTestId("memory-transfer-export")).toBeNull();
		unmount();

		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		render(<SettingsTab />);
		gotoSettingsTab("storage");
		const exportBtn = screen.getByTestId("memory-transfer-export");
		expect(exportBtn.closest(".settings-field")).toHaveStyle({ gridColumn: "1 / -1" });
		expect(exportBtn).toHaveClass("voice-preview-btn");

		vi.unstubAllEnvs();
	});

	it("keeps settings tab bar fixed without collapsing on persona tab and keeps actions bar in flow below content", () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");

		render(<SettingsTab />);
		gotoSettingsTab("voice");
		expect(document.querySelector(".settings-tab-bar")).not.toBeNull();
		expect(document.querySelector(".settings-actions")).toBeNull();

		gotoSettingsTab("persona");
		const tabBar = document.querySelector(".settings-tab-bar");
		expect(tabBar).not.toBeNull();
		expect(
			tabBar?.querySelector('[data-settings-tab="persona"]'),
		).toHaveClass("settings-tab-btn--active");

		// CSS contract: sticky non-collapsing tab bar, non-overlapping mobile close margin, and in-flow sticky actions bar
		const globalCss = readFileSync(
			resolve(__dirname, "../../styles/global.css"),
			"utf8",
		);
		const webModeCss = readFileSync(
			resolve(__dirname, "../../styles/web-mode.css"),
			"utf8",
		);
		expect(globalCss).toMatch(
			/\.settings-tab-bar\s*\{[^}]*position:\s*sticky;[^}]*min-height:\s*46px;[^}]*overflow-y:\s*hidden;/s,
		);
		expect(globalCss).toMatch(
			/\.settings-actions\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/s,
		);
		expect(globalCss).not.toMatch(
			/\.settings-actions\s*\{[^}]*position:\s*fixed;/s,
		);
		expect(webModeCss).toMatch(
			/\.settings-tab-bar\s*\{[^}]*margin-right:\s*(?:44|52)px;/s,
		);
		expect(webModeCss).not.toMatch(
			/\[data-naia-web="true"\]\s*\.settings-tab-bar/s,
		);

		vi.unstubAllEnvs();
	});

	it("FR-WEB-KIOSK-FIX7B.6 renders all Jina card fields in the Persona tab, marks edited fields with '카드에서 바꿈', injects edits into the conversation prompt, and reverts on '카드 원래대로'", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const { buildKioskDemoConfigSeed } = await import("../../lib/config-seed");
		const { buildSystemPrompt } = await import("../../lib/persona");
		localStorage.setItem(
			"naia-config",
			JSON.stringify(await buildKioskDemoConfigSeed()),
		);

		render(<SettingsTab />);
		gotoSettingsTab("persona");

		expect(screen.getByTestId("charcard-fields-editor")).toBeInTheDocument();
		expect(screen.getByTestId("charcard-field-name")).toHaveValue("지나");
		expect(
			(
				screen.getByTestId(
					"charcard-field-description",
				) as HTMLTextAreaElement
			).value,
		).toContain("넥스테인");
		expect(
			(
				screen.getByTestId(
					"charcard-field-personality",
				) as HTMLTextAreaElement
			).value,
		).toContain("존댓말");
		expect(
			(screen.getByTestId("charcard-field-scenario") as HTMLTextAreaElement)
				.value,
		).toContain("시연 공간");
		expect(
			(screen.getByTestId("charcard-field-first_mes") as HTMLTextAreaElement)
				.value,
		).toContain("게스트님, 안녕하세요.");
		expect(screen.getByTestId("charcard-greeting-select")).toBeInTheDocument();
		expect(
			screen.getByTestId("charcard-field-mes_example"),
		).toBeInTheDocument();
		expect(screen.getByTestId("charcard-lorebook-list")).toBeInTheDocument();
		expect(
			screen.getByTestId("charcard-field-system_prompt"),
		).toBeInTheDocument();
		expect(
			screen.getByTestId("charcard-field-post_history_instructions"),
		).toBeInTheDocument();
		expect(screen.getByTestId("charcard-field-creator")).toHaveValue("Nextain");
		expect(
			screen.getByTestId("charcard-field-creator_notes"),
		).toBeInTheDocument();
		expect(screen.getByTestId("charcard-field-tags")).toHaveValue(
			"지나, Jina, Nextain, NAIA",
		);
		expect(screen.queryByTestId("card-field-modified-badge")).toBeNull();
		expect(screen.getByTestId("card-revert-original-btn")).toBeDisabled();

		// Edit personality and scenario
		fireEvent.change(screen.getByTestId("charcard-field-personality"), {
			target: { value: "고친 성격: 명랑하고 씩씩한 안내원" },
		});
		fireEvent.change(screen.getByTestId("charcard-field-scenario"), {
			target: { value: "고친 상황: 미래형 전시관 로비" },
		});

		expect(screen.getByTestId("card-modified-personality")).toHaveTextContent(
			"카드에서 바꿈",
		);
		expect(screen.getByTestId("card-modified-scenario")).toHaveTextContent(
			"카드에서 바꿈",
		);
		expect(
			screen.getByTestId("card-field-modified-badge"),
		).toHaveTextContent("카드에서 바꿈");
		expect(screen.getByTestId("card-revert-original-btn")).not.toBeDisabled();

		// Verify edited values enter the actual conversation system prompt.
		// Card edits refresh the separate card role, never the user persona field.
		const { resolveEffectivePersonaForConfig } = await import(
			"../../lib/character-theme"
		);
		const updatedCfg = JSON.parse(localStorage.getItem("naia-config")!);
		const effAfterEdit = resolveEffectivePersonaForConfig(
			updatedCfg,
			updatedCfg.userName,
			updatedCfg.locale,
		);
		expect(effAfterEdit.fromCard).toBe(true);
		const promptAfterEdit = buildSystemPrompt(
			effAfterEdit.persona,
			updatedCfg,
			effAfterEdit.personaDisabled,
		);
		expect(promptAfterEdit).toContain("고친 성격: 명랑하고 씩씩한 안내원");
		expect(promptAfterEdit).toContain("고친 상황: 미래형 전시관 로비");

		// Click "카드 원래대로"
		fireEvent.click(screen.getByTestId("card-revert-original-btn"));
		expect(screen.queryByTestId("card-modified-personality")).toBeNull();
		expect(screen.queryByTestId("card-modified-scenario")).toBeNull();
		expect(screen.queryByTestId("card-field-modified-badge")).toBeNull();
		expect(screen.getByTestId("card-revert-original-btn")).toBeDisabled();

		const revertedCfg = JSON.parse(localStorage.getItem("naia-config")!);
		const effAfterRevert = resolveEffectivePersonaForConfig(
			revertedCfg,
			revertedCfg.userName,
			revertedCfg.locale,
		);
		const promptAfterRevert = buildSystemPrompt(
			effAfterRevert.persona,
			revertedCfg,
			effAfterRevert.personaDisabled,
		);
		expect(promptAfterRevert).not.toContain(
			"고친 성격: 명랑하고 씩씩한 안내원",
		);
		expect(promptAfterRevert).toContain("존댓말");

		vi.unstubAllEnvs();
	});

	it("persona tab: legacy card-overwritten persona shows badge + reset-to-default button, which restores DEFAULT_PERSONA only on click", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const { buildKioskDemoConfigSeed } = await import("../../lib/config-seed");
		const { resolveCardRole } = await import("../../lib/character-theme");
		const { DEFAULT_PERSONA } = await import("../../lib/persona");
		const seed = await buildKioskDemoConfigSeed();
		const cardRole = resolveCardRole(
			seed as never,
			(seed as { userName?: string }).userName,
			(seed as { locale?: string }).locale as never,
		)?.roleplay;
		expect(cardRole).toBeTruthy();
		// Legacy state: persona already overwritten by the card text, no preserved user text.
		const legacy = {
			...seed,
			persona: cardRole,
			uiPreferences: {
				...((seed as { uiPreferences?: Record<string, unknown> })
					.uiPreferences ?? {}),
				b2cUserPersona: undefined,
			},
		};
		localStorage.setItem("naia-config", JSON.stringify(legacy));

		render(<SettingsTab />);
		gotoSettingsTab("persona");

		expect(screen.getByTestId("persona-card-derived-badge")).toBeInTheDocument();
		// Nothing is erased before the click.
		expect(document.getElementById("persona-input")).toHaveValue(cardRole);
		expect(JSON.parse(localStorage.getItem("naia-config")!).persona).toBe(
			cardRole,
		);

		fireEvent.click(screen.getByTestId("persona-reset-default-btn"));
		expect(document.getElementById("persona-input")).toHaveValue(DEFAULT_PERSONA);
		expect(screen.queryByTestId("persona-card-derived-badge")).toBeNull();
		// The card is still active, so config.json persona keeps the card role for core
		// chat, while the preserved user persona becomes the default persona.
		const saved = JSON.parse(localStorage.getItem("naia-config")!);
		expect(saved.uiPreferences.b2cUserPersona).toBe(DEFAULT_PERSONA);

		vi.unstubAllEnvs();
	});

	it("persona tab: per-field form saves assembled persona + preserved fields + greeting; example button fills; legacy text stays in advanced box", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const { buildKioskDemoConfigSeed } = await import("../../lib/config-seed");
		const seed = await buildKioskDemoConfigSeed();
		const legacyText = "옛날에 직접 쓴 긴 글 LEGACY-LONG";
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				...seed,
				persona: legacyText,
				uiPreferences: {
					...((seed as { uiPreferences?: Record<string, unknown> })
						.uiPreferences ?? {}),
					b2cActiveCardId: undefined,
					b2cUserPersona: undefined,
				},
			}),
		);
		render(<SettingsTab />);
		gotoSettingsTab("persona");

		// legacy long text is not erased: it sits in the advanced box
		expect(document.getElementById("persona-input")).toHaveValue(legacyText);
		expect(screen.getByTestId("persona-advanced")).toBeInTheDocument();

		const set = (id: string, value: string) => {
			const el = screen.getByTestId(id);
			fireEvent.change(el, { target: { value } });
			fireEvent.blur(el);
		};
		set("persona-field-personality", "차분한 비서");
		set("persona-field-tone", "짧게");
		set("persona-field-rules", "욕설 금지\n반말 금지");
		set("persona-field-greeting", "안녕하세요 저장된 인사");
		const saved = JSON.parse(localStorage.getItem("naia-config")!);
		expect(saved.persona).toContain("차분한 비서");
		expect(saved.persona).toContain("- 욕설 금지");
		expect(saved.persona).toContain(legacyText);
		expect(saved.uiPreferences.b2cPersonaFields.greeting).toBe(
			"안녕하세요 저장된 인사",
		);
		expect(document.getElementById("persona-input")).toHaveValue(legacyText);

		// example button fills empty-state fields with the default assistant example
		fireEvent.click(screen.getByTestId("persona-example-btn"));
		expect(screen.getByTestId("persona-field-greeting")).not.toHaveValue(
			"안녕하세요 저장된 인사",
		);
		expect(
			(screen.getByTestId("persona-field-personality") as HTMLTextAreaElement)
				.value.length,
		).toBeGreaterThan(5);
		vi.unstubAllEnvs();
	});

	async function renderPersonaTab(locale: "ko" | "en") {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		const { buildKioskDemoConfigSeed } = await import("../../lib/config-seed");
		const seed = await buildKioskDemoConfigSeed();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				...seed,
				locale,
				persona: "",
				uiPreferences: {
					...((seed as { uiPreferences?: Record<string, unknown> })
						.uiPreferences ?? {}),
					b2cActiveCardId: undefined,
					b2cUserPersona: undefined,
				},
			}),
		);
		await setLocale(locale);
		render(<SettingsTab />);
		gotoSettingsTab("persona");
	}

	it("persona tab (ko): AI fields come first, user name + honorific sit in their own group after them, and speech-style options carry no English tail", async () => {
		await renderPersonaTab("ko");
		const aiGroup = screen.getByTestId("persona-group-ai");
		const userGroup = screen.getByTestId("persona-group-user");
		for (const id of [
			"persona-field-name",
			"persona-field-personality",
			"settings-speech-style",
			"persona-field-tone",
			"persona-field-rules",
			"persona-field-greeting",
		]) {
			expect(aiGroup.contains(screen.getByTestId(id))).toBe(true);
		}
		expect(userGroup.contains(screen.getByTestId("persona-user-name"))).toBe(true);
		expect(userGroup.contains(screen.getByTestId("persona-honorific"))).toBe(true);
		expect(
			aiGroup.compareDocumentPosition(userGroup) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		const options = Array.from(
			screen.getByTestId("settings-speech-style").querySelectorAll("option"),
		).map((o) => o.textContent);
		expect(options).toEqual(["반말", "존댓말"]);
		expect(screen.getByTestId("persona-field-tone").parentElement).toHaveTextContent(
			"위에서 존댓말·반말을 고른 뒤",
		);
		vi.unstubAllEnvs();
	});

	it("persona tab (en): no speech-style select, so the tone hint never points at a choice above", async () => {
		await renderPersonaTab("en");
		expect(screen.queryByTestId("settings-speech-style")).toBeNull();
		const hint = screen.getByTestId("persona-field-tone").parentElement!;
		expect(hint.textContent).not.toMatch(/above/i);
		expect(hint.textContent).not.toMatch(/polite or casual/i);
		vi.unstubAllEnvs();
	});

	it("persona tab: leaving a field shows a short saved notice; a failed save shows an error instead", async () => {
		await renderPersonaTab("ko");
		expect(screen.queryByTestId("persona-save-status")).toBeNull();
		const el = screen.getByTestId("persona-field-personality");
		fireEvent.change(el, { target: { value: "차분한 비서" } });
		fireEvent.blur(el);
		const status = screen.getByTestId("persona-save-status");
		expect(status).toHaveAttribute("role", "status");
		expect(status).toHaveTextContent("저장됨");
		expect(screen.queryByTestId("persona-save-error")).toBeNull();

		const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("quota");
		});
		try {
			fireEvent.change(el, { target: { value: "다른 성격" } });
			fireEvent.blur(el);
			const err = screen.getByTestId("persona-save-error");
			expect(err).toHaveAttribute("role", "alert");
			expect(err).toHaveTextContent("저장하지 못했습니다");
			expect(screen.queryByTestId("persona-save-status")).toBeNull();
		} finally {
			spy.mockRestore();
		}
		vi.unstubAllEnvs();
	});

	it("R8: unlocks Memory and Skills tabs in kiosk demo, keeps Radio DJ + web skills without CLI detection, and shows naia-memory integration banner on Memory tab with options and apply buttons hidden", async () => {
		const { resetWarnedCommands } = await import(
			"../../lib/web-runtime/router"
		);
		const { createMemoryWebFs, setWebFsForTests } = await import(
			"../../lib/web-runtime/web-fs"
		);

		resetWarnedCommands();
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");

		try {
			mockInvoke.mockImplementation(async () => []);

			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider: "nextain",
					model: "gpt-5.6-luna",
					apiKey: "",
				}),
			);

			render(<SettingsTab />);

			// R8': Memory, Knowledge, and Skills tabs are all present in kiosk demo
			expect(
				document.querySelector('[data-settings-tab="memory"]'),
			).not.toBeNull();
			expect(
				document.querySelector('[data-settings-tab="knowledge"]'),
			).not.toBeNull();
			expect(
				document.querySelector('[data-settings-tab="skills"]'),
			).not.toBeNull();

			// R8'': Skills tab shows web notice, built-in web skills, Radio DJ card, and integration notice without CLI detection
			gotoSettingsTab("skills");
			expect(screen.getByTestId("skills-web-notice").textContent).toContain(
				"향후 앱과 동일하게 지원 예정",
			);
			expect(document.querySelector('[data-skill-id="knowledge"]')).not.toBeNull();
			expect(document.querySelector('[data-skill-id="memory"]')).toBeNull();
			expect(document.querySelector('[data-skill-id="weather"]')).not.toBeNull();
			expect(screen.getByTestId("gesture-enable-youtube")).toBeInTheDocument();
			expect(
				screen.getByTestId("youtube-bgm-skill-settings"),
			).toBeInTheDocument();
			expect(screen.getByTestId("skills-web-unavailable").textContent).toContain(
				"웹버전 통합 진행중",
			);
			expect(mockInvoke).not.toHaveBeenCalledWith(
				"cli_detect_refresh",
				expect.anything(),
			);

			// R8''': Memory tab shows ONLY "나이아 메모리 연동 예정" banner (choices & save/apply buttons hidden, zero memory_* IPC)
			gotoSettingsTab("memory");
			const memoryBanner = screen.getByTestId("memory-web-notice");
			expect(memoryBanner).toHaveClass("settings-coming-soon-banner");
			expect(memoryBanner.textContent).toBe(
				"나이아 메모리 연동 예정",
			);
			expect(
				document.querySelector('input[name="memory-embedding"]'),
			).toBeNull();
			expect(
				document.querySelector('input[name="memory-adapter"]'),
			).toBeNull();
			expect(document.querySelector(".settings-save-btn")).toBeNull();
			expect(screen.queryByTestId("memory-pending")).toBeNull();
			expect(
				mockInvoke.mock.calls.some(([cmd]) => String(cmd).startsWith("memory_")),
			).toBe(false);
		} finally {
			setWebFsForTests(null);
			setWebAssetsModeForTests(null);
			vi.unstubAllEnvs();
		}
	});

	it("R21-8 localizes xhigh thinking level in Korean and English without raw xhigh text and wraps narrow mobile settings tabs without clipping", async () => {
		const { setLocale } = await import("../../lib/i18n");
		const { readFileSync } = await import("node:fs");
		const { resolve } = await import("node:path");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-6.1-terra",
				apiKey: "",
				naiaKey: "test-key",
				llmRoles: {
					main: {
						provider: "nextain",
						model: "gpt-6.1-terra",
						thinkingLevel: "xhigh",
					},
					sub: { inherit: "main" },
				},
			}),
		);
		mockInvoke.mockResolvedValue([]);
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => [],
		} as unknown as Response);

		try {
			await setLocale("ko");
			const koView = render(<SettingsTab />);
			gotoSettingsTab("brain");
			expect(screen.getByTestId("thinking-level-off")).toHaveTextContent("끔");
			expect(screen.getByTestId("thinking-level-low")).toHaveTextContent("낮음");
			expect(screen.getByTestId("thinking-level-high")).toHaveTextContent("높음");
			expect(screen.getByTestId("thinking-level-xhigh")).toHaveTextContent(
				"매우 높음",
			);
			expect(
				screen.getByTestId("thinking-level-section").textContent,
			).not.toContain("xhigh");
			koView.unmount();

			await setLocale("en");
			const enView = render(<SettingsTab />);
			gotoSettingsTab("brain");
			expect(screen.getByTestId("thinking-level-xhigh")).toHaveTextContent(
				"Very High",
			);
			expect(
				screen.getByTestId("thinking-level-section").textContent,
			).not.toContain("xhigh");
			enView.unmount();

			const webModeCss = readFileSync(
				resolve(__dirname, "../../styles/web-mode.css"),
				"utf8",
			);
			expect(webModeCss).toMatch(
				/\[data-layout-orientation="portrait"\]\s*\.settings-tab-bar\s*\{[^}]*margin-right:\s*44px;[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto;/s,
			);
			expect(webModeCss).toMatch(
				/\[data-layout-orientation="portrait"\]\s*\.settings-tab-btn\s*\{[^}]*padding:\s*8px 6px;[^}]*font-size:\s*calc\(12px \* var\(--ui-font-scale, 1\)\);/s,
			);
		} finally {
			fetchSpy.mockRestore();
			await setLocale("ko");
		}
	});

	it("shows the web background upload control in the general tab instead of the desktop-only dialog", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: WEB_LLM_MODEL_ID }),
		);
		try {
			render(<SettingsTab />);
			gotoSettingsTab("display");
			expect(
				await screen.findByTestId("settings-bg-web-upload"),
			).toBeInTheDocument();
		} finally {
			setWebAssetsModeForTests(null);
		}
	});

	it("keeps the existing background selection when the web file dialog is cancelled", async () => {
		await setLocale("ko");
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: WEB_LLM_MODEL_ID }),
		);
		try {
			render(<SettingsTab />);
			gotoSettingsTab("display");
			const select = (await screen.findByTestId(
				"settings-bg-select",
			)) as HTMLSelectElement;
			fireEvent.change(select, {
				target: { value: "/backgrounds/naia-sunrise-river.webp" },
			});
			const savedBefore = localStorage.getItem("naia-config");
			const input = screen.getByTestId(
				"settings-bg-web-file-input",
			) as HTMLInputElement;
			Object.defineProperty(input, "files", { value: [], configurable: true });
			fireEvent.change(input);
			expect(localStorage.getItem("naia-config")).toBe(savedBefore);
			expect(
				(screen.getByTestId("settings-bg-select") as HTMLSelectElement).value,
			).toBe("/backgrounds/naia-sunrise-river.webp");
			expect(screen.queryByRole("alert")).toBeNull();
		} finally {
			setWebAssetsModeForTests(null);
		}
	});

	it("shows the web NVA upload control in the avatar tab instead of the desktop-only dialog", async () => {
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: WEB_LLM_MODEL_ID,
				avatarProvider: "naia-video-avatar",
				nvaModel: "naia",
			}),
		);
		try {
			render(<SettingsTab />);
			gotoSettingsTab("avatar");
			expect(
				await screen.findByTestId("settings-nva-web-upload"),
			).toBeInTheDocument();
		} finally {
			setWebAssetsModeForTests(null);
		}
	});
});

describe("web background selection races and persistence (fx1 review fixes)", () => {
	class MemDir {
		readonly kind = "directory";
		dirs = new Map<string, MemDir>();
		files = new Map<string, Blob>();
		gates = new Map<string, () => Promise<Blob>>();
		failWrite: DOMException | null = null;
		constructor(readonly name: string) {}
		async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
			let dir = this.dirs.get(name);
			if (!dir) {
				if (!opts?.create) {
					throw new DOMException("missing", "NotFoundError");
				}
				dir = new MemDir(name);
				this.dirs.set(name, dir);
			}
			return dir;
		}
		async getFileHandle(name: string, opts?: { create?: boolean }) {
			if (!this.files.has(name) && !this.gates.has(name)) {
				if (!opts?.create) {
					throw new DOMException("missing", "NotFoundError");
				}
				this.files.set(name, new Blob([]));
			}
			const self = this;
			return {
				kind: "file",
				name,
				getFile: async () => {
					const gate = self.gates.get(name);
					const blob = gate ? await gate() : (self.files.get(name) ?? new Blob([]));
					return new File([blob], name);
				},
				createWritable: async () => {
					let data: Blob = new Blob([]);
					return {
						write: async (blob: Blob) => {
							if (self.failWrite) throw self.failWrite;
							data = blob;
						},
						close: async () => {
							self.files.set(name, data);
						},
						abort: async () => {},
					};
				},
			};
		}
		async removeEntry(name: string) {
			if (!this.files.delete(name) && !this.dirs.delete(name)) {
				throw new DOMException("missing", "NotFoundError");
			}
		}
		async *values() {
			for (const name of this.files.keys()) yield { kind: "file", name };
			for (const dir of this.dirs.values()) yield dir;
		}
	}

	function stubOpfs(root: MemDir) {
		vi.stubGlobal("navigator", {
			storage: { getDirectory: async () => root },
			locks: { request: async (_name: string, fn: () => unknown) => fn() },
		});
	}

	function stubObjectUrls() {
		const urls = new Map<string, Blob>();
		let seq = 0;
		(URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(
			(blob: Blob) => {
				seq += 1;
				const url = `blob:fx1-bg-${seq}`;
				urls.set(url, blob);
				return url;
			},
		);
		(URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn();
	}

	beforeEach(async () => {
		await setLocale("ko");
		mockInvoke.mockReset().mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: WEB_LLM_MODEL_ID }),
		);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	async function bgSelectWithUserFiles(userFiles: string[]) {
		const root = new MemDir("");
		const bg = await root
			.getDirectoryHandle("naia-adk", { create: true })
			.then((d) => d.getDirectoryHandle("naia-settings", { create: true }))
			.then((d) => d.getDirectoryHandle("background", { create: true }));
		for (const name of userFiles) bg.files.set(name, new Blob(["img"]));
		stubOpfs(root);
		stubObjectUrls();
		render(<SettingsTab />);
		gotoSettingsTab("display");
		const select = (await screen.findByTestId(
			"settings-bg-select",
		)) as HTMLSelectElement;
		await waitFor(() => {
			expect(select.options.length).toBe(10 + userFiles.length);
		});
		return { root, bg, select };
	}

	it("previews a bundled background on remote HTTP without changing the stored selection", async () => {
		vi.stubGlobal("isSecureContext", false);
		const { select } = await bgSelectWithUserFiles([]);
		const { useAvatarStore } = await import("../../stores/avatar");
		const before = JSON.parse(localStorage.getItem("naia-config") ?? "{}").backgroundVideo;
		const url = "/backgrounds/naia-starlight-lake-live.mp4";
		expect(screen.getByText(t("design.temporaryBackground"))).toBeVisible();
		fireEvent.change(select, { target: { value: url } });
		await waitFor(() => expect(useAvatarStore.getState().backgroundVideoUrl).toContain("naia-starlight-lake-live.mp4"));
		expect(select.value).toBe(url);
		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}").backgroundVideo).toBe(before);
	});

	it("keeps the latest background when an earlier selection resolves late", async () => {
		const { bg, select } = await bgSelectWithUserFiles(["slow-a.png", "fast-b.png"]);
		const { useAvatarStore } = await import("../../stores/avatar");
		let releaseA!: (blob: Blob) => void;
		const gateA = new Promise<Blob>((resolve) => {
			releaseA = resolve;
		});
		bg.gates.set("slow-a.png", () => gateA);
		const userA = "opfs://naia-adk/naia-settings/background/slow-a.png";
		const userB = "opfs://naia-adk/naia-settings/background/fast-b.png";
		fireEvent.change(select, { target: { value: userA } });
		fireEvent.change(select, { target: { value: userB } });
		await waitFor(() => {
			expect(useAvatarStore.getState().backgroundVideoUrl).toBe("blob:fx1-bg-1");
		});
		releaseA(new Blob(["late-a"]));
		await act(async () => {
			await Promise.resolve();
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe("blob:fx1-bg-1");
		expect(select.value).toBe(userB);
	});

	it("keeps a background clear when an earlier file read resolves late", async () => {
		const { bg, select } = await bgSelectWithUserFiles(["slow.png"]);
		const { useAvatarStore } = await import("../../stores/avatar");
		let release!: (blob: Blob) => void;
		const reading = new Promise<Blob>((resolve) => { release = resolve; });
		bg.gates.set("slow.png", () => reading);
		fireEvent.change(select, { target: { value: "opfs://naia-adk/naia-settings/background/slow.png" } });
		fireEvent.change(select, { target: { value: "" } });
		await act(async () => {
			release(new Blob(["late"]));
			await reading;
		});
		await waitFor(() => expect(select.value).toBe(""));
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe("");
	});

	it("keeps the displayed background and cache when the web UI file cannot be written", async () => {
		const { select } = await bgSelectWithUserFiles(["unwritable.png"]);
		const previous = select.value;
		mockInvoke.mockImplementation((command: string) => {
			if (command === "write_naia_ui_config") return Promise.reject(new Error("OPFS write failed"));
			if (command === "read_naia_ui_config" || command === "read_naia_config") return Promise.resolve("{}");
			return Promise.resolve([]);
		});
		fireEvent.change(select, { target: { value: "opfs://naia-adk/naia-settings/background/unwritable.png" } });
		expect(await screen.findByText(t("settings.saveFailed"))).toBeTruthy();
		expect(select.value).toBe(previous);
		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}").backgroundVideo).toBeUndefined();
	});

	it("labels a user background differently from a bundled file with the same name", async () => {
		const { select } = await bgSelectWithUserFiles(["naia-sunrise-river.webp"]);
		const userValue =
			"opfs://naia-adk/naia-settings/background/naia-sunrise-river.webp";
		const bundledOption = Array.from(select.options).find((opt) =>
			opt.value.endsWith("/naia-sunrise-river.webp"),
		);
		const userOption = Array.from(select.options).find(
			(opt) => opt.value === userValue,
		);
		expect(bundledOption).toBeTruthy();
		expect(userOption).toBeTruthy();
		expect(userOption?.textContent).not.toBe(bundledOption?.textContent);
	});

	it("deletes a user background from the list and keeps the bundled entry", async () => {
		vi.stubGlobal("confirm", () => true);
		const { select } = await bgSelectWithUserFiles(["mine.png"]);
		const user = "opfs://naia-adk/naia-settings/background/mine.png";
		fireEvent.change(select, { target: { value: user } });
		const del = await screen.findByTestId("settings-bg-web-delete");
		fireEvent.click(del);
		await waitFor(() => {
			expect(select.options.length).toBe(10);
		});
		expect(
			Array.from(select.options).some((opt) => opt.value === user),
		).toBe(false);
	});

	it("shows no delete control for a bundled background", async () => {
		await bgSelectWithUserFiles(["mine.png"]);
		expect(screen.queryByTestId("settings-bg-web-delete")).toBeNull();
	});

	it("shows an error and keeps the previous selection when the desktop config write fails", async () => {
		setWebAssetsModeForTests(false);
		localStorage.setItem("naia-adk-path", "/bg");
		mockInvoke.mockImplementation((command: string) => {
			if (command === "list_naia_assets") {
				return Promise.resolve(["bg-a.webp"]);
			}
			if (command === "read_local_binary") {
				return Promise.resolve("");
			}
			return Promise.reject(new Error("disk full"));
		});
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: WEB_LLM_MODEL_ID }),
		);
		render(<SettingsTab />);
		gotoSettingsTab("general");
		const select = (await screen.findByTestId(
			"settings-bg-select",
		)) as HTMLSelectElement;
		await waitFor(() => {
			expect(select.options.length).toBe(2);
		});
		fireEvent.change(select, {
			target: { value: "/bg/naia-settings/background/bg-a.webp" },
		});
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).not.toBe("");
		expect(select.value).toBe("");
		expect(
			JSON.parse(localStorage.getItem("naia-config") ?? "{}"),
		).not.toHaveProperty(
			"backgroundVideo",
			"/bg/naia-settings/background/bg-a.webp",
		);
	});

	it("hides leftover .settings-save-btn buttons in Web mode and renders expandable OSS credits in About", () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "nextain", model: "auto" }),
		);
		const { container } = render(<SettingsTab />);

		for (const tab of ["brain", "voice", "general"] as const) {
			gotoSettingsTab(tab);
			expect(container.querySelectorAll(".settings-save-btn").length).toBe(0);
		}

		// General → About keeps reset actions out of this screen.
		fireEvent.click(document.querySelector('[data-general-page="info"]')!);
		expect(document.querySelector(".settings-danger-zone")).toBeNull();
		const ossDetails = screen.getByTestId("settings-about-oss-credits");
		expect(ossDetails.tagName.toLowerCase()).toBe("details");
		expect(ossDetails.textContent).toContain("Vivari");
		expect(ossDetails.textContent).not.toContain("Herdr");
		expect(ossDetails.textContent).toContain("Three.js");
		expect(ossDetails.textContent).toContain("xterm.js");

		// Desktop-only YouTube RTMP broadcast settings section is hidden in Web mode
		expect(screen.queryByTestId("broadcast-settings-section")).toBeNull();
		expect(screen.queryByTestId("broadcast-save-btn")).toBeNull();
	});

	it("does not mount WebOpfsCloudBackupSection or call /v1/opfs-backup in Web mode", () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-remote-key", "test-web-key-no-opfs-backup");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "nextain", model: "auto" }),
		);
		const fetchSpy = vi.fn(
			async (_url: string | URL | Request, _init?: RequestInit) =>
				new Response(JSON.stringify({}), { status: 200 }),
		);
		vi.stubGlobal("fetch", fetchSpy);

		render(<SettingsTab />);
		gotoSettingsTab("general");

		expect(screen.queryByTestId("opfs-cloud-backup-section")).toBeNull();
		const opfsBackupCalls = fetchSpy.mock.calls.filter(([url]) =>
			String(url).includes("/v1/opfs-backup"),
		);
		expect(opfsBackupCalls).toHaveLength(0);
	});
});

describe("SP-K persona shortcut to the character card app (FR-CHARCARD-SPK.2)", () => {
	const CARD_ID = "spk-card-1";
	function cardConfig() {
		return {
			provider: "nextain",
			model: "gpt-6.1-terra",
			locale: "ko",
			persona: "역할 문구",
			agentName: "카드 이름",
			uiPreferences: {
				b2cUserPersona: "평소 말투",
				b2cUserAgentName: "평소 이름",
				b2cCardPersona: "역할 문구",
				b2cCardPersonaCardId: CARD_ID,
				b2cActiveCardId: CARD_ID,
				b2cCardLibrary: [
					{
						version: 1,
						id: CARD_ID,
						name: "별탐정",
						rawJson: { name: "별탐정" },
						greeting: "안녕하세요, 탐정입니다.",
						sourceName: "star.json",
						sourceBase64: "",
					},
				],
			},
		};
	}

	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		setWebFsForTests(createMemoryWebFs());
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		useAppStore.setState({ activeApp: "settings", requestedSettingsTab: null });
		mockInvoke.mockReset().mockResolvedValue([]);
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("shows no active role and opens the card app through the shortcut", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "nextain", model: "gpt-6.1-terra", locale: "ko" }),
		);
		const getSpy = vi
			.spyOn(appRegistry, "get")
			.mockReturnValue({ id: CHARCARD_APP_ID } as never);
		try {
			render(<SettingsTab />);
			gotoSettingsTab("persona");

			expect(screen.getByTestId("persona-card-shortcut")).toBeTruthy();
			expect(screen.getByTestId("persona-active-role")).toHaveTextContent(
				"지금 연기 중인 역할이 없습니다.",
			);
			expect(screen.queryByTestId("persona-end-roleplay-btn")).toBeNull();
			expect(screen.queryByTestId("persona-roleplay-notice")).toBeNull();

			fireEvent.click(screen.getByTestId("persona-open-charcard-btn"));
			await waitFor(() =>
				expect(useAppStore.getState().activeApp).toBe(CHARCARD_APP_ID),
			);
		} finally {
			getSpy.mockRestore();
		}
	});

	it("shows the active role and ending it restores the saved user values", async () => {
		localStorage.setItem("naia-config", JSON.stringify(cardConfig()));
		render(<SettingsTab />);
		gotoSettingsTab("persona");

		await waitFor(() =>
			expect(screen.getByTestId("persona-active-role")).toHaveTextContent(
				"지금 연기 중: 별탐정",
			),
		);
		expect(screen.getByTestId("persona-roleplay-notice")).toHaveTextContent(
			"역할놀이를 끝내면 적용됩니다",
		);

		fireEvent.click(screen.getByTestId("persona-end-roleplay-btn"));

		await waitFor(() =>
			expect(screen.getByTestId("persona-active-role")).toHaveTextContent(
				"지금 연기 중인 역할이 없습니다.",
			),
		);
		const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		expect(saved.persona).toBe("평소 말투");
		expect(saved.agentName).toBe("평소 이름");
		expect(saved.uiPreferences?.b2cActiveCardId).toBeUndefined();
	});
});

describe("SettingsTab — PulipTTS open-source attribution & live status UX", () => {
	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		secureStoreMock.get.mockReset().mockResolvedValue(null);
		resetPulipSessionForTest();
	});

	it("renders PulipTTS attribution, size hint, and live status when ttsProvider is pulip and hides it for browser/non-pulip providers", async () => {
		await setLocale("ko");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				locale: "ko",
				ttsEnabled: true,
				ttsProvider: "pulip",
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("voice");

		const attribution = await waitFor(() =>
			screen.getByTestId("pulip-tts-attribution"),
		);
		expect(attribution).toHaveTextContent(
			"한국어 브라우저 음성 (최초 1회 약 10MB·오프라인 동작):",
		);
		expect(attribution).toHaveTextContent("PulipTTS (Apache-2.0)");
		expect(attribution).toHaveTextContent("tiny-voca");
		expect(attribution).toHaveTextContent("Qwen3-TTS");
		expect(attribution).toHaveTextContent("ONNX Runtime Web (MIT)");
		expect(screen.queryByTestId("pulip-tts-status")).toBeNull();

		const link = attribution.querySelector("a");
		expect(link).not.toBeNull();
		expect(link?.getAttribute("href")).toBe(
			"https://github.com/heavyrain39/PulipTTS",
		);
		expect(link?.getAttribute("rel")).toContain("noopener");
		expect(link?.getAttribute("rel")).toContain("noreferrer");

		// Drive downloading -> ready -> fallback status transitions
		let worker: PulipWorkerLike | null = null;
		const posted: unknown[] = [];
		const mockAudio: PulipAudioContextLike = {
			state: "running",
			currentTime: 0,
			destination: {},
			resume: vi.fn(async () => {}),
			createBuffer: (_c, len, sr) => ({
				duration: len / sr,
				getChannelData: () => new Float32Array(len),
			}),
			createBufferSource: () => ({
				buffer: null,
				onended: null,
				connect: vi.fn(),
				start: vi.fn(),
				stop: vi.fn(),
			}),
		};
		const engine = new PulipTtsEngine({
			createWorker: () => {
				worker = {
					onmessage: null,
					onerror: null,
					postMessage: (m) => posted.push(m),
					terminate: vi.fn(),
				};
				return worker;
			},
			createAudioContext: () => mockAudio,
		});
		setPulipEngineForTest(engine);

		let pendingSpeak: Promise<unknown> | null = null;
		await act(async () => {
			pendingSpeak = speakWithPulipTts({ text: "상태 표시 테스트" }).catch(
				() => undefined,
			);
		});

		await waitFor(() =>
			expect(screen.getByTestId("pulip-tts-status")).toHaveTextContent(
				"한국어 음성 모델 다운로드 중… 0%",
			),
		);

		await act(async () => {
			worker?.onmessage?.({
				data: { type: "progress", value: 0.45 },
			} as MessageEvent);
		});
		await waitFor(() =>
			expect(screen.getByTestId("pulip-tts-status")).toHaveTextContent(
				"한국어 음성 모델 다운로드 중… 45%",
			),
		);

		await act(async () => {
			worker?.onmessage?.({ data: { type: "ready" } } as MessageEvent);
		});
		await waitFor(() =>
			expect(screen.getByTestId("pulip-tts-status")).toHaveTextContent(
				"한국어 음성 준비 완료 (오프라인 사용 가능)",
			),
		);

		await act(async () => {
			const req = posted[0] as { id: number };
			worker?.onmessage?.({
				data: {
					type: "error",
					id: req.id,
					code: "DOWNLOAD_FAILED",
					message: "offline",
				},
			} as MessageEvent);
			await pendingSpeak;
		});
		await waitFor(() =>
			expect(screen.getByTestId("pulip-tts-status")).toHaveTextContent(
				"기기 기본 브라우저 음성으로 자동 전환됨",
			),
		);

		// Switching to OS browser provider hides PulipTTS attribution & custom voice card
		const providerSelect = screen.getByTestId(
			"gateway-tts-provider",
		) as HTMLSelectElement;
		fireEvent.change(providerSelect, { target: { value: "browser" } });
		await waitFor(() => {
			expect(screen.queryByTestId("pulip-tts-attribution")).toBeNull();
			expect(screen.queryByTestId("custom-browser-voice-section")).toBeNull();
		});
	});

	it("does not render PulipTTS attribution when ttsProvider is nextain", async () => {
		await setLocale("ko");
		secureStoreMock.get.mockImplementation((key: string) =>
			Promise.resolve(key === "naiaKey" ? "test-naia-key" : null),
		);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				locale: "ko",
				ttsEnabled: true,
				ttsProvider: "nextain",
				naiaKey: "test-naia-key",
			}),
		);

		render(<SettingsTab />);
		gotoSettingsTab("voice");

		await waitFor(() =>
			expect(screen.getByTestId("gateway-tts-provider")).toHaveValue("nextain"),
		);
		expect(screen.queryByTestId("pulip-tts-attribution")).toBeNull();
	});

	it("uploads, lists, previews with emotion presets, and deletes custom browser voice models in SettingsTab while turning off bridge voice override", async () => {
		const { createMemoryWebFs, setWebFsForTests } = await import(
			"../../lib/web-runtime/web-fs"
		);
		const { loadLocalBridgeConfig, saveLocalBridgeConfig } = await import(
			"../../lib/web-runtime/local-bridge-client"
		);
		const memFs = createMemoryWebFs();
		setWebFsForTests(memFs);
		const origStorage = navigator.storage;
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn() },
		});

		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});

		const posted: Array<Record<string, unknown>> = [];
		const mockAudio: PulipAudioContextLike = {
			state: "running",
			currentTime: 0,
			destination: {},
			resume: vi.fn(async () => {}),
			createBuffer: (_c, len, sr) => ({
				duration: len / sr,
				getChannelData: () => new Float32Array(len),
			}),
			createBufferSource: () => {
				const src = {
					buffer: null,
					onended: null as (() => void) | null,
					connect: vi.fn(),
					start: vi.fn(() => {
						queueMicrotask(() => src.onended?.());
					}),
					stop: vi.fn(),
				};
				return src;
			},
		};
		let worker: PulipWorkerLike | null = null;
		const engine = new PulipTtsEngine({
			createWorker: () => {
				worker = {
					onmessage: null,
					onerror: null,
					postMessage: (m: unknown) => {
						const rec = m as Record<string, unknown>;
						posted.push(rec);
						if (rec.type === "inspect") {
							const fileName = String(rec.fileName ?? "");
							queueMicrotask(() => {
								worker?.onmessage?.({
									data: {
										type: "inspect-result",
										id: rec.id,
										ok: !fileName.includes("bogus"),
										supportsEmotion: true,
										voiceCount: 4,
										defaultSpeakerIndex: 3,
										error: fileName.includes("bogus")
											? "Missing required ONNX inputs"
											: undefined,
									},
								} as MessageEvent);
							});
						} else if (rec.type === "speak") {
							queueMicrotask(() => {
								worker?.onmessage?.({
									data: {
										type: "chunk",
										id: rec.id,
										index: 0,
										last: true,
										sampleRate: 24000,
										modelKey: rec.modelKey,
										pcm: new Float32Array([0.1, -0.1]),
									},
								} as MessageEvent);
							});
						}
					},
					terminate: vi.fn(),
				};
				return worker;
			},
			createAudioContext: () => mockAudio,
		});
		setPulipEngineForTest(engine);

		try {
			await setLocale("ko");
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					locale: "ko",
					ttsEnabled: true,
					ttsProvider: "pulip",
					ttsVoice: "baram",
				}),
			);

			render(<SettingsTab />);
			gotoSettingsTab("voice");

			const section = await waitFor(() =>
				screen.getByTestId("custom-browser-voice-section"),
			);
			expect(section).toBeTruthy();

			// Built-in PulipTTS voices list baram (default) first, then seori, then pulip
			const voiceSelect = screen.getByTestId(
				"browser-tts-voice",
			) as HTMLSelectElement;
			const builtinOptions = Array.from(voiceSelect.options).map(
				(o) => o.value,
			);
			expect(builtinOptions.slice(0, 3)).toEqual(["seori", "baram", "pulip"]);
			expect(voiceSelect.value).toBe("baram");

			const input = screen.getByTestId(
				"custom-browser-voice-input",
			) as HTMLInputElement;

			// 1. Upload valid emotion model
			const validFile = new File(
				[new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3])],
				"alpha-emotion-v1-int8.onnx.gz",
				{ type: "application/gzip" },
			);
			fireEvent.change(input, { target: { files: [validFile] } });

			await waitFor(() => {
				expect(
					screen.getByTestId(
						"custom-browser-voice-item-alpha-emotion-v1-int8",
					),
				).toBeTruthy();
			});
			expect(
				screen.getByTestId(
					"custom-browser-voice-emotion-badge-alpha-emotion-v1-int8",
				),
			).toHaveTextContent("감정 지원");
			expect(
				screen.getByTestId("custom-browser-voice-emotion-presets"),
			).toBeTruthy();
			// Bridge voice override disabled cleanly so Bridge LLM + Browser Custom Voice coexist
			expect(loadLocalBridgeConfig().useLocalBridgeVoice).toBe(false);

			// 2. Select joy emotion preset and click preview
			fireEvent.click(screen.getByTestId("custom-voice-emotion-preset-joy"));
			fireEvent.click(
				screen.getByTestId(
					"custom-browser-voice-preview-alpha-emotion-v1-int8",
				),
			);
			await waitFor(() => {
				const speakCall = posted.find((m) => m.type === "speak");
				expect(speakCall).toMatchObject({
					modelKey: "custom:alpha-emotion-v1-int8",
					voice: 3,
					emotion: [1, 0, 0, 0],
				});
			});

			// 3. Reject invalid ONNX model cleanly with user error
			const bogusFile = new File([new Uint8Array([9, 8, 7])], "bogus.onnx");
			fireEvent.change(input, { target: { files: [bogusFile] } });
			await waitFor(() => {
				expect(
					screen.getByTestId("custom-browser-voice-error"),
				).toHaveTextContent("유효한 PulipTTS 호환 ONNX 모델이 아닙니다.");
			});

			// 4. Delete uploaded model -> reverts voice selection back to built-in default "baram"
			fireEvent.click(
				screen.getByTestId(
					"custom-browser-voice-delete-alpha-emotion-v1-int8",
				),
			);
			await waitFor(() => {
				expect(
					screen.queryByTestId(
						"custom-browser-voice-item-alpha-emotion-v1-int8",
					),
				).toBeNull();
			});
			expect(screen.getByTestId("browser-tts-voice")).toHaveValue("seori");
		} finally {
			setWebFsForTests(null);
			Object.defineProperty(navigator, "storage", {
				configurable: true,
				value: origStorage,
			});
		}
	});

	it("preserves free PulipTTS (baram) when Apply Naia Defaults is clicked in web mode", async () => {
		setWebAssetsModeForTests(true);
		try {
			localStorage.setItem(
				"naia-config",
				JSON.stringify({
					provider: "nextain",
					model: "gpt-6.1-terra",
					apiKey: "",
					naiaKey: "gw-test-apply-defaults-key",
					ttsEnabled: true,
					ttsProvider: "pulip",
					ttsVoice: "baram",
				}),
			);
			mockInvoke.mockResolvedValue([]);
			render(<SettingsTab />);
			gotoSettingsTab("profile");
			fireEvent.click(screen.getByTestId("slot-apply-defaults"));

			const saved = JSON.parse(localStorage.getItem("naia-config") || "{}");
			expect(saved.ttsProvider).toBe("pulip");
			expect(saved.ttsVoice).toBe("baram");
		} finally {
			setWebAssetsModeForTests(null);
		}
	});
});
