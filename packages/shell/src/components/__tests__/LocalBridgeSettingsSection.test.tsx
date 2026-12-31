// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../lib/i18n";
import arLocale from "../../lib/locales/ar";
import bnLocale from "../../lib/locales/bn";
import deLocale from "../../lib/locales/de";
import enLocale from "../../lib/locales/en";
import esLocale from "../../lib/locales/es";
import frLocale from "../../lib/locales/fr";
import hiLocale from "../../lib/locales/hi";
import idLocale from "../../lib/locales/id";
import jaLocale from "../../lib/locales/ja";
import koLocale from "../../lib/locales/ko";
import ptLocale from "../../lib/locales/pt";
import ruLocale from "../../lib/locales/ru";
import viLocale from "../../lib/locales/vi";
import zhLocale from "../../lib/locales/zh";
import {
	LocalBridgeSettingsSection,
	MANUAL_BRIDGE_RUN_CMD,
	formatAccountBridgeLabel,
	getManualBridgeRunCmd,
} from "../LocalBridgeSettingsSection";
import { MasterBridgeSyncPanel } from "../MasterBridgeSyncPanel";
import { resolveElementLabel } from "../../lib/telemetry/ui-click-tracker";
import {
	AccountMasterDiscoveryClient,
	AccountMasterDiscoveryError,
	type AccountMasterSnapshot,
} from "../../lib/web-runtime/account-master-discovery";
import {
	MasterBridgeSyncClient,
	type MasterBridgeRpcRequest,
	type MasterBridgeRpcResponse,
	type MasterBridgeRpcTransport,
	MasterStateLocalCache,
} from "../../lib/web-runtime/master-bridge-sync";

// jsdom serves these tests from http://localhost, which is a dev host.
const DEV_MANUAL_BRIDGE_RUN_CMD =
	"npx -y @nextain/naia-bridge@dev --allow-exec --dev";
import {
	getPendingWorkerBridgeConfigForTests,
} from "../../lib/web-runtime/agent-bridge";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	clearLocalBridgeToken,
	connectToAccountBridge,
	createLocalBridgeAgent,
	formatLocalBridgeFetchError,
	formatSafeBridgeDisplayName,
	getLastLocalBridgeHealth,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenTargetKey,
	loadLocalBridgeConfig,
	migrateLocalBridgeTokenStorage,
	onLocalBridgeTokenCleared,
	pairLocalBridge,
	probeLocalBridge,
	resetLocalBridgeRelayTransport,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
import {
	fetchLocalBridgeExecStatus,
	probeLocalBridgeCapabilities,
} from "../../lib/web-runtime/local-bridge-capabilities";
import { runPendingLocalBridgeAutoPair } from "../../lib/web-runtime/local-bridge-autopair";
import {
	bootstrapLocalBridgeHashDiscovery,
	resetPendingLocalBridgeHashDiscoveryForTests,
} from "../../lib/web-runtime/local-bridge-hash";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { WssRelayTransport } from "../../lib/wss-relay-transport";
import {
	getLocalBridgeAgent,
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../../lib/web-runtime/web-engine-select";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("LocalBridgeSettingsSection", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		setLocalBridgeAgent(null);
		setWebChatEngine("direct");
	});

	afterEach(async () => {
		cleanup();
		vi.restoreAllMocks();
		setWebAssetsModeForTests(null);
		await setLocale("en");
		delete (window as unknown as { __TAURI_INTERNALS__?: unknown })
			.__TAURI_INTERNALS__;
	});

	it("probes bridge health and displays available adapters", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			expect(String(input)).toBe("http://127.0.0.1:3940/health");
			return jsonResponse({
				ok: true,
				version: "0.1.0",
				adapters: [
					{ id: "agy", available: true },
					{ id: "claude", available: true },
					{ id: "codex", available: false },
				],
			});
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		const urlInput = screen.getByTestId("local-bridge-url") as HTMLInputElement;
		expect(urlInput.value).toBe("http://127.0.0.1:3940");

		// [L10] Browser support notice is visible
		expect(screen.getByTestId("local-bridge-browser-notice").textContent).toMatch(
			/Chromium|Firefox/i,
		);

		fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-health-status").textContent).toMatch(
				/reachable|감지됨/i,
			);
		});
		const adapterList = screen.getByTestId("local-bridge-adapters-list");
		expect(adapterList.textContent).toContain("agy");
		expect(adapterList.textContent).toContain("claude");
	});

	it("pairs with 6-digit code and stores token in localStorage by default (persist opt-out moves it) [H3]", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			expect(String(input)).toBe("http://127.0.0.1:3940/v1/pair/exchange");
			expect(init?.method).toBe("POST");
			return jsonResponse({
				token: "persisted-secret-token-123",
				tokenId: "tok-1",
				expiresAt: Date.now() + 86_400_000,
			});
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		// Default persistToken checkbox must be checked (localStorage default)
		const persistCheckbox = screen.getByTestId(
			"local-bridge-persist-token",
		) as HTMLInputElement;
		expect(persistCheckbox.checked).toBe(true);

		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "654321" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

		await waitFor(() => {
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"persisted-secret-token-123",
			);
		});
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

		// Opting out migrates the live token to sessionStorage without clearing it
		fireEvent.click(persistCheckbox);
		expect(persistCheckbox.checked).toBe(false);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"persisted-secret-token-123",
		);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

		// Opting back in migrates it back to localStorage
		fireEvent.click(persistCheckbox);
		expect(persistCheckbox.checked).toBe(true);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"persisted-secret-token-123",
		);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
	});

	it("separates execution mode (local vs remote-ssh) from AI engines and restores last AI engine on mode toggle", () => {
		render(<LocalBridgeSettingsSection />);
		const modeSelect = screen.getByTestId(
			"local-bridge-execution-mode",
		) as HTMLSelectElement;
		const adapterSelect = screen.getByTestId(
			"local-bridge-adapter",
		) as HTMLSelectElement;

		expect(modeSelect.value).toBe("local");

		// AI engine dropdown must list ONLY LLM/CLI engines and NEVER ssh
		const optionValues = Array.from(adapterSelect.options).map((o) => o.value);
		expect(optionValues).toEqual([
			"agy",
			"claude",
			"codex",
			"grok",
			"muse",
			"opencode",
			"local-openai",
		]);
		expect(optionValues).not.toContain("ssh");

		fireEvent.change(adapterSelect, { target: { value: "local-openai" } });
		expect(screen.getByTestId("local-bridge-endpoint")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-model")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-ssh-target")).toBeNull();

		// Switch to remote-ssh execution mode
		fireEvent.change(modeSelect, { target: { value: "remote-ssh" } });
		expect(screen.getByTestId("local-bridge-ssh-target")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-adapter")).toBeNull();
		expect(screen.queryByTestId("local-bridge-endpoint")).toBeNull();
		expect(
			JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}").adapter,
		).toBe("ssh");

		// Switch back to local: restores last selected AI engine (local-openai)
		fireEvent.change(modeSelect, { target: { value: "local" } });
		const restoredAdapter = screen.getByTestId(
			"local-bridge-adapter",
		) as HTMLSelectElement;
		expect(restoredAdapter.value).toBe("local-openai");
		expect(screen.getByTestId("local-bridge-endpoint")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-ssh-target")).toBeNull();
		expect(
			JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}").adapter,
		).toBe("local-openai");
	});

	it("initializes execution mode to remote-ssh when saved config has adapter='ssh'", () => {
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "ssh",
				target: "dev@example-host",
				persistToken: false,
			}),
		);

		render(<LocalBridgeSettingsSection />);
		const modeSelect = screen.getByTestId(
			"local-bridge-execution-mode",
		) as HTMLSelectElement;
		expect(modeSelect.value).toBe("remote-ssh");
		expect(
			(screen.getByTestId("local-bridge-ssh-target") as HTMLInputElement).value,
		).toBe("dev@example-host");
		expect(screen.queryByTestId("local-bridge-adapter")).toBeNull();

		// Switching to local falls back to default AI engine (agy)
		fireEvent.change(modeSelect, { target: { value: "local" } });
		expect(
			(screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value,
		).toBe("agy");
	});

	it("renders verified local run guide without unpublished @naia/bridge commands, supports collapsible toggle, copy, and Korean labels", async () => {
		await setLocale("ko");
		const writeTextMock = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: writeTextMock },
			configurable: true,
		});

		const { container } = render(<LocalBridgeSettingsSection />);

		// Must NEVER expose unpublished @naia/bridge npm commands anywhere in rendered UI
		expect(container.textContent).not.toContain("@naia/bridge");
		expect(container.textContent).not.toContain("npx @naia/bridge");
		expect(container.textContent).not.toContain("npm install -g @naia/bridge");

		// Desktop app auto-pairing note is prominently shown in web environment
		expect(
			screen.getByTestId("local-bridge-desktop-download-note").textContent,
		).toMatch(/데스크톱|내장 브리지/);

		// 3 clear steps and consistent Korean labels
		expect(screen.getByTestId("local-bridge-step-1").textContent).toContain("1단계");
		expect(screen.getByTestId("local-bridge-step-2").textContent).toContain("2단계");
		expect(screen.getByTestId("local-bridge-step-3").textContent).toContain("3단계");
		expect(screen.getByLabelText("브리지 주소")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-probe-btn").textContent).toBe("연결 확인");
		expect(screen.getByLabelText("6자리 페어링 코드")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-pair-btn").textContent).toBe("연결");
		expect(screen.getByTestId("local-bridge-revoke-btn").textContent).toBe("연결 해제");
		expect(screen.getByLabelText("로컬 브릿지 엔진 사용")).toBeTruthy();

		// Collapsible manual terminal guide (closed by default, toggles open/closed)
		const toggleBtn = screen.getByTestId("local-bridge-manual-toggle");
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("local-bridge-manual-panel")).toBeNull();

		fireEvent.click(toggleBtn);
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("local-bridge-manual-panel")).toBeTruthy();

		const expectedCmd = DEV_MANUAL_BRIDGE_RUN_CMD;
		const codeEl = screen.getByTestId("local-bridge-manual-cmd");
		expect(codeEl.textContent).toBe(expectedCmd);

		// 6-digit PIN onboarding help mentions actual script & Pairing code
		const pinHelp = screen.getByTestId("local-bridge-pair-help");
		expect(pinHelp.textContent).toContain("Pairing code");
		expect(pinHelp.textContent).toMatch(/Start built-in bridge|내장 브리지 시작/i);

		// Click one-click copy button for verified manual command
		const copyManualBtn = screen.getByTestId("local-bridge-copy-manual-btn");
		fireEvent.click(copyManualBtn);
		await waitFor(() => {
			expect(writeTextMock).toHaveBeenCalledWith(expectedCmd);
			expect(copyManualBtn.textContent).toContain("복사됨");
		});

		// Clicking toggle again collapses the panel
		fireEvent.click(toggleBtn);
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("local-bridge-manual-panel")).toBeNull();
	});

	it("uses single-command npx @nextain/naia-bridge without && for Windows PowerShell 5.1 compatibility", () => {
		render(<LocalBridgeSettingsSection />);
		fireEvent.click(screen.getByTestId("local-bridge-manual-toggle"));

		const cmdText = screen.getByTestId("local-bridge-manual-cmd").textContent ?? "";

		expect(MANUAL_BRIDGE_RUN_CMD).toBe("npx -y @nextain/naia-bridge --allow-exec");
		expect(MANUAL_BRIDGE_RUN_CMD).not.toContain("&&");
		expect(cmdText).not.toContain("&&");
		expect(cmdText).toBe(DEV_MANUAL_BRIDGE_RUN_CMD);
	});

	it("getManualBridgeRunCmd separates dev hosts (@dev + --dev) from production", () => {
		for (const host of [
			"dev.naia.land",
			"DEV.naia.land",
			"pr-12.dev.naia.land",
			"localhost",
			"127.0.0.1",
		]) {
			expect(getManualBridgeRunCmd(host)).toBe(DEV_MANUAL_BRIDGE_RUN_CMD);
		}
		for (const host of [
			"www.naia.land",
			"naia.land",
			"notdev.naia.land",
			"dev.naia.land.evil.example",
			"",
		]) {
			expect(getManualBridgeRunCmd(host)).toBe(MANUAL_BRIDGE_RUN_CMD);
		}
		// No argument: the current page's hostname decides (jsdom = localhost).
		expect(window.location.hostname).toBe("localhost");
		expect(getManualBridgeRunCmd()).toBe(DEV_MANUAL_BRIDGE_RUN_CMD);
	});

	it("shows global-install fallback with default workspace and keeps Windows guidance", async () => {
		await setLocale("ko");
		render(<LocalBridgeSettingsSection />);
		fireEvent.click(screen.getByTestId("local-bridge-manual-toggle"));

		const note = screen.getByTestId("local-bridge-npm-permission-note");
		expect(note.textContent).not.toContain("naia-bridge.tgz");
		expect(note.textContent).toContain("npm i -g @nextain/naia-bridge");
		expect(note.textContent).toContain("Documents/Naia");
		expect(note.textContent).toMatch(/Windows/);

		// Windows path stays a single npx command without &&
		expect(screen.getByTestId("local-bridge-manual-cmd").textContent).toBe(
			DEV_MANUAL_BRIDGE_RUN_CMD,
		);
	});

	it("handles missing clipboard API safely when clicking manual copy button", () => {
		Object.defineProperty(navigator, "clipboard", {
			value: undefined,
			configurable: true,
		});

		render(<LocalBridgeSettingsSection />);
		fireEvent.click(screen.getByTestId("local-bridge-manual-toggle"));
		const copyManualBtn = screen.getByTestId("local-bridge-copy-manual-btn");
		expect(() => fireEvent.click(copyManualBtn)).not.toThrow();
	});

	it("activates local-bridge engine and reverts to direct on revoke/disconnect", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResponse({ token: "active-token-xyz", tokenId: "tok-2" });
			}
			if (url.endsWith("/v1/pair/revoke")) {
				return jsonResponse({ ok: true });
			}
			return jsonResponse({ ok: true });
		});

		render(<LocalBridgeSettingsSection fetchImpl={fetchMock as unknown as typeof fetch} />);

		// Pair first
		fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
			target: { value: "123456" },
		});
		fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
		await waitFor(() => {
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"active-token-xyz",
			);
		});

		// Pairing automatically activates local-bridge engine
		const enableToggle = screen.getByTestId(
			"local-bridge-enable-toggle",
		) as HTMLInputElement;
		expect(enableToggle.checked).toBe(true);
		expect(getWebChatEngine()).toBe("local-bridge");
		expect(getLocalBridgeAgent()).not.toBeNull();

		// Toggling off and back on works cleanly
		fireEvent.click(enableToggle);
		expect(getWebChatEngine()).toBe("direct");
		fireEvent.click(enableToggle);
		expect(getWebChatEngine()).toBe("local-bridge");
		expect(getLocalBridgeAgent()).not.toBeNull();

		// Disconnect / revoke
		fireEvent.click(screen.getByTestId("local-bridge-revoke-btn"));
		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				"http://127.0.0.1:3940/v1/pair/revoke",
				expect.objectContaining({
					method: "POST",
					headers: { Authorization: "Bearer active-token-xyz" },
				}),
			);
		});
		expect(getWebChatEngine()).toBe("direct");
		expect(getLocalBridgeAgent()).toBeNull();
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		// Config persisted without token
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "").not.toContain(
			"active-token-xyz",
		);
	});

	it("exposes model input across all local adapters and fires Brain activation callbacks when embedded", () => {
		const onActivated = vi.fn();
		const onDeactivated = vi.fn();
		render(
			<LocalBridgeSettingsSection
				embeddedInBrain
				onBridgeActivated={onActivated}
				onBridgeDeactivated={onDeactivated}
			/>,
		);

		// Duplicate top divider hidden when embedded inside Brain (LLM)
		expect(screen.queryByText("로컬 브릿지 (NAIA Bridge)")).toBeNull();

		// Model preset dropdown is immediately visible for default agy adapter
		const modelSelect = screen.getByTestId(
			"local-bridge-model",
		) as HTMLSelectElement;
		fireEvent.change(modelSelect, {
			target: { value: "gemini-4-neon-high" },
		});
		expect(JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}").model).toBe(
			"gemini-4-neon-high",
		);

		// Selecting custom model reveals free-text input
		fireEvent.change(modelSelect, {
			target: { value: "__custom__" },
		});
		const customInput = screen.getByTestId(
			"local-bridge-model-custom",
		) as HTMLInputElement;
		fireEvent.change(customInput, {
			target: { value: "Qwen4-35B-A3B-Heretic-Q4_K_M" },
		});
		expect(JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}").model).toBe(
			"Qwen4-35B-A3B-Heretic-Q4_K_M",
		);
		fireEvent.change(screen.getByTestId("local-bridge-adapter"), { target: { value: "opencode" } });
		const openCodeModel = screen.getByTestId("local-bridge-model") as HTMLSelectElement;
		expect(openCodeModel.options[0]?.textContent).toBe("OpenCode 기본 설정 이용");
		expect(openCodeModel.options[0]?.value).toBe("");
		fireEvent.change(openCodeModel, { target: { value: "__custom__" } });
		expect(screen.getByTestId("local-bridge-model-custom")).toBeInTheDocument();

		// Switching adapter to claude keeps model input visible
		fireEvent.change(screen.getByTestId("local-bridge-adapter"), {
			target: { value: "claude" },
		});
		expect(screen.getByTestId("local-bridge-model")).toBeTruthy();

		// Toggling engine fires Brain activation/deactivation callbacks
		const toggle = screen.getByTestId(
			"local-bridge-enable-toggle",
		) as HTMLInputElement;
		fireEvent.click(toggle);
		expect(onActivated).toHaveBeenCalledTimes(1);
		fireEvent.click(toggle);
		expect(onDeactivated).toHaveBeenCalledTimes(1);
	});

	it("supports connection-only (general tab) and brain-only (brain tab) split view modes", () => {
		const onOpenGeneral = vi.fn();
		const { unmount } = render(
			<LocalBridgeSettingsSection viewMode="connection-only" />,
		);
		expect(screen.getByTestId("local-bridge-step-1")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-pair-code")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-adapter")).toBeNull();
		expect(screen.queryByTestId("local-bridge-model")).toBeNull();
		unmount();

		render(
			<LocalBridgeSettingsSection
				embeddedInBrain
				viewMode="brain-only"
				onOpenConnectionSettings={onOpenGeneral}
			/>,
		);
		// A brain-only view still exposes pairing until the user is paired.
		expect(screen.getByTestId("local-bridge-step-1")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-pair-code")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-brain-status")).toBeNull();
		expect(screen.getByTestId("local-bridge-adapter")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-model")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-enable-toggle")).toBeNull();
		expect(onOpenGeneral).not.toHaveBeenCalled();
		expect(screen.queryByTestId("local-bridge-open-general-btn")).toBeNull();
	});

	it("renders host multi-GPU inventory, persists LLM/Voice GPU assignments and local voice toggle", async () => {
		sessionStorage.setItem("naia-local-bridge-token", "tok-gpu-test");
		const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1/hardware")) {
				return new Response(
					JSON.stringify({
						gpuCount: 2,
						gpus: [
							{
								index: 0,
								name: "NVIDIA GeForce RTX 3090",
								memoryTotalMb: 24576,
								memoryFreeMb: 12288,
								memoryUsedMb: 12288,
								utilizationPct: 10,
							},
							{
								index: 1,
								name: "NVIDIA GeForce RTX 3090",
								memoryTotalMb: 24576,
								memoryFreeMb: 20480,
								memoryUsedMb: 4096,
								utilizationPct: 0,
							},
						],
						voiceEngine: {
							reachable: true,
							ttsReady: true,
							url: "http://127.0.0.1:8910",
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ models: [] }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-hardware-panel")).toBeTruthy();
		});
		expect(screen.getByTestId("local-bridge-gpu-list").textContent).toContain(
			"NVIDIA GeForce RTX 3090",
		);
		expect(screen.getByTestId("local-bridge-multi-gpu-selects")).toBeTruthy();

		fireEvent.change(screen.getByTestId("local-bridge-llm-gpu-select"), {
			target: { value: "1" },
		});
		// [R18-M1] Worker bridge config must reflect new llmGpuIndex synchronously without stale React 18 batching reads
		expect(getPendingWorkerBridgeConfigForTests()?.llmGpuIndex).toBe(1);
		// VoxCPM2 local bridge voice controls are retired from user-facing UI
		expect(screen.queryByTestId("local-bridge-voice-gpu-select")).toBeNull();
		expect(screen.queryByTestId("local-bridge-voice-toggle")).toBeNull();

		const saved = JSON.parse(
			localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
		);
		expect(saved.llmGpuIndex).toBe(1);

		// Resetting back to auto ("") immediately clears llmGpuIndex in pending worker config
		fireEvent.change(screen.getByTestId("local-bridge-llm-gpu-select"), {
			target: { value: "" },
		});
		expect(getPendingWorkerBridgeConfigForTests()?.llmGpuIndex).toBeUndefined();
	});

	it("renders dynamic adapters from GET /v1/adapters and allows selecting a custom adapter ID (R19-H3)", async () => {
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-dyn-ui");
		const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({
					adapters: [
						{ id: "agy", available: true, displayName: "Antigravity" },
						{ id: "opencode", available: true, displayName: "OpenCode CLI" },
						{ id: "local-openai", available: true, displayName: "Local OpenAI" },
						{ id: "ssh", available: false, displayName: "SSH" },
					],
				});
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonResponse({
					gpus: [],
					gpuCount: 0,
					voiceEngine: { reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" },
				});
			}
			return jsonResponse({ models: [], providers: [] });
		}) as unknown as typeof fetch;

		render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

		await waitFor(() => {
			const select = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
			const values = Array.from(select.options).map((o) => o.value);
			expect(values).toContain("opencode");
			expect(values).not.toContain("ssh");
		});

		const select = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
		fireEvent.change(select, { target: { value: "opencode" } });
		expect(select.value).toBe("opencode");
		const saved = JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}");
		expect(saved.adapter).toBe("opencode");
	});

	it("lists Grok and Muse as builtin engines, shows their model presets and persists the selection", () => {
		const { unmount } = render(<LocalBridgeSettingsSection />);
		const adapterSelect = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
		const labels = Object.fromEntries(
			Array.from(adapterSelect.options).map((o) => [o.value, o.textContent]),
		);
		expect(labels.grok).toBe("Grok (grok)");
		expect(labels.muse).toBe("Muse (muse)");

		const modelValues = () =>
			Array.from((screen.getByTestId("local-bridge-model") as HTMLSelectElement).options).map(
				(o) => o.value,
			);
		const saved = () =>
			JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}") as Record<string, unknown>;

		fireEvent.change(adapterSelect, { target: { value: "grok" } });
		expect(adapterSelect.value).toBe("grok");
		expect(saved().adapter).toBe("grok");
		expect(saved().model ?? "").toBe("");
		expect(modelValues()).toEqual(["", "grok-4.6", "__custom__"]);
		expect(screen.queryByTestId("local-bridge-endpoint")).toBeNull();
		fireEvent.change(screen.getByTestId("local-bridge-model"), {
			target: { value: "grok-4.6" },
		});
		expect(saved().model).toBe("grok-4.6");

		// Switching engines drops the previous engine's model.
		fireEvent.change(adapterSelect, { target: { value: "muse" } });
		expect(saved().adapter).toBe("muse");
		expect(saved().model ?? "").toBe("");
		expect(modelValues()).toEqual([
			"",
			"muse-ember-1.1",
			"muse-ember-1.0",
			"muse-spark-1.3",
			"muse-spark-1.2",
			"__custom__",
		]);
		fireEvent.change(screen.getByTestId("local-bridge-model"), {
			target: { value: "muse-spark-1.3" },
		});
		expect(saved().model).toBe("muse-spark-1.3");

		// A custom model id shows the muse placeholder.
		fireEvent.change(screen.getByTestId("local-bridge-model"), {
			target: { value: "__custom__" },
		});
		expect(
			(screen.getByTestId("local-bridge-model-custom") as HTMLInputElement).placeholder,
		).toContain("muse-ember-1.1");
		fireEvent.change(screen.getByTestId("local-bridge-model"), {
			target: { value: "muse-spark-1.3" },
		});

		// The selection survives a remount.
		unmount();
		render(<LocalBridgeSettingsSection />);
		expect((screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value).toBe("muse");
		expect((screen.getByTestId("local-bridge-model") as HTMLSelectElement).value).toBe(
			"muse-spark-1.3",
		);
	});

	it("labels bridge-reported grok and muse adapters and loads live muse models", async () => {
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-grok-muse-ui");
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "claude",
				persistToken: false,
			}),
		);
		const modelUrls: string[] = [];
		const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({
					adapters: [
						{ id: "claude", available: true, displayName: "Claude Code CLI" },
						{ id: "grok", available: true, displayName: "Grok CLI" },
						{ id: "muse", available: true, displayName: "Muse CLI" },
						{ id: "ssh", available: false, displayName: "SSH" },
					],
				});
			}
			if (url.endsWith("/v1/hardware")) {
				return jsonResponse({
					gpus: [],
					gpuCount: 0,
					voiceEngine: { reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" },
				});
			}
			if (url.includes("/v1/models?")) {
				modelUrls.push(url);
				if (url.includes("adapter=muse")) {
					return jsonResponse({
						source: "live",
						models: [
							{ id: "muse-ember-2.0", label: "Muse Ember 2.0" },
							{ id: "muse-spark-1.3", label: "Muse Spark 1.3" },
						],
					});
				}
				if (url.includes("adapter=grok")) {
					return jsonResponse({
						source: "fallback",
						models: [{ id: "grok-4.6", label: "Grok 4.6" }],
					});
				}
			}
			return jsonResponse({ models: [], providers: [] });
		}) as unknown as typeof fetch;

		render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

		await waitFor(() => {
			const select = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
			const labels = Object.fromEntries(
				Array.from(select.options).map((o) => [o.value, o.textContent]),
			);
			expect(labels.grok).toBe("Grok (grok)");
			expect(labels.muse).toBe("Muse (muse)");
			expect(labels.ssh).toBeUndefined();
		});
		// claude is installed, so the saved choice is left alone.
		expect((screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value).toBe(
			"claude",
		);

		fireEvent.change(screen.getByTestId("local-bridge-adapter"), {
			target: { value: "muse" },
		});
		await waitFor(() => {
			const values = Array.from(
				(screen.getByTestId("local-bridge-model") as HTMLSelectElement).options,
			).map((o) => o.value);
			expect(values).toEqual(["", "muse-ember-2.0", "muse-spark-1.3", "__custom__"]);
		});
		expect(modelUrls.some((u) => u.includes("adapter=muse"))).toBe(true);
		fireEvent.change(screen.getByTestId("local-bridge-model"), {
			target: { value: "muse-ember-2.0" },
		});
		let saved = JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}");
		expect(saved.adapter).toBe("muse");
		expect(saved.model).toBe("muse-ember-2.0");

		fireEvent.change(screen.getByTestId("local-bridge-adapter"), {
			target: { value: "grok" },
		});
		await waitFor(() => {
			const values = Array.from(
				(screen.getByTestId("local-bridge-model") as HTMLSelectElement).options,
			).map((o) => o.value);
			expect(values).toEqual(["", "grok-4.6", "__custom__"]);
		});
		expect(modelUrls.some((u) => u.includes("adapter=grok"))).toBe(true);
		saved = JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}");
		expect(saved.adapter).toBe("grok");
		expect(saved.model ?? "").toBe("");
	});

	describe("adapter auto-fallback (market-share order)", () => {
		/** Paired bridge whose `/v1/adapters` lists `my-cli` as a render marker. */
		function fallbackFetch(
			adapters: Array<{ id: string; available: boolean }>,
			status = 200,
		) {
			const urls: string[] = [];
			const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				urls.push(url);
				if (url.endsWith("/v1/adapters")) {
					return jsonResponse(
						status === 200
							? { adapters: [...adapters, { id: "my-cli", available: true }] }
							: { error: "boom" },
						status,
					);
				}
				if (url.endsWith("/v1/hardware")) {
					return jsonResponse({
						gpus: [],
						gpuCount: 0,
						voiceEngine: { reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" },
					});
				}
				return jsonResponse({ models: [], providers: [] });
			}) as unknown as typeof fetch;
			return { mockFetch, urls };
		}

		function savedConfig(): Record<string, unknown> {
			return JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}") as Record<
				string,
				unknown
			>;
		}

		async function waitForAdapterList() {
			await waitFor(() => {
				const select = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
				expect(Array.from(select.options).map((o) => o.value)).toContain("my-cli");
			});
		}

		it("auto-switches a missing adapter to claude, clears the model and shows a status notice", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					model: "gemini-3-pro",
					persistToken: false,
				}),
			);
			const { mockFetch } = fallbackFetch([
				{ id: "agy", available: false },
				{ id: "codex", available: true },
				{ id: "claude", available: true },
			]);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-adapter-auto-switch").textContent).toContain(
					"agy -> claude",
				);
			});
			expect((screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value).toBe(
				"claude",
			);
			expect(screen.getByTestId("local-bridge-pair-status").textContent).toContain(
				"agy -> claude",
			);
			const saved = savedConfig();
			expect(saved.adapter).toBe("claude");
			expect(saved.model ?? "").toBe("");
		});

		it("falls back to codex when agy and claude are both missing", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: false,
				}),
			);
			const { mockFetch } = fallbackFetch([
				{ id: "agy", available: false },
				{ id: "claude", available: false },
				{ id: "muse", available: true },
				{ id: "codex", available: true },
			]);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-adapter-auto-switch").textContent).toContain(
					"agy -> codex",
				);
			});
			expect(savedConfig().adapter).toBe("codex");
		});

		it.each([
			["grok", [{ id: "grok", available: true }]],
			["muse", [{ id: "muse", available: true }]],
			[
				"grok",
				[
					{ id: "opencode", available: true },
					{ id: "muse", available: true },
					{ id: "grok", available: true },
				],
			],
			[
				"muse",
				[
					{ id: "opencode", available: true },
					{ id: "muse", available: true },
					{ id: "grok", available: false },
				],
			],
		] as Array<[string, Array<{ id: string; available: boolean }>]>)(
			"falls back to %s when no higher-priority CLI is installed (%#)",
			async (expected, installed) => {
				sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
				localStorage.setItem(
					LOCAL_BRIDGE_CONFIG_KEY,
					JSON.stringify({
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						model: "gemini-4-neon-high",
						persistToken: false,
					}),
				);
				const { mockFetch } = fallbackFetch([
					{ id: "agy", available: false },
					{ id: "claude", available: false },
					{ id: "codex", available: false },
					...installed,
				]);

				render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-adapter-auto-switch").textContent,
					).toContain(`agy -> ${expected}`);
				});
				const select = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
				expect(select.value).toBe(expected);
				expect(select.selectedOptions[0]?.textContent).toBe(
					expected === "grok" ? "Grok (grok)" : "Muse (muse)",
				);
				const saved = savedConfig();
				expect(saved.adapter).toBe(expected);
				expect(saved.model ?? "").toBe("");
			},
		);

		it.each(["grok", "muse"])(
			"keeps an explicitly saved %s adapter that is installed",
			async (adapter) => {
				sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
				localStorage.setItem(
					LOCAL_BRIDGE_CONFIG_KEY,
					JSON.stringify({
						baseUrl: "http://127.0.0.1:3940",
						adapter,
						model: adapter === "grok" ? "grok-4.6" : "muse-spark-1.3",
						persistToken: false,
					}),
				);
				const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
				const { mockFetch } = fallbackFetch([
					{ id: "claude", available: true },
					{ id: "codex", available: true },
					{ id: "grok", available: true },
					{ id: "muse", available: true },
				]);

				render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);
				await waitForAdapterList();

				expect(screen.queryByTestId("local-bridge-adapter-auto-switch")).toBeNull();
				expect((screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value).toBe(
					adapter,
				);
				expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
			},
		);

		it("applies the priority order over the untouched default agy on first use", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			const { mockFetch } = fallbackFetch([
				{ id: "agy", available: true },
				{ id: "claude", available: true },
			]);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-adapter-auto-switch").textContent).toContain(
					"agy -> claude",
				);
			});
			expect(savedConfig().adapter).toBe("claude");
		});

		it("keeps an explicitly saved adapter that is installed", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					model: "gemini-3-pro",
					persistToken: false,
				}),
			);
			const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
			const { mockFetch } = fallbackFetch([
				{ id: "agy", available: true },
				{ id: "claude", available: true },
				{ id: "codex", available: true },
			]);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);
			await waitForAdapterList();

			expect((screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value).toBe(
				"agy",
			);
			expect(screen.queryByTestId("local-bridge-adapter-auto-switch")).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
		});

		it("leaves the config untouched when /v1/adapters fails", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					model: "gemini-3-pro",
					persistToken: false,
				}),
			);
			const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
			const { mockFetch, urls } = fallbackFetch([], 500);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);
			await waitFor(() => {
				expect(urls.some((url) => url.endsWith("/v1/adapters"))).toBe(true);
			});
			await new Promise((resolve) => setTimeout(resolve, 30));

			expect((screen.getByTestId("local-bridge-adapter") as HTMLSelectElement).value).toBe(
				"agy",
			);
			expect(screen.queryByTestId("local-bridge-adapter-auto-switch")).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
		});

		it("never overrides remote SSH execution mode", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "ssh",
					target: "dev-box",
					persistToken: false,
				}),
			);
			const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
			const { mockFetch, urls } = fallbackFetch([
				{ id: "ssh", available: false },
				{ id: "claude", available: true },
				{ id: "codex", available: true },
			]);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);
			await waitFor(() => {
				expect(urls.some((url) => url.endsWith("/v1/adapters"))).toBe(true);
			});
			await new Promise((resolve) => setTimeout(resolve, 30));

			expect(
				(screen.getByTestId("local-bridge-execution-mode") as HTMLSelectElement).value,
			).toBe("remote-ssh");
			expect(screen.queryByTestId("local-bridge-adapter-auto-switch")).toBeNull();
			expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
		});

		it("clears the notice once the user picks an adapter by hand", async () => {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-fallback-ui");
			const { mockFetch } = fallbackFetch([
				{ id: "agy", available: true },
				{ id: "claude", available: true },
			]);

			render(<LocalBridgeSettingsSection fetchImpl={mockFetch} />);
			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-adapter-auto-switch").textContent).toContain(
					"agy -> claude",
				);
			});

			const select = screen.getByTestId("local-bridge-adapter") as HTMLSelectElement;
			fireEvent.change(select, { target: { value: "agy" } });

			expect(select.value).toBe("agy");
			expect(screen.queryByTestId("local-bridge-adapter-auto-switch")).toBeNull();
			expect(savedConfig().adapter).toBe("agy");
		});
	});

	it("supports switching transportMode to relay and persisting relayUrl and bridgeId", () => {
		render(<LocalBridgeSettingsSection />);

		const modeSelect = screen.getByTestId(
			"local-bridge-transport-mode",
		) as HTMLSelectElement;
		expect(modeSelect.value).toBe("http");

		fireEvent.change(modeSelect, { target: { value: "relay" } });

		const relayUrlInput = screen.getByTestId(
			"local-bridge-relay-url",
		) as HTMLInputElement;
		const bridgeIdInput = screen.getByTestId(
			"local-bridge-bridge-id",
		) as HTMLInputElement;

		fireEvent.change(relayUrlInput, {
			target: { value: "wss://api.naia.land/relay" },
		});
		fireEvent.change(bridgeIdInput, {
			target: { value: "br_relayui123456" },
		});

		const saved = JSON.parse(
			localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
		) as Record<string, unknown>;
		expect(saved.transportMode).toBe("relay");
		expect(saved.relayUrl).toBe("wss://api.naia.land/relay");
		expect(saved.bridgeId).toBe("br_relayui123456");
	});

	it("[R14-H1] hydrates, persists, and forwards desktop embedded sidecar permission flags", async () => {
		localStorage.setItem("naia-adk-path", "/tmp/test-adk-r14");

		const invokeFn = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "stopped",
					host: null,
					port: null,
					pairingCode: null,
					bridgeId: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_get_config") {
				return {
					base_url: "http://127.0.0.1:3940",
					transport_mode: "http",
					relay_url: null,
					bridge_id: null,
					workspace_allow: ["/tmp/existing-ws"],
					allow_exec: true,
					allow_browser: false,
				};
			}
			if (cmd === "naia_bridge_set_config") {
				return true;
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 49999,
					pairingCode: "123456",
					bridgeId: "br_r14test",
					error: null,
				};
			}
			return args ?? null;
		});

		const fetchMock = vi.fn(async () =>
			jsonResponse({ token: "r14-tok", tokenId: "t-r14" }),
		) as unknown as typeof fetch;

		render(
			<LocalBridgeSettingsSection
				desktopIpc={{ invokeFn }}
				fetchImpl={fetchMock}
			/>,
		);

		const wsInput = (await screen.findByTestId(
			"local-bridge-desktop-workspace-allow",
		)) as HTMLInputElement;
		const execBox = screen.getByTestId(
			"local-bridge-desktop-allow-exec",
		) as HTMLInputElement;
		const browserBox = screen.getByTestId(
			"local-bridge-desktop-allow-browser",
		) as HTMLInputElement;

		await waitFor(() => {
			expect(wsInput.value).toBe("/tmp/existing-ws");
			expect(execBox.checked).toBe(true);
			expect(browserBox.checked).toBe(false);
		});

		fireEvent.change(wsInput, { target: { value: "/tmp/ws-1, /tmp/ws-2" } });
		fireEvent.click(browserBox);

		await waitFor(() => {
			expect(invokeFn).toHaveBeenCalledWith(
				"naia_bridge_set_config",
				expect.objectContaining({
					adkPath: "/tmp/test-adk-r14",
					config: expect.objectContaining({
						workspace_allow: ["/tmp/ws-1", "/tmp/ws-2"],
						allow_exec: true,
						allow_browser: true,
					}),
				}),
			);
		});

		fireEvent.click(screen.getByTestId("local-bridge-desktop-start-btn"));

		await waitFor(() => {
			expect(invokeFn).toHaveBeenCalledWith(
				"naia_bridge_sidecar_start",
				expect.objectContaining({
					workspaceAllow: ["/tmp/ws-1", "/tmp/ws-2"],
					allowExec: true,
					allowBrowser: true,
				}),
			);
		});
	});

	it("[R17-M3] pre-fills relay config and pairing code from URL hash fragment and immediately scrubs hash", async () => {
		window.history.replaceState(
			null,
			"",
			"/settings#relay=wss%3A%2F%2Frelay.naia.land&bridge=br_deep123&code=778899",
		);
		expect(window.location.hash).toContain("code=778899");

		render(<LocalBridgeSettingsSection />);

		await waitFor(() => {
			expect(window.location.hash).toBe("");
		});

		const transportSelect = screen.getByTestId(
			"local-bridge-transport-mode",
		) as HTMLSelectElement;
		expect(transportSelect.value).toBe("relay");

		const relayUrlInput = screen.getByTestId(
			"local-bridge-relay-url",
		) as HTMLInputElement;
		expect(relayUrlInput.value).toBe("wss://relay.naia.land");

		const bridgeIdInput = screen.getByTestId(
			"local-bridge-bridge-id",
		) as HTMLInputElement;
		expect(bridgeIdInput.value).toBe("br_deep123");

		const pairCodeInput = screen.getByTestId(
			"local-bridge-pair-code",
		) as HTMLInputElement;
		expect(pairCodeInput.value).toBe("778899");
	});

	it("shows Chrome 142+ Local Network Access guidance on fetch TypeError in web mode", async () => {
		setWebAssetsModeForTests(true);
		const failingFetch = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		}) as unknown as typeof fetch;

		// English locale check
		await setLocale("en");
		const probeResEn = await probeLocalBridge(
			"http://127.0.0.1:3940",
			failingFetch,
		);
		expect(probeResEn.ok).toBe(false);
		expect(probeResEn.error).toContain("Chrome 142+");
		expect(probeResEn.error).toContain("Local Network Access");
		expect(probeResEn.error).toContain("naia-bridge");

		// Korean locale check
		await setLocale("ko");
		const pairResKo = await pairLocalBridge("http://127.0.0.1:3940", "123456", {
			fetchImpl: failingFetch,
		});
		expect(pairResKo.ok).toBe(false);
		expect(pairResKo.error).toContain("Chrome 142");
		expect(pairResKo.error).toContain("로컬 네트워크 액세스");
		expect(pairResKo.error).toContain("naia-bridge");

		render(<LocalBridgeSettingsSection fetchImpl={failingFetch} />);
		fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));

		await waitFor(() => {
			const status = screen.getByTestId("local-bridge-pair-status");
			expect(status.textContent).toContain("Chrome 142");
			expect(status.textContent).toContain("로컬 네트워크 액세스");
		});

		// In non-web desktop mode, raw error message is preserved
		setWebAssetsModeForTests(false);
		expect(
			formatLocalBridgeFetchError(
				new TypeError("Failed to fetch"),
				"http://127.0.0.1:3940",
			),
		).toBe("Failed to fetch");
	});

	it("hides desktop-only local-bridge-desktop-start-btn in web mode even when __TAURI_INTERNALS__ shim exists, and renders it in desktop mode", () => {
		// Web mode with shimmed __TAURI_INTERNALS__ (as installed by installWebRuntime)
		setWebAssetsModeForTests(true);
		(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			invoke: vi.fn(async () => {
				throw new Error("desktop_only:naia_bridge_sidecar_start");
			}),
		};

		const { unmount } = render(<LocalBridgeSettingsSection />);
		expect(
			screen.queryByTestId("local-bridge-desktop-start-btn"),
		).toBeNull();
		expect(
			screen.getByTestId("local-bridge-desktop-download-note"),
		).toBeTruthy();
		unmount();

		// Desktop mode with native __TAURI_INTERNALS__
		setWebAssetsModeForTests(false);
		render(<LocalBridgeSettingsSection />);
		expect(
			screen.getByTestId("local-bridge-desktop-start-btn"),
		).toBeTruthy();
		expect(
			screen.queryByTestId("local-bridge-desktop-download-note"),
		).toBeNull();
	});

	it("discloses bridge-turn voice-reading credit cost in the local-bridge section (2.3)", async () => {
		await setLocale("ko");
		render(<LocalBridgeSettingsSection />);
		const note = screen.getByTestId("local-bridge-tts-cost-note");
		expect(note.textContent).toMatch(/크레딧/);
		expect(note.textContent).toMatch(/음성|TTS/);
	});

	it("clears stale PC-connected badge in Brain tab when persisted token exists but live health probe fails (KO/EN parity)", async () => {
		setLocalBridgeToken("stale-persisted-token", true);
		let bridgeReachable = true;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/health")) {
				if (!bridgeReachable) {
					throw new TypeError("Failed to fetch");
				}
				return jsonResponse({ ok: true, version: "2.0.0" });
			}
			if (url.endsWith("/v1/adapters")) {
				if (!bridgeReachable) {
					throw new TypeError("Failed to fetch");
				}
				return jsonResponse({ adapters: [] });
			}
			return jsonResponse({}, 404);
		});

		await setLocale("ko");
		const { unmount: unmountBrain1 } = render(
			<LocalBridgeSettingsSection
				embeddedInBrain
				viewMode="brain-only"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);
		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-connected-pill").textContent).toContain("PC 연결됨");
		});
		unmountBrain1();

		// Bridge goes down -> user checks connection in General tab (connection-only)
		bridgeReachable = false;
		const { unmount: unmountGeneral } = render(
			<LocalBridgeSettingsSection
				viewMode="connection-only"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);
		fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
		await waitFor(() => {
			expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
			expect(screen.getByTestId("local-bridge-disconnected-pill").textContent).toContain("연결 안 됨");
			expect(screen.getByTestId("local-bridge-health-status").textContent).toContain("연결 안 됨:");
		});
		unmountGeneral();

		// Switching back to Brain tab must NOT show stale "PC 연결됨"; shows consistent KO copy
		const { unmount: unmountBrainKo } = render(
			<LocalBridgeSettingsSection
				embeddedInBrain
				viewMode="brain-only"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);
		await waitFor(() => {
			expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
			expect(screen.getByTestId("local-bridge-disconnected-pill").textContent).toContain("연결 안 됨");
			expect(screen.getByTestId("local-bridge-brain-health-error").textContent).toContain("연결 안 됨:");
		});
		unmountBrainKo();

		// EN parity check & live recovery on re-check
		await setLocale("en");
		render(
			<LocalBridgeSettingsSection
				embeddedInBrain
				viewMode="brain-only"
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);
		await waitFor(() => {
			expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
			expect(screen.getByTestId("local-bridge-disconnected-pill").textContent).toContain("Not connected");
			expect(screen.getByTestId("local-bridge-brain-health-error").textContent).toContain("Not connected:");
		});

		// Bridge recovers -> clicking re-check in Brain tab restores connected pill
		bridgeReachable = true;
		fireEvent.click(screen.getByTestId("local-bridge-brain-recheck-btn"));
		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-connected-pill").textContent).toContain("PC Connected");
			expect(screen.queryByTestId("local-bridge-brain-health-error")).toBeNull();
		});
	});

	describe("same-account Master Bridge auto-discovery & relay/ADK auto-attach", () => {
		it("auto-discovers logged-in account Master Bridge, persists relay config without manual IP entry, and never leaks accountToken in DOM", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			const secretAccountToken = "gw_live_account_token_never_leak_9911";
			setLocalBridgeToken("paired-bridge-tok-001", true);
			setWebChatEngine("local-bridge");

			class AutoAttachRelayWebSocket {
				static OPEN = 1;
				static CLOSED = 3;
				readyState = 0;
				private listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(public readonly url: string) {
					queueMicrotask(() => {
						this.readyState = 1;
						this.dispatch("open", {});
					});
				}
				addEventListener(type: string, fn: (ev: unknown) => void): void {
					const set = this.listeners.get(type) ?? new Set();
					set.add(fn);
					this.listeners.set(type, set);
				}
				removeEventListener(type: string, fn: (ev: unknown) => void): void {
					this.listeners.get(type)?.delete(fn);
				}
				private dispatch(type: string, ev: unknown): void {
					for (const fn of [...(this.listeners.get(type) ?? [])]) {
						fn(ev);
					}
				}
				send(data: string): void {
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (frame.type === "client_pair") {
						queueMicrotask(() => {
							this.dispatch("message", {
								data: JSON.stringify({
									type: "client_pair_result",
									ok: true,
									token: "paired-relay-tok-001",
									expiresAt: Date.now() + 60_000,
								}),
							});
						});
					} else if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string"
					) {
						queueMicrotask(() => {
							this.dispatch("message", {
								data: JSON.stringify({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: { ok: true, adapters: [], models: [] },
								}),
							});
						});
					}
				}
				close(): void {
					this.readyState = 3;
					this.dispatch("close", { code: 1000, reason: "" });
				}
			}
			vi.stubGlobal(
				"WebSocket",
				AutoAttachRelayWebSocket as unknown as typeof WebSocket,
			);

			try {
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url === "https://api.example.test/v1/account/master-bridge") {
					expect((init?.headers as Record<string, string>)?.Authorization).toBe(
						`Bearer ${secretAccountToken}`,
					);
					return jsonResponse({
						accountId: "acct_test_01",
						masterBridgeId: "pc-master-home",
						masterEpoch: 1,
						leaseUntil: 1_796_700_000_000,
						relayUrl: "wss://api.naia.land",
						bridges: [
							{
								bridgeId: "pc-master-home",
								deviceName: "PC Bazzite AI",
								platform: "linux",
								role: "master",
								online: true,
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			const { container } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride={secretAccountToken}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			await waitFor(() => {
				const saved = JSON.parse(
					localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
				) as Record<string, unknown>;
				expect(saved.transportMode).toBe("relay");
				expect(saved.relayUrl).toBe("wss://api.naia.land");
				expect(saved.bridgeId).toBe("pc-master-home");
				expect(getWebChatEngine()).toBe("local-bridge");
				expect(getPendingWorkerBridgeConfigForTests()?.bridgeId).toBe(
					"pc-master-home",
				);
			});

			// UI reflects discovered Master Bridge & auto-relay route with zero manual IP entry
			expect(
				(screen.getByTestId("local-bridge-transport-mode") as HTMLSelectElement)
					.value,
			).toBe("relay");
			expect(
				(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement).value,
			).toBe("wss://api.naia.land");
			expect(
				(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement).value,
			).toBe("pc-master-home");
			expect(
				screen
					.getByTestId("master-account-bridge-role-pc-master-home")
					.getAttribute("data-role"),
			).toBe("master");
			expect(
				screen
					.getByTestId("master-account-route-badge")
					.getAttribute("data-route-mode"),
			).toBe("relay");
			expect(
				(
					screen.getByTestId(
						"master-advanced-lan-details",
					) as HTMLDetailsElement
				).open,
			).toBe(false);

			// Engine remains active & re-bound (agent + worker config updated)
			expect(getWebChatEngine()).toBe("local-bridge");
			expect(getLocalBridgeAgent()).not.toBeNull();
			expect(getPendingWorkerBridgeConfigForTests()?.bridgeId).toBe(
				"pc-master-home",
			);
			expect(getPendingWorkerBridgeConfigForTests()?.relayUrl).toBe(
				"wss://api.naia.land",
			);

			// Security: accountToken must NEVER appear in DOM text, attributes, or persisted config
			expect(container.innerHTML).not.toContain(secretAccountToken);
			expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "").not.toContain(
				secretAccountToken,
			);
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("stays usable with zero unhandled rejection and preserves local config when GET /v1/account/master-bridge returns 404 or fails offline", async () => {
			await setLocale("en");
			const secretAccountToken = "gw_live_offline_token_8822";
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "claude",
					persistToken: true,
					transportMode: "http",
				}),
			);

			// 1. 404 Not Found (e.g. dev gateway relay route not yet deployed)
			const fetch404 = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).endsWith("/v1/account/master-bridge")) {
					return jsonResponse({ error: "not_found" }, 404);
				}
				return jsonResponse({ ok: true });
			}) as unknown as typeof fetch;

			const { unmount, container } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetch404}
					accountTokenOverride={secretAccountToken}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("master-account-discovery-hint")).toBeTruthy();
			});
			const savedAfter404 = JSON.parse(
				localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
			) as Record<string, unknown>;
			expect(savedAfter404.transportMode).toBe("http");
			expect(savedAfter404.baseUrl).toBe("http://127.0.0.1:3940");
			expect(savedAfter404.adapter).toBe("claude");
			expect(container.innerHTML).not.toContain(secretAccountToken);
			// Existing local bridge controls remain interactive
			expect(screen.getByTestId("local-bridge-url")).toBeTruthy();
			expect(screen.getByTestId("local-bridge-probe-btn")).toBeTruthy();
			unmount();

			// 2. Offline network failure
			const fetchOffline = vi.fn(async () => {
				throw new TypeError("Failed to fetch");
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchOffline}
					accountTokenOverride={secretAccountToken}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("master-account-discovery-hint")).toBeTruthy();
			});
			const savedAfterOffline = JSON.parse(
				localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
			) as Record<string, unknown>;
			expect(savedAfterOffline.transportMode).toBe("http");
			expect(savedAfterOffline.baseUrl).toBe("http://127.0.0.1:3940");
		});

		it("overrides to http mode when applying Advanced LAN/Tailscale URL and reverts to auto-discovered relay mode when cleared", async () => {
			await setLocale("en");
			const secretAccountToken = "gw_live_lan_override_tok_5544";
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).endsWith("/v1/account/master-bridge")) {
					return jsonResponse({
						accountId: "acct_test_01",
						masterBridgeId: "pc-master-home",
						masterEpoch: 1,
						leaseUntil: 1_796_700_000_000,
						relayUrl: "wss://api.naia.land",
						bridges: [
							{
								bridgeId: "pc-master-home",
								deviceName: "PC Bazzite AI",
								platform: "linux",
								role: "master",
								online: true,
							},
						],
					});
				}
				return jsonResponse({ ok: true });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride={secretAccountToken}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			// Wait for initial auto-discovery -> relay mode
			await waitFor(() => {
				expect(
					(
						screen.getByTestId(
							"local-bridge-transport-mode",
						) as HTMLSelectElement
					).value,
				).toBe("relay");
			});

			// Expand collapsed Advanced LAN/Tailscale section
			const details = screen.getByTestId(
				"master-advanced-lan-details",
			) as HTMLDetailsElement;
			expect(details.open).toBe(false);
			fireEvent.click(screen.getByTestId("master-advanced-lan-toggle"));

			const lanInput = screen.getByTestId(
				"master-advanced-lan-url-input",
			) as HTMLInputElement;
			fireEvent.change(lanInput, {
				target: { value: "http://100.64.0.10:3940" },
			});
			fireEvent.click(screen.getByTestId("master-advanced-lan-apply-btn"));

			await waitFor(() => {
				const saved = JSON.parse(
					localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
				) as Record<string, unknown>;
				expect(saved.transportMode).toBe("http");
				expect(saved.baseUrl).toBe("http://100.64.0.10:3940");
			});
			expect(
				screen
					.getByTestId("master-account-route-badge")
					.getAttribute("data-route-mode"),
			).toBe("http_lan_fastpath");

			// Clear LAN direct URL -> reverts to auto-discovered relay mode
			fireEvent.click(screen.getByTestId("master-advanced-lan-clear-btn"));
			await waitFor(() => {
				const saved = JSON.parse(
					localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}",
				) as Record<string, unknown>;
				expect(saved.transportMode).toBe("relay");
				expect(saved.relayUrl).toBe("wss://api.naia.land");
				expect(saved.bridgeId).toBe("pc-master-home");
			});
			expect(
				screen
					.getByTestId("master-account-route-badge")
					.getAttribute("data-route-mode"),
			).toBe("relay");
		});
	});

	describe("collapsed advanced connection accordion", () => {
		it("starts collapsed by default standalone, hides hardcoded endpoint placeholders, and expands on summary click", async () => {
			await setLocale("en");
			render(<LocalBridgeSettingsSection />);

			const details = screen.getByTestId(
				"local-bridge-advanced-connection",
			) as HTMLDetailsElement;
			const summary = screen.getByTestId(
				"local-bridge-advanced-connection-summary",
			);
			expect(details.open).toBe(false);
			expect(summary.textContent).toBe(
				"Advanced connection settings (manual URL & relay)",
			);

			// Probe and pairing controls remain accessible outside <details>
			expect(details.contains(screen.getByTestId("local-bridge-probe-btn"))).toBe(
				false,
			);
			expect(details.contains(screen.getByTestId("local-bridge-pair-code"))).toBe(
				false,
			);
			expect(details.contains(screen.getByTestId("local-bridge-pair-btn"))).toBe(
				false,
			);
			expect(details.contains(screen.getByTestId("local-bridge-revoke-btn"))).toBe(
				false,
			);

			// Bridge URL input has localized placeholder, never hardcoded http://127.0.0.1:3940
			const urlInput = screen.getByTestId("local-bridge-url") as HTMLInputElement;
			expect(details.contains(urlInput)).toBe(true);
			expect(urlInput.placeholder).toBe("Local bridge URL");
			expect(urlInput.placeholder).not.toContain("127.0.0.1:3940");

			// Clicking summary expands <details>
			fireEvent.click(summary);
			expect(details.open).toBe(true);

			// Switching to relay exposes relay URL & bridge ID inputs without hardcoded wss://api.naia.land/relay
			const transportSelect = screen.getByTestId(
				"local-bridge-transport-mode",
			) as HTMLSelectElement;
			expect(details.contains(transportSelect)).toBe(true);
			fireEvent.change(transportSelect, { target: { value: "relay" } });

			const relayInput = screen.getByTestId(
				"local-bridge-relay-url",
			) as HTMLInputElement;
			const bridgeIdInput = screen.getByTestId(
				"local-bridge-bridge-id",
			) as HTMLInputElement;
			expect(details.contains(relayInput)).toBe(true);
			expect(details.contains(bridgeIdInput)).toBe(true);
			expect(relayInput.placeholder).toBe("Custom relay server URL");
			expect(relayInput.placeholder).not.toContain("wss://api.naia.land/relay");
			expect(bridgeIdInput.placeholder).not.toContain("br_");

			// Clicking summary again collapses <details>
			fireEvent.click(summary);
			expect(details.open).toBe(false);
		});

		it("stays collapsed by default when signed in with auto-discovered Master Bridge", async () => {
			await setLocale("ko");
			const secretAccountToken = "gw_live_collapsed_master_tok_1229";
			setLocalBridgeToken("paired-bridge-tok-1229", true);
			setWebChatEngine("local-bridge");

			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).endsWith("/v1/account/master-bridge")) {
					return jsonResponse({
						accountId: "acct_test_01",
						masterBridgeId: "pc-master-home",
						masterEpoch: 1,
						leaseUntil: 1_796_700_000_000,
						relayUrl: "wss://api.naia.land",
						bridges: [
							{
								bridgeId: "pc-master-home",
								deviceName: "PC Bazzite AI",
								platform: "linux",
								role: "master",
								online: true,
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride={secretAccountToken}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			await waitFor(() => {
				expect(
					(
						screen.getByTestId(
							"local-bridge-transport-mode",
						) as HTMLSelectElement
					).value,
				).toBe("relay");
			});

			const details = screen.getByTestId(
				"local-bridge-advanced-connection",
			) as HTMLDetailsElement;
			expect(details.open).toBe(false);
			expect(
				screen.getByTestId("local-bridge-advanced-connection-summary").textContent,
			).toBe("고급 연결 설정 (수동 주소 · 릴레이)");
			expect(
				(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
					.placeholder,
			).toBe("사용자 지정 릴레이 서버 주소");
		});

		it("masks raw bridgeId with localized unnamedBridgeDevice across quick-connect and MasterBridgeSyncPanel when discovered account bridge has empty or scrubbed deviceName", async () => {
			for (const [localeCode, expectedFallback] of [
				["en", "My PC Bridge"],
				["ko", "내 PC 브릿지"],
			] as const) {
				cleanup();
				await setLocale(localeCode);
				const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
					if (String(input).endsWith("/v1/account/master-bridge")) {
						return jsonResponse({
							accountId: "acct_mask_01",
							masterBridgeId: "br_hidden_999",
							masterEpoch: 2,
							leaseUntil: 1_796_700_000_000,
							relayUrl: "wss://api.naia.land",
							bridges: [
								{
									bridgeId: "br_hidden_999",
									deviceName: "",
									platform: "linux",
									role: "master",
									online: true,
								},
								{
									bridgeId: "br_hidden_888",
									deviceName: "br_hidden_888",
									platform: "win32",
									role: "standby",
									online: false,
								},
							],
						});
					}
					return jsonResponse({ ok: true, adapters: [], models: [] });
				}) as unknown as typeof fetch;

				const { container } = render(
					<LocalBridgeSettingsSection
						fetchImpl={fetchMock}
						accountTokenOverride="gw_live_mask_tok_1229"
						accountApiBaseUrlOverride="https://api.example.test"
					/>,
				);

				const masterItem = await screen.findByTestId(
					"account-bridge-item-br_hidden_999",
				);
				const standbyItem = await screen.findByTestId(
					"account-bridge-item-br_hidden_888",
				);

				expect(masterItem.textContent).toContain(expectedFallback);
				expect(masterItem.textContent).not.toContain("br_hidden_999");
				expect(standbyItem.textContent).toContain(expectedFallback);
				expect(standbyItem.textContent).not.toContain("br_hidden_888");

				const panelMasterItem = await screen.findByTestId(
					"master-account-bridge-br_hidden_999",
				);
				const panelStandbyItem = await screen.findByTestId(
					"master-account-bridge-br_hidden_888",
				);
				expect(panelMasterItem.textContent).toContain(expectedFallback);
				expect(panelMasterItem.textContent).not.toContain("br_hidden_999");
				expect(panelStandbyItem.textContent).toContain(expectedFallback);
				expect(panelStandbyItem.textContent).not.toContain("br_hidden_888");

				const visibleClone = container.cloneNode(true) as HTMLElement;
				for (const detailsEl of visibleClone.querySelectorAll("details")) {
					detailsEl.remove();
				}
				const visibleOutsideDetails = visibleClone.textContent ?? "";
				expect(visibleOutsideDetails).not.toContain("br_hidden_999");
				expect(visibleOutsideDetails).not.toContain("br_hidden_888");

				const details = screen.getByTestId(
					"local-bridge-advanced-connection",
				) as HTMLDetailsElement;
				expect(details.open).toBe(false);
			}
		});

		it("renders concise desktopRunning status without host or port outside Advanced", async () => {
			for (const [localeCode, expectedStatus] of [
				["en", "Built-in bridge running"],
				["ko", "내장 브리지 실행 중"],
			] as const) {
				cleanup();
				await setLocale(localeCode);
				const invokeFn = vi.fn(async (cmd: string) => {
					if (cmd === "naia_bridge_sidecar_status") {
						return {
							running: true,
							mode: "embedded",
							host: "127.0.0.1",
							port: 49999,
							pairingCode: "123456",
							bridgeId: "br_desktop_running_01",
							error: null,
						};
					}
					if (cmd === "get_adk_path") {
						return "/tmp/test-adk-desktop-status";
					}
					if (cmd === "naia_bridge_get_config") {
						return {
							workspace_allow: [],
							allow_exec: false,
							allow_browser: false,
						};
					}
					return null;
				});

				const fetchMock = vi.fn(async () =>
					jsonResponse({ ok: true, adapters: [], models: [] }),
				) as unknown as typeof fetch;

				render(
					<LocalBridgeSettingsSection
						desktopIpc={{ invokeFn }}
						fetchImpl={fetchMock}
					/>,
				);

				const statusEl = await screen.findByTestId(
					"local-bridge-desktop-status",
				);
				expect(statusEl.textContent).toBe(expectedStatus);
				expect(statusEl.textContent).not.toContain("127.0.0.1");
				expect(statusEl.textContent).not.toContain("49999");
			}
		});

		it("defines all hidden-endpoint bridge UI keys across all 14 locales without 127.0.0.1, WSS, or host/port placeholders", () => {
			const locales: Record<string, Record<string, string | undefined>> = {
				ar: arLocale,
				bn: bnLocale,
				de: deLocale,
				en: enLocale,
				es: esLocale,
				fr: frLocale,
				hi: hiLocale,
				id: idLocale,
				ja: jaLocale,
				ko: koLocale,
				pt: ptLocale,
				ru: ruLocale,
				vi: viLocale,
				zh: zhLocale,
			};
			const requiredKeys = [
				"localBridge.advancedConnectionSummary",
				"localBridge.relayUrlPlaceholder",
				"localBridge.bridgeUrlPlaceholder",
				"localBridge.unnamedBridgeDevice",
				"localBridge.desktopRunning",
				"localBridge.transportHttp",
				"localBridge.transportRelay",
				"localBridge.relayUrl",
				"localBridge.browserNotice",
			] as const;

			for (const [localeName, table] of Object.entries(locales)) {
				for (const key of requiredKeys) {
					const val = table[key];
					expect(
						typeof val === "string" && val.trim().length > 0,
						`${localeName} missing ${key}`,
					).toBe(true);
					expect(
						val,
						`${localeName}.${key} must not contain 127.0.0.1`,
					).not.toMatch(/127\.0\.0\.1/i);
					expect(
						val,
						`${localeName}.${key} must not contain WSS`,
					).not.toMatch(/\bWSS\b/i);
					if (key === "localBridge.desktopRunning") {
						expect(
							val,
							`${localeName}.${key} must not contain {host}`,
						).not.toContain("{host}");
						expect(
							val,
							`${localeName}.${key} must not contain {port}`,
						).not.toContain("{port}");
					}
				}

				// Slice 2: verify lnaErrorGuidance, endpointPlaceholder, and codingWorkersWorkspaceExample across all 14 locales
				const lnaGuidance = table["localBridge.lnaErrorGuidance"];
				expect(
					typeof lnaGuidance === "string" && lnaGuidance.trim().length > 0,
					`${localeName} missing localBridge.lnaErrorGuidance`,
				).toBe(true);
				expect(lnaGuidance, `${localeName}.lnaErrorGuidance must not contain {url}`).not.toContain("{url}");
				expect(lnaGuidance, `${localeName}.lnaErrorGuidance must not contain 127.0.0.1`).not.toMatch(/127\.0\.0\.1/i);
				expect(lnaGuidance, `${localeName}.lnaErrorGuidance must mention Chrome 142`).toContain("Chrome 142");

				const endpointPlaceholder = table["localBridge.endpointPlaceholder"];
				expect(
					typeof endpointPlaceholder === "string" && endpointPlaceholder.trim().length > 0,
					`${localeName} missing localBridge.endpointPlaceholder`,
				).toBe(true);
				expect(endpointPlaceholder, `${localeName}.endpointPlaceholder must not contain 127.0.0.1`).not.toMatch(/127\.0\.0\.1/i);
				expect(endpointPlaceholder, `${localeName}.endpointPlaceholder must not contain {url}`).not.toContain("{url}");

				const workspaceExample = table["workspace.codingWorkersWorkspaceExample"];
				const forbiddenWinRoot = ["D:", "alpha-adk"].join("\\");
				expect(
					typeof workspaceExample === "string" && workspaceExample.trim().length > 0,
					`${localeName} missing workspace.codingWorkersWorkspaceExample`,
				).toBe(true);
				expect(workspaceExample, `${localeName}.codingWorkersWorkspaceExample must not contain internal workspace root`).not.toContain(forbiddenWinRoot);
				expect(workspaceExample, `${localeName}.codingWorkersWorkspaceExample must not contain 127.0.0.1`).not.toMatch(/127\.0\.0\.1/i);
				expect(workspaceExample, `${localeName}.codingWorkersWorkspaceExample must not contain {url}`).not.toContain("{url}");
				expect(workspaceExample, `${localeName}.codingWorkersWorkspaceExample should use ~/projects/naia-shell`).toContain("~/projects/naia-shell");
			}
		});

		it("omits loopback IP and port from formatLocalBridgeFetchError in web mode while retaining Chrome 142+ LNA guidance", async () => {
			setWebAssetsModeForTests(true);
			await setLocale("en");
			const errEn = formatLocalBridgeFetchError(
				new TypeError("Failed to fetch"),
				"http://127.0.0.1:3940",
			);
			expect(errEn).toContain("Chrome 142+");
			expect(errEn).toContain("Local Network Access");
			expect(errEn).not.toContain("127.0.0.1");
			expect(errEn).not.toContain(":3940");
			expect(errEn).not.toContain("{url}");

			await setLocale("ko");
			const errKo = formatLocalBridgeFetchError(
				new TypeError("Failed to fetch"),
				"http://127.0.0.1:3940",
			);
			expect(errKo).toContain("Chrome 142");
			expect(errKo).toContain("로컬 네트워크 액세스");
			expect(errKo).not.toContain("127.0.0.1");
			expect(errKo).not.toContain(":3940");
			expect(errKo).not.toContain("{url}");
		});

		it("strips embedded br_... tokens in formatAccountBridgeLabel and MasterBridgeSyncPanel", async () => {
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Studio (br_hidden_999)" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Studio [br_hidden_999]" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Studio - br_hidden_999" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Studio_br_hidden_999" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_other_111", deviceName: "Studio_br_hidden_999" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Studio.br_hidden_999" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "custom_bridge_77", deviceName: "Studio custom_bridge_77." },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "custom_bridge_77", deviceName: "Studio_custom_bridge_77" },
					"This PC",
				),
			).toBe("Studio");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "br_hidden_999" },
					"This PC",
				),
			).toBe("This PC");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "br_hidden_999." },
					"This PC",
				),
			).toBe("This PC");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "_br_hidden_999_" },
					"This PC",
				),
			).toBe("This PC");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Umbrella PC" },
					"This PC",
				),
			).toBe("Umbrella PC");

			await setLocale("en");
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					return jsonResponse({
						accountId: "acct_test_01",
						masterBridgeId: "br_hidden_999",
						masterEpoch: 2,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_hidden_999",
								deviceName: "Studio (br_hidden_999)",
								platform: "linux",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_hidden_777",
								deviceName: "Studio_br_hidden_999",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_hidden_666",
								deviceName: "Studio.br_hidden_999",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "custom_bridge_77",
								deviceName: "Studio custom_bridge_77.",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_hidden_555",
								deviceName: "br_hidden_999.",
								platform: "macos",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_hidden_888",
								deviceName: "br_hidden_888",
								platform: "macos",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_umbrella_1",
								deviceName: "Umbrella PC",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_embed_strip_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			const masterItem = await screen.findByTestId(
				"account-bridge-item-br_hidden_999",
			);
			expect(masterItem.textContent).toContain("Studio");
			expect(masterItem.textContent).not.toContain("br_hidden_999");

			const underscoreItem = await screen.findByTestId(
				"account-bridge-item-br_hidden_777",
			);
			expect(underscoreItem.textContent).toContain("Studio");
			expect(underscoreItem.textContent).not.toContain("Studio_");
			expect(underscoreItem.textContent).not.toContain("br_hidden_999");
			expect(underscoreItem.textContent).not.toContain("br_hidden_777");

			const dotItem = await screen.findByTestId(
				"account-bridge-item-br_hidden_666",
			);
			expect(dotItem.textContent).toContain("Studio");
			expect(dotItem.textContent).not.toContain("Studio.");
			expect(dotItem.textContent).not.toContain("br_hidden_999");
			expect(dotItem.textContent).not.toContain("br_hidden_666");

			const customDotItem = await screen.findByTestId(
				"account-bridge-item-custom_bridge_77",
			);
			expect(customDotItem.textContent).toContain("Studio");
			expect(customDotItem.textContent).not.toContain("custom_bridge_77");

			const trailingDotUnnamedItem = await screen.findByTestId(
				"account-bridge-item-br_hidden_555",
			);
			expect(trailingDotUnnamedItem.textContent).toContain("My PC Bridge");
			expect(trailingDotUnnamedItem.textContent).not.toContain("br_hidden_999");
			expect(trailingDotUnnamedItem.textContent).not.toContain("br_hidden_555");

			const standbyItem = await screen.findByTestId(
				"account-bridge-item-br_hidden_888",
			);
			expect(standbyItem.textContent).toContain("My PC Bridge");
			expect(standbyItem.textContent).not.toContain("br_hidden_888");

			const umbrellaItem = await screen.findByTestId(
				"account-bridge-item-br_umbrella_1",
			);
			expect(umbrellaItem.textContent).toContain("Umbrella PC");
			expect(umbrellaItem.textContent).not.toContain("br_umbrella_1");

			const panelMasterItem = await screen.findByTestId(
				"master-account-bridge-br_hidden_999",
			);
			expect(panelMasterItem.textContent).toContain("Studio");
			expect(panelMasterItem.textContent).not.toContain("br_hidden_999");

			const panelUnderscoreItem = await screen.findByTestId(
				"master-account-bridge-br_hidden_777",
			);
			expect(panelUnderscoreItem.textContent).toContain("Studio");
			expect(panelUnderscoreItem.textContent).not.toContain("Studio_");
			expect(panelUnderscoreItem.textContent).not.toContain("br_hidden_999");
			expect(panelUnderscoreItem.textContent).not.toContain("br_hidden_777");

			const panelDotItem = await screen.findByTestId(
				"master-account-bridge-br_hidden_666",
			);
			expect(panelDotItem.textContent).toContain("Studio");
			expect(panelDotItem.textContent).not.toContain("Studio.");
			expect(panelDotItem.textContent).not.toContain("br_hidden_999");
			expect(panelDotItem.textContent).not.toContain("br_hidden_666");

			const panelCustomDotItem = await screen.findByTestId(
				"master-account-bridge-custom_bridge_77",
			);
			expect(panelCustomDotItem.textContent).toContain("Studio");
			expect(panelCustomDotItem.textContent).not.toContain("custom_bridge_77");

			const panelTrailingDotUnnamedItem = await screen.findByTestId(
				"master-account-bridge-br_hidden_555",
			);
			expect(panelTrailingDotUnnamedItem.textContent).toContain("My PC Bridge");
			expect(panelTrailingDotUnnamedItem.textContent).not.toContain("br_hidden_999");
			expect(panelTrailingDotUnnamedItem.textContent).not.toContain("br_hidden_555");

			const panelStandbyItem = await screen.findByTestId(
				"master-account-bridge-br_hidden_888",
			);
			expect(panelStandbyItem.textContent).toContain("My PC Bridge");
			expect(panelStandbyItem.textContent).not.toContain("br_hidden_888");

			const panelUmbrellaItem = await screen.findByTestId(
				"master-account-bridge-br_umbrella_1",
			);
			expect(panelUmbrellaItem.textContent).toContain("Umbrella PC");
			expect(panelUmbrellaItem.textContent).not.toContain("br_umbrella_1");
		});

		it("uses localized unnamedBridgeDevice fallback instead of raw tokenId in MasterBridgeSyncPanel paired-devices list", async () => {
			await setLocale("en");
			const memMap = new Map<string, string>();
			const memStorage = {
				getItem: (key: string) => memMap.get(key) ?? null,
				setItem: (key: string, value: string) => {
					memMap.set(key, value);
				},
				removeItem: (key: string) => {
					memMap.delete(key);
				},
			};
			const transport: MasterBridgeRpcTransport = {
				async request(
					req: MasterBridgeRpcRequest,
				): Promise<MasterBridgeRpcResponse> {
					if (req.method === "GET" && req.path === "/v1/master-state/devices") {
						return {
							status: 200,
							body: {
								devices: [
									{
										tokenId: "tok_secret_raw_987654",
										deviceName: "",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_secret_raw_123456",
										deviceName: "Bearer leak-secret-token",
										platform: "macos",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
								],
							},
						};
					}
					return { status: 404, body: { error: "not_found" } };
				},
			};
			const client = new MasterBridgeSyncClient({
				transport,
				bridgeId: "br_master_1",
				deviceId: "dev-pc-1",
				cache: new MasterStateLocalCache(memStorage),
			});

			render(
				<MasterBridgeSyncPanel
					paired={true}
					syncClient={client}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
				/>,
			);

			const emptyNameRow = await screen.findByTestId(
				"master-sync-device-tok_secret_raw_987654",
			);
			const scrubbedRow = await screen.findByTestId(
				"master-sync-device-tok_secret_raw_123456",
			);
			expect(emptyNameRow.textContent).toContain("My PC Bridge");
			expect(emptyNameRow.textContent).not.toContain("tok_secret_raw_987654");
			expect(scrubbedRow.textContent).toContain("My PC Bridge");
			expect(scrubbedRow.textContent).not.toContain("tok_secret_raw_123456");
			expect(scrubbedRow.textContent).not.toContain("Bearer leak-secret-token");
		});

		it("keeps local-openai endpoint placeholder free of 127.0.0.1 and 11434", async () => {
			await setLocale("en");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "local-openai",
					persistToken: true,
					transportMode: "http",
				}),
			);
			render(<LocalBridgeSettingsSection />);
			const endpointInput = screen.getByTestId(
				"local-bridge-endpoint",
			) as HTMLInputElement;
			expect(endpointInput.placeholder).toBeTruthy();
			expect(endpointInput.placeholder).not.toContain("127.0.0.1");
			expect(endpointInput.placeholder).not.toContain("11434");
		});

		it("renders populated local-openai endpoint inside collapsed advanced details and toggles on summary click", async () => {
			await setLocale("en");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "local-openai",
					endpoint: "http://127.0.0.1:11434/v1",
					persistToken: true,
					transportMode: "http",
				}),
			);
			render(<LocalBridgeSettingsSection />);
			const detailsEl = screen.getByTestId(
				"local-bridge-endpoint-advanced",
			) as HTMLDetailsElement;
			const summaryEl = screen.getByTestId(
				"local-bridge-endpoint-advanced-summary",
			);
			const endpointInput = screen.getByTestId(
				"local-bridge-endpoint",
			) as HTMLInputElement;
			expect(detailsEl.open).toBe(false);
			expect(endpointInput.value).toBe("http://127.0.0.1:11434/v1");
			expect(summaryEl.textContent).not.toContain("127.0.0.1");
			expect(summaryEl.textContent).not.toContain("11434");

			fireEvent.click(summaryEl);
			expect(detailsEl.open).toBe(true);

			fireEvent.click(summaryEl);
			expect(detailsEl.open).toBe(false);
		});

		it("sanitizes embedded URLs, loopback hosts, and br_ tokens across LocalBridgeSettingsSection and MasterBridgeSyncPanel (account + paired lists)", async () => {
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_1", deviceName: "Office (http://127.0.0.1:3940)" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_2", deviceName: "Office wss://relay.example.test" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_ip", deviceName: "Office 127.0.0.2:3940" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_host", deviceName: "Office relay.example.test:3940" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_port_sp", deviceName: "Office :443" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_port_att", deviceName: "Office:3940" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_ipv6", deviceName: "Office [::1]:3940" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_office_lan", deviceName: "Office (192.168.1.50:3940)" },
					"My PC Bridge",
				),
			).toBe("Office");
			expect(
				formatAccountBridgeLabel(
					{ bridgeId: "br_hidden_999", deviceName: "Studio (br_hidden_999)" },
					"My PC Bridge",
				),
			).toBe("Studio");
			expect(
				formatSafeBridgeDisplayName("Office Bearer [REDACTED]", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("Office Bearer secret-tok-123", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("Office Bearer\tsecret-tok-123", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("Office Bearer\nsecret-tok-123", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("Office\t\r\nDesktop\x00\x07", "br_123", "Unnamed"),
			).toBe("Office Desktop");
			expect(
				formatSafeBridgeDisplayName("C:\\Users\\alice\\workspace", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("/home/alice/project", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("/etc/passwd", "br_123", "Unnamed"),
			).toBe("Unnamed");
			expect(
				formatSafeBridgeDisplayName("Office token=demo-value", "br_123", "Unnamed"),
			).toBe("Office token=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office password=s3cr3t", "br_123", "Unnamed"),
			).toBe("Office password=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office api_key=abc12345", "br_123", "Unnamed"),
			).toBe("Office api_key=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office cookie: sid=1", "br_123", "Unnamed"),
			).toBe("Office cookie: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office x-naia-sig: deadbeef", "br_123", "Unnamed"),
			).toBe("Office x-naia-sig: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office AIzaSyA12345678901234567890", "br_123", "Unnamed"),
			).toBe("Office [REDACTED_KEY]");
			expect(
				formatSafeBridgeDisplayName("Office2:3940", "br_123", "Unnamed"),
			).toBe("Office2");
			expect(
				formatSafeBridgeDisplayName("Office :9", "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName("Studio ssh://relay.example.test", "br_123", "Unnamed"),
			).toBe("Studio");
			expect(
				formatSafeBridgeDisplayName("Office https://[::1]:3940/v1", "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName("Office (https://[::1]:3940/v1)", "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName("Office [https://[::1]:3940/v1]", "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName(
					"Office https://[::1]:3940/v1?token=[REDACTED]",
					"br_123",
					"Unnamed",
				),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName(
					"Office [https://[::1]:3940/v1?token=[REDACTED]",
					"br_123",
					"Unnamed",
				),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName(
					"Office [https://[::1]:3940/v1?token=[REDACTED]]",
					"br_123",
					"Unnamed",
				),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName(
					'Office {"url":"https://[::1]:3940/v1?token=[REDACTED]","password":"my secret"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"url":" ","password":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName("Officebr_abcdefghijklmnop", "br_abcdefghijklmnop", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName("Officebr_abcdefghijklmnop", "br_other", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName("Office /home/alice/work", "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName("Office C:\\Users\\alice\\work", "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName('Office {"password":"s3cr3t"}', "br_123", "Unnamed"),
			).toBe('Office {"password":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName('Office password="my secret"', "br_123", "Unnamed"),
			).toBe("Office password=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office password='my secret'", "br_123", "Unnamed"),
			).toBe("Office password=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName('Office {"token": "abc def"}', "br_123", "Unnamed"),
			).toBe('Office {"token": [REDACTED]}');
			expect(
				formatSafeBridgeDisplayName(
					'Office {"authorization":"Basic dXNlcjpwYXNz"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"authorization":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName(
					'Office {"cookie":"sid=abc; path=/"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"cookie":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName("Office token=[REDACTED]", "br_123", "Unnamed"),
			).toBe("Office token=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office {"url":"https://example.com","password":"my secret"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"url":" ","password":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName(
					'Office {url:https://example.com,password:"my secret"}',
					"br_123",
					"Unnamed",
				),
			).toBe("Office {url: ,password:[REDACTED]}");
			expect(
				formatSafeBridgeDisplayName(
					'Office {"path":"/home/alice/work","password":"my secret"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"path": ,"password":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName(
					'Office {"accountToken":"demo-value"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"accountToken":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName(
					'Office {"client_secret":"demo-value"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"client_secret":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName(
					'Office {"pairingCode":"123456"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"pairingCode":[REDACTED]}');
			expect(
				formatSafeBridgeDisplayName('Office cookie="sid=1"', "br_123", "Unnamed"),
			).toBe("Office cookie=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office authorization="Basic xyz"',
					"br_123",
					"Unnamed",
				),
			).toBe("Office authorization=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					"Office authorization: Basic dXNlcjpwYXNz",
					"br_123",
					"Unnamed",
				),
			).toBe("Office authorization: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					"Office authorization: [REDACTED]",
					"br_123",
					"Unnamed",
				),
			).toBe("Office authorization: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					"Office cookie: sid=1; theme=dark",
					"br_123",
					"Unnamed",
				),
			).toBe("Office cookie: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName("Office cookie: [REDACTED]", "br_123", "Unnamed"),
			).toBe("Office cookie: [REDACTED]");
			const spacedWinPath = ["C:", "Users", "Alice Smith", "work"].join("\\");
			expect(
				formatSafeBridgeDisplayName(`Office ${spacedWinPath}`, "br_123", "Unnamed"),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName(`Office "${spacedWinPath}"`, "br_123", "Unnamed"),
			).toBe("Office");
			const spacedJsonPathToken = formatSafeBridgeDisplayName(
				'Office {"path":"/home/Alice Smith/work","accountToken":"demo-value"}',
				"br_123",
				"Unnamed",
			);
			expect(spacedJsonPathToken).toBe('Office {"path": ,"accountToken":[REDACTED]}');
			expect(spacedJsonPathToken).not.toContain("Alice");
			expect(spacedJsonPathToken).not.toContain("Smith");
			expect(spacedJsonPathToken).not.toContain("demo-value");
			expect(
				formatSafeBridgeDisplayName(
					'Office cookie=sid=1, accountToken="demo-value"',
					"br_123",
					"Unnamed",
				),
			).toBe("Office cookie=[REDACTED], accountToken=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office cookie=sid=1 accountToken="demo-value"',
					"br_123",
					"Unnamed",
				),
			).toBe("Office cookie=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					`Office "/home/O'Connor Smith/work"`,
					"br_123",
					"Unnamed",
				),
			).toBe("Office");
			expect(
				formatSafeBridgeDisplayName(
					"Office /home/O'Connor Smith/work",
					"br_123",
					"Unnamed",
				),
			).toBe("Office");
			const quotedWinDoubleQuotePath = `Office '${["C:", "Users", 'O"Connor', "work"].join("\\")}'`;
			expect(
				formatSafeBridgeDisplayName(quotedWinDoubleQuotePath, "br_123", "Unnamed"),
			).toBe("Office");
			const apostropheJsonPathToken = formatSafeBridgeDisplayName(
				`Office {"path":"/home/O'Connor Smith/work","accountToken":"demo-value"}`,
				"br_123",
				"Unnamed",
			);
			expect(apostropheJsonPathToken).toBe(
				'Office {"path": ,"accountToken":[REDACTED]}',
			);
			expect(apostropheJsonPathToken).not.toContain("O'Connor");
			expect(apostropheJsonPathToken).not.toContain("Smith");
			expect(apostropheJsonPathToken).not.toContain("demo-value");
			expect(
				formatSafeBridgeDisplayName(
					'Office cookie: sid="abc"; theme=dark',
					"br_123",
					"Unnamed",
				),
			).toBe("Office cookie: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office cookie: sid="abc, def"; theme=dark',
					"br_123",
					"Unnamed",
				),
			).toBe("Office cookie: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office cookie: sid="unclosed secret',
					"br_123",
					"Unnamed",
				),
			).toBe("Office cookie: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office authorization: Digest username="alice", response="supersecret"',
					"br_123",
					"Unnamed",
				),
			).toBe("Office authorization: [REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office authorization: Digest username="alice", accountToken="demo-value"',
					"br_123",
					"Unnamed",
				),
			).toBe("Office authorization: [REDACTED], accountToken=[REDACTED]");
			expect(
				formatSafeBridgeDisplayName(
					'Office {"cookie":"sid=1","password":"my secret"}',
					"br_123",
					"Unnamed",
				),
			).toBe('Office {"cookie":[REDACTED],"password":[REDACTED]}');

			await setLocale("en");
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					return jsonResponse({
						accountId: "acct_test_r2",
						masterBridgeId: "br_office_1",
						masterEpoch: 3,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_office_1",
								deviceName: "Office (http://127.0.0.1:3940)",
								platform: "linux",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_2",
								deviceName: "Office wss://relay.example.test",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_ip",
								deviceName: "Office 127.0.0.2:3940",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_host",
								deviceName: "Office relay.example.test:3940",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_port_sp",
								deviceName: "Office :443",
								platform: "macos",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_port_att",
								deviceName: "Office:3940",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_ipv6",
								deviceName: "Office [::1]:3940",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_office_lan",
								deviceName: "Office (192.168.1.50:3940)",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_hidden_999",
								deviceName: "Studio (br_hidden_999)",
								platform: "macos",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_bearer_embedded",
								deviceName: "Office Bearer [REDACTED]",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_token",
								deviceName: "Office token=demo-value",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_password",
								deviceName: "Office password=s3cr3t",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_apikey",
								deviceName: "Office api_key=abc12345",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_cookie",
								deviceName: "Office cookie: sid=1",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_xnaia",
								deviceName: "Office x-naia-sig: deadbeef",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_aiza",
								deviceName: "Office AIzaSyA12345678901234567890",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_numport",
								deviceName: "Office2:3940",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_oneport",
								deviceName: "Office :9",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_ssh",
								deviceName: "Studio ssh://relay.example.test",
								platform: "macos",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_ipv6url",
								deviceName: "Office https://[::1]:3940/v1",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_ipv6url_paren",
								deviceName: "Office (https://[::1]:3940/v1)",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_ipv6url_redacted_q",
								deviceName: "Office https://[::1]:3940/v1?token=[REDACTED]",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_ipv6url_redacted_q_br",
								deviceName: "Office [https://[::1]:3940/v1?token=[REDACTED]",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_ipv6url_json_pwd",
								deviceName:
									'Office {"url":"https://[::1]:3940/v1?token=[REDACTED]","password":"my secret"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_abcdefghijklmnop",
								deviceName: "Officebr_abcdefghijklmnop",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_unixpath",
								deviceName: "Office /home/alice/work",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_winpath",
								deviceName: "Office C:\\Users\\alice\\work",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_json_pwd",
								deviceName: 'Office {"password":"s3cr3t"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_dq_pwd",
								deviceName: 'Office password="my secret"',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_sq_pwd",
								deviceName: "Office password='my secret'",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_json_tok",
								deviceName: 'Office {"token": "abc def"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_json_auth",
								deviceName: 'Office {"authorization":"Basic dXNlcjpwYXNz"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_json_cookie",
								deviceName: 'Office {"cookie":"sid=abc; path=/"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_redacted_idemp",
								deviceName: "Office token=[REDACTED]",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_json_url_pwd",
								deviceName: 'Office {"url":"https://example.com","password":"my secret"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_unquoted_url_pwd",
								deviceName: 'Office {url:https://example.com,password:"my secret"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r4_json_path_pwd",
								deviceName: 'Office {"path":"/home/alice/work","password":"my secret"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_acct_token",
								deviceName: 'Office {"accountToken":"demo-value"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_client_secret",
								deviceName: 'Office {"client_secret":"demo-value"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_pairing_code",
								deviceName: 'Office {"pairingCode":"123456"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_cookie_eq",
								deviceName: 'Office cookie="sid=1"',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_auth_eq",
								deviceName: 'Office authorization="Basic xyz"',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_auth_redacted",
								deviceName: "Office authorization: [REDACTED]",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_cookie_redacted",
								deviceName: "Office cookie: [REDACTED]",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_winpath_space",
								deviceName: `Office ${spacedWinPath}`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_winpath_quoted_space",
								deviceName: `Office "${spacedWinPath}"`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5_json_spaced_path_tok",
								deviceName:
									'Office {"path":"/home/Alice Smith/work","accountToken":"demo-value"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f1_cookie_comma_tok",
								deviceName: 'Office cookie=sid=1, accountToken="demo-value"',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f1_unix_apostrophe_dq",
								deviceName: `Office "/home/O'Connor Smith/work"`,
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f1_unix_apostrophe_uq",
								deviceName: "Office /home/O'Connor Smith/work",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f1_win_sq_dq",
								deviceName: quotedWinDoubleQuotePath,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f2_cookie_quoted_attr",
								deviceName: 'Office cookie: sid="abc"; theme=dark',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f2_cookie_quoted_unclosed",
								deviceName: 'Office cookie: sid="unclosed secret',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f2_auth_digest",
								deviceName:
									'Office authorization: Digest username="alice", response="supersecret"',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f2_auth_digest_tok",
								deviceName:
									'Office authorization: Digest username="alice", accountToken="demo-value"',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r5f2_json_cookie_pwd",
								deviceName: 'Office {"cookie":"sid=1","password":"my secret"}',
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r6_win_comma",
								deviceName: `Office ${["C:", "Users", "Smith, Alice", "work"].join("\\")}`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r6_win_paren",
								deviceName: `Office ${["C:", "Users", "Alice (Work)", "projects"].join("\\")}`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r6_unix_paren",
								deviceName: "Office /home/Alice Smith (Work)/projects",
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r6_win_wrapped_paren",
								deviceName: `Office (${["C:", "Users", "Alice (Work)", "projects"].join("\\")})`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r6_json_unquoted_comma_tok",
								deviceName: `Office {"path":${["C:", "Users", "Smith, Alice", "work"].join("\\")},"accountToken":"demo-value"}`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_auth_header",
								deviceName: "Office authHeader: Basic demo-value",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_authorization_header",
								deviceName: "Office authorizationHeader: Basic demo-value",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_session_cookie",
								deviceName: "Office sessionCookie: sid=first; session=demo-value",
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_win_brace",
								deviceName: `Office ${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")}`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_unix_quote",
								deviceName: `Office ${["", "home", 'Team "HQ"', "Alice Smith", "work"].join("/")}`,
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_json_escaped_quote_tok",
								deviceName: `Office {"path":"${["", "home", 'Team \\"HQ\\"', "Alice Smith", "work"].join("/")}","accountToken":"demo-value"}`,
								platform: "linux",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_r7_json_unquoted_brace_tok",
								deviceName: `Office {"path":${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")},"accountToken":"demo-value"}`,
								platform: "windows",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_sanitize_r2_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			for (const [id, expected] of [
				["br_office_1", "Office"],
				["br_office_2", "Office"],
				["br_office_ip", "Office"],
				["br_office_host", "Office"],
				["br_office_port_sp", "Office"],
				["br_office_port_att", "Office"],
				["br_office_ipv6", "Office"],
				["br_office_lan", "Office"],
				["br_hidden_999", "Studio"],
			] as const) {
				const acctItem = await screen.findByTestId(`account-bridge-item-${id}`);
				expect(acctItem.textContent).toContain(expected);
				expect(acctItem.textContent).not.toContain("127.0.0.1");
				expect(acctItem.textContent).not.toContain("127.0.0.2");
				expect(acctItem.textContent).not.toContain("192.168.1.50");
				expect(acctItem.textContent).not.toContain("[::1]");
				expect(acctItem.textContent).not.toContain("relay.example.test");
				expect(acctItem.textContent).not.toContain(":443");
				expect(acctItem.textContent).not.toContain("3940");
				expect(acctItem.textContent).not.toContain("wss://");
				expect(acctItem.textContent).not.toContain("br_hidden_999");

				const panelItem = await screen.findByTestId(
					`master-account-bridge-${id}`,
				);
				expect(panelItem.textContent).toContain(expected);
				expect(panelItem.textContent).not.toContain("127.0.0.1");
				expect(panelItem.textContent).not.toContain("127.0.0.2");
				expect(panelItem.textContent).not.toContain("192.168.1.50");
				expect(panelItem.textContent).not.toContain("[::1]");
				expect(panelItem.textContent).not.toContain("relay.example.test");
				expect(panelItem.textContent).not.toContain(":443");
				expect(panelItem.textContent).not.toContain("3940");
				expect(panelItem.textContent).not.toContain("wss://");
				expect(panelItem.textContent).not.toContain("br_hidden_999");
			}

			const acctBearerItem = await screen.findByTestId(
				"account-bridge-item-br_bearer_embedded",
			);
			expect(acctBearerItem.textContent).not.toContain("Bearer");
			expect(acctBearerItem.textContent).not.toContain("[REDACTED]");

			const panelBearerItem = await screen.findByTestId(
				"master-account-bridge-br_bearer_embedded",
			);
			expect(panelBearerItem.textContent).not.toContain("Bearer");
			expect(panelBearerItem.textContent).not.toContain("[REDACTED]");

			for (const [id, expected, forbidden] of [
				["br_r4_token", "Office token=[REDACTED]", "demo-value"],
				["br_r4_password", "Office password=[REDACTED]", "s3cr3t"],
				["br_r4_apikey", "Office api_key=[REDACTED]", "abc12345"],
				["br_r4_cookie", "Office cookie: [REDACTED]", "sid=1"],
				["br_r4_xnaia", "Office x-naia-sig: [REDACTED]", "deadbeef"],
				["br_r4_aiza", "Office [REDACTED_KEY]", "AIzaSyA"],
				["br_r4_numport", "Office2", ":3940"],
				["br_r4_oneport", "Office", ":9"],
				["br_r4_ssh", "Studio", "ssh://"],
				["br_r4_ipv6url", "Office", "[::1]"],
				["br_r4_ipv6url_paren", "Office", "https://"],
				["br_r4_ipv6url_redacted_q", "Office", "]"],
				["br_r4_ipv6url_redacted_q", "Office", "[REDACTED]"],
				["br_r4_ipv6url_redacted_q_br", "Office", "["],
				["br_r4_ipv6url_redacted_q_br", "Office", "]"],
				[
					"br_r4_ipv6url_json_pwd",
					'Office {"url":" ","password":[REDACTED]}',
					"my secret",
				],
				[
					"br_r4_ipv6url_json_pwd",
					'Office {"url":" ","password":[REDACTED]}',
					"[::1]",
				],
				["br_abcdefghijklmnop", "Office", "br_abcdefghijklmnop"],
				["br_r4_unixpath", "Office", "/home/alice"],
				["br_r4_winpath", "Office", "Users\\alice"],
				["br_r4_json_pwd", 'Office {"password":[REDACTED]}', "s3cr3t"],
				["br_r4_dq_pwd", "Office password=[REDACTED]", "my secret"],
				["br_r4_sq_pwd", "Office password=[REDACTED]", "my secret"],
				["br_r4_json_tok", 'Office {"token": [REDACTED]}', "abc def"],
				["br_r4_json_auth", 'Office {"authorization":[REDACTED]}', "dXNlcjpwYXNz"],
				["br_r4_json_cookie", 'Office {"cookie":[REDACTED]}', "sid=abc"],
				["br_r4_redacted_idemp", "Office token=[REDACTED]", "demo-value"],
				["br_r4_json_url_pwd", 'Office {"url":" ","password":[REDACTED]}', "example.com"],
				["br_r4_json_url_pwd", 'Office {"url":" ","password":[REDACTED]}', "my secret"],
				["br_r4_unquoted_url_pwd", "Office {url: ,password:[REDACTED]}", "example.com"],
				["br_r4_unquoted_url_pwd", "Office {url: ,password:[REDACTED]}", "my secret"],
				["br_r4_json_path_pwd", 'Office {"path": ,"password":[REDACTED]}', "/home/alice"],
				["br_r4_json_path_pwd", 'Office {"path": ,"password":[REDACTED]}', "my secret"],
				["br_r5_acct_token", 'Office {"accountToken":[REDACTED]}', "demo-value"],
				["br_r5_client_secret", 'Office {"client_secret":[REDACTED]}', "demo-value"],
				["br_r5_pairing_code", 'Office {"pairingCode":[REDACTED]}', "123456"],
				["br_r5_cookie_eq", "Office cookie=[REDACTED]", "sid=1"],
				["br_r5_auth_eq", "Office authorization=[REDACTED]", "Basic xyz"],
				["br_r5_auth_redacted", "Office authorization: [REDACTED]", "]]"],
				["br_r5_cookie_redacted", "Office cookie: [REDACTED]", "]]"],
				["br_r5_winpath_space", "Office", "Alice"],
				["br_r5_winpath_space", "Office", "Smith"],
				["br_r5_winpath_quoted_space", "Office", "Alice"],
				["br_r5_winpath_quoted_space", "Office", "Smith"],
				[
					"br_r5_json_spaced_path_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"Alice",
				],
				[
					"br_r5_json_spaced_path_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"Smith",
				],
				[
					"br_r5_json_spaced_path_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
				[
					"br_r5f1_cookie_comma_tok",
					"Office cookie=[REDACTED], accountToken=[REDACTED]",
					"sid=1",
				],
				[
					"br_r5f1_cookie_comma_tok",
					"Office cookie=[REDACTED], accountToken=[REDACTED]",
					"demo-value",
				],
				["br_r5f1_unix_apostrophe_dq", "Office", "O'Connor"],
				["br_r5f1_unix_apostrophe_dq", "Office", "Smith"],
				["br_r5f1_unix_apostrophe_uq", "Office", "O'Connor"],
				["br_r5f1_unix_apostrophe_uq", "Office", "Smith"],
				["br_r5f1_win_sq_dq", "Office", "Connor"],
				["br_r5f1_win_sq_dq", "Office", "Users"],
				["br_r5f2_cookie_quoted_attr", "Office cookie: [REDACTED]", "theme=dark"],
				["br_r5f2_cookie_quoted_attr", "Office cookie: [REDACTED]", "abc"],
				[
					"br_r5f2_cookie_quoted_unclosed",
					"Office cookie: [REDACTED]",
					"unclosed secret",
				],
				["br_r5f2_auth_digest", "Office authorization: [REDACTED]", "supersecret"],
				["br_r5f2_auth_digest", "Office authorization: [REDACTED]", "alice"],
				[
					"br_r5f2_auth_digest_tok",
					"Office authorization: [REDACTED], accountToken=[REDACTED]",
					"alice",
				],
				[
					"br_r5f2_auth_digest_tok",
					"Office authorization: [REDACTED], accountToken=[REDACTED]",
					"demo-value",
				],
				[
					"br_r5f2_json_cookie_pwd",
					'Office {"cookie":[REDACTED],"password":[REDACTED]}',
					"sid=1",
				],
				[
					"br_r5f2_json_cookie_pwd",
					'Office {"cookie":[REDACTED],"password":[REDACTED]}',
					"my secret",
				],
				["br_r6_win_comma", "Office", "Smith"],
				["br_r6_win_comma", "Office", "Alice"],
				["br_r6_win_paren", "Office", "(Work)"],
				["br_r6_win_paren", "Office", "projects"],
				["br_r6_unix_paren", "Office", "(Work)"],
				["br_r6_unix_paren", "Office", "Alice"],
				["br_r6_win_wrapped_paren", "Office", "(Work)"],
				["br_r6_win_wrapped_paren", "Office", "projects"],
				[
					"br_r6_json_unquoted_comma_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"Smith",
				],
				[
					"br_r6_json_unquoted_comma_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
				["br_r7_auth_header", "Office authHeader: [REDACTED]", "demo-value"],
				[
					"br_r7_authorization_header",
					"Office authorizationHeader: [REDACTED]",
					"demo-value",
				],
				[
					"br_r7_session_cookie",
					"Office sessionCookie: [REDACTED]",
					"sid=first",
				],
				[
					"br_r7_session_cookie",
					"Office sessionCookie: [REDACTED]",
					"demo-value",
				],
				["br_r7_win_brace", "Office", "{EU}"],
				["br_r7_win_brace", "Office", "Alice"],
				["br_r7_unix_quote", "Office", "HQ"],
				["br_r7_unix_quote", "Office", "Alice"],
				[
					"br_r7_json_escaped_quote_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"HQ",
				],
				[
					"br_r7_json_escaped_quote_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
				[
					"br_r7_json_unquoted_brace_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"{EU}",
				],
				[
					"br_r7_json_unquoted_brace_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
			] as const) {
				const acctItem = await screen.findByTestId(`account-bridge-item-${id}`);
				expect(acctItem.textContent, `acct:${id}`).toContain(expected);
				expect(acctItem.textContent, `acct:${id}`).not.toContain(forbidden);

				const panelItem = await screen.findByTestId(
					`master-account-bridge-${id}`,
				);
				expect(panelItem.textContent, `panel:${id}`).toContain(expected);
				expect(panelItem.textContent, `panel:${id}`).not.toContain(forbidden);
			}

			// Also verify paired-devices list in MasterBridgeSyncPanel
			const store = new Map<string, string>();
			const memStorage = {
				getItem: (k: string) => store.get(k) ?? null,
				removeItem: (k: string) => {
					store.delete(k);
				},
				setItem: (k: string, v: string) => {
					store.set(k, v);
				},
			};
			const transport: MasterBridgeRpcTransport = {
				async request(
					req: MasterBridgeRpcRequest,
				): Promise<MasterBridgeRpcResponse> {
					if (req.method === "GET" && req.path === "/v1/master-state/devices") {
						return {
							status: 200,
							body: {
								devices: [
									{
										tokenId: "tok_office_http",
										deviceName: "Office (http://127.0.0.1:3940)",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_wss",
										deviceName: "Office wss://relay.example.test",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_ip",
										deviceName: "Office 127.0.0.2:3940",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_host",
										deviceName: "Office relay.example.test:3940",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_port_sp",
										deviceName: "Office :443",
										platform: "macos",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_port_att",
										deviceName: "Office:3940",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_ipv6",
										deviceName: "Office [::1]:3940",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_office_lan",
										deviceName: "Office (192.168.1.50:3940)",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_studio_br",
										deviceName: "Studio (br_hidden_999)",
										platform: "macos",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_embedded_bearer",
										deviceName: "Office Bearer [REDACTED]",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_token",
										deviceName: "Office token=demo-value",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_password",
										deviceName: "Office password=s3cr3t",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_apikey",
										deviceName: "Office api_key=abc12345",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_cookie",
										deviceName: "Office cookie: sid=1",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_xnaia",
										deviceName: "Office x-naia-sig: deadbeef",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_aiza",
										deviceName: "Office AIzaSyA12345678901234567890",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_numport",
										deviceName: "Office2:3940",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_oneport",
										deviceName: "Office :9",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_ssh",
										deviceName: "Studio ssh://relay.example.test",
										platform: "macos",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_ipv6url",
										deviceName: "Office https://[::1]:3940/v1",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_ipv6url_paren",
										deviceName: "Office (https://[::1]:3940/v1)",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_ipv6url_redacted_q",
										deviceName: "Office https://[::1]:3940/v1?token=[REDACTED]",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_ipv6url_redacted_q_br",
										deviceName: "Office [https://[::1]:3940/v1?token=[REDACTED]",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_ipv6url_json_pwd",
										deviceName:
											'Office {"url":"https://[::1]:3940/v1?token=[REDACTED]","password":"my secret"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_attached_br",
										deviceName: "Officebr_abcdefghijklmnop",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_unixpath",
										deviceName: "Office /home/alice/work",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_winpath",
										deviceName: "Office C:\\Users\\alice\\work",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_json_pwd",
										deviceName: 'Office {"password":"s3cr3t"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_dq_pwd",
										deviceName: 'Office password="my secret"',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_sq_pwd",
										deviceName: "Office password='my secret'",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_json_tok",
										deviceName: 'Office {"token": "abc def"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_json_auth",
										deviceName: 'Office {"authorization":"Basic dXNlcjpwYXNz"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_json_cookie",
										deviceName: 'Office {"cookie":"sid=abc; path=/"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_redacted_idemp",
										deviceName: "Office token=[REDACTED]",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_json_url_pwd",
										deviceName: 'Office {"url":"https://example.com","password":"my secret"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_unquoted_url_pwd",
										deviceName: 'Office {url:https://example.com,password:"my secret"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r4_json_path_pwd",
										deviceName: 'Office {"path":"/home/alice/work","password":"my secret"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_acct_token",
										deviceName: 'Office {"accountToken":"demo-value"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_client_secret",
										deviceName: 'Office {"client_secret":"demo-value"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_pairing_code",
										deviceName: 'Office {"pairingCode":"123456"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_cookie_eq",
										deviceName: 'Office cookie="sid=1"',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_auth_eq",
										deviceName: 'Office authorization="Basic xyz"',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_auth_redacted",
										deviceName: "Office authorization: [REDACTED]",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_cookie_redacted",
										deviceName: "Office cookie: [REDACTED]",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_winpath_space",
										deviceName: `Office ${spacedWinPath}`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_winpath_quoted_space",
										deviceName: `Office "${spacedWinPath}"`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5_json_spaced_path_tok",
										deviceName:
											'Office {"path":"/home/Alice Smith/work","accountToken":"demo-value"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f1_cookie_comma_tok",
										deviceName: 'Office cookie=sid=1, accountToken="demo-value"',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f1_unix_apostrophe_dq",
										deviceName: `Office "/home/O'Connor Smith/work"`,
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f1_unix_apostrophe_uq",
										deviceName: "Office /home/O'Connor Smith/work",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f1_win_sq_dq",
										deviceName: quotedWinDoubleQuotePath,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f2_cookie_quoted_attr",
										deviceName: 'Office cookie: sid="abc"; theme=dark',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f2_cookie_quoted_unclosed",
										deviceName: 'Office cookie: sid="unclosed secret',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f2_auth_digest",
										deviceName:
											'Office authorization: Digest username="alice", response="supersecret"',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f2_auth_digest_tok",
										deviceName:
											'Office authorization: Digest username="alice", accountToken="demo-value"',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r5f2_json_cookie_pwd",
										deviceName: 'Office {"cookie":"sid=1","password":"my secret"}',
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r6_win_comma",
										deviceName: `Office ${["C:", "Users", "Smith, Alice", "work"].join("\\")}`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r6_win_paren",
										deviceName: `Office ${["C:", "Users", "Alice (Work)", "projects"].join("\\")}`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r6_unix_paren",
										deviceName: "Office /home/Alice Smith (Work)/projects",
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r6_win_wrapped_paren",
										deviceName: `Office (${["C:", "Users", "Alice (Work)", "projects"].join("\\")})`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r6_json_unquoted_comma_tok",
										deviceName: `Office {"path":${["C:", "Users", "Smith, Alice", "work"].join("\\")},"accountToken":"demo-value"}`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_auth_header",
										deviceName: "Office authHeader: Basic demo-value",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_authorization_header",
										deviceName: "Office authorizationHeader: Basic demo-value",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_session_cookie",
										deviceName: "Office sessionCookie: sid=first; session=demo-value",
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_win_brace",
										deviceName: `Office ${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")}`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_unix_quote",
										deviceName: `Office ${["", "home", 'Team "HQ"', "Alice Smith", "work"].join("/")}`,
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_json_escaped_quote_tok",
										deviceName: `Office {"path":"${["", "home", 'Team \\"HQ\\"', "Alice Smith", "work"].join("/")}","accountToken":"demo-value"}`,
										platform: "linux",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
									{
										tokenId: "tok_r7_json_unquoted_brace_tok",
										deviceName: `Office {"path":${["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\")},"accountToken":"demo-value"}`,
										platform: "windows",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
								],
							},
						};
					}
					return { status: 404, body: { error: "not_found" } };
				},
			};
			const client = new MasterBridgeSyncClient({
				transport,
				bridgeId: "br_master_r2",
				deviceId: "dev-pc-r2",
				cache: new MasterStateLocalCache(memStorage),
			});
			render(
				<MasterBridgeSyncPanel
					paired={true}
					syncClient={client}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
				/>,
			);

			const pairedHttp = await screen.findByTestId(
				"master-sync-device-tok_office_http",
			);
			expect(pairedHttp.textContent).toContain("Office");
			expect(pairedHttp.textContent).not.toContain("127.0.0.1");
			expect(pairedHttp.textContent).not.toContain("3940");

			const pairedWss = await screen.findByTestId(
				"master-sync-device-tok_office_wss",
			);
			expect(pairedWss.textContent).toContain("Office");
			expect(pairedWss.textContent).not.toContain("wss://");
			expect(pairedWss.textContent).not.toContain("relay.example.test");

			for (const tokId of [
				"tok_office_ip",
				"tok_office_host",
				"tok_office_port_sp",
				"tok_office_port_att",
				"tok_office_ipv6",
				"tok_office_lan",
			] as const) {
				const pairedRow = await screen.findByTestId(
					`master-sync-device-${tokId}`,
				);
				expect(pairedRow.textContent).toContain("Office");
				expect(pairedRow.textContent).not.toContain("127.0.0.2");
				expect(pairedRow.textContent).not.toContain("192.168.1.50");
				expect(pairedRow.textContent).not.toContain("[::1]");
				expect(pairedRow.textContent).not.toContain("relay.example.test");
				expect(pairedRow.textContent).not.toContain(":443");
				expect(pairedRow.textContent).not.toContain("3940");
			}

			const pairedStudio = await screen.findByTestId(
				"master-sync-device-tok_studio_br",
			);
			expect(pairedStudio.textContent).toContain("Studio");
			expect(pairedStudio.textContent).not.toContain("br_hidden_999");

			const pairedBearer = await screen.findByTestId(
				"master-sync-device-tok_embedded_bearer",
			);
			expect(pairedBearer.textContent).not.toContain("Bearer");
			expect(pairedBearer.textContent).not.toContain("[REDACTED]");

			for (const [tokId, expected, forbidden] of [
				["tok_r4_token", "Office token=[REDACTED]", "demo-value"],
				["tok_r4_password", "Office password=[REDACTED]", "s3cr3t"],
				["tok_r4_apikey", "Office api_key=[REDACTED]", "abc12345"],
				["tok_r4_cookie", "Office cookie: [REDACTED]", "sid=1"],
				["tok_r4_xnaia", "Office x-naia-sig: [REDACTED]", "deadbeef"],
				["tok_r4_aiza", "Office [REDACTED_KEY]", "AIzaSyA"],
				["tok_r4_numport", "Office2", ":3940"],
				["tok_r4_oneport", "Office", ":9"],
				["tok_r4_ssh", "Studio", "ssh://"],
				["tok_r4_ipv6url", "Office", "[::1]"],
				["tok_r4_ipv6url_paren", "Office", "https://"],
				["tok_r4_ipv6url_redacted_q", "Office", "]"],
				["tok_r4_ipv6url_redacted_q", "Office", "[REDACTED]"],
				["tok_r4_ipv6url_redacted_q_br", "Office", "["],
				["tok_r4_ipv6url_redacted_q_br", "Office", "]"],
				[
					"tok_r4_ipv6url_json_pwd",
					'Office {"url":" ","password":[REDACTED]}',
					"my secret",
				],
				[
					"tok_r4_ipv6url_json_pwd",
					'Office {"url":" ","password":[REDACTED]}',
					"[::1]",
				],
				["tok_r4_attached_br", "Office", "br_abcdefghijklmnop"],
				["tok_r4_unixpath", "Office", "/home/alice"],
				["tok_r4_winpath", "Office", "Users\\alice"],
				["tok_r4_json_pwd", 'Office {"password":[REDACTED]}', "s3cr3t"],
				["tok_r4_dq_pwd", "Office password=[REDACTED]", "my secret"],
				["tok_r4_sq_pwd", "Office password=[REDACTED]", "my secret"],
				["tok_r4_json_tok", 'Office {"token": [REDACTED]}', "abc def"],
				["tok_r4_json_auth", 'Office {"authorization":[REDACTED]}', "dXNlcjpwYXNz"],
				["tok_r4_json_cookie", 'Office {"cookie":[REDACTED]}', "sid=abc"],
				["tok_r4_redacted_idemp", "Office token=[REDACTED]", "demo-value"],
				["tok_r4_json_url_pwd", 'Office {"url":" ","password":[REDACTED]}', "example.com"],
				["tok_r4_json_url_pwd", 'Office {"url":" ","password":[REDACTED]}', "my secret"],
				["tok_r4_unquoted_url_pwd", "Office {url: ,password:[REDACTED]}", "example.com"],
				["tok_r4_unquoted_url_pwd", "Office {url: ,password:[REDACTED]}", "my secret"],
				["tok_r4_json_path_pwd", 'Office {"path": ,"password":[REDACTED]}', "/home/alice"],
				["tok_r4_json_path_pwd", 'Office {"path": ,"password":[REDACTED]}', "my secret"],
				["tok_r5_acct_token", 'Office {"accountToken":[REDACTED]}', "demo-value"],
				["tok_r5_client_secret", 'Office {"client_secret":[REDACTED]}', "demo-value"],
				["tok_r5_pairing_code", 'Office {"pairingCode":[REDACTED]}', "123456"],
				["tok_r5_cookie_eq", "Office cookie=[REDACTED]", "sid=1"],
				["tok_r5_auth_eq", "Office authorization=[REDACTED]", "Basic xyz"],
				["tok_r5_auth_redacted", "Office authorization: [REDACTED]", "]]"],
				["tok_r5_cookie_redacted", "Office cookie: [REDACTED]", "]]"],
				["tok_r5_winpath_space", "Office", "Alice"],
				["tok_r5_winpath_space", "Office", "Smith"],
				["tok_r5_winpath_quoted_space", "Office", "Alice"],
				["tok_r5_winpath_quoted_space", "Office", "Smith"],
				[
					"tok_r5_json_spaced_path_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"Alice",
				],
				[
					"tok_r5_json_spaced_path_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"Smith",
				],
				[
					"tok_r5_json_spaced_path_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
				[
					"tok_r5f1_cookie_comma_tok",
					"Office cookie=[REDACTED], accountToken=[REDACTED]",
					"sid=1",
				],
				[
					"tok_r5f1_cookie_comma_tok",
					"Office cookie=[REDACTED], accountToken=[REDACTED]",
					"demo-value",
				],
				["tok_r5f1_unix_apostrophe_dq", "Office", "O'Connor"],
				["tok_r5f1_unix_apostrophe_dq", "Office", "Smith"],
				["tok_r5f1_unix_apostrophe_uq", "Office", "O'Connor"],
				["tok_r5f1_unix_apostrophe_uq", "Office", "Smith"],
				["tok_r5f1_win_sq_dq", "Office", "Connor"],
				["tok_r5f1_win_sq_dq", "Office", "Users"],
				["tok_r5f2_cookie_quoted_attr", "Office cookie: [REDACTED]", "theme=dark"],
				["tok_r5f2_cookie_quoted_attr", "Office cookie: [REDACTED]", "abc"],
				[
					"tok_r5f2_cookie_quoted_unclosed",
					"Office cookie: [REDACTED]",
					"unclosed secret",
				],
				["tok_r5f2_auth_digest", "Office authorization: [REDACTED]", "supersecret"],
				["tok_r5f2_auth_digest", "Office authorization: [REDACTED]", "alice"],
				[
					"tok_r5f2_auth_digest_tok",
					"Office authorization: [REDACTED], accountToken=[REDACTED]",
					"alice",
				],
				[
					"tok_r5f2_auth_digest_tok",
					"Office authorization: [REDACTED], accountToken=[REDACTED]",
					"demo-value",
				],
				[
					"tok_r5f2_json_cookie_pwd",
					'Office {"cookie":[REDACTED],"password":[REDACTED]}',
					"sid=1",
				],
				[
					"tok_r5f2_json_cookie_pwd",
					'Office {"cookie":[REDACTED],"password":[REDACTED]}',
					"my secret",
				],
				["tok_r6_win_comma", "Office", "Smith"],
				["tok_r6_win_comma", "Office", "Alice"],
				["tok_r6_win_paren", "Office", "(Work)"],
				["tok_r6_win_paren", "Office", "projects"],
				["tok_r6_unix_paren", "Office", "(Work)"],
				["tok_r6_unix_paren", "Office", "Alice"],
				["tok_r6_win_wrapped_paren", "Office", "(Work)"],
				["tok_r6_win_wrapped_paren", "Office", "projects"],
				[
					"tok_r6_json_unquoted_comma_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"Smith",
				],
				[
					"tok_r6_json_unquoted_comma_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
				["tok_r7_auth_header", "Office authHeader: [REDACTED]", "demo-value"],
				[
					"tok_r7_authorization_header",
					"Office authorizationHeader: [REDACTED]",
					"demo-value",
				],
				[
					"tok_r7_session_cookie",
					"Office sessionCookie: [REDACTED]",
					"sid=first",
				],
				[
					"tok_r7_session_cookie",
					"Office sessionCookie: [REDACTED]",
					"demo-value",
				],
				["tok_r7_win_brace", "Office", "{EU}"],
				["tok_r7_win_brace", "Office", "Alice"],
				["tok_r7_unix_quote", "Office", "HQ"],
				["tok_r7_unix_quote", "Office", "Alice"],
				[
					"tok_r7_json_escaped_quote_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"HQ",
				],
				[
					"tok_r7_json_escaped_quote_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
				[
					"tok_r7_json_unquoted_brace_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"{EU}",
				],
				[
					"tok_r7_json_unquoted_brace_tok",
					'Office {"path": ,"accountToken":[REDACTED]}',
					"demo-value",
				],
			] as const) {
				const pairedRow = await screen.findByTestId(
					`master-sync-device-${tokId}`,
				);
				expect(pairedRow.textContent, `paired:${tokId}`).toContain(expected);
				expect(pairedRow.textContent, `paired:${tokId}`).not.toContain(
					forbidden,
				);
			}
		});

		it("omits raw {url} placeholder from localBridge.networkErrorDetail across all 14 locales", async () => {
			const locales = [
				"ar",
				"bn",
				"de",
				"en",
				"es",
				"fr",
				"hi",
				"id",
				"ja",
				"ko",
				"pt",
				"ru",
				"vi",
				"zh",
			] as const;
			for (const loc of locales) {
				await setLocale(loc);
				const detail = t("localBridge.networkErrorDetail");
				expect(detail, `locale=${loc}`).toBeTruthy();
				expect(detail, `locale=${loc}`).not.toContain("{url}");
				expect(detail, `locale=${loc}`).not.toContain("127.0.0.1");
			}
			await setLocale("en");
		});

		it("exposes role=alert on discovery failure and role=status on informational discovery notices in MasterBridgeSyncPanel", async () => {
			await setLocale("en");
			const failingClient = {
				fetchAccountMaster: vi.fn(async () => {
					throw new AccountMasterDiscoveryError("network_error", "offline", {
						status: 503,
					});
				}),
			} as unknown as AccountMasterDiscoveryClient;

			const { unmount } = render(
				<MasterBridgeSyncPanel
					paired={false}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
					discoveryClient={failingClient}
					accountToken="acct_tok_aria_1"
					accountApiBaseUrl="https://api.example.test"
				/>,
			);

			const alertHint = await screen.findByTestId(
				"master-account-discovery-hint",
			);
			expect(alertHint.getAttribute("role")).toBe("alert");
			unmount();

			const emptyClient = {
				fetchAccountMaster: vi.fn(async () => {
					throw new AccountMasterDiscoveryError("not_found", "no bridges", {
						status: 404,
					});
				}),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<MasterBridgeSyncPanel
					paired={false}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
					discoveryClient={emptyClient}
					accountToken="acct_tok_aria_2"
					accountApiBaseUrl="https://api.example.test"
				/>,
			);

			const statusHint = await screen.findByTestId(
				"master-account-discovery-hint",
			);
			expect(statusHint.getAttribute("role")).toBe("status");
		});

		it("supports roving tabIndex and Arrow/Home/End keyboard navigation in the account device radiogroup", async () => {
			await setLocale("en");
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					return jsonResponse({
						accountId: "acct_radio_nav",
						masterBridgeId: "br_pc_1",
						masterEpoch: 2,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_pc_1",
								deviceName: "Desk PC",
								platform: "win32",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_pc_2",
								deviceName: "Studio Mac",
								platform: "darwin",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_pc_3",
								deviceName: "Linux Workstation",
								platform: "linux",
								role: "standby",
								online: false,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_radio_nav_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			const r1 = await screen.findByTestId("account-bridge-item-br_pc_1");
			const r2 = await screen.findByTestId("account-bridge-item-br_pc_2");
			const r3 = await screen.findByTestId("account-bridge-item-br_pc_3");

			expect(r1.getAttribute("aria-checked")).toBe("true");
			expect(r1.getAttribute("tabindex")).toBe("0");
			expect(r2.getAttribute("tabindex")).toBe("-1");
			expect(r3.getAttribute("tabindex")).toBe("-1");

			r1.focus();
			fireEvent.keyDown(r1, { key: "ArrowDown" });
			expect(r2.getAttribute("aria-checked")).toBe("true");
			expect(r2.getAttribute("tabindex")).toBe("0");
			expect(r1.getAttribute("tabindex")).toBe("-1");
			expect(document.activeElement).toBe(r2);

			fireEvent.keyDown(r2, { key: "ArrowRight" });
			expect(r3.getAttribute("aria-checked")).toBe("true");
			expect(r3.getAttribute("tabindex")).toBe("0");
			expect(document.activeElement).toBe(r3);

			// Wraps from last back to first on ArrowDown
			fireEvent.keyDown(r3, { key: "ArrowDown" });
			expect(r1.getAttribute("aria-checked")).toBe("true");
			expect(r1.getAttribute("tabindex")).toBe("0");
			expect(document.activeElement).toBe(r1);

			// Wraps from first to last on ArrowUp
			fireEvent.keyDown(r1, { key: "ArrowUp" });
			expect(r3.getAttribute("aria-checked")).toBe("true");
			expect(r3.getAttribute("tabindex")).toBe("0");
			expect(document.activeElement).toBe(r3);

			fireEvent.keyDown(r3, { key: "ArrowLeft" });
			expect(r2.getAttribute("aria-checked")).toBe("true");
			expect(r2.getAttribute("tabindex")).toBe("0");
			expect(document.activeElement).toBe(r2);

			fireEvent.keyDown(r2, { key: "Home" });
			expect(r1.getAttribute("aria-checked")).toBe("true");
			expect(document.activeElement).toBe(r1);

			fireEvent.keyDown(r1, { key: "End" });
			expect(r3.getAttribute("aria-checked")).toBe("true");
			expect(document.activeElement).toBe(r3);
		});

		it("syncs successful Master panel discovery retry after 503 back to Quick Connect radios and Connect button", async () => {
			await setLocale("en");
			let shouldFail = true;
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					if (shouldFail) {
						return new Response(JSON.stringify({ error: "unavailable" }), {
							status: 503,
							headers: { "content-type": "application/json" },
						});
					}
					return jsonResponse({
						accountId: "acct_retry_sync",
						masterBridgeId: "br_retry_1",
						masterEpoch: 4,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_retry_1",
								deviceName: "Desk PC",
								platform: "win32",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
							{
								bridgeId: "br_retry_2",
								deviceName: "Studio Mac",
								platform: "darwin",
								role: "standby",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_retry_sync_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			const alertHint = await screen.findByTestId(
				"master-account-discovery-hint",
			);
			expect(alertHint.getAttribute("role")).toBe("alert");
			expect(
				screen.queryByTestId("account-bridge-connect-btn"),
			).toBeNull();
			expect(
				screen.queryByTestId("account-bridge-item-br_retry_1"),
			).toBeNull();

			shouldFail = false;
			const refreshBtn = await screen.findByTestId(
				"master-account-refresh-btn",
			);
			fireEvent.click(refreshBtn);

			// Both Master panel list AND Quick Connect radios + Connect button recover together
			const masterRow = await screen.findByTestId(
				"master-account-bridge-br_retry_1",
			);
			expect(masterRow.textContent).toContain("Desk PC");

			const quickRadio1 = await screen.findByTestId(
				"account-bridge-item-br_retry_1",
			);
			const quickRadio2 = await screen.findByTestId(
				"account-bridge-item-br_retry_2",
			);
			expect(quickRadio1.textContent).toContain("Desk PC");
			expect(quickRadio1.getAttribute("aria-checked")).toBe("true");
			expect(quickRadio2.textContent).toContain("Studio Mac");

			const connectBtn = await screen.findByTestId(
				"account-bridge-connect-btn",
			);
			expect(connectBtn).toBeTruthy();
		});

		it("excludes user device names from click telemetry label via data-pii-exclude while preserving data-track-id (B3)", async () => {
			await setLocale("en");
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					return jsonResponse({
						accountId: "acct_pii_exclude",
						masterBridgeId: "br_alice_laptop",
						masterEpoch: 1,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_alice_laptop",
								deviceName: "Alice Smith's laptop",
								platform: "darwin",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_pii_exclude_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			const radioBtn = await screen.findByTestId(
				"account-bridge-item-br_alice_laptop",
			);
			expect(radioBtn.textContent).toContain("Alice Smith's laptop");
			expect(radioBtn.getAttribute("data-track-id")).toBe(
				"web.local-bridge.account-select-device",
			);
			expect(radioBtn.getAttribute("data-pii-exclude")).toBe("true");
			expect(resolveElementLabel(radioBtn)).toBe("");

			const masterRow = await screen.findByTestId(
				"master-account-bridge-br_alice_laptop",
			);
			const masterDeviceNameEl = masterRow.querySelector(".naia-b3-device-name");
			expect(masterDeviceNameEl).not.toBeNull();
			expect(masterDeviceNameEl?.getAttribute("data-pii-exclude")).toBe("true");
			expect(resolveElementLabel(masterDeviceNameEl as Element)).toBe("");
		});

		it("clears Account A devices from both Quick Connect and Master panel on logout and Account A -> Account B (404) switch (B4)", async () => {
			await setLocale("en");
			const fetchMock = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					if (url.includes("/v1/account/master-bridge")) {
						const headers = new Headers(init?.headers);
						const auth = headers.get("Authorization") ?? "";
						if (auth === "Bearer tok_acct_a") {
							return jsonResponse({
								accountId: "acct_a",
								masterBridgeId: "br_acct_a_pc",
								masterEpoch: 2,
								relayUrl: "wss://api.naia.land/relay",
								bridges: [
									{
										bridgeId: "br_acct_a_pc",
										deviceName: "Account A Workstation",
										platform: "win32",
										role: "master",
										online: true,
										relayUrl: "wss://api.naia.land/relay",
									},
								],
							});
						}
						return new Response(JSON.stringify({ error: "not_found" }), {
							status: 404,
							headers: { "content-type": "application/json" },
						});
					}
					return jsonResponse({ ok: true, adapters: [], models: [] });
				},
			) as unknown as typeof fetch;

			const { rerender } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="tok_acct_a"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			expect(
				(await screen.findByTestId("account-bridge-item-br_acct_a_pc"))
					.textContent,
			).toContain("Account A Workstation");
			expect(
				(await screen.findByTestId("master-account-bridge-br_acct_a_pc"))
					.textContent,
			).toContain("Account A Workstation");

			// 1. Logout clears both Quick Connect and Master panel immediately
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride={null}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);
			await waitFor(() => {
				expect(screen.queryByTestId("account-bridge-quick-connect")).toBeNull();
				expect(
					screen.queryByTestId("master-account-bridge-br_acct_a_pc"),
				).toBeNull();
			});

			// 2. Log back in as Account A, then switch directly to Account B (404)
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="tok_acct_a"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);
			await screen.findByTestId("account-bridge-item-br_acct_a_pc");
			await screen.findByTestId("master-account-bridge-br_acct_a_pc");

			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="tok_acct_b"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);
			await waitFor(() => {
				expect(screen.queryByTestId("account-bridge-quick-connect")).toBeNull();
				expect(
					screen.queryByTestId("master-account-bridge-br_acct_a_pc"),
				).toBeNull();
			});
		});

		it("enforces cross-component monotonic ordering in BOTH directions when overlapping Refresh clicks settle out of order (B5 / r1 Blocker #3)", async () => {
			await setLocale("en");
			const deferreds: Array<(res: Response) => void> = [];
			let callCount = 0;

			const fetchMock = vi.fn(
				async (input: RequestInfo | URL): Promise<Response> => {
					const url = String(input);
					if (url.includes("/v1/account/master-bridge")) {
						callCount += 1;
						if (callCount === 1) {
							// Initial single-owner mount discovery
							return jsonResponse({
								accountId: "acct_race_1",
								masterBridgeId: "br_init",
								masterEpoch: 1,
								relayUrl: "wss://api.naia.land/relay",
								bridges: [
									{
										bridgeId: "br_init",
										deviceName: "Initial PC",
										platform: "win32",
										role: "master",
										online: true,
										relayUrl: "wss://api.naia.land/relay",
									},
								],
							});
						}
						if (callCount === 2) {
							// Direction 1, Request #1 (triggered from Quick Connect Refresh): deferred
							return await new Promise<Response>((resolve) => {
								deferreds.push(resolve);
							});
						}
						if (callCount === 3) {
							// Direction 1, Request #2 (triggered from Master panel Refresh): wins
							return jsonResponse({
								accountId: "acct_race_1",
								masterBridgeId: "br_master_won",
								masterEpoch: 7,
								relayUrl: "wss://api.naia.land/relay",
								bridges: [
									{
										bridgeId: "br_master_won",
										deviceName: "Master Refresh Winner",
										platform: "win32",
										role: "master",
										online: true,
										relayUrl: "wss://api.naia.land/relay",
									},
								],
							});
						}
						if (callCount === 4) {
							// Direction 2, Request #1 (triggered from Master panel Refresh): deferred
							return await new Promise<Response>((resolve) => {
								deferreds.push(resolve);
							});
						}
						// Direction 2, Request #2 (triggered from Quick Connect Refresh): wins
						return jsonResponse({
							accountId: "acct_race_1",
							masterBridgeId: "br_quick_won",
							masterEpoch: 8,
							relayUrl: "wss://api.naia.land/relay",
							bridges: [
								{
									bridgeId: "br_quick_won",
									deviceName: "Quick Connect Winner",
									platform: "darwin",
									role: "master",
									online: true,
									relayUrl: "wss://api.naia.land/relay",
								},
							],
						});
					}
					return jsonResponse({ ok: true, adapters: [], models: [] });
				},
			) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_race_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			// Single authoritative discovery on mount (callCount === 1)
			expect(
				(await screen.findByTestId("account-bridge-item-br_init")).textContent,
			).toContain("Initial PC");
			expect(
				(await screen.findByTestId("master-account-bridge-br_init")).textContent,
			).toContain("Initial PC");
			expect(callCount).toBe(1);

			// Direction 1: Quick Connect Refresh (deferred #1) -> Master Refresh (#2 succeeds) -> #1 rejects late with 503
			fireEvent.click(screen.getByTestId("account-bridge-refresh-btn"));
			await waitFor(() => {
				expect(deferreds.length).toBe(1);
			});
			fireEvent.click(screen.getByTestId("master-account-refresh-btn"));

			expect(
				(await screen.findByTestId("master-account-bridge-br_master_won"))
					.textContent,
			).toContain("Master Refresh Winner");
			expect(
				(await screen.findByTestId("account-bridge-item-br_master_won"))
					.textContent,
			).toContain("Master Refresh Winner");

			deferreds[0]?.(
				new Response(JSON.stringify({ error: "stale_503" }), {
					status: 503,
					headers: { "content-type": "application/json" },
				}),
			);
			await new Promise((r) => setTimeout(r, 30));

			expect(
				screen.getByTestId("account-bridge-item-br_master_won").textContent,
			).toContain("Master Refresh Winner");
			expect(screen.getByTestId("account-bridge-connect-btn")).toBeTruthy();
			expect(
				screen.getByTestId("master-account-bridge-br_master_won").textContent,
			).toContain("Master Refresh Winner");

			// Direction 2: Master Refresh (deferred #1) -> Quick Connect Refresh (#2 succeeds) -> #1 resolves late with stale device
			fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
			await waitFor(() => {
				expect(deferreds.length).toBe(2);
			});
			fireEvent.click(screen.getByTestId("account-bridge-refresh-btn"));

			expect(
				(await screen.findByTestId("account-bridge-item-br_quick_won"))
					.textContent,
			).toContain("Quick Connect Winner");
			expect(
				(await screen.findByTestId("master-account-bridge-br_quick_won"))
					.textContent,
			).toContain("Quick Connect Winner");

			deferreds[1]?.(
				jsonResponse({
					accountId: "acct_race_1",
					masterBridgeId: "br_stale_overwrite",
					masterEpoch: 2,
					relayUrl: "wss://api.naia.land/relay",
					bridges: [
						{
							bridgeId: "br_stale_overwrite",
							deviceName: "Stale Overwrite PC",
							platform: "linux",
							role: "master",
							online: true,
							relayUrl: "wss://api.naia.land/relay",
						},
					],
				}),
			);
			await new Promise((r) => setTimeout(r, 30));

			expect(
				screen.getByTestId("account-bridge-item-br_quick_won").textContent,
			).toContain("Quick Connect Winner");
			expect(
				screen.getByTestId("master-account-bridge-br_quick_won").textContent,
			).toContain("Quick Connect Winner");
			expect(screen.queryByTestId("account-bridge-item-br_stale_overwrite")).toBeNull();
			expect(screen.queryByTestId("master-account-bridge-br_stale_overwrite")).toBeNull();
		});

		it("clears BOTH Quick Connect and Master panel with role=status notice when Master refresh returns 404 not_found (r1 Blocker #2)", async () => {
			await setLocale("en");
			let returnNotFound = false;
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					if (returnNotFound) {
						return new Response(JSON.stringify({ error: "not_found" }), {
							status: 404,
							headers: { "content-type": "application/json" },
						});
					}
					return jsonResponse({
						accountId: "acct_clear_404",
						masterBridgeId: "br_stale_1",
						masterEpoch: 3,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_stale_1",
								deviceName: "Removed Desktop PC",
								platform: "win32",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_clear_404_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			expect(
				(await screen.findByTestId("account-bridge-item-br_stale_1"))
					.textContent,
			).toContain("Removed Desktop PC");
			expect(
				(await screen.findByTestId("master-account-bridge-br_stale_1"))
					.textContent,
			).toContain("Removed Desktop PC");

			returnNotFound = true;
			fireEvent.click(screen.getByTestId("master-account-refresh-btn"));

			const hint = await screen.findByTestId("master-account-discovery-hint");
			expect(hint.getAttribute("role")).toBe("status");
			expect(screen.queryByTestId("account-bridge-quick-connect")).toBeNull();
			expect(screen.queryByTestId("account-bridge-item-br_stale_1")).toBeNull();
			expect(screen.queryByTestId("master-account-bridge-br_stale_1")).toBeNull();
		});

		it("invokes onDiscoveryCleared in standalone MasterBridgeSyncPanel when refresh returns 404 not_found (r1 Blocker #2 standalone)", async () => {
			await setLocale("en");
			let returnNotFound = false;
			const onDiscoveryCleared = vi.fn();
			const client = {
				fetchAccountMaster: vi.fn(async () => {
					if (returnNotFound) {
						throw new AccountMasterDiscoveryError("not_found", "no bridges", {
							status: 404,
						});
					}
					return {
						accountId: "acct_standalone_404",
						masterBridgeId: "br_standalone_1",
						masterEpoch: 2,
						leaseUntil: 0,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_standalone_1",
								deviceName: "Standalone PC",
								platform: "linux",
								role: "master" as const,
								online: true,
							},
						],
					};
				}),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<MasterBridgeSyncPanel
					paired={false}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
					discoveryClient={client}
					accountToken="acct_tok_standalone_404"
					accountApiBaseUrl="https://api.example.test"
					onDiscoveryCleared={onDiscoveryCleared}
				/>,
			);

			await screen.findByTestId("master-account-bridge-br_standalone_1");
			returnNotFound = true;
			fireEvent.click(screen.getByTestId("master-account-refresh-btn"));

			const hint = await screen.findByTestId("master-account-discovery-hint");
			expect(hint.getAttribute("role")).toBe("status");
			expect(onDiscoveryCleared).toHaveBeenCalledTimes(1);
			expect(
				screen.queryByTestId("master-account-bridge-br_standalone_1"),
			).toBeNull();
		});

		it("cancels in-flight Master panel promotion AND Quick Connect promotion/connect on logout or Account A -> Account B switch (r1 Blocker #1)", async () => {
			await setLocale("en");
			const pendingPromotions: Array<(res: Response) => void> = [];
			const connectCalls: Array<{ url: string; auth: string }> = [];

			const accountASnapshot = {
				accountId: "acct_a",
				masterBridgeId: "br_a_1",
				masterEpoch: 2,
				relayUrl: "wss://api.naia.land/relay",
				bridges: [
					{
						bridgeId: "br_a_1",
						deviceName: "Account A Primary",
						platform: "win32",
						role: "master",
						online: true,
						relayUrl: "wss://api.naia.land/relay",
					},
					{
						bridgeId: "br_a_2",
						deviceName: "Account A Secondary",
						platform: "darwin",
						role: "standby",
						online: true,
						relayUrl: "wss://api.naia.land/relay",
					},
				],
			};

			const accountBSnapshot = {
				accountId: "acct_b",
				masterBridgeId: "br_b_1",
				masterEpoch: 5,
				relayUrl: "wss://api.naia.land/relay",
				bridges: [
					{
						bridgeId: "br_b_1",
						deviceName: "Account B Studio",
						platform: "linux",
						role: "master",
						online: true,
						relayUrl: "wss://api.naia.land/relay",
					},
				],
			};

			const fetchMock = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					const headers = new Headers(init?.headers);
					const auth = headers.get("Authorization") ?? "";
					if (url.includes("/v1/account/master-bridge/promote")) {
						return await new Promise<Response>((resolve) => {
							pendingPromotions.push(resolve);
						});
					}
					if (url.includes("/v1/account/master-bridge")) {
						if (auth === "Bearer tok_acct_a") {
							return jsonResponse(accountASnapshot);
						}
						if (auth === "Bearer tok_acct_b") {
							return jsonResponse(accountBSnapshot);
						}
						return new Response(JSON.stringify({ error: "not_found" }), {
							status: 404,
							headers: { "content-type": "application/json" },
						});
					}
					if (url.includes("/relay/") || url.includes("/v1/pair")) {
						connectCalls.push({ url, auth });
						return jsonResponse({
							token: "leaked-token",
							tokenId: "tok-leaked",
						});
					}
					return jsonResponse({ ok: true, adapters: [], models: [] });
				},
			) as unknown as typeof fetch;

			// Part 1: Master panel promotion started under Account A -> logout before resolve
			const { rerender } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="tok_acct_a"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			await screen.findByTestId("master-account-bridge-br_a_2");
			fireEvent.click(screen.getByTestId("master-promote-bridge-br_a_2"));
			await waitFor(() => {
				expect(pendingPromotions.length).toBe(1);
			});

			// Logout BEFORE Account A's promotion resolves
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride={null}
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);
			await waitFor(() => {
				expect(screen.queryByTestId("account-bridge-quick-connect")).toBeNull();
				expect(screen.queryByTestId("master-account-bridge-br_a_1")).toBeNull();
			});

			// Resolve Account A's stale Master panel promotion
			pendingPromotions[0]?.(
				jsonResponse({
					...accountASnapshot,
					masterBridgeId: "br_a_2",
					masterEpoch: 3,
				}),
			);
			await new Promise((r) => setTimeout(r, 30));

			// Must NOT restore Account A in EITHER Quick Connect or Master panel
			expect(screen.queryByTestId("account-bridge-quick-connect")).toBeNull();
			expect(screen.queryByTestId("master-account-bridge-br_a_2")).toBeNull();
			expect(screen.queryByTestId("account-bridge-item-br_a_2")).toBeNull();

			// Part 2: Quick Connect promotion+connect started under Account A -> switch to Account B before resolve
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="tok_acct_a"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);
			const radioA2 = await screen.findByTestId("account-bridge-item-br_a_2");
			fireEvent.click(radioA2);
			fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
			await waitFor(() => {
				expect(pendingPromotions.length).toBe(2);
			});

			// Switch to Account B BEFORE Account A's Quick Connect promotion resolves
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="tok_acct_b"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);
			expect(
				(await screen.findByTestId("account-bridge-item-br_b_1")).textContent,
			).toContain("Account B Studio");
			expect(
				(await screen.findByTestId("master-account-bridge-br_b_1")).textContent,
			).toContain("Account B Studio");

			// Resolve Account A's stale Quick Connect promotion
			pendingPromotions[1]?.(
				jsonResponse({
					...accountASnapshot,
					masterBridgeId: "br_a_2",
					masterEpoch: 4,
				}),
			);
			await new Promise((r) => setTimeout(r, 30));

			// Account B remains intact, Account A is NOT rendered, and Quick Connect NEVER connected with Account A's token
			expect(
				screen.getByTestId("account-bridge-item-br_b_1").textContent,
			).toContain("Account B Studio");
			expect(
				screen.getByTestId("master-account-bridge-br_b_1").textContent,
			).toContain("Account B Studio");
			expect(screen.queryByTestId("account-bridge-item-br_a_2")).toBeNull();
			expect(screen.queryByTestId("master-account-bridge-br_a_2")).toBeNull();
			expect(connectCalls).toHaveLength(0);
		});

		it("immediately updates Master panel when Quick Connect Refresh returns an updated device list (B5 direction 2)", async () => {
			await setLocale("en");
			let phase = 1;
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/account/master-bridge")) {
					if (phase === 1) {
						return jsonResponse({
							accountId: "acct_bidir",
							masterBridgeId: "br_v1",
							masterEpoch: 1,
							relayUrl: "wss://api.naia.land/relay",
							bridges: [
								{
									bridgeId: "br_v1",
									deviceName: "Old Desktop",
									platform: "win32",
									role: "master",
									online: true,
									relayUrl: "wss://api.naia.land/relay",
								},
							],
						});
					}
					return jsonResponse({
						accountId: "acct_bidir",
						masterBridgeId: "br_v2",
						masterEpoch: 2,
						relayUrl: "wss://api.naia.land/relay",
						bridges: [
							{
								bridgeId: "br_v2",
								deviceName: "New Mac Studio",
								platform: "darwin",
								role: "master",
								online: true,
								relayUrl: "wss://api.naia.land/relay",
							},
						],
					});
				}
				return jsonResponse({ ok: true, adapters: [], models: [] });
			}) as unknown as typeof fetch;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountTokenOverride="gw_live_bidir_1229"
					accountApiBaseUrlOverride="https://api.example.test"
				/>,
			);

			expect(
				(await screen.findByTestId("account-bridge-item-br_v1")).textContent,
			).toContain("Old Desktop");
			expect(
				(await screen.findByTestId("master-account-bridge-br_v1")).textContent,
			).toContain("Old Desktop");

			phase = 2;
			const quickRefreshBtn = screen.getByTestId("account-bridge-refresh-btn");
			fireEvent.click(quickRefreshBtn);

			expect(
				(await screen.findByTestId("account-bridge-item-br_v2")).textContent,
			).toContain("New Mac Studio");
			expect(
				(await screen.findByTestId("master-account-bridge-br_v2")).textContent,
			).toContain("New Mac Studio");
			expect(screen.queryByTestId("master-account-bridge-br_v1")).toBeNull();
		});

		it("aborts in-flight connectToAccountBridge on account switch without persisting config, token, health, or connected UI state (r1 fix2)", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();

			class FakeRelayWebSocket extends EventTarget {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				static instances: FakeRelayWebSocket[] = [];

				readonly url: string;
				readyState = FakeRelayWebSocket.CONNECTING;
				sentFrames: Array<Record<string, unknown>> = [];
				onopen: ((ev: Event) => void) | null = null;
				onmessage: ((ev: MessageEvent) => void) | null = null;
				onerror: ((ev: Event) => void) | null = null;
				onclose: ((ev: CloseEvent) => void) | null = null;

				constructor(url: string) {
					super();
					this.url = url;
					FakeRelayWebSocket.instances.push(this);
				}

				send(data: string): void {
					this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
				}

				open(): void {
					this.readyState = FakeRelayWebSocket.OPEN;
					const ev = new Event("open");
					this.onopen?.(ev);
					this.dispatchEvent(ev);
				}

				emitMessage(payload: Record<string, unknown>): void {
					const ev = new MessageEvent("message", {
						data: JSON.stringify(payload),
					});
					this.onmessage?.(ev);
					this.dispatchEvent(ev);
				}

				close(): void {
					this.readyState = FakeRelayWebSocket.CLOSED;
					const ev = new CloseEvent("close");
					this.onclose?.(ev);
					this.dispatchEvent(ev);
				}
			}

			vi.stubGlobal("WebSocket", FakeRelayWebSocket as unknown as typeof WebSocket);
			const onBridgeActivated = vi.fn();

			try {
				const accountASnapshot = {
					accountId: "acct_a_live",
					masterBridgeId: "br_a_master",
					masterEpoch: 7,
					relayUrl: "wss://api.naia.land/relay",
					bridges: [
						{
							bridgeId: "br_a_master",
							deviceName: "Account A Master PC",
							platform: "win32",
							role: "master",
							online: true,
							relayUrl: "wss://api.naia.land/relay",
						},
					],
				};

				const accountBSnapshot = {
					accountId: "acct_b_live",
					masterBridgeId: "br_b_master",
					masterEpoch: 9,
					relayUrl: "wss://api.naia.land/relay",
					bridges: [
						{
							bridgeId: "br_b_master",
							deviceName: "Account B Studio",
							platform: "darwin",
							role: "master",
							online: true,
							relayUrl: "wss://api.naia.land/relay",
						},
					],
				};

				const fetchMock = vi.fn(
					async (input: RequestInfo | URL, init?: RequestInit) => {
						const url = String(input);
						const headers = new Headers(init?.headers);
						const auth = headers.get("Authorization") ?? "";
						if (url.includes("/v1/account/master-bridge")) {
							if (auth === "Bearer tok_acct_a") {
								return jsonResponse(accountASnapshot);
							}
							if (auth === "Bearer tok_acct_b") {
								return jsonResponse(accountBSnapshot);
							}
						}
						return jsonResponse({ ok: true, adapters: [], models: [] });
					},
				) as unknown as typeof fetch;

				const { rerender } = render(
					<LocalBridgeSettingsSection
						fetchImpl={fetchMock}
						onBridgeActivated={onBridgeActivated}
						accountTokenOverride="tok_acct_a"
						accountApiBaseUrlOverride="https://api.example.test"
					/>,
				);

				// Part 1: Target bridge is already active Master -> Quick Connect enters
				// connectToAccountBridge directly and pauses during relay WebSocket open.
				await screen.findByTestId("account-bridge-item-br_a_master");
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(FakeRelayWebSocket.instances.length).toBe(1);
				});

				// Switch to Account B while relay WebSocket connect is still pending.
				rerender(
					<LocalBridgeSettingsSection
						fetchImpl={fetchMock}
						onBridgeActivated={onBridgeActivated}
						accountTokenOverride="tok_acct_b"
						accountApiBaseUrlOverride="https://api.example.test"
					/>,
				);
				expect(
					(await screen.findByTestId("account-bridge-item-br_b_master"))
						.textContent,
				).toContain("Account B Studio");

				// Resolve Account A's pending WebSocket connect AFTER account switch.
				FakeRelayWebSocket.instances[0]?.open();
				await new Promise((r) => setTimeout(r, 30));

				expect(
					FakeRelayWebSocket.instances[0]?.sentFrames.some(
						(f) => f.type === "client_pair",
					),
				).toBe(false);
				expect(loadLocalBridgeConfig().bridgeId).not.toBe("br_a_master");
				expect(getLocalBridgeToken()).toBeFalsy();
				expect(onBridgeActivated).not.toHaveBeenCalled();

				// Part 2: Enter connectToAccountBridge and pause INSIDE pairWithAccountToken
				// exchange (WebSocket open, client_pair sent, awaiting client_pair_result).
				resetLocalBridgeRelayTransport();
				rerender(
					<LocalBridgeSettingsSection
						fetchImpl={fetchMock}
						onBridgeActivated={onBridgeActivated}
						accountTokenOverride="tok_acct_a"
						accountApiBaseUrlOverride="https://api.example.test"
					/>,
				);
				await screen.findByTestId("account-bridge-item-br_a_master");
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(FakeRelayWebSocket.instances.length).toBe(2);
				});
				const pairWs = FakeRelayWebSocket.instances[1]!;
				pairWs.open();
				await waitFor(() => {
					expect(
						pairWs.sentFrames.some(
							(f) =>
								f.type === "client_pair" && f.bridgeId === "br_a_master",
						),
					).toBe(true);
				});

				// Switch to Account B WHILE pairWithAccountToken is pending.
				rerender(
					<LocalBridgeSettingsSection
						fetchImpl={fetchMock}
						onBridgeActivated={onBridgeActivated}
						accountTokenOverride="tok_acct_b"
						accountApiBaseUrlOverride="https://api.example.test"
					/>,
				);
				expect(
					(await screen.findByTestId("account-bridge-item-br_b_master"))
						.textContent,
				).toContain("Account B Studio");

				// Late relay pair_result for Account A arrives after account switch.
				pairWs.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "leaked_acct_a_device_token",
					expiresAt: Date.now() + 60_000,
				});
				await new Promise((r) => setTimeout(r, 30));

				expect(loadLocalBridgeConfig().bridgeId).not.toBe("br_a_master");
				expect(getLocalBridgeToken()).toBeFalsy();
				expect(
					getLastLocalBridgeHealth(
						getLocalBridgeTargetKey({
							...loadLocalBridgeConfig(),
							transportMode: "relay",
							relayUrl: "wss://api.naia.land/relay",
							bridgeId: "br_a_master",
						}),
					),
				).toBeNull();
				expect(onBridgeActivated).not.toHaveBeenCalled();
				expect(screen.queryByTestId("account-bridge-item-br_a_master")).toBeNull();
				expect(
					screen.getByTestId("account-bridge-item-br_b_master").textContent,
				).toContain("Account B Studio");
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("connectToAccountBridge returns aborted immediately when given a pre-aborted AbortSignal", async () => {
			resetLocalBridgeRelayTransport();
			try {
				// 1. Pre-aborted signal returns aborted immediately without opening WebSocket.
				const wsFactory1 = vi.fn();
				const preAborted = new AbortController();
				preAborted.abort();
				const r1 = await connectToAccountBridge({
					relayUrl: "wss://api.naia.land/relay",
					bridgeId: "br_abort_1",
					accountToken: "tok_abort_1",
					signal: preAborted.signal,
					webSocketFactory: wsFactory1 as unknown as (url: string) => WebSocket,
				});
				expect(r1).toEqual({ ok: false, error: "aborted" });
				expect(wsFactory1).not.toHaveBeenCalled();
				expect(loadLocalBridgeConfig().bridgeId).not.toBe("br_abort_1");
				expect(getLocalBridgeToken()).toBeFalsy();
			} finally {
				resetLocalBridgeRelayTransport();
			}
		});

		it("keeps transport bearerToken unset when aborted synchronously after pairWithAccountToken delivery (r2 fix3)", async () => {
			resetLocalBridgeRelayTransport();

			class SyncDeliverRelayWebSocket extends EventTarget {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				static instances: SyncDeliverRelayWebSocket[] = [];

				readonly url: string;
				readyState = SyncDeliverRelayWebSocket.CONNECTING;
				sentFrames: Array<Record<string, unknown>> = [];

				constructor(url: string) {
					super();
					this.url = url;
					SyncDeliverRelayWebSocket.instances.push(this);
				}

				send(data: string): void {
					this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
				}

				open(): void {
					this.readyState = SyncDeliverRelayWebSocket.OPEN;
					this.dispatchEvent(new Event("open"));
				}

				emitMessage(payload: Record<string, unknown>): void {
					this.dispatchEvent(
						new MessageEvent("message", { data: JSON.stringify(payload) }),
					);
				}

				close(): void {
					this.readyState = SyncDeliverRelayWebSocket.CLOSED;
					this.dispatchEvent(new CloseEvent("close"));
				}
			}

			vi.stubGlobal(
				"WebSocket",
				SyncDeliverRelayWebSocket as unknown as typeof WebSocket,
			);
			let capturedTransport: WssRelayTransport | null = null;
			const origConnect = WssRelayTransport.prototype.connect;
			const connectSpy = vi
				.spyOn(WssRelayTransport.prototype, "connect")
				.mockImplementation(function (this: WssRelayTransport, ...args) {
					capturedTransport = this;
					return origConnect.apply(this, args);
				});

			try {
				const controller = new AbortController();
				const connectPromise = connectToAccountBridge({
					relayUrl: "wss://api.naia.land/relay",
					bridgeId: "br_acct_a_race",
					accountToken: "tok_acct_a_race",
					signal: controller.signal,
					webSocketFactory: (url) =>
						new SyncDeliverRelayWebSocket(url) as unknown as WebSocket,
				});

				await waitFor(() => {
					expect(SyncDeliverRelayWebSocket.instances.length).toBe(1);
				});
				const ws = SyncDeliverRelayWebSocket.instances[0]!;
				ws.open();

				await waitFor(() => {
					expect(
						ws.sentFrames.some(
							(f) => f.type === "client_pair" && f.bridgeId === "br_acct_a_race",
						),
					).toBe(true);
				});

				// Deliver pairing success synchronously, then abort in the SAME tick
				// before connectToAccountBridge's awaiting continuation executes.
				ws.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "acct-a-token",
					expiresAt: Date.now() + 60_000,
				});
				controller.abort();

				const res = await connectPromise;
				expect(res).toEqual({ ok: false, error: "aborted" });
				expect(capturedTransport).not.toBeNull();
				expect(capturedTransport!.getBearerToken()).toBeNull();
				expect(loadLocalBridgeConfig().bridgeId).not.toBe("br_acct_a_race");
				expect(getLocalBridgeToken()).toBeFalsy();

				// Direct WssRelayTransport check: post-connect abort rejects without sending client_pair
				// and autoSetBearerToken: false leaves bearerToken null even on non-aborted success.
				const postConnectCtrl = new AbortController();
				const directTransport = new WssRelayTransport({
					relayUrl: "wss://api.naia.land/relay",
					bridgeId: "br_direct_post_abort",
					autoReconnect: false,
					webSocketFactory: (url) =>
						new SyncDeliverRelayWebSocket(url) as unknown as WebSocket,
				});
				const postAbortPromise = directTransport.pairWithAccountToken({
					accountToken: "tok_direct",
					signal: postConnectCtrl.signal,
				});
				await waitFor(() => {
					expect(SyncDeliverRelayWebSocket.instances.length).toBe(2);
				});
				const ws2 = SyncDeliverRelayWebSocket.instances[1]!;
				postConnectCtrl.abort();
				ws2.open();
				await expect(postAbortPromise).rejects.toMatchObject({
					name: "WssRelayTransportError",
					code: "aborted",
				});
				expect(ws2.sentFrames.some((f) => f.type === "client_pair")).toBe(false);
				expect(directTransport.getBearerToken()).toBeNull();

				// autoSetBearerToken: false does not mutate bearerToken on success
				const noAutoPromise = directTransport.pairWithAccountToken({
					accountToken: "tok_direct_no_auto",
					autoSetBearerToken: false,
				});
				await waitFor(() => {
					expect(ws2.sentFrames.some((f) => f.type === "client_pair")).toBe(true);
				});
				ws2.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "non-auto-token",
					expiresAt: Date.now() + 60_000,
				});
				const noAutoRes = await noAutoPromise;
				expect(noAutoRes).toMatchObject({ ok: true, token: "non-auto-token" });
				expect(directTransport.getBearerToken()).toBeNull();
				directTransport.close();
			} finally {
				connectSpy.mockRestore();
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("aborts in-flight manual pairing on account switch so Account A is never persisted, bound, or restored (Astra B1)", async () => {
			await setLocale("en");
			let resolvePairA: ((res: Response) => void) | null = null;
			let pairSignalA: AbortSignal | null | undefined;
			const bindCalls: string[] = [];

			const fetchMock = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					if (url.endsWith("/v1/pair/exchange")) {
						pairSignalA = init?.signal;
						return await new Promise<Response>((resolve) => {
							resolvePairA = resolve;
						});
					}
					if (url.endsWith("/v1/account/bind")) {
						bindCalls.push(String(init?.body ?? ""));
						return new Response(JSON.stringify({ ok: true, bound: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				},
			) as unknown as typeof fetch;

			const discoveryFetch = vi.fn(
				async (_input: RequestInfo | URL, init?: RequestInit) => {
					const auth = new Headers(init?.headers).get("authorization") ?? "";
					if (auth.includes("acct_a_b1")) {
						return new Response(
							JSON.stringify({
								ok: true,
								accountId: "acct_a",
								masterBridgeId: "br_acct_a_b1",
								masterEpoch: 1,
								leaseUntil: Date.now() + 60_000,
								relayUrl: "wss://api.naia.land/relay",
								bridges: [
									{
										bridgeId: "br_acct_a_b1",
										deviceName: "Account A Workstation",
										platform: "linux",
										role: "master",
										online: true,
									},
								],
							}),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					}
					// Account B has no bridges (404 clears both lists)
					return new Response(JSON.stringify({ error: "not_found" }), {
						status: 404,
						headers: { "Content-Type": "application/json" },
					});
				},
			) as unknown as typeof fetch;

			const discoveryClient = new AccountMasterDiscoveryClient({
				fetchImpl: discoveryFetch,
				defaultBaseUrl: "https://api-dev.naia.land",
			});
			const onBridgeActivated = vi.fn();

			const { rerender } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_a_b1"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					onBridgeActivated={onBridgeActivated}
				/>,
			);

			// Wait for Account A's bridge to appear in both lists
			await screen.findByTestId("account-bridge-item-br_acct_a_b1");
			await screen.findByTestId("master-account-bridge-br_acct_a_b1");

			// Switch to HTTP mode and start manual pairing while on Account A
			fireEvent.change(screen.getByTestId("local-bridge-transport-mode"), {
				target: { value: "http" },
			});
			fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
				target: { value: "123456" },
			});
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				expect(resolvePairA).not.toBeNull();
			});
			expect(pairSignalA).toBeDefined();
			expect(pairSignalA?.aborted).toBe(false);

			// Switch to Account B while Account A's manual pairing is still in flight
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock}
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_b_b1"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					onBridgeActivated={onBridgeActivated}
				/>,
			);

			// Manual pair signal must be aborted immediately on account switch
			expect(pairSignalA?.aborted).toBe(true);

			// Account B's 404 clears both lists
			await waitFor(() => {
				expect(
					screen.queryByTestId("account-bridge-item-br_acct_a_b1"),
				).toBeNull();
				expect(
					screen.queryByTestId("master-account-bridge-br_acct_a_b1"),
				).toBeNull();
			});

			// Now Account A's late pairing HTTP response resolves anyway
			resolvePairA!(
				new Response(
					JSON.stringify({
						token: "tok_stale_account_a_pair",
						tokenId: "tid_stale_a",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			await new Promise((resolve) => setTimeout(resolve, 40));

			// Assert Account A was NOT persisted, NOT bound, NOT activated, and NOT shown
			expect(getLocalBridgeToken()).toBeFalsy();
			expect(bindCalls).toHaveLength(0);
			expect(onBridgeActivated).not.toHaveBeenCalled();
			expect(
				screen.queryByTestId("account-bridge-item-br_acct_a_b1"),
			).toBeNull();
			expect(
				screen.queryByTestId("master-account-bridge-br_acct_a_b1"),
			).toBeNull();
		});

		it("passes AbortSignal to promotePcAsMaster and aborts immediately on logout (Astra B2)", async () => {
			await setLocale("en");
			let promoteSignal: AbortSignal | undefined;
			let resolvePromote: ((snap: AccountMasterSnapshot) => void) | null = null;

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => ({
					masterBridgeId: "br_pc_1",
					masterEpoch: 2,
					relayUrl: "wss://api.naia.land/relay",
					bridges: [
						{
							bridgeId: "br_pc_1",
							deviceName: "PC One",
							platform: "linux",
							role: "master" as const,
							online: true,
						},
						{
							bridgeId: "br_pc_2",
							deviceName: "PC Two",
							platform: "win32",
							role: "standby" as const,
							online: true,
						},
					],
				})),
				promotePcAsMaster: vi.fn(
					async (params: { signal?: AbortSignal }) => {
						promoteSignal = params.signal;
						return await new Promise<AccountMasterSnapshot>((resolve) => {
							resolvePromote = resolve;
						});
					},
				),
			} as unknown as AccountMasterDiscoveryClient;

			const { rerender } = render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_b2_token"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			const promoteBtn = await screen.findByTestId(
				"master-promote-bridge-br_pc_2",
			);
			fireEvent.click(promoteBtn);

			await waitFor(() => {
				expect(discoveryClient.promotePcAsMaster).toHaveBeenCalledTimes(1);
			});
			expect(promoteSignal).toBeDefined();
			expect(promoteSignal?.aborted).toBe(false);

			// Log out while promotion is in flight
			rerender(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride={null}
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			expect(promoteSignal?.aborted).toBe(true);

			// Late resolution after logout must be ignored
			(resolvePromote as ((snap: AccountMasterSnapshot) => void) | null)?.({
				accountId: "acct_b2",
				masterBridgeId: "br_pc_2",
				masterEpoch: 3,
				leaseUntil: Date.now() + 60_000,
				relayUrl: "wss://api.naia.land/relay",
				bridges: [
					{
						bridgeId: "br_pc_1",
						deviceName: "PC One",
						platform: "linux",
						role: "standby",
						online: true,
					},
					{
						bridgeId: "br_pc_2",
						deviceName: "PC Two",
						platform: "win32",
						role: "master",
						online: true,
					},
				],
			});
			await new Promise((resolve) => setTimeout(resolve, 30));
			expect(screen.queryByTestId("master-account-bridge-br_pc_2")).toBeNull();
		});

		it("rejects stale Master promotion with lower masterEpoch after newer discovery refresh (Astra B3)", async () => {
			await setLocale("en");
			let fetchCount = 0;
			let resolvePromote: ((snap: AccountMasterSnapshot) => void) | null = null;

			const makeSnapshot = (
				masterBridgeId: "br_pc_1" | "br_pc_2",
				masterEpoch: number,
			): AccountMasterSnapshot => ({
				accountId: "acct_b3",
				masterBridgeId,
				masterEpoch,
				leaseUntil: Date.now() + 60_000,
				relayUrl: "wss://api.naia.land/relay",
				bridges: [
					{
						bridgeId: "br_pc_1",
						deviceName: "PC One",
						platform: "linux",
						role: masterBridgeId === "br_pc_1" ? "master" : "standby",
						online: true,
					},
					{
						bridgeId: "br_pc_2",
						deviceName: "PC Two",
						platform: "win32",
						role: masterBridgeId === "br_pc_2" ? "master" : "standby",
						online: true,
					},
				],
			});

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					fetchCount += 1;
					// 1st discovery -> epoch 2 (br_pc_1); 2nd refresh -> epoch 4 (br_pc_1)
					return fetchCount === 1
						? makeSnapshot("br_pc_1", 2)
						: makeSnapshot("br_pc_1", 4);
				}),
				promotePcAsMaster: vi.fn(async () => {
					return await new Promise<AccountMasterSnapshot>((resolve) => {
						resolvePromote = resolve;
					});
				}),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_b3_token"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			// Initial discovery resolves epoch 2 (br_pc_1 is Master)
			await waitFor(() => {
				expect(
					screen
						.getByTestId("master-account-bridge-role-br_pc_1")
						.getAttribute("data-role"),
				).toBe("master");
			});
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_pc_1");

			// Start Master promotion for br_pc_2
			fireEvent.click(
				await screen.findByTestId("master-promote-bridge-br_pc_2"),
			);
			await waitFor(() => {
				expect(resolvePromote).not.toBeNull();
			});

			// Newer refresh resolves epoch 4 (br_pc_1 is still Master)
			fireEvent.click(screen.getByTestId("account-bridge-refresh-btn"));
			await waitFor(() => {
				expect(fetchCount).toBe(2);
			});

			// Now older promotion resolves with lower masterEpoch 3 (br_pc_2)
			resolvePromote!(makeSnapshot("br_pc_2", 3));
			await new Promise((resolve) => setTimeout(resolve, 40));

			// Assert BOTH lists stay at epoch 4 (br_pc_1) and persisted bridge stays br_pc_1
			expect(
				screen
					.getByTestId("master-account-bridge-role-br_pc_1")
					.getAttribute("data-role"),
			).toBe("master");
			expect(
				screen
					.getByTestId("master-account-bridge-role-br_pc_2")
					.getAttribute("data-role"),
			).toBe("standby");
			expect(
				screen
					.getByTestId("account-bridge-item-br_pc_1")
					.getAttribute("aria-checked"),
			).toBe("true");
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_pc_1");
		});

		it("applies overflow wrapping on Quick Connect device names (N1) and data-pii-exclude on Master list <li> rows (N2)", async () => {
			await setLocale("en");
			const longName = "A".repeat(110);
			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => ({
					masterBridgeId: "br_wrap_1",
					masterEpoch: 1,
					relayUrl: "wss://api.naia.land/relay",
					bridges: [
						{
							bridgeId: "br_wrap_1",
							deviceName: longName,
							platform: "linux",
							role: "master" as const,
							online: true,
						},
						{
							bridgeId: "br_wrap_2",
							deviceName: "Private Standby Laptop",
							platform: "macos",
							role: "standby" as const,
							online: true,
						},
					],
				})),
				promotePcAsMaster: vi.fn(),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_n1_n2_token"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			// N1: Quick Connect radio button & device-name span wrapping styles
			const radioBtn = await screen.findByTestId(
				"account-bridge-item-br_wrap_1",
			);
			expect(radioBtn.style.maxWidth).toBe("100%");
			expect(radioBtn.style.overflow).toBe("hidden");
			const nameSpan = radioBtn.querySelector("span") as HTMLElement;
			expect(nameSpan).not.toBeNull();
			expect(nameSpan.style.minWidth).toMatch(/^0(px)?$/);
			expect(nameSpan.style.overflowWrap).toBe("anywhere");
			expect(nameSpan.style.wordBreak).toBe("break-word");

			// N2: Account bridge list <li> row has data-pii-exclude="true" and resolveElementLabel(li) === ""
			const accountLi = await screen.findByTestId(
				"master-account-bridge-br_wrap_2",
			);
			expect(accountLi.getAttribute("data-pii-exclude")).toBe("true");
			expect(resolveElementLabel(accountLi)).toBe("");
			const promoteActionBtn = screen.getByTestId(
				"master-promote-bridge-br_wrap_2",
			);
			expect(promoteActionBtn.getAttribute("data-track-id")).toBe(
				"web.master-bridge-sync.promote-bridge",
			);

			// N2: Paired devices list <li> row also has data-pii-exclude="true" and resolveElementLabel(li) === ""
			const memMap = new Map<string, string>();
			const memStorage = {
				getItem: (key: string) => memMap.get(key) ?? null,
				setItem: (key: string, value: string) => {
					memMap.set(key, value);
				},
				removeItem: (key: string) => {
					memMap.delete(key);
				},
			};
			const transport: MasterBridgeRpcTransport = {
				async request(
					req: MasterBridgeRpcRequest,
				): Promise<MasterBridgeRpcResponse> {
					if (req.method === "GET" && req.path === "/v1/master-state/devices") {
						return {
							status: 200,
							body: {
								devices: [
									{
										tokenId: "tok_n2_device_1",
										deviceName: "Alice Personal Phone",
										platform: "ios",
										lastSeenAt: "2026-12-29T10:00:00.000Z",
										revoked: false,
									},
								],
							},
						};
					}
					return { status: 404, body: { error: "not_found" } };
				},
			};
			const syncClient = new MasterBridgeSyncClient({
				transport,
				bridgeId: "br_wrap_1",
				deviceId: "dev-pc-1",
				cache: new MasterStateLocalCache(memStorage),
			});

			render(
				<MasterBridgeSyncPanel
					paired={true}
					syncClient={syncClient}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
				/>,
			);

			const pairedLi = await screen.findByTestId(
				"master-sync-device-tok_n2_device_1",
			);
			expect(pairedLi.getAttribute("data-pii-exclude")).toBe("true");
			expect(resolveElementLabel(pairedLi)).toBe("");
			const revokeBtn = screen.getByTestId(
				"master-sync-revoke-tok_n2_device_1",
			);
			expect(revokeBtn.getAttribute("data-track-id")).toBe(
				"web.master-bridge-sync.revoke-device",
			);
		});

		it("rejects stale embedded Master promotion after a newer 404 refresh clears both lists (r1 Fix1 #2)", async () => {
			await setLocale("en");
			let fetchCount = 0;
			let resolvePromote: ((snap: AccountMasterSnapshot) => void) | null = null;

			const makeSnapshot = (
				masterBridgeId: "br_pc_1" | "br_pc_2",
				masterEpoch: number,
			): AccountMasterSnapshot => ({
				accountId: "acct_r1_fix1_2",
				masterBridgeId,
				masterEpoch,
				leaseUntil: Date.now() + 60_000,
				relayUrl: "wss://api.naia.land/relay",
				bridges: [
					{
						bridgeId: "br_pc_1",
						deviceName: "PC One",
						platform: "linux",
						role: masterBridgeId === "br_pc_1" ? "master" : "standby",
						online: true,
					},
					{
						bridgeId: "br_pc_2",
						deviceName: "PC Two",
						platform: "win32",
						role: masterBridgeId === "br_pc_2" ? "master" : "standby",
						online: true,
					},
				],
			});

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					fetchCount += 1;
					if (fetchCount === 1) {
						return makeSnapshot("br_pc_1", 2);
					}
					throw new AccountMasterDiscoveryError("not_found", "No bridges", { status: 404 });
				}),
				promotePcAsMaster: vi.fn(async () => {
					return await new Promise<AccountMasterSnapshot>((resolve) => {
						resolvePromote = resolve;
					});
				}),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_r1_fix1_2_token"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			// Initial discovery resolves at epoch 2 (br_pc_1, br_pc_2)
			await waitFor(() => {
				expect(
					screen.getByTestId("account-bridge-item-br_pc_1"),
				).toBeDefined();
				expect(
					screen.getByTestId("master-account-bridge-br_pc_2"),
				).toBeDefined();
			});

			// Click embedded Master promotion for br_pc_2 (held pending)
			fireEvent.click(
				await screen.findByTestId("master-promote-bridge-br_pc_2"),
			);
			await waitFor(() => {
				expect(resolvePromote).not.toBeNull();
			});

			// Newer refresh runs and returns 404 not_found, clearing both lists
			fireEvent.click(screen.getByTestId("account-bridge-refresh-btn"));
			await waitFor(() => {
				expect(fetchCount).toBe(2);
				expect(screen.queryByTestId("account-bridge-item-br_pc_1")).toBeNull();
				expect(screen.queryByTestId("account-bridge-item-br_pc_2")).toBeNull();
				expect(
					screen.queryByTestId("master-account-bridge-br_pc_1"),
				).toBeNull();
				expect(
					screen.queryByTestId("master-account-bridge-br_pc_2"),
				).toBeNull();
			});

			// Clear persisted config so we can strictly assert the stale promotion persists nothing
			localStorage.removeItem("naia-local-bridge-config");

			// Older promotion resolves with epoch 3 (br_pc_2)
			resolvePromote!(makeSnapshot("br_pc_2", 3));
			await new Promise((resolve) => setTimeout(resolve, 40));

			// Assert BOTH lists remain empty and NO master route/bridgeId is persisted
			expect(screen.queryByTestId("account-bridge-item-br_pc_1")).toBeNull();
			expect(screen.queryByTestId("account-bridge-item-br_pc_2")).toBeNull();
			expect(screen.queryByTestId("master-account-bridge-br_pc_1")).toBeNull();
			expect(screen.queryByTestId("master-account-bridge-br_pc_2")).toBeNull();
			expect(loadLocalBridgeConfig().bridgeId).toBeUndefined();
		});

		it("aborts in-flight fire-and-forget bindLocalBridgeAccount on logout/account switch and suppresses refresh (r1 Fix1 #3)", async () => {
			await setLocale("en");
			let bindSignal: AbortSignal | undefined;
			let resolveBind: ((res: Response) => void) | null = null;
			let fetchAccountCalls = 0;

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					fetchAccountCalls += 1;
					throw new AccountMasterDiscoveryError("not_found", "No bridges", { status: 404 });
				}),
				promotePcAsMaster: vi.fn(),
			} as unknown as AccountMasterDiscoveryClient;

			const fetchImpl = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					if (url.endsWith("/v1/pair/exchange")) {
						return new Response(
							JSON.stringify({ token: "tok_pair_ok", tokenId: "tid_1" }),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					}
					if (url.endsWith("/v1/account/bind")) {
						bindSignal = init?.signal ?? undefined;
						return await new Promise<Response>((resolve) => {
							resolveBind = resolve;
						});
					}
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				},
			) as unknown as typeof fetch;

			const { rerender } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchImpl}
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_bind_a"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			await waitFor(() => {
				expect(fetchAccountCalls).toBe(1);
			});

			// Open manual pairing section and complete pairing to trigger bindLocalBridgeAccount
			const manualToggle = screen.queryByTestId("local-bridge-manual-toggle");
			if (manualToggle) {
				fireEvent.click(manualToggle);
			}
			const codeInput = await screen.findByTestId("local-bridge-pair-code");
			fireEvent.change(codeInput, { target: { value: "654321" } });
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				expect(resolveBind).not.toBeNull();
			});
			expect(bindSignal).toBeDefined();
			expect(bindSignal?.aborted).toBe(false);

			// User logs out while /v1/account/bind is still in flight
			rerender(
				<LocalBridgeSettingsSection
					fetchImpl={fetchImpl}
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride={null}
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			expect(bindSignal?.aborted).toBe(true);
			const callsAfterLogout = fetchAccountCalls;

			// Resolving the aborted bind response later must NOT trigger refreshAccountBridges()
			resolveBind!(
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 40));
			expect(fetchAccountCalls).toBe(callsAfterLogout);
		});

		it("aborts in-flight fire-and-forget bindLocalBridgeAccount on unmount (r1 Fix1 #3)", async () => {
			await setLocale("en");
			let bindSignal: AbortSignal | undefined;
			let resolveBind: ((res: Response) => void) | null = null;

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					throw new AccountMasterDiscoveryError("not_found", "No bridges", { status: 404 });
				}),
				promotePcAsMaster: vi.fn(),
			} as unknown as AccountMasterDiscoveryClient;

			const fetchImpl = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					if (url.endsWith("/v1/pair/exchange")) {
						return new Response(
							JSON.stringify({ token: "tok_pair_unmount", tokenId: "tid_2" }),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					}
					if (url.endsWith("/v1/account/bind")) {
						bindSignal = init?.signal ?? undefined;
						return await new Promise<Response>((resolve) => {
							resolveBind = resolve;
						});
					}
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				},
			) as unknown as typeof fetch;

			const { unmount } = render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchImpl}
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="acct_bind_unmount"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			const manualToggle = screen.queryByTestId("local-bridge-manual-toggle");
			if (manualToggle) {
				fireEvent.click(manualToggle);
			}
			const codeInput = await screen.findByTestId("local-bridge-pair-code");
			fireEvent.change(codeInput, { target: { value: "987654" } });
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				expect(resolveBind).not.toBeNull();
			});
			expect(bindSignal).toBeDefined();
			expect(bindSignal?.aborted).toBe(false);

			// Unmount while /v1/account/bind is still in flight
			unmount();
			expect(bindSignal?.aborted).toBe(true);

			resolveBind!(
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
	});

	describe("Round 9 peer-review fixes (B3.1–B3.3, N1)", () => {
		class R9FakeRelayWebSocket extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;
			static instances: R9FakeRelayWebSocket[] = [];

			readonly url: string;
			readyState = R9FakeRelayWebSocket.CONNECTING;
			sentFrames: Array<Record<string, unknown>> = [];
			onopen: ((ev: Event) => void) | null = null;
			onmessage: ((ev: MessageEvent) => void) | null = null;
			onerror: ((ev: Event) => void) | null = null;
			onclose: ((ev: CloseEvent) => void) | null = null;

			constructor(url: string) {
				super();
				this.url = url;
				R9FakeRelayWebSocket.instances.push(this);
			}

			send(data: string): void {
				this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
			}

			open(): void {
				this.readyState = R9FakeRelayWebSocket.OPEN;
				const ev = new Event("open");
				this.onopen?.(ev);
				this.dispatchEvent(ev);
			}

			emitMessage(payload: Record<string, unknown>): void {
				const ev = new MessageEvent("message", {
					data: JSON.stringify(payload),
				});
				this.onmessage?.(ev);
				this.dispatchEvent(ev);
			}

			close(): void {
				this.readyState = R9FakeRelayWebSocket.CLOSED;
				const ev = new CloseEvent("close");
				this.onclose?.(ev);
				this.dispatchEvent(ev);
			}
		}

		const makeTwoDeviceSnapshot = (
			masterBridgeId: "br_a" | "br_b",
			masterEpoch: number,
		): AccountMasterSnapshot => ({
			accountId: "acct_r9",
			masterBridgeId,
			masterEpoch,
			leaseUntil: Date.now() + 60_000,
			relayUrl: "wss://api.naia.land/relay",
			bridges: [
				{
					bridgeId: "br_a",
					deviceName: "Device A",
					platform: "linux",
					role: masterBridgeId === "br_a" ? "master" : "standby",
					online: true,
				},
				{
					bridgeId: "br_b",
					deviceName: "Device B",
					platform: "win32",
					role: masterBridgeId === "br_b" ? "master" : "standby",
					online: true,
				},
			],
		});

		const makeThreeDeviceSnapshot = (
			masterBridgeId: "br_a" | "br_b" | "br_c",
			masterEpoch: number,
		): AccountMasterSnapshot => ({
			accountId: "acct_r9_3dev",
			masterBridgeId,
			masterEpoch,
			leaseUntil: Date.now() + 60_000,
			relayUrl: "wss://api.naia.land/relay",
			bridges: [
				{
					bridgeId: "br_a",
					deviceName: "Device A",
					platform: "linux",
					role: masterBridgeId === "br_a" ? "master" : "standby",
					online: true,
				},
				{
					bridgeId: "br_b",
					deviceName: "Device B",
					platform: "win32",
					role: masterBridgeId === "br_b" ? "master" : "standby",
					online: true,
				},
				{
					bridgeId: "br_c",
					deviceName: "Device C",
					platform: "macos",
					role: masterBridgeId === "br_c" ? "master" : "standby",
					online: true,
				},
			],
		});

		it("B3.1 Case A: fences pending Quick Connect pairing when newer discovery promotes A (epoch 4)", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			const onBridgeActivated = vi.fn();

			try {
				let fetchCount = 0;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => {
						fetchCount += 1;
						if (fetchCount === 1) {
							return makeTwoDeviceSnapshot("br_a", 2);
						}
						return makeTwoDeviceSnapshot("br_a", 4);
					}),
					promotePcAsMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_b", 3),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_b31a"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						onBridgeActivated={onBridgeActivated}
					/>,
				);

				await screen.findByTestId("account-bridge-item-br_b");
				fireEvent.click(screen.getByTestId("account-bridge-item-br_b"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));

				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsB = R9FakeRelayWebSocket.instances[0]!;
				wsB.open();
				await waitFor(() => {
					expect(
						wsB.sentFrames.some(
							(f) => f.type === "client_pair" && f.bridgeId === "br_b",
						),
					).toBe(true);
				});

				// Refresh returns A (epoch 4) while B's WSS pairing is still pending
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_a")
							.getAttribute("data-role"),
					).toBe("master");
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_a");
				});

				// Delayed pairing response for B arrives after A (epoch 4) was accepted
				wsB.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "stale_token_for_b",
					expiresAt: Date.now() + 60_000,
				});
				await new Promise((r) => setTimeout(r, 40));

				expect(
					screen
						.getByTestId("master-account-bridge-role-br_a")
						.getAttribute("data-role"),
				).toBe("master");
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_a");
				expect(getLocalBridgeToken()).toBeFalsy();
				expect(onBridgeActivated).not.toHaveBeenCalled();
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("B3.1 Case B: fences pending Quick Connect pairing when newer refresh returns 404 clearing lists", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			const onBridgeActivated = vi.fn();

			try {
				let fetchCount = 0;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => {
						fetchCount += 1;
						if (fetchCount === 1) {
							return makeTwoDeviceSnapshot("br_a", 2);
						}
						throw new AccountMasterDiscoveryError("not_found", "No bridges", {
							status: 404,
						});
					}),
					promotePcAsMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_b", 3),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_b31b"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						onBridgeActivated={onBridgeActivated}
					/>,
				);

				await screen.findByTestId("account-bridge-item-br_b");
				fireEvent.click(screen.getByTestId("account-bridge-item-br_b"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));

				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsB = R9FakeRelayWebSocket.instances[0]!;
				wsB.open();
				await waitFor(() => {
					expect(
						wsB.sentFrames.some(
							(f) => f.type === "client_pair" && f.bridgeId === "br_b",
						),
					).toBe(true);
				});

				// Refresh returns 404 clearing both lists while B's pairing is pending
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(screen.queryByTestId("account-bridge-item-br_a")).toBeNull();
					expect(screen.queryByTestId("account-bridge-item-br_b")).toBeNull();
					expect(screen.queryByTestId("master-account-bridge-br_a")).toBeNull();
					expect(screen.queryByTestId("master-account-bridge-br_b")).toBeNull();
				});

				// Delayed pairing response for B resolves
				wsB.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "stale_token_after_404",
					expiresAt: Date.now() + 60_000,
				});
				await new Promise((r) => setTimeout(r, 40));

				expect(screen.queryByTestId("account-bridge-item-br_b")).toBeNull();
				expect(screen.queryByTestId("master-account-bridge-br_b")).toBeNull();
				expect(getLocalBridgeToken()).toBeFalsy();
				expect(onBridgeActivated).not.toHaveBeenCalled();
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("B3.2 Order 1: Master-panel B superseded by Quick Connect C (serialized: POST C waits until POST B finishes)", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			const onBridgeActivated = vi.fn();

			try {
				let resolvePromoteB: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				let resolvePromoteC: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				const dispatchedOrder: string[] = [];

				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeThreeDeviceSnapshot("br_a", 2),
					),
					promotePcAsMaster: vi.fn(
						async (opts: { bridgeId: string }) => {
							dispatchedOrder.push(opts.bridgeId);
							return await new Promise<AccountMasterSnapshot>((resolve) => {
								if (opts.bridgeId === "br_b") resolvePromoteB = resolve;
								if (opts.bridgeId === "br_c") resolvePromoteC = resolve;
							});
						},
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_b32_o1"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						onBridgeActivated={onBridgeActivated}
					/>,
				);

				await screen.findByTestId("master-promote-bridge-br_b");

				// 1. Start Master-panel promotion of B
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(resolvePromoteB).not.toBeNull();
				});

				// 2. Start Quick Connect promotion of C before B finishes
				fireEvent.click(screen.getByTestId("account-bridge-item-br_c"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await new Promise((r) => setTimeout(r, 30));

				// Strict serialization: POST C must NOT be sent until POST B finishes on the wire
				expect(resolvePromoteC).toBeNull();
				expect(dispatchedOrder).toEqual(["br_b"]);

				// 3. Resolve B at epoch 3 -> POST C now dispatches
				resolvePromoteB!(makeThreeDeviceSnapshot("br_b", 3));
				await waitFor(() => {
					expect(resolvePromoteC).not.toBeNull();
				});
				expect(dispatchedOrder).toEqual(["br_b", "br_c"]);

				// 4. Resolve C at epoch 4 SECOND
				resolvePromoteC!(makeThreeDeviceSnapshot("br_c", 4));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsC = R9FakeRelayWebSocket.instances[0]!;
				wsC.open();
				await waitFor(() => {
					expect(
						wsC.sentFrames.some(
							(f) => f.type === "client_pair" && f.bridgeId === "br_c",
						),
					).toBe(true);
				});
				wsC.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_device_c_o1",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(onBridgeActivated).toHaveBeenCalledTimes(1);
				});

				expect(
					screen
						.getByTestId("master-account-bridge-role-br_c")
						.getAttribute("data-role"),
				).toBe("master");
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_c");
				expect(getLocalBridgeToken()).toBe("tok_device_c_o1");
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("B3.2 Order 2: Master-panel B fails with 503 while Quick Connect C is queued (swallows stale B error, runs C after B settles)", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			const onBridgeActivated = vi.fn();

			try {
				let rejectPromoteB: ((err: Error) => void) | null = null;
				let resolvePromoteC: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				const dispatchedOrder: string[] = [];

				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeThreeDeviceSnapshot("br_a", 2),
					),
					promotePcAsMaster: vi.fn(
						async (opts: { bridgeId: string }) => {
							dispatchedOrder.push(opts.bridgeId);
							return await new Promise<AccountMasterSnapshot>(
								(resolve, reject) => {
									if (opts.bridgeId === "br_b") rejectPromoteB = reject;
									if (opts.bridgeId === "br_c") resolvePromoteC = resolve;
								},
							);
						},
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_b32_o2"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						onBridgeActivated={onBridgeActivated}
					/>,
				);

				await screen.findByTestId("master-promote-bridge-br_b");

				// 1. Start Master-panel promotion of B
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(rejectPromoteB).not.toBeNull();
				});

				// 2. Queue Quick Connect promotion of C while B is in flight
				fireEvent.click(screen.getByTestId("account-bridge-item-br_c"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await new Promise((r) => setTimeout(r, 30));
				expect(resolvePromoteC).toBeNull();
				expect(dispatchedOrder).toEqual(["br_b"]);

				// 3. Reject B with 503 -> stale error swallowed, queued C starts immediately
				rejectPromoteB!(
					new AccountMasterDiscoveryError("http_error", "Unavailable", {
						status: 503,
					}),
				);
				await waitFor(() => {
					expect(resolvePromoteC).not.toBeNull();
				});
				expect(dispatchedOrder).toEqual(["br_b", "br_c"]);

				// 4. Resolve C at epoch 4
				resolvePromoteC!(makeThreeDeviceSnapshot("br_c", 4));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsC = R9FakeRelayWebSocket.instances[0]!;
				wsC.open();
				await waitFor(() => {
					expect(
						wsC.sentFrames.some(
							(f) => f.type === "client_pair" && f.bridgeId === "br_c",
						),
					).toBe(true);
				});
				wsC.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_device_c_o2",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(onBridgeActivated).toHaveBeenCalledTimes(1);
				});

				expect(
					screen
						.getByTestId("master-account-bridge-role-br_c")
						.getAttribute("data-role"),
				).toBe("master");
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_c");
				expect(getLocalBridgeToken()).toBe("tok_device_c_o2");
				expect(screen.queryByTestId("master-promote-error")).toBeNull();
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("B3.2 Order 3: Quick Connect B superseded by Master-panel C (serialized: POST C waits for POST B, Quick Connect B never pairs)", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			const onBridgeActivated = vi.fn();

			try {
				let resolvePromoteB: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				let resolvePromoteC: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				const dispatchedOrder: string[] = [];

				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeThreeDeviceSnapshot("br_a", 2),
					),
					promotePcAsMaster: vi.fn(
						async (opts: { bridgeId: string }) => {
							dispatchedOrder.push(opts.bridgeId);
							return await new Promise<AccountMasterSnapshot>((resolve) => {
								if (opts.bridgeId === "br_b") resolvePromoteB = resolve;
								if (opts.bridgeId === "br_c") resolvePromoteC = resolve;
							});
						},
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_b32_o3"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						onBridgeActivated={onBridgeActivated}
					/>,
				);

				await screen.findByTestId("account-bridge-item-br_b");

				// 1. Start Quick Connect promotion of B
				fireEvent.click(screen.getByTestId("account-bridge-item-br_b"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(resolvePromoteB).not.toBeNull();
				});

				// 2. Start Master-panel promotion of C before B finishes
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_c"));
				await new Promise((r) => setTimeout(r, 30));

				// Strict serialization: POST C must wait for POST B to finish on the wire
				expect(resolvePromoteC).toBeNull();
				expect(dispatchedOrder).toEqual(["br_b"]);

				// 3. Resolve B (epoch 3) -> POST C dispatches, then resolve C (epoch 4)
				resolvePromoteB!(makeThreeDeviceSnapshot("br_b", 3));
				await waitFor(() => {
					expect(resolvePromoteC).not.toBeNull();
				});
				expect(dispatchedOrder).toEqual(["br_b", "br_c"]);

				resolvePromoteC!(makeThreeDeviceSnapshot("br_c", 4));

				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_c")
							.getAttribute("data-role"),
					).toBe("master");
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_c");
				});

				// Quick Connect B must never have opened a pairing socket or activated
				expect(R9FakeRelayWebSocket.instances.length).toBe(0);
				expect(getLocalBridgeToken()).toBeFalsy();
				expect(onBridgeActivated).not.toHaveBeenCalled();
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it.each([
			{
				label: "404 not_found",
				err: new AccountMasterDiscoveryError("not_found", "No bridges", {
					status: 404,
				}),
			},
			{
				label: "503 server error",
				err: new AccountMasterDiscoveryError("http_error", "Unavailable", {
					status: 503,
				}),
			},
		])(
			"B3.3: preserves highestAcceptedMasterEpoch across $label so stale epoch 2 is rejected while epoch 5 is accepted",
			async ({ err }) => {
				await setLocale("en");
				let fetchCount = 0;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => {
						fetchCount += 1;
						if (fetchCount === 1) {
							return makeTwoDeviceSnapshot("br_b", 4);
						}
						if (fetchCount === 2) {
							throw err;
						}
						if (fetchCount === 3) {
							return makeTwoDeviceSnapshot("br_a", 2);
						}
						return makeTwoDeviceSnapshot("br_a", 5);
					}),
					promotePcAsMaster: vi.fn(),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_b33"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				// 1. Initial discovery returns B (epoch 4)
				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_b")
							.getAttribute("data-role"),
					).toBe("master");
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
				});

				// 2. Refresh returns 404/503 clearing both lists
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(fetchCount).toBe(2);
					expect(screen.queryByTestId("account-bridge-item-br_b")).toBeNull();
					expect(screen.queryByTestId("master-account-bridge-br_b")).toBeNull();
				});

				// 3. Subsequent stale response A (epoch 2) arrives -> must be rejected for BOTH UI and route
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(fetchCount).toBe(3);
				});
				await new Promise((r) => setTimeout(r, 30));

				expect(screen.queryByTestId("account-bridge-item-br_a")).toBeNull();
				expect(screen.queryByTestId("master-account-bridge-br_a")).toBeNull();
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");

				// 4. Newer response A (epoch 5) arrives -> accepted for BOTH UI and route
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(fetchCount).toBe(4);
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_a")
							.getAttribute("data-role"),
					).toBe("master");
					expect(
						screen.getByTestId("account-bridge-item-br_a"),
					).toBeDefined();
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_a");
				});
			},
		);

		it.each([
			{
				label: "404 refresh",
				secondFetch: async (): Promise<AccountMasterSnapshot> => {
					throw new AccountMasterDiscoveryError("not_found", "No bridges", {
						status: 404,
					});
				},
			},
			{
				label: "empty masterBridgeId: null snapshot",
				secondFetch: async (): Promise<AccountMasterSnapshot> => ({
					accountId: "acct_r9_n1",
					masterBridgeId: null,
					masterEpoch: 5,
					leaseUntil: Date.now() + 60_000,
					relayUrl: "wss://api.naia.land/relay",
					bridges: [],
				}),
			},
		])(
			"N1: Use Auto Relay does not restore obsolete B route after $label",
			async ({ secondFetch }) => {
				await setLocale("en");
				let fetchCount = 0;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => {
						fetchCount += 1;
						if (fetchCount === 1) {
							return makeTwoDeviceSnapshot("br_b", 4);
						}
						return await secondFetch();
					}),
					promotePcAsMaster: vi.fn(),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r9_n1"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				await waitFor(() => {
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
					expect(loadLocalBridgeConfig().transportMode).toBe("relay");
				});

				// Apply LAN direct URL
				fireEvent.click(screen.getByTestId("master-advanced-lan-toggle"));
				const lanInput = await screen.findByTestId(
					"master-advanced-lan-url-input",
				);
				fireEvent.change(lanInput, {
					target: { value: "http://192.168.1.42:3940" },
				});
				fireEvent.click(screen.getByTestId("master-advanced-lan-apply-btn"));

				await waitFor(() => {
					const cfg = loadLocalBridgeConfig();
					expect(cfg.transportMode).toBe("http");
					expect(cfg.baseUrl).toBe("http://192.168.1.42:3940");
				});

				// Refresh returns 404 or empty masterBridgeId: null snapshot
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(fetchCount).toBe(2);
					expect(screen.queryByTestId("account-bridge-item-br_b")).toBeNull();
				});

				// Click "Use Auto Relay" (master-advanced-lan-clear-btn)
				fireEvent.click(screen.getByTestId("master-advanced-lan-clear-btn"));
				await new Promise((r) => setTimeout(r, 30));

				// Obsolete B relay route must NOT be restored
				const finalCfg = loadLocalBridgeConfig();
				expect(finalCfg.transportMode).toBe("http");
				expect(finalCfg.baseUrl).toBe("http://192.168.1.42:3940");
			},
		);

		it("R10 Blocker #2: intervening lower-epoch Refresh during Promotion never discards higher-epoch Promotion result", async () => {
			await setLocale("en");
			let fetchCount = 0;
			let resolvePromoteB: ((snap: AccountMasterSnapshot) => void) | null = null;
			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					fetchCount += 1;
					// Both initial load and intervening refresh return A (epoch 1)
					return makeTwoDeviceSnapshot("br_a", 1);
				}),
				promotePcAsMaster: vi.fn(
					async () =>
						await new Promise<AccountMasterSnapshot>((resolve) => {
							resolvePromoteB = resolve;
						}),
				),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_r10_b2"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			await waitFor(() => {
				expect(
					screen
						.getByTestId("master-account-bridge-role-br_a")
						.getAttribute("data-role"),
				).toBe("master");
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_a");
			});

			// 1. Start promotion of B
			fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
			await waitFor(() => {
				expect(resolvePromoteB).not.toBeNull();
			});

			// 2. Intervening Refresh returns A (epoch 1) while POST /promote B is in flight
			fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
			await waitFor(() => {
				expect(fetchCount).toBe(2);
			});

			// 3. POST /promote B resolves with B (epoch 2) -> must be ACCEPTED by BOTH panels and saved route
			resolvePromoteB!(makeTwoDeviceSnapshot("br_b", 2));
			await waitFor(() => {
				expect(
					screen
						.getByTestId("master-account-bridge-role-br_b")
						.getAttribute("data-role"),
				).toBe("master");
				expect(screen.getByTestId("account-bridge-item-br_b")).toBeDefined();
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
			});
		});

		it("R10 Blocker #3 Case A: Master switch invalidates tok_A, auto re-pairs Bridge B with fresh tok_B, and sends tok_B on authenticated RPCs", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			class R10RpcRelayWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string"
					) {
						const path = String(frame.path ?? "");
						const token = frame.token;
						if (path === "/health") {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: { ok: true, version: "1.0.0" },
								});
							});
						} else if (path === "/v1/adapters") {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: token === "tok_B" || token === "tok_A" ? 200 : 401,
									headers: { "content-type": "application/json" },
									body:
										token === "tok_B" || token === "tok_A"
											? { adapters: [{ id: "agy", available: true }] }
											: { error: "unauthorized" },
								});
							});
						} else if (path.startsWith("/v1/master-state/snapshot")) {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: token === "tok_B" ? 200 : 401,
									headers: { "content-type": "application/json" },
									body:
										token === "tok_B"
											? {
													protocolVersion: 1,
													schemaVersion: 1,
													stateRev: 2,
													updatedAt: "2026-12-30T00:00:00Z",
													domains: {},
												}
											: { error: "unauthorized" },
								});
							});
						} else if (path.startsWith("/v1/master-state/devices")) {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: token === "tok_B" ? 200 : 401,
									headers: { "content-type": "application/json" },
									body: { devices: [] },
								});
							});
						} else {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: {},
								});
							});
						}
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R10RpcRelayWebSocket as unknown as typeof WebSocket,
			);
			const onBridgeActivated = vi.fn();

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_a", 1),
					),
					promotePcAsMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_b", 2),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r10_b3a"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						onBridgeActivated={onBridgeActivated}
					/>,
				);

				// 1. Quick Connect to Bridge A -> issues tok_A
				await screen.findByTestId("account-bridge-connect-btn");
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsA = R9FakeRelayWebSocket.instances[0]!;
				wsA.open();
				await waitFor(() => {
					expect(
						wsA.sentFrames.some(
							(f) => f.type === "client_pair" && f.bridgeId === "br_a",
						),
					).toBe(true);
				});
				wsA.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_A",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(getLocalBridgeToken()).toBe("tok_A");
				});

				// 2. Promote Bridge B in Master panel -> immediately wipes tok_A & auto re-pairs Bridge B
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(
						R9FakeRelayWebSocket.instances.some((w) =>
							w.url.includes("bridgeId=br_b"),
						),
					).toBe(true);
				});
				// Before Bridge B replies, tok_A must already be cleared and UI must NOT claim PC Connected
				expect(getLocalBridgeToken()).toBeNull();
				expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();

				const wsB = R9FakeRelayWebSocket.instances.find((w) =>
					w.url.includes("bridgeId=br_b"),
				)!;
				wsB.open();
				await waitFor(() => {
					expect(wsB.sentFrames).toContainEqual(
						expect.objectContaining({
							type: "client_pair",
							bridgeId: "br_b",
						}),
					);
				});
				wsB.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_B",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(getLocalBridgeToken()).toBe("tok_B");
					expect(getLocalBridgeTokenTargetKey()).toBe(
						"relay|wss://api.naia.land/relay|br_b",
					);
				});

				// Verify tok_A is NEVER sent on Bridge B's socket, and /v1/adapters + Sync Now use tok_B
				await waitFor(() => {
					expect(
						wsB.sentFrames.some(
							(f) =>
								f.type === "rpc_request" &&
								f.path === "/v1/adapters" &&
								f.token === "tok_B",
						),
					).toBe(true);
				});
				fireEvent.click(screen.getByTestId("master-sync-now-btn"));
				await waitFor(() => {
					expect(
						wsB.sentFrames.some(
							(f) =>
								f.type === "rpc_request" &&
								String(f.path ?? "").startsWith("/v1/master-state/snapshot") &&
								f.token === "tok_B",
						),
					).toBe(true);
				});
				expect(wsB.sentFrames.some((f) => f.token === "tok_A")).toBe(false);
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R10 Blocker #3 Case B: unpairable Bridge B wipes tok_A and stays Disconnected even if /health returns 200", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			class R10HealthOnlyRelayWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string" &&
						frame.path === "/health"
					) {
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { ok: true, version: "1.0.0" },
							});
						});
					} else if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string" &&
						frame.path === "/v1/adapters" &&
						frame.token === "tok_A_only"
					) {
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { adapters: [] },
							});
						});
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R10HealthOnlyRelayWebSocket as unknown as typeof WebSocket,
			);

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_a", 1),
					),
					promotePcAsMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_b", 2),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r10_b3b"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				// 1. Quick Connect to A
				await screen.findByTestId("account-bridge-connect-btn");
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsA = R9FakeRelayWebSocket.instances[0]!;
				wsA.open();
				await waitFor(() => {
					expect(wsA.sentFrames.some((f) => f.type === "client_pair")).toBe(
						true,
					);
				});
				wsA.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_A_only",
					expiresAt: Date.now() + 60_000,
				});
				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
				});

				// 2. Promote B -> auto re-pair with B fails
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(
						R9FakeRelayWebSocket.instances.some((w) =>
							w.url.includes("bridgeId=br_b"),
						),
					).toBe(true);
				});
				const wsB = R9FakeRelayWebSocket.instances.find((w) =>
					w.url.includes("bridgeId=br_b"),
				)!;
				wsB.open();
				await waitFor(() => {
					expect(wsB.sentFrames).toContainEqual(
						expect.objectContaining({
							type: "client_pair",
							bridgeId: "br_b",
						}),
					);
				});
				wsB.emitMessage({
					type: "client_pair_result",
					ok: false,
					errorCode: "account_mismatch",
				});

				await waitFor(() => {
					expect(getLocalBridgeToken()).toBeNull();
					expect(
						screen.getByTestId("local-bridge-disconnected-pill"),
					).toBeDefined();
					expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
				});

				// 3. Click Probe where /health returns 200 -> still Disconnected (NOT PC Connected)
				fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
				await new Promise((r) => setTimeout(r, 40));
				expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
				expect(
					screen.getByTestId("local-bridge-disconnected-pill"),
				).toBeDefined();
				expect(wsB.sentFrames.some((f) => f.token === "tok_A_only")).toBe(
					false,
				);
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R10 Blocker #3 Case C: 401 on /v1/adapters during Probe invalidates pairing and never shows PC Connected", async () => {
			await setLocale("en");
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				}),
			);
			setLocalBridgeToken(
				"tok_revoked_123",
				true,
				getLocalBridgeTargetKey({
					baseUrl: "http://127.0.0.1:3940",
					transportMode: "http",
				}),
			);

			let rejectAdapters = false;
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = typeof input === "string" ? input : input.toString();
				if (url.endsWith("/health")) {
					return new Response(JSON.stringify({ ok: true, version: "1.0.0" }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (url.endsWith("/v1/adapters")) {
					if (rejectAdapters) {
						return new Response(JSON.stringify({ error: "unauthorized" }), {
							status: 401,
							headers: { "Content-Type": "application/json" },
						});
					}
					return new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({}), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}) as unknown as typeof fetch;

			render(<LocalBridgeSettingsSection fetchImpl={fetchMock} />);
			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Now bridge revokes token: /health still returns 200, /v1/adapters returns 401
			rejectAdapters = true;
			fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));

			await waitFor(() => {
				expect(getLocalBridgeToken()).toBeNull();
				expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
				expect(
					screen.getByTestId("local-bridge-disconnected-pill"),
				).toBeDefined();
			});
		});

		it("R10 Non-Blocking #4: clears discovery aria-busy when Refresh is aborted by a Promote that fails with 503", async () => {
			await setLocale("en");
			let fetchCall = 0;
			let rejectPromote: ((err: Error) => void) | null = null;
			const discoveryClient = {
				fetchAccountMaster: vi.fn(
					async (opts?: { signal?: AbortSignal }) => {
						fetchCall += 1;
						if (fetchCall === 1) {
							return makeTwoDeviceSnapshot("br_a", 1);
						}
						// Second call hangs until aborted
						return await new Promise<AccountMasterSnapshot>((_res, rej) => {
							opts?.signal?.addEventListener(
								"abort",
								() => rej(new DOMException("Aborted", "AbortError")),
								{ once: true },
							);
						});
					},
				),
				promotePcAsMaster: vi.fn(
					async () =>
						await new Promise<AccountMasterSnapshot>((_res, rej) => {
							rejectPromote = rej;
						}),
				),
			} as unknown as AccountMasterDiscoveryClient;

			render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_r10_nb4"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
				/>,
			);

			await screen.findByTestId("master-promote-bridge-br_b");

			// 1. Click Refresh -> aria-busy="true"
			const refreshBtn = screen.getByTestId("master-account-refresh-btn");
			fireEvent.click(refreshBtn);
			await waitFor(() => {
				expect(refreshBtn.getAttribute("aria-busy")).toBe("true");
			});

			// 2. Click Promote -> aborts Refresh, then Promote fails with 503
			fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
			await waitFor(() => {
				expect(rejectPromote).not.toBeNull();
			});
			rejectPromote!(
				new AccountMasterDiscoveryError("http_error", "Unavailable", {
					status: 503,
				}),
			);

			await waitFor(() => {
				expect(refreshBtn.getAttribute("aria-busy")).toBe("false");
			});
		});

		it("R10 r1 Blocker #1: invalidates legacy unscoped HTTP token on HTTP -> relay Master switch and triggers auto re-pairing", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			// Seed legacy unscoped HTTP token (storedTokenTarget === null)
			setLocalBridgeToken("legacy-unscoped-http-tok", true);
			setWebChatEngine("local-bridge");
			expect(getLocalBridgeTokenTargetKey()).toBeNull();

			class R10LegacySwitchWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string" &&
						frame.path === "/v1/adapters" &&
						frame.token === "fresh_relay_tok_A"
					) {
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { adapters: [] },
							});
						});
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R10LegacySwitchWebSocket as unknown as typeof WebSocket,
			);

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_a", 1),
					),
					promotePcAsMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_a", 1),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r1_b1"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				// Auto re-pairing must open relay WS for br_a and invalidate legacy token first
				await waitFor(() => {
					expect(
						R9FakeRelayWebSocket.instances.some((w) =>
							w.url.includes("bridgeId=br_a"),
						),
					).toBe(true);
				});
				expect(getLocalBridgeToken()).toBeNull();
				expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();

				const wsA = R9FakeRelayWebSocket.instances.find((w) =>
					w.url.includes("bridgeId=br_a"),
				)!;
				wsA.open();
				await waitFor(() => {
					expect(wsA.sentFrames).toContainEqual(
						expect.objectContaining({
							type: "client_pair",
							bridgeId: "br_a",
						}),
					);
				});
				// Legacy unscoped token must NEVER be sent on the relay socket
				expect(
					wsA.sentFrames.some((f) => f.token === "legacy-unscoped-http-tok"),
				).toBe(false);

				wsA.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "fresh_relay_tok_A",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(getLocalBridgeToken()).toBe("fresh_relay_tok_A");
					expect(getLocalBridgeTokenTargetKey()).toBe(
						"relay|wss://api.naia.land/relay|br_a",
					);
				});
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R10 r1 Blocker #2: does NOT display PC Connected while /v1/adapters is pending or returns 500, and displays it only after /v1/adapters returns 200", async () => {
			await setLocale("en");
			const cfg = loadLocalBridgeConfig();
			setLocalBridgeToken("tok-http-auth-ready", true, getLocalBridgeTargetKey(cfg));

			let resolveInitialAdapters: ((res: Response) => void) | null = null;
			let adaptersCallCount = 0;
			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/health")) {
					return jsonResponse({ ok: true, version: "2.0.0" });
				}
				if (url.endsWith("/v1/adapters")) {
					adaptersCallCount += 1;
					if (adaptersCallCount === 1) {
						return await new Promise<Response>((resolve) => {
							resolveInitialAdapters = resolve;
						});
					}
					if (adaptersCallCount === 2) {
						return jsonResponse({ error: "internal_error" }, 500);
					}
					return jsonResponse({ adapters: [] }, 200);
				}
				return jsonResponse({}, 404);
			});

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			// Wait until initial /v1/adapters is in-flight while /health already resolved 200
			await waitFor(() => {
				expect(resolveInitialAdapters).not.toBeNull();
			});
			expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();

			// Resolve initial /v1/adapters with 500 -> still NOT connected
			resolveInitialAdapters!(jsonResponse({ error: "boom" }, 500));
			await waitFor(() => {
				expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
				expect(
					screen.getByTestId("local-bridge-disconnected-pill"),
				).toBeDefined();
			});

			// Manual Probe where /health is 200 and /v1/adapters is 500 -> still NOT connected
			fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
			await waitFor(() => {
				expect(adaptersCallCount).toBe(2);
			});
			expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();

			// Manual Probe where /health is 200 and /v1/adapters is 200 -> NOW connected
			fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
			await waitFor(() => {
				expect(adaptersCallCount).toBe(3);
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});
		});

		it("R10 r1 Blocker #3: probeLocalBridgeCapabilities and fetchLocalBridgeExecStatus do NOT read or forward Bridge A's token when config points to Bridge B", async () => {
			const baseCfg = loadLocalBridgeConfig();
			const cfgA = {
				...baseCfg,
				transportMode: "relay" as const,
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_a",
			};
			const cfgB = {
				...cfgA,
				bridgeId: "br_b",
			};
			saveLocalBridgeConfig(cfgA);
			setLocalBridgeToken("tok_bridge_A_scoped", true, getLocalBridgeTargetKey(cfgA));
			// Switch active config to Bridge B without re-pairing
			saveLocalBridgeConfig(cfgB);

			const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
			const execStatus = await fetchLocalBridgeExecStatus({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});
			const caps = await probeLocalBridgeCapabilities({
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			expect(execStatus).toBeNull();
			expect(caps).toEqual({ exec: null, llmProviders: [], browser: null });
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("R10 r1 Blocker #4: delayed HTTP 401 from pending manual Probe on Bridge A never invalidates Bridge B's fresh session or leaves Probe permanently disabled", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			let httpHealthCalls = 0;
			let deferNextAdapters = false;
			let resolveOldAdapters401: ((res: Response) => void) | null = null;
			let oldAdapters401Delivered = false;

			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === "http://127.0.0.1:8765/v1/pair/exchange") {
					return jsonResponse(
						{ token: "tok_http_a", tokenId: "tid_http_a" },
						200,
					);
				}
				if (url === "http://127.0.0.1:8765/health") {
					httpHealthCalls += 1;
					return jsonResponse({ ok: true, version: "1.0.0" }, 200);
				}
				if (url === "http://127.0.0.1:8765/v1/adapters") {
					if (!deferNextAdapters) {
						return jsonResponse({ adapters: [] }, 200);
					}
					// Manual Probe's HTTP /v1/adapters stays pending across Master switch
					deferNextAdapters = false;
					const res = await new Promise<Response>((resolve) => {
						resolveOldAdapters401 = resolve;
					});
					oldAdapters401Delivered = true;
					return res;
				}
				return jsonResponse({}, 404);
			});

			class R10RelayBridgeBWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type !== "rpc_request" ||
						typeof frame.requestId !== "string"
					) {
						return;
					}
					if (!this.url.includes("bridgeId=br_b")) return;

					if (frame.path === "/health") {
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { ok: true, version: "1.0.0" },
							});
						});
						return;
					}

					if (frame.path === "/v1/adapters" && frame.token === "tok_b") {
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { adapters: [] },
							});
						});
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R10RelayBridgeBWebSocket as unknown as typeof WebSocket,
			);

			let currentMasterSnap = makeTwoDeviceSnapshot("br_a", 1);

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => currentMasterSnap),
					promotePcAsMaster: vi.fn(async () => {
						currentMasterSnap = makeTwoDeviceSnapshot("br_b", 2);
						return currentMasterSnap;
					}),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r1_b4"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						fetchImpl={fetchMock as unknown as typeof fetch}
					/>,
				);

				// 1. Establish br_a as Account Master (epoch 1) first
				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_a")
							.getAttribute("data-role"),
					).toBe("master");
					expect(
						screen.getByTestId("master-promote-bridge-br_b"),
					).toBeDefined();
				});

				// 2. Switch transport to HTTP (http://127.0.0.1:8765) and pair with a 6-digit code
				fireEvent.change(screen.getByTestId("local-bridge-transport-mode"), {
					target: { value: "http" },
				});
				fireEvent.change(screen.getByTestId("local-bridge-url"), {
					target: { value: "http://127.0.0.1:8765" },
				});
				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "123456" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(getLocalBridgeToken()).toBe("tok_http_a");
					expect(
						(screen.getByTestId("local-bridge-probe-btn") as HTMLButtonElement)
							.disabled,
					).toBe(false);
				});

				// 3. Click manual Probe -> /health resolves 200 while /v1/adapters stays pending
				deferNextAdapters = true;
				const healthBeforeManualProbe = httpHealthCalls;
				fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
				await waitFor(() => {
					expect(httpHealthCalls).toBeGreaterThan(healthBeforeManualProbe);
					expect(resolveOldAdapters401).not.toBeNull();
					expect(
						(screen.getByTestId("local-bridge-probe-btn") as HTMLButtonElement)
							.disabled,
					).toBe(true);
				});

				// 4. Trigger a real br_a (epoch 1) -> br_b (epoch 2) Master transition via Promote button
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_b")
							.getAttribute("data-role"),
					).toBe("master");
					expect(
						R9FakeRelayWebSocket.instances.some((w) =>
							w.url.includes("bridgeId=br_b"),
						),
					).toBe(true);
					// cancelPendingProbe() must immediately clear busy so Probe is NOT stuck disabled
					expect(
						(screen.getByTestId("local-bridge-probe-btn") as HTMLButtonElement)
							.disabled,
					).toBe(false);
				});

				const wsB = R9FakeRelayWebSocket.instances.find((w) =>
					w.url.includes("bridgeId=br_b"),
				)!;
				wsB.open();
				await waitFor(() => {
					expect(wsB.sentFrames).toContainEqual(
						expect.objectContaining({
							type: "client_pair",
							bridgeId: "br_b",
						}),
					);
				});
				wsB.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_b",
					expiresAt: Date.now() + 60_000,
				});
				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(getLocalBridgeToken()).toBe("tok_b");
					expect(getLocalBridgeTokenTargetKey()).toBe(
						"relay|wss://api.naia.land/relay|br_b",
					);
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
				});

				// 5. NOW deliver a REAL HTTP 401 to the still-pending old manual Probe AFTER Bridge B paired
				expect(oldAdapters401Delivered).toBe(false);
				resolveOldAdapters401!(
					new Response(JSON.stringify({ error: "unauthorized" }), {
						status: 401,
						headers: { "content-type": "application/json" },
					}),
				);
				await new Promise((r) => setTimeout(r, 40));

				// 6. Verify HTTP 401 was actually delivered, Bridge B's session stayed intact, and Probe is enabled
				expect(oldAdapters401Delivered).toBe(true);
				expect(getLocalBridgeToken()).toBe("tok_b");
				expect(getLocalBridgeTokenTargetKey()).toBe(
					"relay|wss://api.naia.land/relay|br_b",
				);
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
				expect(
					(screen.getByTestId("local-bridge-probe-btn") as HTMLButtonElement)
						.disabled,
				).toBe(false);
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R11 B1: reconciles UI and saved route to superseded committed Master B when queued Quick Connect C fails with 503", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);

			try {
				let resolvePromoteB: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				let rejectPromoteC: ((err: Error) => void) | null = null;

				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeThreeDeviceSnapshot("br_a", 1),
					),
					promotePcAsMaster: vi.fn(
						async (opts: { bridgeId: string }) =>
							await new Promise<AccountMasterSnapshot>((resolve, reject) => {
								if (opts.bridgeId === "br_b") resolvePromoteB = resolve;
								if (opts.bridgeId === "br_c") rejectPromoteC = reject;
							}),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r11_b1"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_a")
							.getAttribute("data-role"),
					).toBe("master");
				});

				// 1. Start Master-panel promotion of B
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(resolvePromoteB).not.toBeNull();
				});

				// 2. Queue Quick Connect C while B is in flight
				fireEvent.click(screen.getByTestId("account-bridge-item-br_c"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));

				// 3. B commits on the relay (epoch 2), then queued C starts and fails with 503
				resolvePromoteB!(makeThreeDeviceSnapshot("br_b", 2));
				await waitFor(() => {
					expect(rejectPromoteC).not.toBeNull();
				});
				rejectPromoteC!(
					new AccountMasterDiscoveryError("http_error", "Service Unavailable", {
						status: 503,
					}),
				);

				// 4. UI and saved route must reconcile to B (actual committed Master), while C error is shown
				await waitFor(() => {
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_b")
							.getAttribute("data-role"),
					).toBe("master");
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
					expect(
						screen.getByTestId("account-bridge-connect-error").textContent,
					).toContain("Service Unavailable");
				});
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R11 B2: Quick Connect proceeds to pair and reach PC Connected when intervening equal-epoch Refresh already confirms the same Master B", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			class R11B2RelayWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string" &&
						frame.path === "/v1/adapters"
					) {
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body: { adapters: [{ id: "agy", available: true }] },
							});
						});
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R11B2RelayWebSocket as unknown as typeof WebSocket,
			);

			try {
				let fetchCount = 0;
				let resolvePromoteB: ((snap: AccountMasterSnapshot) => void) | null =
					null;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => {
						fetchCount += 1;
						if (fetchCount === 1) return makeTwoDeviceSnapshot("br_a", 1);
						// Intervening Refresh observes B at epoch 2
						return makeTwoDeviceSnapshot("br_b", 2);
					}),
					promotePcAsMaster: vi.fn(
						async () =>
							await new Promise<AccountMasterSnapshot>((resolve) => {
								resolvePromoteB = resolve;
							}),
					),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r11_b2"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				await screen.findByTestId("account-bridge-item-br_b");

				// 1. Quick Connect B (starts POST /promote B)
				fireEvent.click(screen.getByTestId("account-bridge-item-br_b"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(resolvePromoteB).not.toBeNull();
				});

				// 2. Intervening Refresh observes B (epoch 2)
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(fetchCount).toBe(2);
					expect(
						screen
							.getByTestId("master-account-bridge-role-br_b")
							.getAttribute("data-role"),
					).toBe("master");
				});

				// 3. Promote resolves with B (epoch 2) -> Quick Connect MUST continue pairing B
				resolvePromoteB!(makeTwoDeviceSnapshot("br_b", 2));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsB = R9FakeRelayWebSocket.instances[0]!;
				wsB.open();
				await waitFor(() => {
					expect(wsB.sentFrames).toContainEqual(
						expect.objectContaining({
							type: "client_pair",
							bridgeId: "br_b",
						}),
					);
				});
				wsB.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_b_r11_b2",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(getLocalBridgeToken()).toBe("tok_b_r11_b2");
				});
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R11 B4/Neon #3: delayed Bridge A settings snapshot and paired-devices list cannot overwrite Bridge B config or devices", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			let releaseBridgeASettings: (() => void) | null = null;
			let releaseBridgeADevices: (() => void) | null = null;
			let resolveDiscoveryB: ((snap: AccountMasterSnapshot) => void) | null =
				null;

			const httpCfgA = {
				baseUrl: "http://127.0.0.1:4111",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(httpCfgA);
			setLocalBridgeToken(
				"tok_http_A_b4",
				true,
				getLocalBridgeTargetKey(httpCfgA),
			);

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/health")) {
					return new Response(
						JSON.stringify({ ok: true, version: "1.0.0" }),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/v1/adapters")) {
					return new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				if (url.includes("/v1/master-state/snapshot")) {
					return await new Promise<Response>((resolve) => {
						releaseBridgeASettings = () =>
							resolve(
								new Response(
									JSON.stringify({
										protocolVersion: 1,
										schemaVersion: 1,
										stateRev: 10,
										masterEpoch: 1,
										updatedAt: "2026-12-30T00:00:00Z",
										data: {
											settings: {
												bridgeAdapter: "agy",
												bridgeModel: "stale-model-from-A",
											},
										},
									}),
									{
										status: 200,
										headers: { "content-type": "application/json" },
									},
								),
							);
					});
				}
				if (url.includes("/v1/master-state/devices")) {
					return await new Promise<Response>((resolve) => {
						releaseBridgeADevices = () =>
							resolve(
								new Response(
									JSON.stringify({
										devices: [
											{
												tokenId: "tok_old_a_dev",
												deviceName: "Old Device From A",
												platform: "web",
												revoked: false,
											},
										],
									}),
									{
										status: 200,
										headers: { "content-type": "application/json" },
									},
								),
							);
					});
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			});

			class R11B4RelayWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string"
					) {
						const path = String(frame.path ?? "");
						if (path === "/health") {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: { ok: true, version: "1.0.0" },
								});
							});
						} else if (path === "/v1/adapters") {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: { adapters: [{ id: "agy", available: true }] },
								});
							});
						} else if (path.startsWith("/v1/master-state/snapshot")) {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: {
										protocolVersion: 1,
										schemaVersion: 1,
										stateRev: 20,
										masterEpoch: 2,
										updatedAt: "2026-12-30T00:01:00Z",
										data: {
											settings: {
												bridgeAdapter: "agy",
												bridgeModel: "fresh-model-from-B",
											},
										},
									},
								});
							});
						} else if (path.startsWith("/v1/master-state/devices")) {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: { devices: [] },
								});
							});
						} else {
							queueMicrotask(() => {
								this.emitMessage({
									type: "rpc_response",
									requestId: frame.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body: {},
								});
							});
						}
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R11B4RelayWebSocket as unknown as typeof WebSocket,
			);

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(
						async () =>
							await new Promise<AccountMasterSnapshot>((resolve) => {
								resolveDiscoveryB = resolve;
							}),
					),
					promotePcAsMaster: vi.fn(),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r11_b4"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				// 1. Bridge A (HTTP) is connected; its settings snapshot is held deferred
				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(releaseBridgeASettings).not.toBeNull();
					expect(resolveDiscoveryB).not.toBeNull();
				});

				// Trigger paired-devices load on Bridge A (held deferred)
				fireEvent.click(screen.getByTestId("master-sync-refresh-devices-btn"));
				await waitFor(() => {
					expect(releaseBridgeADevices).not.toBeNull();
				});

				// 2. Account discovery resolves Master B (relay) -> invalidates A & auto-pairs B
				resolveDiscoveryB!(makeTwoDeviceSnapshot("br_b", 2));
				await waitFor(() => {
					expect(
						R9FakeRelayWebSocket.instances.some((w) =>
							w.url.includes("bridgeId=br_b"),
						),
					).toBe(true);
				});
				const wsB = R9FakeRelayWebSocket.instances.find((w) =>
					w.url.includes("bridgeId=br_b"),
				)!;
				wsB.open();
				await waitFor(() => {
					expect(wsB.sentFrames).toContainEqual(
						expect.objectContaining({
							type: "client_pair",
							bridgeId: "br_b",
						}),
					);
				});
				wsB.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_B_b4",
					expiresAt: Date.now() + 60_000,
				});
				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
					expect(loadLocalBridgeConfig().model).toBe("fresh-model-from-B");
				});

				// 3. Release Bridge A's deferred HTTP settings snapshot & paired-devices list
				releaseBridgeASettings!();
				releaseBridgeADevices!();
				await new Promise((r) => setTimeout(r, 40));

				// 4. Bridge B's route, model, and device list must remain untouched
				const finalCfg = loadLocalBridgeConfig();
				expect(finalCfg.transportMode).toBe("relay");
				expect(finalCfg.bridgeId).toBe("br_b");
				expect(finalCfg.model).toBe("fresh-model-from-B");
				expect(screen.queryByText("Old Device From A")).toBeNull();
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R11 B5: pending manual HTTP pairing against A is fenced and aborted when Master switches to B under the same account", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			let resolveManualPairA: ((res: Response) => void) | null = null;
			const fetchImpl = vi.fn(
				async (input: RequestInfo | URL, _init?: RequestInit) => {
					const url = String(input);
					if (url.endsWith("/v1/pair/exchange")) {
						return await new Promise<Response>((resolve) => {
							resolveManualPairA = resolve;
						});
					}
					return new Response(JSON.stringify({ ok: true, adapters: [] }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				},
			);

			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_a", 1),
					),
					promotePcAsMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_b", 2),
					),
				} as unknown as AccountMasterDiscoveryClient;

				// Start in HTTP mode pointing at local A
				saveLocalBridgeConfig({
					baseUrl: "http://127.0.0.1:4111",
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				});

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r11_b5"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await screen.findByTestId("master-promote-bridge-br_b");

				// Switch Advanced connection back to HTTP to start manual HTTP pairing
				fireEvent.click(
					screen.getByTestId("local-bridge-advanced-connection-summary"),
				);
				fireEvent.change(screen.getByTestId("local-bridge-transport-mode"), {
					target: { value: "http" },
				});
				fireEvent.change(screen.getByTestId("local-bridge-url"), {
					target: { value: "http://127.0.0.1:4111" },
				});

				// Start manual HTTP pairing (held pending)
				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "123456" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(resolveManualPairA).not.toBeNull();
				});

				// Promote Master B under the SAME account -> aborts manual HTTP pairing & switches config to B
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(loadLocalBridgeConfig().transportMode).toBe("relay");
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
				});

				// Release the delayed HTTP pairing response for A -> must NOT commit A's token or config
				resolveManualPairA!(
					new Response(
						JSON.stringify({
							token: "stale_http_tok_a",
							tokenId: "tid_a",
						}),
						{
							status: 200,
							headers: { "content-type": "application/json" },
						},
					),
				);
				await new Promise((r) => setTimeout(r, 40));

				expect(getLocalBridgeToken()).toBeNull();
				expect(loadLocalBridgeConfig().transportMode).toBe("relay");
				expect(loadLocalBridgeConfig().bridgeId).toBe("br_b");
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R11 B7/Neon #1/N1: same-target re-pair re-runs /v1/adapters (never stuck on Checking...) and 401 clears deferred success copy", async () => {
			await setLocale("en");
			resetLocalBridgeRelayTransport();
			R9FakeRelayWebSocket.instances = [];

			let adaptersCallCount = 0;
			let adaptersStatus = 200;

			class R11B7RelayWebSocket extends R9FakeRelayWebSocket {
				override send(data: string): void {
					super.send(data);
					const frame = JSON.parse(data) as Record<string, unknown>;
					if (
						frame.type === "rpc_request" &&
						typeof frame.requestId === "string" &&
						frame.path === "/v1/adapters"
					) {
						adaptersCallCount += 1;
						const status = adaptersStatus;
						queueMicrotask(() => {
							this.emitMessage({
								type: "rpc_response",
								requestId: frame.requestId,
								status,
								headers: { "content-type": "application/json" },
								body:
									status === 200
										? { adapters: [{ id: "agy", available: true }] }
										: { error: "unauthorized" },
							});
						});
					}
				}
			}

			vi.stubGlobal(
				"WebSocket",
				R11B7RelayWebSocket as unknown as typeof WebSocket,
			);

			try {
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () =>
						makeTwoDeviceSnapshot("br_a", 1),
					),
					promotePcAsMaster: vi.fn(),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r11_b7"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				// 1. First Quick Connect to Bridge A -> succeeds and renders connected pill + success copy
				await screen.findByTestId("account-bridge-connect-btn");
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const ws1 = R9FakeRelayWebSocket.instances[0]!;
				ws1.open();
				await waitFor(() => {
					expect(ws1.sentFrames.some((f) => f.type === "client_pair")).toBe(
						true,
					);
				});
				ws1.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_a_first",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
					expect(adaptersCallCount).toBe(1);
				});

				// 2. Click Quick Connect on SAME Bridge A again while paired === true
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					const latestWs =
						R9FakeRelayWebSocket.instances[
							R9FakeRelayWebSocket.instances.length - 1
						]!;
					if (latestWs.readyState === 0) latestWs.open();
					expect(
						latestWs.sentFrames.filter((f) => f.type === "client_pair").length,
					).toBeGreaterThanOrEqual(
						R9FakeRelayWebSocket.instances.length === 1 ? 2 : 1,
					);
				});
				const ws2 =
					R9FakeRelayWebSocket.instances[
						R9FakeRelayWebSocket.instances.length - 1
					]!;
				ws2.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_a_second",
					expiresAt: Date.now() + 60_000,
				});

				// Must re-run /v1/adapters (count === 2) and return to PC Connected (NOT stuck on Checking...)
				await waitFor(() => {
					expect(adaptersCallCount).toBe(2);
					expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
				});

				// 3. Now simulate a re-pair whose /v1/adapters returns 401 -> must NOT show contradictory success copy
				adaptersStatus = 401;
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					const latestWs =
						R9FakeRelayWebSocket.instances[
							R9FakeRelayWebSocket.instances.length - 1
						]!;
					if (latestWs.readyState === 0) latestWs.open();
					expect(
						latestWs.sentFrames.some((f) => f.type === "client_pair"),
					).toBe(true);
				});
				const ws3 =
					R9FakeRelayWebSocket.instances[
						R9FakeRelayWebSocket.instances.length - 1
					]!;
				ws3.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_a_401",
					expiresAt: Date.now() + 60_000,
				});

				await waitFor(() => {
					expect(adaptersCallCount).toBe(3);
					expect(
						screen.getByTestId("local-bridge-disconnected-pill"),
					).toBeDefined();
				});
				expect(
					screen.queryByText(/Connected to your account bridge/i),
				).toBeNull();
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R11 r1 Blocker #1: account switch while HTTP bridge stays paired restarts readiness probe instead of stalling on Checking", async () => {
			await setLocale("en");
			const httpCfg = {
				baseUrl: "http://127.0.0.1:4111",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(httpCfg);
			setLocalBridgeToken(
				"tok_http_r1_stay_paired",
				true,
				getLocalBridgeTargetKey(httpCfg),
			);

			let adaptersCallCount = 0;
			let resolveFirstAdapters: ((res: Response) => void) | null = null;
			const fetchImpl = vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/adapters")) {
					adaptersCallCount += 1;
					if (adaptersCallCount === 1) {
						return new Promise<Response>((resolve) => {
							resolveFirstAdapters = resolve;
						});
					}
					return Promise.resolve(
						new Response(
							JSON.stringify({
								adapters: [{ id: "agy", available: true }],
							}),
							{ status: 200, headers: { "content-type": "application/json" } },
						),
					);
				}
				if (url.endsWith("/health")) {
					return Promise.resolve(
						new Response(JSON.stringify({ ok: true }), {
							status: 200,
							headers: { "content-type": "application/json" },
						}),
					);
				}
				return Promise.resolve(
					new Response(JSON.stringify({}), {
						status: 404,
						headers: { "content-type": "application/json" },
					}),
				);
			});

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					throw new AccountMasterDiscoveryError(
						"not_found",
						"No account bridges",
						{ status: 404 },
					);
				}),
				promotePcAsMaster: vi.fn(),
			} as unknown as AccountMasterDiscoveryClient;

			const { rerender } = render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_acct_a"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			// First /v1/adapters probe is in flight and held pending
			await waitFor(() => {
				expect(adaptersCallCount).toBe(1);
				expect(resolveFirstAdapters).not.toBeNull();
			});

			// Switch account A -> B (404 discovery so HTTP bridge stays paired)
			rerender(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_acct_b"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			// Verify Account B's 404 discovery executed the not_found status branch (role="status", not role="alert")
			await waitFor(() => {
				expect(discoveryClient.fetchAccountMaster).toHaveBeenCalledTimes(2);
				expect(
					screen
						.getByTestId("master-account-discovery-hint")
						.getAttribute("role"),
				).toBe("status");
			});

			// Must issue a fresh /v1/adapters probe, resolve 200, and show connected pill (not stuck on Checking...)
			await waitFor(() => {
				expect(adaptersCallCount).toBe(2);
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Resolving the stale pre-switch probe later must be ignored
			resolveFirstAdapters!(
				new Response(JSON.stringify({ error: "unauthorized" }), {
					status: 401,
					headers: { "content-type": "application/json" },
				}),
			);
			await new Promise((r) => setTimeout(r, 30));
			expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
		});

		it("R12 B1: manual target switch with legacy untargeted token scopes legacy token to old target and invalidates session", async () => {
			await setLocale("en");
			const cfgA = {
				baseUrl: "http://127.0.0.1:4100",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfgA);
			// Write a legacy untargeted token directly (no LOCAL_BRIDGE_TOKEN_TARGET_KEY)
			localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_untargeted_a");

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/adapters")) {
					return new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			});

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Open Advanced Connection and edit Base URL to Bridge B
			const urlInput = screen.getByTestId("local-bridge-url");
			fireEvent.change(urlInput, {
				target: { value: "http://127.0.0.1:4200" },
			});

			// Must immediately invalidate session and never reuse Bridge A's legacy token on Bridge B
			await waitFor(() => {
				expect(
					screen.getByTestId("local-bridge-disconnected-pill"),
				).toBeDefined();
			});
			expect(
				getLocalBridgeToken("http|http://127.0.0.1:4200"),
			).toBeNull();
		});

		it("R12 B3: delayed revoke from Bridge A does not clear or deactivate newly paired Bridge B", async () => {
			await setLocale("en");
			const cfgA = {
				baseUrl: "http://127.0.0.1:4110",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfgA);
			setLocalBridgeToken("tok_a_revoke", true, getLocalBridgeTargetKey(cfgA));

			let resolveRevoke!: (res: Response) => void;
			const revokeGate = new Promise<Response>((resolve) => {
				resolveRevoke = resolve;
			});
			const onBridgeDeactivated = vi.fn();

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/pair/revoke")) {
					return revokeGate;
				}
				if (url.endsWith("/v1/pair/exchange")) {
					return new Response(
						JSON.stringify({
							token: "tok_b_fresh",
							tokenId: "tid_b_fresh",
							expiresAt: Date.now() + 60_000,
						}),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/v1/adapters")) {
					return new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			});

			vi.stubGlobal("fetch", fetchImpl as unknown as typeof fetch);
			try {
			render(
				<LocalBridgeSettingsSection
					onBridgeDeactivated={onBridgeDeactivated}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Click Disconnect on Bridge A (revoke request held pending)
			fireEvent.click(screen.getByTestId("local-bridge-revoke-btn"));
			await waitFor(() => {
				expect(
					fetchImpl.mock.calls.some(([u]) =>
						String(u).endsWith("/v1/pair/revoke"),
					),
				).toBe(true);
			});

			// While Bridge A revoke is still in flight, switch URL to Bridge B and pair
			fireEvent.change(screen.getByTestId("local-bridge-url"), {
				target: { value: "http://127.0.0.1:4220" },
			});
			fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
				target: { value: "654321" },
			});
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
				expect(
					getLocalBridgeToken("http|http://127.0.0.1:4220"),
				).toBe("tok_b_fresh");
			});

			// Now Bridge A's delayed revoke resolves -> must NOT clear Bridge B token or deactivate
			resolveRevoke(
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);
			await new Promise((r) => setTimeout(r, 40));

			expect(getLocalBridgeToken("http|http://127.0.0.1:4220")).toBe(
				"tok_b_fresh",
			);
			expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			expect(onBridgeDeactivated).not.toHaveBeenCalled();
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it("R12 B4: stale 403 device_revoked from previous same-target session does not revoke a fresh same-target re-pair", async () => {
			await setLocale("en");
			const cfgA = {
				baseUrl: "http://127.0.0.1:4130",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfgA);
			setLocalBridgeToken("tok_same_v1", true, getLocalBridgeTargetKey(cfgA));

			let resolveStaleSync!: (res: Response) => void;
			const staleSyncGate = new Promise<Response>((resolve) => {
				resolveStaleSync = resolve;
			});
			let holdSyncSnapshot = false;
			let heldSyncCalls = 0;
			let adaptersCalls = 0;
			const onBridgeDeactivated = vi.fn();

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/master-state/snapshot")) {
					if (holdSyncSnapshot && heldSyncCalls === 0) {
						heldSyncCalls += 1;
						return staleSyncGate;
					}
					return new Response(
						JSON.stringify({ ok: true, stateRev: 1, data: {} }),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/v1/pair/exchange")) {
					return new Response(
						JSON.stringify({
							token: "tok_same_v2",
							tokenId: "tid_same_v2",
							expiresAt: Date.now() + 60_000,
						}),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/v1/adapters")) {
					adaptersCalls += 1;
					return new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "content-type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			});

			vi.stubGlobal("fetch", fetchImpl as unknown as typeof fetch);
			try {
			render(
				<LocalBridgeSettingsSection
					onBridgeDeactivated={onBridgeDeactivated}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(adaptersCalls).toBeGreaterThanOrEqual(1);
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Trigger sync now (held in flight on session v1)
			holdSyncSnapshot = true;
			fireEvent.click(screen.getByTestId("master-sync-now-btn"));
			await waitFor(() => {
				expect(heldSyncCalls).toBe(1);
			});

			// Re-pair on the exact same target (v1 -> v2)
			const adaptersBeforeRepair = adaptersCalls;
			fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
				target: { value: "998877" },
			});
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
			await waitFor(() => {
				expect(
					getLocalBridgeToken(getLocalBridgeTargetKey(cfgA)),
				).toBe("tok_same_v2");
				expect(adaptersCalls).toBeGreaterThan(adaptersBeforeRepair);
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Stale v1 sync resolves with 403 device_revoked -> must be ignored!
			resolveStaleSync(
				new Response(JSON.stringify({ error: "device_revoked" }), {
					status: 403,
					headers: { "content-type": "application/json" },
				}),
			);
			await new Promise((r) => setTimeout(r, 40));

			expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgA))).toBe(
				"tok_same_v2",
			);
			expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			expect(onBridgeDeactivated).not.toHaveBeenCalled();
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it("R12 B5: LAN override during Quick Connect promotion, higher epoch during Quick Connect pairing, and manual pairing cancel Quick Connect", async () => {
			await setLocale("en");
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			try {
				const snapV1: AccountMasterSnapshot = {
					accountId: "acct_b5",
					masterBridgeId: "br_master_1",
					masterEpoch: 1,
					leaseUntil: Date.now() + 60_000,
					relayUrl: "wss://relay.example/r",
					bridges: [
						{
							bridgeId: "br_master_1",
							deviceName: "Master One",
							platform: "pc",
							role: "master",
							online: true,
						},
						{
							bridgeId: "br_standby_2",
							deviceName: "Standby Two",
							platform: "pc",
							role: "standby",
							online: true,
						},
					],
				};

				let resolvePromote!: (snap: AccountMasterSnapshot) => void;
				let nextDiscoverySnap: AccountMasterSnapshot = snapV1;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => nextDiscoverySnap),
					promotePcAsMaster: vi.fn(
						() =>
							new Promise<AccountMasterSnapshot>((resolve) => {
								resolvePromote = resolve;
							}),
					),
				} as unknown as AccountMasterDiscoveryClient;

				const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.endsWith("/v1/pair/exchange")) {
						return new Response(
							JSON.stringify({
								token: "tok_manual_override",
								tokenId: "tid_manual",
								expiresAt: Date.now() + 60_000,
							}),
							{ status: 200, headers: { "content-type": "application/json" } },
						);
					}
					if (url.endsWith("/v1/adapters")) {
						return new Response(
							JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
							{ status: 200, headers: { "content-type": "application/json" } },
						);
					}
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				});

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_acct_b5"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						screen.getByTestId("account-bridge-connect-btn"),
					).toBeDefined();
				});

				// Part A: LAN override during Quick Connect promotion cancels/fences Quick Connect
				fireEvent.click(screen.getByTestId("account-bridge-item-br_standby_2"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(discoveryClient.promotePcAsMaster).toHaveBeenCalledTimes(1);
				});

				// User applies LAN direct URL while promotion is in flight
				fireEvent.click(screen.getByTestId("master-advanced-lan-toggle"));
				fireEvent.change(screen.getByTestId("master-advanced-lan-url-input"), {
					target: { value: "http://192.168.1.55:3940" },
				});
				fireEvent.click(screen.getByTestId("master-advanced-lan-apply-btn"));

				resolvePromote({
					...snapV1,
					masterBridgeId: "br_standby_2",
					masterEpoch: 2,
				});
				await new Promise((r) => setTimeout(r, 40));

				// Quick Connect must NOT have opened a relay WebSocket or overwritten the LAN direct URL
				expect(R9FakeRelayWebSocket.instances.length).toBe(0);
				expect(loadLocalBridgeConfig().transportMode).toBe("http");
				expect(loadLocalBridgeConfig().baseUrl).toBe("http://192.168.1.55:3940");

				// Part B: Higher epoch arriving during Quick Connect pairing aborts/fences Quick Connect
				nextDiscoverySnap = {
					...snapV1,
					masterBridgeId: "br_master_1",
					masterEpoch: 3,
				};
				fireEvent.click(screen.getByTestId("account-bridge-refresh-btn"));
				await waitFor(() => {
					expect(discoveryClient.fetchAccountMaster).toHaveBeenCalledTimes(2);
				});
				fireEvent.click(screen.getByTestId("account-bridge-item-br_master_1"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsEpoch3 = R9FakeRelayWebSocket.instances[0]!;
				wsEpoch3.open();

				// Refresh delivers higher epoch (4) for same Master while epoch-3 Quick Connect is in flight
				nextDiscoverySnap = {
					...snapV1,
					masterBridgeId: "br_master_1",
					masterEpoch: 4,
				};
				fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
				await waitFor(() => {
					expect(discoveryClient.fetchAccountMaster).toHaveBeenCalledTimes(3);
				});

				// Emit delayed pair result on epoch-3 socket -> must be fenced/ignored!
				wsEpoch3.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_stale_epoch_3",
					expiresAt: Date.now() + 60_000,
				});
				await new Promise((r) => setTimeout(r, 30));
				expect(getLocalBridgeToken()).not.toBe("tok_stale_epoch_3");

				// Part C: Manual pairing cancels in-flight Quick Connect
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(2);
				});
				const wsQuick = R9FakeRelayWebSocket.instances[1]!;
				wsQuick.open();

				// User switches to HTTP direct target, enters manual pairing code, and clicks Pair
				fireEvent.change(screen.getByTestId("local-bridge-transport-mode"), {
					target: { value: "http" },
				});
				fireEvent.change(screen.getByTestId("local-bridge-url"), {
					target: { value: "http://127.0.0.1:4555" },
				});
				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "123456" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(
						getLocalBridgeToken("http|http://127.0.0.1:4555"),
					).toBe("tok_manual_override");
				});

				// Delayed Quick Connect pair result must NOT overwrite manual pairing
				wsQuick.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_stale_quick_after_manual",
					expiresAt: Date.now() + 60_000,
				});
				await new Promise((r) => setTimeout(r, 30));
				expect(loadLocalBridgeConfig().transportMode).toBe("http");
				expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:4555");
				expect(
					getLocalBridgeToken("http|http://127.0.0.1:4555"),
				).toBe("tok_manual_override");
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R12 r1 Blocker #3 (B5 manual-pair): clicking local-bridge-pair-btn without changing config aborts pending Quick Connect and fences delayed client_pair_result", async () => {
			await setLocale("en");
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			try {
				const snapV1: AccountMasterSnapshot = {
					accountId: "acct_b5_manual",
					masterBridgeId: "br_master_manual",
					masterEpoch: 1,
					leaseUntil: Date.now() + 60_000,
					relayUrl: "wss://relay.example/r",
					bridges: [
						{
							bridgeId: "br_master_manual",
							deviceName: "Master One",
							platform: "pc",
							role: "master",
							online: true,
						},
					],
				};
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => snapV1),
					promotePcAsMaster: vi.fn(async () => snapV1),
				} as unknown as AccountMasterDiscoveryClient;

				const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.endsWith("/v1/pair/exchange")) {
						return new Response(
							JSON.stringify({
								token: "tok_manual_unchanged_target",
								tokenId: "tid_manual_unchanged",
								expiresAt: Date.now() + 60_000,
							}),
							{ status: 200, headers: { "content-type": "application/json" } },
						);
					}
					if (url.endsWith("/v1/adapters")) {
						return new Response(
							JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
							{ status: 200, headers: { "content-type": "application/json" } },
						);
					}
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				});

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_acct_b5_manual"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						screen.getByTestId("account-bridge-connect-btn"),
					).toBeDefined();
				});

				// Start Quick Connect and keep its relay pairing WebSocket pending
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
				await waitFor(() => {
					expect(R9FakeRelayWebSocket.instances.length).toBe(1);
				});
				const wsQuick = R9FakeRelayWebSocket.instances[0]!;
				wsQuick.open();
				await waitFor(() => {
					expect(
						wsQuick.sentFrames.some(
							(frame) =>
								frame.type === "client_pair" &&
								typeof frame.accountToken === "string" &&
								frame.accountToken.length > 0,
						),
					).toBe(true);
				});
				expect(wsQuick.readyState).toBe(WebSocket.OPEN);
				expect(
					(
						screen.getByTestId(
							"account-bridge-connect-btn",
						) as HTMLButtonElement
					).disabled,
				).toBe(true);
				expect(
					screen.getByTestId("account-bridge-connect-btn").textContent,
				).toBe("Connecting to device environment...");

				const cfgBeforePair = loadLocalBridgeConfig();
				const targetKeyBeforePair = getLocalBridgeTargetKey(cfgBeforePair);

				// Keep bridge config UNCHANGED (no transport mode or URL edit); enter 6-digit code and click Pair
				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "654321" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

				// Assert direct cancellation before completing manual pairing or delivering any delayed client_pair_result on wsQuick
				await waitFor(() => {
					expect(wsQuick.readyState).toBe(WebSocket.CLOSED);
					expect(
						screen.getByTestId("account-bridge-connect-btn").textContent,
					).toBe("Connect & Run Now");
				});

				if (cfgBeforePair.transportMode === "relay") {
					await waitFor(() => {
						expect(
							R9FakeRelayWebSocket.instances.length,
						).toBeGreaterThanOrEqual(2);
					});
					const wsManual =
						R9FakeRelayWebSocket.instances[
							R9FakeRelayWebSocket.instances.length - 1
						]!;
					if (wsManual.readyState === WebSocket.CONNECTING) {
						wsManual.open();
					}
					await waitFor(() => {
						expect(
							wsManual.sentFrames.some(
								(frame) =>
									frame.type === "client_pair" && frame.code === "654321",
							),
						).toBe(true);
					});
					wsManual.emitMessage({
						type: "client_pair_result",
						ok: true,
						token: "tok_manual_unchanged_target",
						expiresAt: Date.now() + 60_000,
					});
				}

				await waitFor(() => {
					expect(getLocalBridgeToken(targetKeyBeforePair)).toBe(
						"tok_manual_unchanged_target",
					);
					expect(
						(
							screen.getByTestId(
								"account-bridge-connect-btn",
							) as HTMLButtonElement
						).disabled,
					).toBe(false);
				});

				// Delayed client_pair_result on the aborted Quick Connect socket must NOT overwrite manual token/config
				wsQuick.emitMessage({
					type: "client_pair_result",
					ok: true,
					token: "tok_stale_quick_after_manual_only",
					expiresAt: Date.now() + 60_000,
				});
				await new Promise((r) => setTimeout(r, 30));

				expect(getLocalBridgeToken(targetKeyBeforePair)).toBe(
					"tok_manual_unchanged_target",
				);
				expect(loadLocalBridgeConfig().transportMode).toBe(
					cfgBeforePair.transportMode,
				);
				expect(loadLocalBridgeConfig().baseUrl).toBe(cfgBeforePair.baseUrl);
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R12 N1: failed queued promotion preserves error notice when already paired", async () => {
			await setLocale("en");
			R9FakeRelayWebSocket.instances = [];
			vi.stubGlobal(
				"WebSocket",
				R9FakeRelayWebSocket as unknown as typeof WebSocket,
			);
			try {
				const initialSnap: AccountMasterSnapshot = {
					accountId: "acct_n1",
					masterBridgeId: "br_a",
					masterEpoch: 1,
					leaseUntil: Date.now() + 60_000,
					relayUrl: "wss://relay.example/r",
					bridges: [
						{ bridgeId: "br_a", deviceName: "PC A", platform: "pc", role: "master", online: true },
						{ bridgeId: "br_b", deviceName: "PC B", platform: "pc", role: "standby", online: true },
						{ bridgeId: "br_c", deviceName: "PC C", platform: "pc", role: "standby", online: true },
					],
				};
				const cfgA = {
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "relay" as const,
					relayUrl: "wss://relay.example/r",
					bridgeId: "br_a",
				};
				saveLocalBridgeConfig(cfgA);
				setLocalBridgeToken("tok_br_a", true, getLocalBridgeTargetKey(cfgA));

				let resolveFirstPromote!: (snap: AccountMasterSnapshot) => void;
				let promoteCallCount = 0;
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => initialSnap),
					promotePcAsMaster: vi.fn(async () => {
						promoteCallCount += 1;
						if (promoteCallCount === 1) {
							return new Promise<AccountMasterSnapshot>((resolve) => {
								resolveFirstPromote = resolve;
							});
						}
						throw new Error("promotion_c_rejected");
					}),
				} as unknown as AccountMasterDiscoveryClient;

				render(
					<LocalBridgeSettingsSection
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_acct_n1"
						accountApiBaseUrlOverride="https://api-dev.naia.land"
					/>,
				);

				await waitFor(() => {
					expect(screen.getByTestId("master-promote-bridge-br_b")).toBeDefined();
				});

				// 1. Start promotion to br_b via MasterBridgeSyncPanel (in flight)
				fireEvent.click(screen.getByTestId("master-promote-bridge-br_b"));
				await waitFor(() => {
					expect(promoteCallCount).toBe(1);
				});

				// 2. Queue promotion to br_c via Quick Connect while br_b is still in flight
				fireEvent.click(screen.getByTestId("account-bridge-item-br_c"));
				fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));

				// 3. First promotion (br_b) succeeds, then queued promotion (br_c) fails
				resolveFirstPromote({
					...initialSnap,
					masterBridgeId: "br_b",
					masterEpoch: 2,
				});

				await waitFor(() => {
					expect(promoteCallCount).toBe(2);
					expect(
						screen.getByTestId("account-bridge-connect-error"),
					).toBeDefined();
				});
				expect(
					screen.getByTestId("account-bridge-connect-error").textContent,
				).toContain("promotion_c_rejected");
			} finally {
				resetLocalBridgeRelayTransport();
				vi.unstubAllGlobals();
			}
		});

		it("R12 N2: HTTP account switch immediately clears connected pill while readiness probe is pending", async () => {
			await setLocale("en");
			const httpCfg = {
				baseUrl: "http://127.0.0.1:4199",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(httpCfg);
			setLocalBridgeToken("tok_http_n2", true, getLocalBridgeTargetKey(httpCfg));

			let adaptersCallCount = 0;
			let resolveSecondAdapters!: (res: Response) => void;
			const fetchImpl = vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/adapters")) {
					adaptersCallCount += 1;
					if (adaptersCallCount === 1) {
						return Promise.resolve(
							new Response(
								JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
								{ status: 200, headers: { "content-type": "application/json" } },
							),
						);
					}
					return new Promise<Response>((resolve) => {
						resolveSecondAdapters = resolve;
					});
				}
				return Promise.resolve(
					new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
				);
			});

			const discoveryClient = {
				fetchAccountMaster: vi.fn(async () => {
					throw new AccountMasterDiscoveryError("not_found", "none", {
						status: 404,
					});
				}),
				promotePcAsMaster: vi.fn(),
			} as unknown as AccountMasterDiscoveryClient;

			const { rerender } = render(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_acct_n2_a"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(adaptersCallCount).toBe(1);
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			// Switch account A -> B while the re-verification /v1/adapters probe is held pending
			rerender(
				<LocalBridgeSettingsSection
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_acct_n2_b"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			// Connected pill must be cleared IMMEDIATELY while probe #2 is still pending
			await waitFor(() => {
				expect(adaptersCallCount).toBe(2);
				expect(screen.queryByTestId("local-bridge-connected-pill")).toBeNull();
			});

			// Once probe #2 resolves 200, connected pill returns
			resolveSecondAdapters(
				new Response(
					JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
			);
			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});
		});

		it("R13 B2: unchecking persistence while manual pairing is pending persists false and stores token in sessionStorage only", async () => {
			await setLocale("en");
			const cfg = {
				baseUrl: "http://127.0.0.1:4299",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfg);

			let resolvePair!: (res: Response) => void;
			const fetchImpl = vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/pair/exchange")) {
					return new Promise<Response>((resolve) => {
						resolvePair = resolve;
					});
				}
				return Promise.resolve(
					new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "content-type": "application/json" } },
					),
				);
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const codeInput = screen.getByTestId(
				"local-bridge-pair-code",
			) as HTMLInputElement;
			fireEvent.change(codeInput, { target: { value: "123456" } });
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				expect(
					fetchImpl.mock.calls.some(([u]) =>
						String(u).endsWith("/v1/pair/exchange"),
					),
				).toBe(true);
			});

			// Uncheck persistence while manual pairing is still in flight
			const persistCheckbox = screen.getByTestId(
				"local-bridge-persist-token",
			) as HTMLInputElement;
			expect(persistCheckbox.checked).toBe(true);
			fireEvent.click(persistCheckbox);
			expect(persistCheckbox.checked).toBe(false);

			resolvePair(
				new Response(
					JSON.stringify({
						token: "tok_manual_session_only",
						tokenId: "tid-b2",
						expiresAt: Date.now() + 60_000,
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
			);

			await waitFor(() => {
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
					"tok_manual_session_only",
				);
			});
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			expect(loadLocalBridgeConfig().persistToken).toBe(false);
		});

		it("R13 B3: independent activation of Bridge B during pending revoke/Desktop Stop and before clicking Disconnect in stale A panel cannot clear B token, deactivate engine, or stop sidecar", async () => {
			await setLocale("en");
			const cfgA = {
				baseUrl: "http://127.0.0.1:4301",
				adapter: "agy",
				persistToken: true,
				transportMode: "http" as const,
			};
			const cfgB = {
				baseUrl: "http://127.0.0.1:4302",
				adapter: "codex",
				persistToken: true,
				transportMode: "http" as const,
			};

			// Case 1: Independent activation of Bridge B DURING pending Desktop Stop on Bridge A
			saveLocalBridgeConfig(cfgA);
			setLocalBridgeToken("tok_a_live", true, getLocalBridgeTargetKey(cfgA));
			const onBridgeDeactivated1 = vi.fn();
			const stopSidecarSpy = vi.fn(async () => undefined);
			const invokeFn1 = vi.fn(async (cmd: string) => {
				if (cmd === "naia_bridge_sidecar_status") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 4301,
						pairing_code: null,
						error: null,
					};
				}
				if (cmd === "naia_bridge_sidecar_stop") {
					await stopSidecarSpy();
					return undefined;
				}
				return {};
			});

			let resolveRevokeA!: (res: Response) => void;
			const fetchImpl1 = vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/pair/revoke")) {
					return new Promise<Response>((resolve) => {
						resolveRevokeA = resolve;
					});
				}
				return Promise.resolve(
					new Response(
						JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
						{ status: 200, headers: { "content-type": "application/json" } },
					),
				);
			});

			const first = render(
				<LocalBridgeSettingsSection
					viewMode="full"
					desktopIpc={{ invokeFn: invokeFn1 }}
					onBridgeDeactivated={onBridgeDeactivated1}
					fetchImpl={fetchImpl1 as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(
					screen.getByTestId("local-bridge-desktop-stop-btn"),
				).toBeDefined();
			});
			fireEvent.click(screen.getByTestId("local-bridge-desktop-stop-btn"));
			await waitFor(() => {
				expect(
					fetchImpl1.mock.calls.some(([u]) =>
						String(u).endsWith("/v1/pair/revoke"),
					),
				).toBe(true);
			});

			// Independent activation of Bridge B while A's revoke is in flight
			saveLocalBridgeConfig(cfgB);
			setLocalBridgeToken("tok_b_active", true, getLocalBridgeTargetKey(cfgB));

			resolveRevokeA(
				new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);
			await new Promise((r) => setTimeout(r, 30));

			expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgB))).toBe(
				"tok_b_active",
			);
			expect(stopSidecarSpy).not.toHaveBeenCalled();
			expect(onBridgeDeactivated1).not.toHaveBeenCalled();
			first.unmount();

			// Case 2: Independent activation of Bridge B BEFORE clicking Disconnect in stale A panel
			localStorage.clear();
			sessionStorage.clear();
			saveLocalBridgeConfig(cfgA);
			setLocalBridgeToken("tok_a_stale", true, getLocalBridgeTargetKey(cfgA));
			const onBridgeDeactivated2 = vi.fn();
			const fetchImpl2 = vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/adapters")) {
					return Promise.resolve(
						new Response(
							JSON.stringify({ adapters: [{ id: "agy", available: true }] }),
							{ status: 200, headers: { "content-type": "application/json" } },
						),
					);
				}
				return Promise.resolve(
					new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
				);
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					onBridgeDeactivated={onBridgeDeactivated2}
					fetchImpl={fetchImpl2 as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-revoke-btn")).toBeDefined();
			});

			// Bridge B becomes active in storage before user clicks Disconnect in stale A panel
			saveLocalBridgeConfig(cfgB);
			setLocalBridgeToken("tok_b_before", true, getLocalBridgeTargetKey(cfgB));

			fireEvent.click(screen.getByTestId("local-bridge-revoke-btn"));
			await new Promise((r) => setTimeout(r, 30));

			expect(
				fetchImpl2.mock.calls.some(([u]) =>
					String(u).endsWith("/v1/pair/revoke"),
				),
			).toBe(false);
			expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfgB))).toBe(
				"tok_b_before",
			);
			expect(onBridgeDeactivated2).not.toHaveBeenCalled();
		});

		it("R14 B1: unchecking persistToken fails closed when sessionStorage.setItem throws", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const cfg = {
				baseUrl: "http://127.0.0.1:41955",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfg);
			setLocalBridgeToken("tok_persist_fail_closed", true, getLocalBridgeTargetKey(cfg));

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/adapters")) {
					return jsonResponse({ adapters: [{ id: "agy", available: true }] });
				}
				return jsonResponse({ ok: true });
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const checkbox = (await screen.findByTestId(
				"local-bridge-persist-token",
			)) as HTMLInputElement;
			expect(checkbox.checked).toBe(true);
			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-revoke-btn")).toBeDefined();
			});

			const origSetItem = Storage.prototype.setItem;
			const setItemSpy = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (this === sessionStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			try {
				fireEvent.click(checkbox);
				await waitFor(() => {
					expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
					expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				});
				expect(loadLocalBridgeConfig().persistToken).toBe(false);
				expect(getLocalBridgeToken(getLocalBridgeTargetKey(cfg))).toBeNull();
				const pairStatusText =
					screen.getByTestId("local-bridge-pair-status").textContent ?? "";
				expect(pairStatusText).toContain(t("localBridge.brainStatusUnconnected"));
				expect(pairStatusText).toContain("session storage");
			} finally {
				setItemSpy.mockRestore();
			}
		});

		it("R14 N1: pairing with target-key storage failure does not activate bridge or report paired", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const cfg = {
				baseUrl: "http://127.0.0.1:41956",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfg);

			const onBridgeActivated = vi.fn();
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/pair/exchange")) {
					return jsonResponse({
						token: "tok_pair_storage_fail",
						tokenId: "tid-storage-fail",
						expiresAt: Date.now() + 60_000,
					});
				}
				return jsonResponse({ ok: true, adapters: [] });
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					onBridgeActivated={onBridgeActivated}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const origSetItem = Storage.prototype.setItem;
			const setItemSpy = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (key === LOCAL_BRIDGE_TOKEN_TARGET_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			try {
				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "123456" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(
						fetchImpl.mock.calls.some(([u]) =>
							String(u).endsWith("/v1/pair/exchange"),
						),
					).toBe(true);
				});
				await new Promise((r) => setTimeout(r, 30));
				expect(onBridgeActivated).not.toHaveBeenCalled();
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(
					screen.getByTestId("local-bridge-pair-status").textContent ?? "",
				).toContain(t("localBridge.brainStatusUnconnected"));
			} finally {
				setItemSpy.mockRestore();
			}
		});

		it("R15 B1: two-tab opt-out clears localStorage token & target key while keeping sessionStorage token", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const cfg = {
				baseUrl: "http://127.0.0.1:41961",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfg);
			const targetKey = getLocalBridgeTargetKey(cfg);
			// Simulate two-tab state: BOTH sessionStorage and localStorage hold tokens
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_tab_session_active");
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, targetKey);
			localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_tab_local_stale");
			localStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, targetKey);

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, adapters: [] }),
			);
			const onBridgeDeactivated = vi.fn();

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					onBridgeDeactivated={onBridgeDeactivated}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const checkbox = (await screen.findByTestId(
				"local-bridge-persist-token",
			)) as HTMLInputElement;
			expect(checkbox.checked).toBe(true);

			fireEvent.click(checkbox);
			await waitFor(() => {
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBeNull();
			});
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_tab_session_active",
			);
			expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)).toBe(
				targetKey,
			);
			expect(loadLocalBridgeConfig().persistToken).toBe(false);
			expect(onBridgeDeactivated).not.toHaveBeenCalled();
		});

		it("R15 B1 + NB#2: failed localStorage.removeItem on opt-out returns false and performs full session invalidation", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const cfg = {
				baseUrl: "http://127.0.0.1:41962",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfg);
			const targetKey = getLocalBridgeTargetKey(cfg);
			setLocalBridgeToken("tok_optout_remove_fail", true, targetKey);

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, adapters: [] }),
			);
			const onBridgeDeactivated = vi.fn();

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					onBridgeDeactivated={onBridgeDeactivated}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const checkbox = (await screen.findByTestId(
				"local-bridge-persist-token",
			)) as HTMLInputElement;
			expect(checkbox.checked).toBe(true);
			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-revoke-btn")).toBeDefined();
			});

			const origRemoveItem = Storage.prototype.removeItem;
			const removeItemSpy = vi
				.spyOn(Storage.prototype, "removeItem")
				.mockImplementation(function (this: Storage, key: string) {
					if (this === localStorage && key === LOCAL_BRIDGE_TOKEN_KEY) {
						throw new DOMException("SecurityError", "SecurityError");
					}
					return origRemoveItem.call(this, key);
				});

			try {
				expect(migrateLocalBridgeTokenStorage(false)).toBe(false);
				// Ensure destination rollback cleaned up sessionStorage on failed migration
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

				fireEvent.click(checkbox);
				await waitFor(() => {
					expect(onBridgeDeactivated).toHaveBeenCalledTimes(1);
				});
				expect(loadLocalBridgeConfig().persistToken).toBe(false);
				const enableToggle = screen.getByTestId(
					"local-bridge-enable-toggle",
				) as HTMLInputElement;
				expect(enableToggle.checked).toBe(false);
				const pairStatusText =
					screen.getByTestId("local-bridge-pair-status").textContent ?? "";
				expect(pairStatusText).toContain(t("localBridge.persistOptOutFailed"));
			} finally {
				removeItemSpy.mockRestore();
			}
		});

		it("R15 B1 + NB#2: throwing sessionStorage getter (SecurityError) on opt-out fails closed without throwing", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const cfg = {
				baseUrl: "http://127.0.0.1:41963",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			saveLocalBridgeConfig(cfg);
			const targetKey = getLocalBridgeTargetKey(cfg);
			setLocalBridgeToken("tok_optout_sec_err", true, targetKey);

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, adapters: [] }),
			);
			const onBridgeDeactivated = vi.fn();

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					onBridgeDeactivated={onBridgeDeactivated}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const checkbox = (await screen.findByTestId(
				"local-bridge-persist-token",
			)) as HTMLInputElement;
			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-revoke-btn")).toBeDefined();
			});

			const origDesc = Object.getOwnPropertyDescriptor(
				window,
				"sessionStorage",
			);
			Object.defineProperty(window, "sessionStorage", {
				configurable: true,
				get() {
					throw new DOMException("Access denied", "SecurityError");
				},
			});

			try {
				expect(() => migrateLocalBridgeTokenStorage(false)).not.toThrow();
				expect(migrateLocalBridgeTokenStorage(false)).toBe(false);

				fireEvent.click(checkbox);
				await waitFor(() => {
					expect(onBridgeDeactivated).toHaveBeenCalledTimes(1);
				});
				// R27 B4 / r1 Blocker #2: saveLocalBridgeConfig fails fast with zero
				// mutations when sessionStorage throws SecurityError, while opt-out
				// still fails closed by invalidating the session and purging the token.
				expect(loadLocalBridgeConfig().persistToken).toBe(true);
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				const enableToggle = screen.getByTestId(
					"local-bridge-enable-toggle",
				) as HTMLInputElement;
				expect(enableToggle.checked).toBe(false);
				expect(
					screen.getByTestId("local-bridge-pair-status").textContent ?? "",
				).toContain(t("localBridge.persistOptOutFailed"));
			} finally {
				if (origDesc) {
					Object.defineProperty(window, "sessionStorage", origDesc);
				}
			}
		});

		it("R21 B4: mobile Capacitor runtime hides HTTP transport option and fails closed on incomplete relay pair/probe without network requests", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			win.Capacitor = { isNativePlatform: () => true };

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, token: "should_not_be_called" }),
			);

			try {
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				const transportSelect = (await screen.findByTestId(
					"local-bridge-transport-mode",
				)) as HTMLSelectElement;
				const optionValues = Array.from(transportSelect.options).map(
					(opt) => opt.value,
				);
				expect(optionValues).toEqual(["relay"]);
				expect(transportSelect.value).toBe("relay");
				expect(screen.queryByTestId("local-bridge-url")).toBeNull();
				expect(screen.getByTestId("local-bridge-relay-url")).toBeDefined();
				expect(screen.getByTestId("local-bridge-bridge-id")).toBeDefined();

				// Incomplete relay probe fails closed without calling fetch
				fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});

				// Incomplete relay pair fails closed without calling fetch
				const codeInput = screen.getByTestId(
					"local-bridge-pair-code",
				) as HTMLInputElement;
				fireEvent.change(codeInput, { target: { value: "123456" } });
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});

				expect(fetchImpl).not.toHaveBeenCalled();
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			} finally {
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R21 fix2: mobile Capacitor runtime rejects insecure or loopback relay URLs on Pair and Probe with zero transport calls", async () => {
			localStorage.clear();
			sessionStorage.clear();
			resetLocalBridgeRelayTransport();
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			win.Capacitor = { isNativePlatform: () => true };

			const origWebSocket = globalThis.WebSocket;
			const wsCtorSpy = vi.fn(() => {
				throw new Error("WebSocket must not be constructed");
			});
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = wsCtorSpy;

			const fetchImpl = vi.fn(async () =>
				jsonResponse({ ok: true, token: "should_not_be_called" }),
			);

			try {
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				const relayUrlInput = (await screen.findByTestId(
					"local-bridge-relay-url",
				)) as HTMLInputElement;
				const bridgeIdInput = screen.getByTestId(
					"local-bridge-bridge-id",
				) as HTMLInputElement;
				const codeInput = screen.getByTestId(
					"local-bridge-pair-code",
				) as HTMLInputElement;

				fireEvent.change(bridgeIdInput, { target: { value: "br_valid_1" } });
				fireEvent.change(codeInput, { target: { value: "123456" } });

				for (const badUrl of [
					"ws://localhost:3940",
					"ws://relay.example.test",
				]) {
					fireEvent.change(relayUrlInput, { target: { value: badUrl } });

					fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
					await waitFor(() => {
						expect(
							screen.getByTestId("local-bridge-pair-status").textContent ?? "",
						).toContain(t("localBridge.mobileRemoteWssRequired"));
					});

					fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
					await waitFor(() => {
						expect(
							screen.getByTestId("local-bridge-pair-status").textContent ?? "",
						).toContain(t("localBridge.mobileRemoteWssRequired"));
					});
				}

				expect(fetchImpl).not.toHaveBeenCalled();
				expect(wsCtorSpy).not.toHaveBeenCalled();
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
			} finally {
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R22 Fix1: mobile Account Quick Connect rejects loopback/insecure relay URLs (ws://localhost and wss://127.0.0.1) with localized message, 0 WS calls, and no invalid relay persistence", async () => {
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			win.Capacitor = { isNativePlatform: () => true };

			const origWebSocket = globalThis.WebSocket;
			const wsCtorSpy = vi.fn(() => {
				throw new Error("WebSocket must not be constructed");
			});
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = wsCtorSpy;

			try {
				for (const badRelayUrl of [
					"ws://localhost:3940",
					"wss://127.0.0.1:3940",
				]) {
					cleanup();
					localStorage.clear();
					sessionStorage.clear();
					resetLocalBridgeRelayTransport();
					wsCtorSpy.mockClear();

					const badSnapshot: AccountMasterSnapshot = {
						accountId: "acct_mobile_1",
						masterBridgeId: "br_bad_relay",
						masterEpoch: 3,
						leaseUntil: Date.now() + 60_000,
						relayUrl: badRelayUrl,
						bridges: [
							{
								bridgeId: "br_bad_relay",
								deviceName: "Dev PC",
								platform: "pc",
								role: "master",
								online: true,
							},
						],
					};

					const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
						const url = String(input);
						if (url.includes("/v1/account/master-bridge")) {
							return jsonResponse(badSnapshot);
						}
						return jsonResponse({ ok: true });
					});

					render(
						<LocalBridgeSettingsSection
							viewMode="full"
							accountTokenOverride="acc_mobile_tok"
							accountApiBaseUrlOverride="https://api.naia.land"
							fetchImpl={fetchImpl as unknown as typeof fetch}
						/>,
					);

					const quickConnectBtn = await screen.findByTestId(
						"account-bridge-connect-btn",
					);
					fireEvent.click(quickConnectBtn);

					await waitFor(() => {
						expect(
							screen.getByTestId("local-bridge-pair-status").textContent ?? "",
						).toContain(t("localBridge.mobileRemoteWssRequired"));
					});

					expect(wsCtorSpy).not.toHaveBeenCalled();
					expect(loadLocalBridgeConfig().relayUrl).not.toBe(badRelayUrl);
					expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				}
			} finally {
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R22 Fix1 (auto-switch): previously paired mobile bridge blocks onMasterResolved switch to ws://localhost or wss://127.0.0.1 without WS calls or clobbering existing session", async () => {
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			win.Capacitor = { isNativePlatform: () => true };

			const origWebSocket = globalThis.WebSocket;
			const wsCtorSpy = vi.fn(function MockWebSocket(_url: string) {
				throw new Error("WebSocket must not be constructed");
			});
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = wsCtorSpy;

			try {
				for (const badRelayUrl of [
					"ws://localhost:3940",
					"wss://127.0.0.1:3940",
				]) {
					cleanup();
					localStorage.clear();
					sessionStorage.clear();
					resetLocalBridgeRelayTransport();
					wsCtorSpy.mockClear();

					saveLocalBridgeConfig({
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "relay",
						relayUrl: "wss://relay.example.test/relay/client",
						bridgeId: "br_good_1",
					});
					setLocalBridgeToken(
						"tok_good_1",
						true,
						"relay|wss://relay.example.test/relay/client|br_good_1",
					);

					const goodSnapshot: AccountMasterSnapshot = {
						accountId: "acct_mobile_1",
						masterBridgeId: "br_good_1",
						masterEpoch: 4,
						leaseUntil: Date.now() + 60_000,
						relayUrl: "wss://relay.example.test/relay/client",
						bridges: [
							{
								bridgeId: "br_good_1",
								deviceName: "Good PC",
								platform: "pc",
								role: "master",
								online: true,
							},
						],
					};

					const badSwitchSnapshot: AccountMasterSnapshot = {
						accountId: "acct_mobile_1",
						masterBridgeId: "br_bad_switch",
						masterEpoch: 5,
						leaseUntil: Date.now() + 60_000,
						relayUrl: badRelayUrl,
						bridges: [
							{
								bridgeId: "br_bad_switch",
								deviceName: "Bad PC",
								platform: "pc",
								role: "master",
								online: true,
							},
						],
					};

					let activeSnapshot: AccountMasterSnapshot = goodSnapshot;
					let masterBridgeFetches = 0;

					const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
						const url = String(input);
						if (url.includes("/v1/account/master-bridge")) {
							masterBridgeFetches += 1;
							return jsonResponse(activeSnapshot);
						}
						return jsonResponse({ ok: true });
					});

					render(
						<LocalBridgeSettingsSection
							viewMode="full"
							accountTokenOverride="acc_mobile_tok"
							accountApiBaseUrlOverride="https://api.naia.land"
							fetchImpl={fetchImpl as unknown as typeof fetch}
						/>,
					);

					await waitFor(() => {
						expect(masterBridgeFetches).toBeGreaterThanOrEqual(1);
						const refreshBtn = screen.getByTestId(
							"account-bridge-refresh-btn",
						) as HTMLButtonElement;
						expect(refreshBtn.disabled).toBe(false);
					});
					await new Promise((r) => setTimeout(r, 30));

					activeSnapshot = badSwitchSnapshot;
					wsCtorSpy.mockClear();
					fireEvent.click(screen.getByTestId("account-bridge-refresh-btn"));

					await waitFor(() => {
						expect(
							screen.getByTestId("local-bridge-pair-status").textContent ?? "",
						).toContain(t("localBridge.mobileRemoteWssRequired"));
					});

					expect(wsCtorSpy).not.toHaveBeenCalled();
					expect(loadLocalBridgeConfig().relayUrl).toBe(
						"wss://relay.example.test/relay/client",
					);
					expect(loadLocalBridgeConfig().bridgeId).toBe("br_good_1");
					expect(
						getLocalBridgeToken(
							"relay|wss://relay.example.test/relay/client|br_good_1",
						),
					).toBe("tok_good_1");
				}
			} finally {
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R22 Fix2: handleDesktopStart preserves embeddedSidecar:true and bridgeId after manual HTTP edit and from Relay mode", async () => {
			localStorage.clear();
			sessionStorage.clear();

			// Start with manual HTTP config (embeddedSidecar: false)
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:46000",
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
				embeddedSidecar: false,
			});

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/health")) {
					return jsonResponse({ ok: true, version: "1.0.0" });
				}
				if (url.endsWith("/v1/pair/exchange")) {
					return jsonResponse({ ok: true, token: "tok_embedded_br_a" });
				}
				if (url.endsWith("/v1/adapters")) {
					return jsonResponse({
						adapters: [{ id: "agy", available: true, version: "1.0.0" }],
					});
				}
				return jsonResponse({ ok: true });
			});

			const makeDesktopInvokeFn = (port: number, bridgeId?: string) =>
				vi.fn(async (cmd: string) => {
					if (cmd === "naia_bridge_sidecar_status") {
						return { running: false };
					}
					if (cmd === "naia_bridge_sidecar_start") {
						return {
							running: true,
							host: "127.0.0.1",
							port,
							baseUrl: `http://127.0.0.1:${port}`,
							pairingCode: "123456",
							...(bridgeId ? { bridgeId } : {}),
						};
					}
					if (cmd === "naia_bridge_sidecar_stop") {
						return { running: false };
					}
					return { running: false };
				});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					desktopIpc={{ invokeFn: makeDesktopInvokeFn(45001, "br_A") }}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const startBtn = await screen.findByTestId(
				"local-bridge-desktop-start-btn",
			);
			fireEvent.click(startBtn);

			await waitFor(() => {
				const saved = loadLocalBridgeConfig();
				expect(saved.baseUrl).toBe("http://127.0.0.1:45001");
				expect(saved.embeddedSidecar).toBe(true);
				expect(saved.bridgeId).toBe("br_A");
			});

			// Cold restart on new ephemeral port 45002 with same br_A succeeds (does NOT abort with external_session_active)
			const { autoStartAndPairDesktopBridge } = await import(
				"../../lib/web-runtime/local-bridge-desktop-ipc"
			);
			const restartRes = await autoStartAndPairDesktopBridge({
				invokeFn: makeDesktopInvokeFn(45002, "br_A"),
				fetchImpl: fetchImpl as unknown as typeof fetch,
			});
			expect(restartRes.ok).toBe(true);
			if (restartRes.ok) {
				expect(restartRes.baseUrl).toBe("http://127.0.0.1:45002");
			}

			// Starting embedded bridge from Relay mode without snapshot.bridgeId sets embeddedSidecar:true and clears stale br_remote
			cleanup();
			localStorage.clear();
			sessionStorage.clear();
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "relay",
				relayUrl: "wss://api.naia.land",
				bridgeId: "br_remote",
				embeddedSidecar: undefined,
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					desktopIpc={{ invokeFn: makeDesktopInvokeFn(45003) }}
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			fireEvent.click(
				await screen.findByTestId("local-bridge-desktop-start-btn"),
			);
			await waitFor(() => {
				const saved = loadLocalBridgeConfig();
				expect(saved.transportMode).toBe("http");
				expect(saved.baseUrl).toBe("http://127.0.0.1:45003");
				expect(saved.embeddedSidecar).toBe(true);
				expect(saved.bridgeId).toBeUndefined();
			});
		});

		it("R22 Fix3 (Astra B2): switching manual HTTP URL and pairing clears stale bridgeId so offline Sync Now never shows old bridge cached rev", async () => {
			localStorage.clear();
			sessionStorage.clear();

			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:47001",
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
				embeddedSidecar: true,
				bridgeId: "br_A",
			});
			const cache = new MasterStateLocalCache();
			cache.write({
				bridgeId: "br_A",
				masterEpoch: 4,
				stateRev: 87,
				domains: { settings: { theme: "bridge-a" } },
				updatedAt: "2026-12-30T10:00:00Z",
				cachedAt: "2026-12-30T10:00:00Z",
			});

			let offline = false;
			let offlineMasterStateCalls = 0;
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/pair/exchange")) {
					return jsonResponse({ ok: true, token: "tok_http_b" });
				}
				if (url.endsWith("/v1/adapters")) {
					return jsonResponse({
						adapters: [{ id: "agy", available: true, version: "1.0.0" }],
					});
				}
				if (url.endsWith("/health")) {
					return jsonResponse({ ok: true, version: "1.0.0" });
				}
				if (offline && url.includes("/v1/master-state/")) {
					offlineMasterStateCalls += 1;
					throw new Error("ECONNREFUSED bridge B offline");
				}
				if (url.includes("/v1/master-state/devices")) {
					return jsonResponse({ devices: [] });
				}
				if (url.includes("/v1/master-state/")) {
					return jsonResponse({ error: "not_found" }, 404);
				}
				return jsonResponse({ ok: true });
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			const urlInput = (await screen.findByTestId(
				"local-bridge-url",
			)) as HTMLInputElement;
			fireEvent.change(urlInput, {
				target: { value: "http://127.0.0.1:47002" },
			});

			const codeInput = screen.getByTestId(
				"local-bridge-pair-code",
			) as HTMLInputElement;
			fireEvent.change(codeInput, { target: { value: "123456" } });
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				const saved = loadLocalBridgeConfig();
				expect(saved.baseUrl).toBe("http://127.0.0.1:47002");
				expect(saved.embeddedSidecar).toBe(false);
				expect(saved.bridgeId).toBeUndefined();
			});

			// Now go offline and click Sync Now in MasterBridgeSyncPanel: must NOT show br_A's v87
			offline = true;
			const syncBtn = await screen.findByTestId("master-sync-now-btn");
			fireEvent.click(syncBtn);

			await waitFor(() => {
				expect(offlineMasterStateCalls).toBeGreaterThanOrEqual(1);
				expect(
					screen.getByTestId("master-sync-error").textContent ?? "",
				).toContain(t("masterBridgeSync.syncFailed"));
				expect(screen.queryByText(/v87/)).toBeNull();
			});
		});

		it("R23 Fix1 (Astra B1 / Neon NB#2): blocks loopback WS and HTTP hash-discovery prefills on mobile without clobbering paired WSS session or leaking unhandled rejections", async () => {
			setLocale("en");
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			const origWebSocket = globalThis.WebSocket;
			const origHash = window.location.hash;
			const unhandledRejections: unknown[] = [];
			const onUnhandledRejection = (reason: unknown) => {
				unhandledRejections.push(reason);
			};
			process.on("unhandledRejection", onUnhandledRejection);

			const wsUrls: string[] = [];
			const wsCtorSpy = vi.fn((url: string) => {
				wsUrls.push(String(url));
				return {
					readyState: 0,
					close: vi.fn(),
					send: vi.fn(),
					addEventListener: vi.fn(),
					removeEventListener: vi.fn(),
				};
			});

			try {
				win.Capacitor = { isNativePlatform: () => true };
				globalThis.WebSocket = wsCtorSpy as unknown as typeof WebSocket;

				const goodRelayUrl = "wss://relay.example.test/relay/client";
				const goodBridgeId = "br_good_1";
				const goodTargetKey = `relay|${goodRelayUrl}|${goodBridgeId}`;

				const seedGoodMobileSession = () => {
					cleanup();
					resetLocalBridgeRelayTransport();
					localStorage.clear();
					sessionStorage.clear();
					saveLocalBridgeConfig({
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "relay",
						relayUrl: goodRelayUrl,
						bridgeId: goodBridgeId,
					});
					setLocalBridgeToken("tok_good_1", true, goodTargetKey);
				};

				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));

				// Case A: Pending hash discovery with loopback WebSocket relay (ws://localhost:3940, br_bad_ws, no pairing code)
				seedGoodMobileSession();
				wsUrls.length = 0;
				wsCtorSpy.mockClear();
				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("ws://localhost:3940")}&bridge=br_bad_ws`;

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});
				await new Promise((r) => setTimeout(r, 30));

				expect(loadLocalBridgeConfig().transportMode).toBe("relay");
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(
					wsUrls.some((url) => url.startsWith("ws://localhost:3940")),
				).toBe(false);
				expect(unhandledRejections).toEqual([]);

				// Case B: Pending hash discovery with loopback HTTP URL (http://127.0.0.1:3940, no pairing code)
				seedGoodMobileSession();
				wsUrls.length = 0;
				wsCtorSpy.mockClear();
				window.location.hash = `#naia-bridge?url=${encodeURIComponent("http://127.0.0.1:3940")}`;

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});
				await new Promise((r) => setTimeout(r, 30));

				expect(loadLocalBridgeConfig().transportMode).toBe("relay");
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(unhandledRejections).toEqual([]);
			} finally {
				process.off("unhandledRejection", onUnhandledRejection);
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				window.location.hash = origHash;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R24 Fix1 (Astra B1 & NB2): preserves existing paired mobile WSS session across partial, unconfirmed, failed-replacement, and blocked-HTTP hash discoveries", async () => {
			setLocale("en");
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			const origWebSocket = globalThis.WebSocket;
			const origHash = window.location.hash;
			const tokenClearedSpy = vi.fn();
			const unsubCleared = onLocalBridgeTokenCleared(tokenClearedSpy);

			let failedPairAttempts = 0;
			const failedPairUrls: string[] = [];

			class MockFailingRelayWs {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				readyState = MockFailingRelayWs.CONNECTING;
				private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(public readonly url: string) {
					queueMicrotask(() => {
						this.readyState = MockFailingRelayWs.OPEN;
						this.emit("open", {});
					});
				}
				addEventListener(type: string, fn: (ev: unknown) => void) {
					if (!this.listeners.has(type)) this.listeners.set(type, new Set());
					this.listeners.get(type)!.add(fn);
				}
				removeEventListener(type: string, fn: (ev: unknown) => void) {
					this.listeners.get(type)?.delete(fn);
				}
				emit(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
				send(raw: string) {
					const msg = JSON.parse(raw) as { type?: string; requestId?: string; path?: string };
					if (msg.type === "client_pair") {
						failedPairAttempts += 1;
						failedPairUrls.push(this.url);
						queueMicrotask(() => {
							this.emit("message", {
								data: JSON.stringify({
									type: "client_pair_result",
									ok: false,
									errorCode: "invalid_pairing_code",
								}),
							});
						});
						return;
					}
					if (msg.type === "relay_http_request" && msg.requestId) {
						queueMicrotask(() => {
							const status = msg.path?.includes("/v1/pair/exchange") ? 401 : 200;
							const body = msg.path?.includes("/v1/pair/exchange")
								? JSON.stringify({ error: "invalid_pairing_code" })
								: JSON.stringify({ ok: true, adapters: [{ id: "agy", available: true }] });
							this.emit("message", {
								data: JSON.stringify({
									type: "relay_http_response",
									requestId: msg.requestId,
									status,
									headers: { "content-type": "application/json" },
									body,
								}),
							});
						});
					}
				}
				close() {
					this.readyState = MockFailingRelayWs.CLOSED;
				}
			}

			try {
				win.Capacitor = { isNativePlatform: () => true };
				globalThis.WebSocket = MockFailingRelayWs as unknown as typeof WebSocket;

				const goodRelayUrl = "wss://relay.example.test/relay/client";
				const goodBridgeId = "br_good_1";
				const goodTargetKey = `relay|${goodRelayUrl}|${goodBridgeId}`;

				const seedGoodMobileSession = () => {
					cleanup();
					resetPendingLocalBridgeHashDiscoveryForTests();
					resetLocalBridgeRelayTransport();
					localStorage.clear();
					sessionStorage.clear();
					tokenClearedSpy.mockClear();
					saveLocalBridgeConfig({
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "relay",
						relayUrl: goodRelayUrl,
						bridgeId: goodBridgeId,
					});
					setLocalBridgeToken("tok_good_1", true, goodTargetKey);
				};

				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));

				// Case 1: Partial remote discovery (different remote wss:// without bridgeId)
				seedGoodMobileSession();
				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://other.example.test/relay/client")}`;
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);

				// Case 2: Partial remote discovery (different bridgeId without relayUrl)
				seedGoodMobileSession();
				window.location.hash = "#naia-bridge?bridge=br_other";
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);

				// Case 3: Complete different remote WSS target without code -> draft only; failed pair preserves existing session
				seedGoodMobileSession();
				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://other.example.test/relay/client")}&bridge=br_other`;
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement).value,
					).toBe("wss://other.example.test/relay/client");
					expect(
						(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement).value,
					).toBe("br_other");
				});
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);

				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "999999" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(failedPairAttempts).toBe(1);
					expect(failedPairUrls[0]).toContain("other.example.test");
					expect(failedPairUrls[0]).toContain("bridgeId=br_other");
					expect(
						(screen.getByTestId("local-bridge-pair-btn") as HTMLButtonElement)
							.disabled,
					).toBe(false);
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.statusPairFailedFallback"));
				});
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);

				// Case 4: Loopback HTTP discovery with 6-digit code run through boot auto-pair -> unconsumed -> settings displays warning
				seedGoodMobileSession();
				const loopbackHash = "#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=123456";
				bootstrapLocalBridgeHashDiscovery({
					location: {
						hash: loopbackHash,
						pathname: "/app",
						search: "",
					} as Location,
					history: {
						replaceState: vi.fn(),
					} as unknown as History,
				} as unknown as Window);
				const autoPaired = await runPendingLocalBridgeAutoPair({
					fetchImpl: fetchImpl as unknown as typeof fetch,
					accountTokenOverride: null,
				});
				expect(autoPaired).toBe(false);
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-pair-status").textContent ?? "",
					).toContain(t("localBridge.mobileRemoteWssRequired"));
				});
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);
			} finally {
				unsubCleared();
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				window.location.hash = origHash;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R24 Fix2 (r1 Blocker #1): editing a discovered replacement draft keeps active paired session intact and targets edited draft on Pair", async () => {
			setLocale("en");
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			const origWebSocket = globalThis.WebSocket;
			const origHash = window.location.hash;
			const tokenClearedSpy = vi.fn();
			const unsubCleared = onLocalBridgeTokenCleared(tokenClearedSpy);

			const pairAttempts: Array<{ url: string; bridgeId?: string }> = [];

			class MockDraftEditRelayWs {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				readyState = MockDraftEditRelayWs.CONNECTING;
				private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(public readonly url: string) {
					queueMicrotask(() => {
						this.readyState = MockDraftEditRelayWs.OPEN;
						this.emit("open", {});
					});
				}
				addEventListener(type: string, fn: (ev: unknown) => void) {
					if (!this.listeners.has(type)) this.listeners.set(type, new Set());
					this.listeners.get(type)!.add(fn);
				}
				removeEventListener(type: string, fn: (ev: unknown) => void) {
					this.listeners.get(type)?.delete(fn);
				}
				emit(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
				send(raw: string) {
					const msg = JSON.parse(raw) as {
						type?: string;
						bridgeId?: string;
						requestId?: string;
						path?: string;
					};
					if (msg.type === "client_pair") {
						pairAttempts.push({ url: this.url, bridgeId: msg.bridgeId });
						queueMicrotask(() => {
							this.emit("message", {
								data: JSON.stringify({
									type: "client_pair_result",
									ok: false,
									errorCode: "invalid_pairing_code",
								}),
							});
						});
						return;
					}
					if (msg.type === "relay_http_request" && msg.requestId) {
						queueMicrotask(() => {
							const status = msg.path?.includes("/v1/pair/exchange") ? 401 : 200;
							const body = msg.path?.includes("/v1/pair/exchange")
								? JSON.stringify({ error: "invalid_pairing_code" })
								: JSON.stringify({
										ok: true,
										adapters: [{ id: "agy", available: true }],
									});
							this.emit("message", {
								data: JSON.stringify({
									type: "relay_http_response",
									requestId: msg.requestId,
									status,
									headers: { "content-type": "application/json" },
									body,
								}),
							});
						});
					}
				}
				close() {
					this.readyState = MockDraftEditRelayWs.CLOSED;
				}
			}

			try {
				win.Capacitor = { isNativePlatform: () => true };
				globalThis.WebSocket = MockDraftEditRelayWs as unknown as typeof WebSocket;

				const goodRelayUrl = "wss://relay.example.test/relay/client";
				const goodBridgeId = "br_good_1";
				const goodTargetKey = `relay|${goodRelayUrl}|${goodBridgeId}`;

				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				localStorage.clear();
				sessionStorage.clear();
				saveLocalBridgeConfig({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "relay",
					relayUrl: goodRelayUrl,
					bridgeId: goodBridgeId,
				});
				setLocalBridgeToken("tok_good_1", true, goodTargetKey);

				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://other.example.test/relay/client")}&bridge=br_other`;
				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
							.value,
					).toBe("wss://other.example.test/relay/client");
					expect(
						(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
							.value,
					).toBe("br_other");
				});

				// Edit relay URL and bridge ID while discovery draft is active
				fireEvent.change(screen.getByTestId("local-bridge-relay-url"), {
					target: { value: "wss://edited.example.test/relay/client" },
				});
				fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
					target: { value: "br_edited" },
				});

				expect(
					(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
						.value,
				).toBe("wss://edited.example.test/relay/client");
				expect(
					(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
						.value,
				).toBe("br_edited");
				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);

				// Attempt pairing with a failing code -> sends client_pair to edited draft while preserving active session
				fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
					target: { value: "999999" },
				});
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

				await waitFor(() => {
					expect(pairAttempts.length).toBe(1);
					expect(pairAttempts[0]?.url).toContain("edited.example.test");
					expect(pairAttempts[0]?.url).toContain("bridgeId=br_edited");
					expect(pairAttempts[0]?.bridgeId).toBe("br_edited");
					expect(
						(screen.getByTestId("local-bridge-pair-btn") as HTMLButtonElement)
							.disabled,
					).toBe(false);
				});

				expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
				expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
				expect(getLocalBridgeToken(goodTargetKey)).toBe("tok_good_1");
				expect(tokenClearedSpy).toHaveBeenCalledTimes(0);
			} finally {
				unsubCleared();
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				window.location.hash = origHash;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R24 Fix2 (r1 Blocker #2): successful Account Quick Connect clears earlier discovery draft and targets the connected bridge on Probe", async () => {
			setLocale("en");
			const win = window as unknown as {
				Capacitor?: { isNativePlatform?: () => boolean };
			};
			const prevCapacitor = win.Capacitor;
			const origWebSocket = globalThis.WebSocket;
			const origHash = window.location.hash;

			const probeRequestUrls: string[] = [];

			class MockAccountQuickConnectRelayWs {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				readyState = MockAccountQuickConnectRelayWs.CONNECTING;
				private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(public readonly url: string) {
					queueMicrotask(() => {
						this.readyState = MockAccountQuickConnectRelayWs.OPEN;
						this.emit("open", {});
					});
				}
				addEventListener(type: string, fn: (ev: unknown) => void) {
					if (!this.listeners.has(type)) this.listeners.set(type, new Set());
					this.listeners.get(type)!.add(fn);
				}
				removeEventListener(type: string, fn: (ev: unknown) => void) {
					this.listeners.get(type)?.delete(fn);
				}
				emit(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
				send(raw: string) {
					const msg = JSON.parse(raw) as {
						type?: string;
						requestId?: string;
						path?: string;
					};
					if (msg.type === "client_pair") {
						queueMicrotask(() => {
							this.emit("message", {
								data: JSON.stringify({
									type: "client_pair_result",
									ok: true,
									token: "tok_acct_1",
									expiresAt: Date.now() + 60_000,
								}),
							});
						});
						return;
					}
					if (msg.type === "rpc_request" && msg.requestId) {
						if (msg.path?.includes("/health")) {
							probeRequestUrls.push(this.url);
						}
						queueMicrotask(() => {
							const body = msg.path?.includes("/v1/adapters")
								? {
										ok: true,
										adapters: [{ id: "agy", available: true }],
									}
								: {
										ok: true,
										version: "0.1.0",
										adapters: [{ id: "agy", available: true }],
									};
							this.emit("message", {
								data: JSON.stringify({
									type: "rpc_response",
									requestId: msg.requestId,
									status: 200,
									headers: { "content-type": "application/json" },
									body,
								}),
							});
						});
					}
				}
				close() {
					this.readyState = MockAccountQuickConnectRelayWs.CLOSED;
				}
			}

			try {
				win.Capacitor = { isNativePlatform: () => true };
				globalThis.WebSocket =
					MockAccountQuickConnectRelayWs as unknown as typeof WebSocket;

				const goodRelayUrl = "wss://relay.example.test/relay/client";
				const goodBridgeId = "br_good_1";
				const goodTargetKey = `relay|${goodRelayUrl}|${goodBridgeId}`;
				const accountRelayUrl = "wss://account.example.test/relay/client";
				const accountBridgeId = "br_account_1";

				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				localStorage.clear();
				sessionStorage.clear();
				saveLocalBridgeConfig({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "relay",
					relayUrl: goodRelayUrl,
					bridgeId: goodBridgeId,
				});
				setLocalBridgeToken("tok_good_1", true, goodTargetKey);

				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://other.example.test/relay/client")}&bridge=br_other`;

				const accountSnapshot = {
					accountId: "acct_r24",
					masterBridgeId: accountBridgeId,
					masterEpoch: 1,
					relayUrl: accountRelayUrl,
					bridges: [
						{
							bridgeId: accountBridgeId,
							deviceName: "Account Master PC",
							platform: "win32",
							role: "master" as const,
							online: true,
							relayUrl: accountRelayUrl,
						},
					],
				};
				const discoveryClient = {
					fetchAccountMaster: vi.fn(async () => accountSnapshot),
					promotePcAsMaster: vi.fn(async () => accountSnapshot),
				} as unknown as AccountMasterDiscoveryClient;
				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
						accountDiscoveryClient={discoveryClient}
						accountTokenOverride="tok_r24_acct"
						accountApiBaseUrlOverride="https://api.example.test"
					/>,
				);

				// Verify pending discovery draft is initially visible in advanced inputs
				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
							.value,
					).toBe("wss://other.example.test/relay/client");
					expect(
						(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
							.value,
					).toBe("br_other");
				});

				// Quick Connect to the account master bridge
				const connectBtn = await screen.findByTestId(
					"account-bridge-connect-btn",
				);
				fireEvent.click(connectBtn);

				// Advanced inputs must now reflect the newly connected account master (NOT the stale discovery draft)
				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
							.value,
					).toBe(accountRelayUrl);
					expect(
						(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
							.value,
					).toBe(accountBridgeId);
				});

				// Clicking Probe must target the connected account master, never other.example.test / br_other
				probeRequestUrls.length = 0;
				fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));

				await waitFor(() => {
					expect(
						probeRequestUrls.some(
							(url) =>
								url.includes("account.example.test") &&
								url.includes(`bridgeId=${accountBridgeId}`),
						),
					).toBe(true);
				});
				expect(
					probeRequestUrls.some(
						(url) =>
							url.includes("other.example.test") || url.includes("br_other"),
					),
				).toBe(false);
			} finally {
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				window.location.hash = origHash;
				if (prevCapacitor === undefined) {
					delete win.Capacitor;
				} else {
					win.Capacitor = prevCapacitor;
				}
			}
		});

		it("R25 Astra B2 + Neon NB1: probing, failed pairing, and aborted pairing on draft relay B keep active relay A WSS chat stream open and UI intact", async () => {
			const origHash = window.location.hash;
			const origWebSocket = globalThis.WebSocket;

			const relayAUrl = "wss://relay-a.example.test/relay/client";
			const bridgeAId = "br_A";
			const targetAKey = `relay|${relayAUrl}|${bridgeAId}`;
			const relayBUrl = "wss://relay-b.example.test/relay/client";
			const bridgeBId = "br_B";

			const wsAInstances: MockDualRelayWs[] = [];
			let wsAClosedCount = 0;
			let releaseChatChunk2: (() => void) | null = null;
			let releasePairBHold: (() => void) | null = null;
			let pairBAttempt = 0;

			class MockDualRelayWs {
				static OPEN = 1;
				static CLOSED = 3;
				readyState = MockDualRelayWs.OPEN;
				url: string;
				private listeners = new Map<string, Set<(ev: unknown) => void>>();
				constructor(url: string) {
					this.url = url;
					if (url.includes("relay-a.example.test")) {
						wsAInstances.push(this);
					}
					queueMicrotask(() => {
						this.emit("open", {});
					});
				}
				addEventListener(type: string, fn: (ev: unknown) => void) {
					if (!this.listeners.has(type)) this.listeners.set(type, new Set());
					this.listeners.get(type)!.add(fn);
				}
				removeEventListener(type: string, fn: (ev: unknown) => void) {
					this.listeners.get(type)?.delete(fn);
				}
				private emit(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
				send(raw: string) {
					const msg = JSON.parse(raw) as {
						type?: string;
						requestId?: string;
						path?: string;
						code?: string;
					};
					const isA = this.url.includes("relay-a.example.test");
					if (msg.type === "client_pair" || msg.type === "pair_request") {
						pairBAttempt += 1;
						if (pairBAttempt === 1) {
							queueMicrotask(() => {
								this.emit("message", {
									data: JSON.stringify({
										type: "client_pair_result",
										ok: false,
										errorCode: "invalid_code",
									}),
								});
							});
						} else {
							releasePairBHold = () => {
								this.emit("message", {
									data: JSON.stringify({
										type: "client_pair_result",
										ok: true,
										token: "tok_should_not_commit",
									}),
								});
							};
						}
						return;
					}
					if (msg.type === "rpc_request") {
						if (isA && msg.path === "/v1/chat/stream") {
							const reqId = msg.requestId!;
							queueMicrotask(() => {
								this.emit("message", {
									data: JSON.stringify({
										type: "rpc_chunk",
										requestId: reqId,
										event: "delta",
										data: { text: "Hello " },
									}),
								});
								releaseChatChunk2 = () => {
									this.emit("message", {
										data: JSON.stringify({
											type: "rpc_chunk",
											requestId: reqId,
											event: "delta",
											data: { text: "from A" },
										}),
									});
									this.emit("message", {
										data: JSON.stringify({
											type: "rpc_chunk",
											requestId: reqId,
											event: "done",
											data: {},
										}),
									});
								};
							});
							return;
						}
						queueMicrotask(() => {
							const body = isA
								? msg.path?.includes("/v1/adapters")
									? { ok: true, adapters: [{ id: "agy", available: true }] }
									: msg.path?.includes("/v1/master-state/snapshot")
										? { ok: false }
										: {
												ok: true,
												version: "2.0.0-A",
												adapters: [{ id: "agy", available: true }],
											}
								: {
										ok: true,
										version: "2.0.0-B",
										adapters: [{ id: "claude", available: true }],
									};
							this.emit("message", {
								data: JSON.stringify({
									type: "rpc_response",
									requestId: msg.requestId,
									status: msg.path?.includes("/v1/master-state/snapshot")
										? 404
										: 200,
									headers: { "content-type": "application/json" },
									body,
								}),
							});
						});
					}
				}
				close() {
					if (this.url.includes("relay-a.example.test")) {
						wsAClosedCount += 1;
					}
					this.readyState = MockDualRelayWs.CLOSED;
					this.emit("close", {});
				}
			}

			try {
				globalThis.WebSocket =
					MockDualRelayWs as unknown as typeof WebSocket;
				localStorage.clear();
				sessionStorage.clear();
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();

				saveLocalBridgeConfig({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "relay",
					relayUrl: relayAUrl,
					bridgeId: bridgeAId,
				});
				setLocalBridgeToken("tok_relay_A", true, targetAKey);

				window.location.hash = `#naia-bridge?relay=${encodeURIComponent(relayBUrl)}&bridge=${bridgeBId}&code=111111`;

				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-connected-pill"),
					).toBeDefined();
				});
				expect(getLastLocalBridgeHealth(targetAKey)?.version).toBe("2.0.0-A");

				const receivedText: string[] = [];
				let chatDone = false;
				const agent = createLocalBridgeAgent({
					fetchImpl: fetchImpl as unknown as typeof fetch,
					emit: (_event, line) => {
						const res = JSON.parse(line) as { type?: string; text?: string };
						if (res.type === "text" && res.text) {
							receivedText.push(res.text);
						}
						if (res.type === "finish") {
							chatDone = true;
						}
					},
				});
				agent.sendLine(
					JSON.stringify({
						type: "chat_request",
						requestId: "req-b2-1",
						text: "ping A",
					}),
				);

				await waitFor(() => {
					expect(releaseChatChunk2).not.toBeNull();
					expect(receivedText.join("")).toBe("Hello ");
				});

				// (a) Probe draft B -> relay A WS stays OPEN, Step 2 shows B unpaired reachability, top pill & cached health stay on A, Step 3 adapters stay on Bridge A
				fireEvent.click(screen.getByTestId("local-bridge-probe-btn"));
				await waitFor(() => {
					expect(
						screen.getByTestId("local-bridge-health-status").textContent,
					).toBe(
						t("localBridge.healthReachableUnpairedVersion", {
							version: "2.0.0-B",
						}),
					);
				});
				expect(
					screen.getByTestId("local-bridge-health-status").textContent,
				).not.toBe(
					t("localBridge.healthConnectedVersion", { version: "2.0.0-B" }),
				);
				expect(wsAClosedCount).toBe(0);
				expect(wsAInstances[0]?.readyState).toBe(MockDualRelayWs.OPEN);
				expect(
					screen.getByTestId("local-bridge-connected-pill"),
				).toBeDefined();
				expect(getLastLocalBridgeHealth(targetAKey)?.version).toBe("2.0.0-A");
				expect(
					screen.getByTestId("local-bridge-health-status").textContent,
				).not.toContain("2.0.0-A");
				const adapterSelect = screen.getByTestId(
					"local-bridge-adapter",
				) as HTMLSelectElement;
				expect(adapterSelect.value).toBe("agy");
				const adapterOptionValues = Array.from(adapterSelect.options).map(
					(opt) => opt.value,
				);
				expect(adapterOptionValues).toContain("agy");
				expect(adapterOptionValues).not.toContain("claude");

				// (b) Click Pair on draft B with failing code -> relay A WS stays OPEN
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(pairBAttempt).toBe(1);
					expect(
						(screen.getByTestId("local-bridge-pair-btn") as HTMLButtonElement)
							.disabled,
					).toBe(false);
				});
				expect(wsAClosedCount).toBe(0);
				expect(wsAInstances[0]?.readyState).toBe(MockDualRelayWs.OPEN);

				// (c) Start a second Pair on draft B (held open), then abort by editing draft B's bridgeId -> relay A WS stays OPEN
				fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));
				await waitFor(() => {
					expect(releasePairBHold).not.toBeNull();
				});
				fireEvent.click(
					screen.getByTestId("local-bridge-advanced-connection-summary"),
				);
				fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
					target: { value: "br_B_edited" },
				});
				releasePairBHold!();
				await new Promise((r) => setTimeout(r, 20));
				expect(wsAClosedCount).toBe(0);
				expect(wsAInstances[0]?.readyState).toBe(MockDualRelayWs.OPEN);

				// Complete active chat stream on relay A cleanly
				releaseChatChunk2!();
				await waitFor(() => {
					expect(chatDone).toBe(true);
				});
				expect(receivedText.join("")).toBe("Hello from A");
			} finally {
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
				window.location.hash = origHash;
			}
		});

		it("R25 Astra NB2 + Neon NB2: switching local-openai -> codex -> local-openai and re-entering original endpoint pushes Master routing on blur", async () => {
			localStorage.clear();
			sessionStorage.clear();
			resetPendingLocalBridgeHashDiscoveryForTests();

			const httpUrl = "http://127.0.0.1:3940";
			const targetKey = `http|${httpUrl}`;
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "local-openai",
				endpoint: "http://127.0.0.1:11434/v1",
				model: "qwen3:8b",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok_nb2", true, targetKey);

			const pushedPatches: Array<Record<string, unknown>> = [];
			const fetchImpl = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					if (url.endsWith("/health")) {
						return jsonResponse({
							ok: true,
							version: "2.0.0",
							adapters: [
								{ id: "local-openai", available: true },
								{ id: "codex", available: true },
							],
						});
					}
					if (url.endsWith("/v1/adapters")) {
						return jsonResponse({
							ok: true,
							adapters: [
								{ id: "local-openai", available: true },
								{ id: "codex", available: true },
							],
						});
					}
					if (
						url.includes("/v1/master-state/domains/settings") ||
						url.includes("/v1/master-state/patch")
					) {
						const parsed = JSON.parse(String(init?.body ?? "{}")) as {
							patch?: Record<string, unknown>;
							payload?: Record<string, unknown>;
							data?: Record<string, unknown>;
						};
						const rec =
							parsed.payload ?? parsed.patch ?? parsed.data ?? parsed;
						if (rec && typeof rec === "object") pushedPatches.push(rec);
						return jsonResponse({
							ok: true,
							stateRev: pushedPatches.length + 1,
						});
					}
					if (url.includes("/v1/master-state/snapshot")) {
						return jsonResponse({
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "br_nb2",
							masterEpoch: 1,
							stateRev: pushedPatches.length + 1,
							updatedAt: "2026-12-30T11:00:00Z",
							domains: {
								settings: {
									bridgeAdapter: "local-openai",
									bridgeEndpoint: "http://127.0.0.1:11434/v1",
									bridgeLocalOpenAiModel: "qwen3:8b",
								},
							},
						});
					}
					return jsonResponse({ ok: true, models: [] });
				},
			);

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("local-bridge-connected-pill")).toBeDefined();
			});

			const engineSelect = screen.getByTestId(
				"local-bridge-adapter",
			) as HTMLSelectElement;
			fireEvent.change(engineSelect, { target: { value: "codex" } });
			fireEvent.change(engineSelect, { target: { value: "local-openai" } });

			pushedPatches.length = 0;

			const endpointInput = screen.getByTestId(
				"local-bridge-endpoint",
			) as HTMLInputElement;
			fireEvent.change(endpointInput, {
				target: { value: "http://127.0.0.1:11434/v1" },
			});
			fireEvent.blur(endpointInput);

			await waitFor(() => {
				expect(
					pushedPatches.some(
						(p) => p.bridgeEndpoint === "http://127.0.0.1:11434/v1",
					),
				).toBe(true);
			});
		});

		it("R25 Astra NB3: 403 device_revoked clears both pendingDiscoveryDraft and discovery pairing code", async () => {
			const origHash = window.location.hash;
			try {
				localStorage.clear();
				sessionStorage.clear();
				resetPendingLocalBridgeHashDiscoveryForTests();

				const httpUrl = "http://127.0.0.1:3940";
				const targetKey = `http|${httpUrl}`;
				saveLocalBridgeConfig({
					baseUrl: httpUrl,
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				});
				setLocalBridgeToken("tok_nb3", true, targetKey);

				window.location.hash = `#naia-bridge?url=${encodeURIComponent("http://127.0.0.1:4999")}&code=778899`;

				const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.endsWith("/health")) {
						return jsonResponse({
							ok: true,
							version: "2.0.0",
							adapters: [{ id: "agy", available: true }],
						});
					}
					if (url.endsWith("/v1/adapters")) {
						return jsonResponse({
							ok: true,
							adapters: [{ id: "agy", available: true }],
						});
					}
					if (url.includes("/v1/master-state/snapshot")) {
						return jsonResponse({ error: "device_revoked" }, 403);
					}
					return jsonResponse({ ok: true, devices: [] });
				});

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				fireEvent.click(
					screen.getByTestId("local-bridge-advanced-connection-summary"),
				);
				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-url") as HTMLInputElement).value,
					).toBe("http://127.0.0.1:4999");
					expect(
						(screen.getByTestId("local-bridge-pair-code") as HTMLInputElement)
							.value,
					).toBe("778899");
				});

				const syncBtn = await screen.findByTestId("master-sync-now-btn");
				fireEvent.click(syncBtn);

				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-url") as HTMLInputElement).value,
					).toBe(httpUrl);
					expect(
						(screen.getByTestId("local-bridge-pair-code") as HTMLInputElement)
							.value,
					).toBe("");
				});
			} finally {
				window.location.hash = origHash;
				resetPendingLocalBridgeHashDiscoveryForTests();
			}
		});

		it("R25 Fix1 Blocker 1: relay-URL-only hash discovery matching active relayUrl never inherits active bridgeId and stays in pendingDiscoveryDraft", async () => {
			const origHash = window.location.hash;
			try {
				localStorage.clear();
				sessionStorage.clear();
				resetPendingLocalBridgeHashDiscoveryForTests();

				const activeRelayUrl = "wss://relay.example.test/relay/client";
				const activeBridgeId = "br_active_1";
				const activeTargetKey = `relay|${activeRelayUrl}|${activeBridgeId}`;
				saveLocalBridgeConfig({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "relay",
					relayUrl: activeRelayUrl,
					bridgeId: activeBridgeId,
				});
				setLocalBridgeToken("tok_active_1", true, activeTargetKey);

				// Partial relay discovery with matching relayUrl but NO bridgeId
				window.location.hash = `#naia-bridge?relay=${encodeURIComponent(activeRelayUrl)}`;

				const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				fireEvent.click(
					screen.getByTestId("local-bridge-advanced-connection-summary"),
				);

				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
							.value,
					).toBe("");
				});
				expect(loadLocalBridgeConfig().bridgeId).toBe(activeBridgeId);
				expect(loadLocalBridgeConfig().relayUrl).toBe(activeRelayUrl);
				expect(getLocalBridgeToken(activeTargetKey)).toBe("tok_active_1");
			} finally {
				window.location.hash = origHash;
				resetPendingLocalBridgeHashDiscoveryForTests();
			}
		});

		it("R26 NB1: manual pairing against same normalized embedded HTTP URL preserves embeddedSidecar:true and bridgeId", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const httpUrl = "http://127.0.0.1:3940";
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
				embeddedSidecar: true,
				bridgeId: "br_embedded_manual_nb1",
			});

			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/pair/exchange")) {
					return jsonResponse({
						token: "tok_manual_nb1",
						tokenId: "tid-manual-nb1",
						expiresAt: Date.now() + 60_000,
					});
				}
				return jsonResponse({
					ok: true,
					version: "2.0.0",
					adapters: [{ id: "agy", available: true }],
				});
			});

			render(
				<LocalBridgeSettingsSection
					viewMode="full"
					fetchImpl={fetchImpl as unknown as typeof fetch}
				/>,
			);

			fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
				target: { value: "123456" },
			});
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				expect(getLocalBridgeToken(`http|${httpUrl}`)).toBe("tok_manual_nb1");
			});
			expect(loadLocalBridgeConfig().embeddedSidecar).toBe(true);
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_embedded_manual_nb1");
		});

		it("R26 NB2: equivalent-target HTTP discovery pairing code clears on 403 device_revoked", async () => {
			const origHash = window.location.hash;
			try {
				localStorage.clear();
				sessionStorage.clear();
				resetPendingLocalBridgeHashDiscoveryForTests();

				const httpUrl = "http://127.0.0.1:44971";
				const targetKey = `http|${httpUrl}`;
				saveLocalBridgeConfig({
					baseUrl: httpUrl,
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				});
				setLocalBridgeToken("tok_nb2_active", true, targetKey);

				// Equivalent-target discovery WITH 6-digit pairing code (storedInDraft === false!)
				window.location.hash = `#naia-bridge?url=${encodeURIComponent(httpUrl)}&code=445566`;

				const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
					const url = String(input);
					if (url.includes("/v1/master-state/snapshot")) {
						return jsonResponse({ error: "device_revoked" }, 403);
					}
					return jsonResponse({
						ok: true,
						version: "2.0.0",
						adapters: [{ id: "agy", available: true }],
					});
				});

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-pair-code") as HTMLInputElement)
							.value,
					).toBe("445566");
				});

				const syncBtn = await screen.findByTestId("master-sync-now-btn");
				fireEvent.click(syncBtn);

				await waitFor(() => {
					expect(
						(screen.getByTestId("local-bridge-pair-code") as HTMLInputElement)
							.value,
					).toBe("");
				});
			} finally {
				window.location.hash = origHash;
				resetPendingLocalBridgeHashDiscoveryForTests();
			}
		});

		it("R26 NB3: editing draft bridgeId aborts in-flight draft relay probe socket immediately and re-enables Pair", async () => {
			const origWebSocket = globalThis.WebSocket;
			const origHash = window.location.hash;
			const sockets: MockProbeAbortWs[] = [];

			class MockProbeAbortWs {
				static readonly CONNECTING = 0;
				static readonly OPEN = 1;
				static readonly CLOSING = 2;
				static readonly CLOSED = 3;
				readyState = MockProbeAbortWs.CONNECTING;
				private readonly listeners = new Map<
					string,
					Set<(ev: unknown) => void>
				>();
				constructor(public readonly url: string) {
					sockets.push(this);
					queueMicrotask(() => {
						if (this.readyState === MockProbeAbortWs.CLOSED) return;
						this.readyState = MockProbeAbortWs.OPEN;
						this.emit("open", {});
					});
				}
				addEventListener(type: string, fn: (ev: unknown) => void) {
					const set = this.listeners.get(type) ?? new Set();
					set.add(fn);
					this.listeners.set(type, set);
				}
				removeEventListener(type: string, fn: (ev: unknown) => void) {
					this.listeners.get(type)?.delete(fn);
				}
				emit(type: string, ev: unknown) {
					for (const fn of this.listeners.get(type) ?? []) fn(ev);
				}
				send() {
					// Hold probe request pending indefinitely
				}
				close() {
					this.readyState = MockProbeAbortWs.CLOSED;
					this.emit("close", { code: 1000, reason: "closed" });
				}
			}

			try {
				globalThis.WebSocket = MockProbeAbortWs as unknown as typeof WebSocket;
				localStorage.clear();
				sessionStorage.clear();
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();

				const httpUrl = "http://127.0.0.1:44972";
				const targetKey = `http|${httpUrl}`;
				saveLocalBridgeConfig({
					baseUrl: httpUrl,
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				});
				setLocalBridgeToken("tok_nb3_http", true, targetKey);

				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://relay-nb3.example.test/relay/client")}&bridge=br_old_draft&code=112233`;

				const fetchImpl = vi.fn(async () =>
					jsonResponse({
						ok: true,
						version: "2.0.0",
						adapters: [{ id: "agy", available: true }],
					}),
				);

				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);

				fireEvent.click(
					screen.getByTestId("local-bridge-advanced-connection-summary"),
				);

				const probeBtn = screen.getByTestId(
					"local-bridge-probe-btn",
				) as HTMLButtonElement;
				const pairBtn = screen.getByTestId(
					"local-bridge-pair-btn",
				) as HTMLButtonElement;

				await waitFor(() => {
					expect(probeBtn.disabled).toBe(false);
					expect(pairBtn.disabled).toBe(false);
				});

				// Start draft relay Probe -> holds socket open and sets busy=true
				fireEvent.click(probeBtn);
				await waitFor(() => {
					expect(sockets.length).toBe(1);
					expect(pairBtn.disabled).toBe(true);
				});

				// Edit draft bridgeId -> must immediately abort/close obsolete probe WS and clear busy
				fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
					target: { value: "br_new_draft" },
				});

				await waitFor(() => {
					expect(sockets[0]!.readyState).toBe(MockProbeAbortWs.CLOSED);
					expect(pairBtn.disabled).toBe(false);
				});
			} finally {
				window.location.hash = origHash;
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
				globalThis.WebSocket = origWebSocket;
			}
		});

		it("R27 Astra NB1 & NB3: unpaired desktop/web with partial relay discovery disables Probe/Pair, sets data-track-id, and shows localized guidance", async () => {
			const origHash = window.location.hash;
			try {
				localStorage.clear();
				sessionStorage.clear();
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();

				// Unpaired desktop/web with partial relay discovery (relayUrl + code, missing bridgeId)
				window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://relay-partial.example.test/relay/client")}&code=654321`;

				render(<LocalBridgeSettingsSection viewMode="full" />);

				const probeBtn = screen.getByTestId(
					"local-bridge-probe-btn",
				) as HTMLButtonElement;
				const pairBtn = screen.getByTestId(
					"local-bridge-pair-btn",
				) as HTMLButtonElement;

				expect(probeBtn.getAttribute("data-track-id")).toBe(
					"settings.local-bridge.probe",
				);
				expect(pairBtn.getAttribute("data-track-id")).toBe(
					"settings.local-bridge.pair",
				);

				await waitFor(() => {
					expect(probeBtn.disabled).toBe(true);
					expect(pairBtn.disabled).toBe(true);
				});

				const hint = screen.getByTestId("local-bridge-relay-incomplete-hint");
				expect(hint.textContent?.trim().length).toBeGreaterThan(0);
			} finally {
				window.location.hash = origHash;
				resetPendingLocalBridgeHashDiscoveryForTests();
				resetLocalBridgeRelayTransport();
			}
		});

		it("R28 B4: unchecking persistToken reclaims localStorage token space first under tight quota and surfaces error when config write still fails", async () => {
			localStorage.clear();
			sessionStorage.clear();
			const httpUrl = "http://127.0.0.1:3940";
			const targetKey = `http|${httpUrl}`;
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok_r28_b4_persistent_token", true, targetKey);

			const fetchImpl = vi.fn(async () =>
				jsonResponse({
					ok: true,
					version: "2.0.0",
					adapters: [{ id: "agy", available: true }],
				}),
			);

			// (a) Tight quota: LOCAL_BRIDGE_CONFIG_KEY cannot grow by 1 byte ("true"->"false") while token is still in localStorage
			const origSetItem = Storage.prototype.setItem;
			const origGetItem = Storage.prototype.getItem;
			const tightSpy = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (
						this === localStorage &&
						key === LOCAL_BRIDGE_CONFIG_KEY &&
						origGetItem.call(this, LOCAL_BRIDGE_TOKEN_KEY) !== null
					) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			try {
				const { unmount } = render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				const checkbox = screen.getByTestId(
					"local-bridge-persist-token",
				) as HTMLInputElement;
				expect(checkbox.checked).toBe(true);

				fireEvent.click(checkbox);

				// Reclaiming localStorage token space first lets BOTH migration and persistToken:false succeed!
				expect(checkbox.checked).toBe(false);
				expect(loadLocalBridgeConfig().persistToken).toBe(false);
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
					"tok_r28_b4_persistent_token",
				);
				unmount();
			} finally {
				tightSpy.mockRestore();
			}

			// (b) When LOCAL_BRIDGE_CONFIG_KEY write still throws even after space reclaim, checkbox stays synced to true and localized error is shown
			localStorage.clear();
			sessionStorage.clear();
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok_r28_b4_fail_cfg", true, targetKey);

			const alwaysThrowCfgSpy = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			try {
				const { unmount } = render(
					<LocalBridgeSettingsSection
						viewMode="full"
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				const checkbox = screen.getByTestId(
					"local-bridge-persist-token",
				) as HTMLInputElement;
				expect(checkbox.checked).toBe(true);

				fireEvent.click(checkbox);

				expect(checkbox.checked).toBe(true);
				expect(loadLocalBridgeConfig().persistToken).toBe(true);
				// Rolled back: persistent token remains in localStorage and sessionStorage is empty
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
					"tok_r28_b4_fail_cfg",
				);
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(
					screen.getByText((content) =>
						content.includes(t("localBridge.persistOptOutFailed")),
					),
				).toBeTruthy();
				unmount();
			} finally {
				alwaysThrowCfgSpy.mockRestore();
			}

			// (c) When BOTH LOCAL_BRIDGE_CONFIG_KEY write AND rollback restore to localStorage throw, fail closed (invalidate session & clear both storages)
			localStorage.clear();
			sessionStorage.clear();
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok_r28_b4_fail_both", true, targetKey);

			const onBridgeDeactivated = vi.fn();
			const alwaysThrowLocalSpy = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key: string, value: string) {
					if (
						this === localStorage &&
						(key === LOCAL_BRIDGE_CONFIG_KEY || key === LOCAL_BRIDGE_TOKEN_KEY)
					) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});

			try {
				render(
					<LocalBridgeSettingsSection
						viewMode="full"
						onBridgeDeactivated={onBridgeDeactivated}
						fetchImpl={fetchImpl as unknown as typeof fetch}
					/>,
				);
				const checkbox = screen.getByTestId(
					"local-bridge-persist-token",
				) as HTMLInputElement;
				expect(checkbox.checked).toBe(true);

				fireEvent.click(checkbox);

				expect(onBridgeDeactivated).toHaveBeenCalledTimes(1);
				expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
				const enableToggle = screen.getByTestId(
					"local-bridge-enable-toggle",
				) as HTMLInputElement;
				expect(enableToggle.checked).toBe(false);
				expect(
					screen.getByText((content) =>
						content.includes(t("localBridge.persistOptOutFailed")),
					),
				).toBeTruthy();
			} finally {
				alwaysThrowLocalSpy.mockRestore();
			}
		});
	});
});
