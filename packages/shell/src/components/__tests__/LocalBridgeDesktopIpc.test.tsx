// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { LocalBridgeSettingsSection } from "../LocalBridgeSettingsSection";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	clearLocalBridgeToken,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenTargetKey,
	loadLocalBridgeConfig,
	resetLocalBridgeRelayTransport,
	resetPendingLocalBridgeHashDiscoveryForTests,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
import type {
	AccountMasterDiscoveryClient,
	AccountMasterSnapshot,
} from "../../lib/web-runtime/account-master-discovery";
import {
	type DesktopIpcInvoke,
	autoStartAndPairDesktopBridge,
	getDesktopSidecarStatus,
	isDesktopBridgeIpcAvailable,
	startDesktopSidecar,
	stopDesktopSidecar,
} from "../../lib/web-runtime/local-bridge-desktop-ipc";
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

describe("LocalBridgeDesktopIpc & LocalBridgeSettingsSection (Phase 2d)", () => {
	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		setLocalBridgeAgent(null);
		setWebChatEngine("direct");
		delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
		await setLocale("ko");
	});

	afterEach(async () => {
		cleanup();
		vi.restoreAllMocks();
		delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
		await setLocale("en");
	});

	it("auto-starts sidecar, pairs with 6-digit code, switches engine to local-bridge, stores token in localStorage by default, and never logs pairingCode [H3, M8]", async () => {
		const rawPairingCode = "847291";
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "stopped",
					host: null,
					port: null,
					pairing_code: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 43123,
					pairing_code: rawPairingCode,
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "http://127.0.0.1:43123/v1/pair/exchange") {
				expect(init?.method).toBe("POST");
				const parsed = JSON.parse(String(init?.body ?? "{}")) as { code?: string };
				expect(parsed.code).toBe(rawPairingCode);
				return jsonResponse({
					token: "desktop-session-token-abc",
					tokenId: "tok-desktop-1",
					expiresAt: Date.now() + 86_400_000,
				});
			}
			if (url === "http://127.0.0.1:43123/v1/hardware") {
				return jsonResponse({
					gpus: [],
					gpuCount: 0,
					voiceEngine: { reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" },
				});
			}
			if (url === "http://127.0.0.1:43123/v1/exec/status") {
				return jsonResponse({ enabled: false });
			}
			if (url === "http://127.0.0.1:43123/v1/llm/providers") {
				return jsonResponse({ providers: [] });
			}
			if (url === "http://127.0.0.1:43123/v1/browser/status") {
				return jsonResponse({ enabled: false, connected: false, targetCount: 0 });
			}
			if (url === "http://127.0.0.1:43123/v1/adapters") {
				return jsonResponse({ adapters: [{ id: "agy", available: true }] });
			}
			if (url.startsWith("http://127.0.0.1:43123/v1/models")) {
				return jsonResponse({ models: [] });
			}
			throw new Error(`unexpected fetch URL: ${url}`);
		});

		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		render(
			<LocalBridgeSettingsSection
				fetchImpl={fetchMock as unknown as typeof fetch}
				desktopIpc={{ invokeFn: invokeMock }}
			/>,
		);

		const startBtn = screen.getByRole("button", {
			name: "내장 브리지 시작 및 자동 페어링",
		});
		fireEvent.click(startBtn);

		await waitFor(() => {
			expect(getWebChatEngine()).toBe("local-bridge");
		});
		expect(getLocalBridgeAgent()).not.toBeNull();
		expect(invokeMock).toHaveBeenCalledWith("naia_bridge_sidecar_start", {
			allowExec: false,
			allowBrowser: false,
		});
		const calledUrls = fetchMock.mock.calls.map(([url]) => String(url));
		expect(
			calledUrls.filter((u) => u === "http://127.0.0.1:43123/v1/pair/exchange"),
		).toHaveLength(1);
		expect(calledUrls).toEqual(
			expect.arrayContaining([
				"http://127.0.0.1:43123/v1/pair/exchange",
				"http://127.0.0.1:43123/v1/hardware",
				"http://127.0.0.1:43123/v1/exec/status",
				"http://127.0.0.1:43123/v1/llm/providers",
				"http://127.0.0.1:43123/v1/browser/status",
				"http://127.0.0.1:43123/v1/adapters",
			]),
		);

		// URL updated to ephemeral loopback port
		const urlInput = screen.getByTestId("local-bridge-url") as HTMLInputElement;
		expect(urlInput.value).toBe("http://127.0.0.1:43123");

		// Token stored in localStorage by default (persistToken default true)
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"desktop-session-token-abc",
		);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

		// Raw pairingCode must never be written to storage or console logs
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "").not.toContain(
			rawPairingCode,
		);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY) ?? "").not.toContain(
			rawPairingCode,
		);
		for (const spy of [logSpy, infoSpy, warnSpy, errorSpy]) {
			for (const call of spy.mock.calls) {
				expect(JSON.stringify(call)).not.toContain(rawPairingCode);
			}
		}
	});

	it("disables embedded start button and shows MAS notice when external-loopback or external_loopback_required is detected, keeping direct engine [H6]", async () => {
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "external-loopback",
					host: null,
					port: null,
					pairing_code: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				throw new Error(
					"external_loopback_required: macOS App Store sandbox uses user-launched naia-bridge on 127.0.0.1",
				);
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn();

		render(
			<LocalBridgeSettingsSection
				fetchImpl={fetchMock as unknown as typeof fetch}
				desktopIpc={{ invokeFn: invokeMock }}
			/>,
		);

		await waitFor(() => {
			const startBtn = screen.getByRole("button", {
				name: "내장 브리지 시작 및 자동 페어링",
			}) as HTMLButtonElement;
			expect(startBtn.disabled).toBe(true);
		});

		expect(screen.getByTestId("local-bridge-mas-notice").textContent).toContain(
			"macOS App Store 샌드박스 환경에서는 터미널에서 naia-bridge를 직접 실행한 뒤 아래 6자리 코드로 연결하세요.",
		);
		expect(getWebChatEngine()).toBe("direct");
		expect(fetchMock).not.toHaveBeenCalled();

		// Direct adapter test for external_loopback_required error path
		const autoResult = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		expect(autoResult.ok).toBe(false);
		if (!autoResult.ok) {
			expect(autoResult.externalLoopbackRequired).toBe(true);
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("stops embedded sidecar, revokes token, and reverts to direct engine on stop click", async () => {
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "stopped",
					host: null,
					port: null,
					pairing_code: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 44556,
					pairingCode: "112233",
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_stop") {
				return null;
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResponse({ token: "stop-test-token", tokenId: "tok-stop" });
			}
			if (url.endsWith("/v1/pair/revoke")) {
				return jsonResponse({ ok: true });
			}
			return jsonResponse({ ok: true });
		});

		render(
			<LocalBridgeSettingsSection
				fetchImpl={fetchMock as unknown as typeof fetch}
				desktopIpc={{ invokeFn: invokeMock }}
			/>,
		);

		fireEvent.click(
			screen.getByRole("button", { name: "내장 브리지 시작 및 자동 페어링" }),
		);
		await waitFor(() => {
			expect(getWebChatEngine()).toBe("local-bridge");
		});

		fireEvent.click(screen.getByRole("button", { name: "내장 브리지 중지" }));
		await waitFor(() => {
			expect(invokeMock).toHaveBeenCalledWith("naia_bridge_sidecar_stop", undefined);
		});
		expect(fetchMock).toHaveBeenCalledWith(
			"http://127.0.0.1:44556/v1/pair/revoke",
			expect.objectContaining({
				method: "POST",
				headers: { Authorization: "Bearer stop-test-token" },
			}),
		);
		expect(getWebChatEngine()).toBe("direct");
		expect(getLocalBridgeAgent()).toBeNull();
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
	});

	it("does not render desktop sidecar buttons in plain web environment", () => {
		expect(isDesktopBridgeIpcAvailable()).toBe(false);

		render(<LocalBridgeSettingsSection />);

		expect(
			screen.queryByRole("button", { name: "내장 브리지 시작 및 자동 페어링" }),
		).toBeNull();
		expect(screen.queryByRole("button", { name: "내장 브리지 중지" })).toBeNull();
		expect(screen.queryByTestId("local-bridge-desktop-section")).toBeNull();
	});

	it("exposes IPC wrappers and rejects non-loopback host in autoStartAndPairDesktopBridge", async () => {
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "stopped",
					host: null,
					port: null,
					pairingCode: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "192.168.1.55",
					port: 41000,
					pairingCode: "999888",
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_stop") {
				return null;
			}
			return null;
		});

		expect(isDesktopBridgeIpcAvailable({ invokeFn: invokeMock })).toBe(true);
		const st = await getDesktopSidecarStatus({ invokeFn: invokeMock });
		expect(st.mode).toBe("stopped");

		const started = await startDesktopSidecar({ invokeFn: invokeMock });
		expect(started.host).toBe("192.168.1.55");

		const fetchMock = vi.fn();
		const rejected = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		expect(rejected.ok).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();

		await stopDesktopSidecar({ invokeFn: invokeMock });
		expect(invokeMock).toHaveBeenCalledWith("naia_bridge_sidecar_stop", undefined);
	});

	it("returns externalLoopbackRequired=true without calling pairing fetch when startDesktopSidecar resolves with mode='external-loopback' [H6, Phase 2d LOW #1]", async () => {
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: false,
					mode: "external-loopback",
					host: null,
					port: null,
					pairing_code: null,
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn();
		const result = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
			fetchImpl: fetchMock as unknown as typeof fetch,
		});

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.externalLoopbackRequired).toBe(true);
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("hides web-only desktop download note in desktop IPC environment while keeping 2-level execution mode UI", () => {
		const invokeMock = vi.fn<DesktopIpcInvoke>(async () => ({
			running: false,
			mode: "stopped",
			host: null,
			port: null,
			pairing_code: null,
			error: null,
		}));

		render(<LocalBridgeSettingsSection desktopIpc={{ invokeFn: invokeMock }} />);

		expect(screen.getByTestId("local-bridge-desktop-section")).toBeTruthy();
		expect(screen.queryByTestId("local-bridge-desktop-download-note")).toBeNull();
		expect(screen.getByTestId("local-bridge-execution-mode")).toBeTruthy();
		expect(screen.getByTestId("local-bridge-install-guide")).toBeTruthy();
	});

	it("hydrates persisted desktop bridge permissions and relayUrl on restart when omitted from opts [R15-H1]", async () => {
		localStorage.setItem("naia-adk-path", "/tmp/naia-adk-r15");
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_get_config") {
				return {
					base_url: "http://127.0.0.1:43123",
					transport_mode: "relay",
					relay_url: "wss://api.naia.land/relay",
					bridge_id: "br_saved_1",
					workspace_allow: ["/tmp/ws-alpha", "/tmp/ws-beta"],
					allow_exec: true,
					allow_browser: true,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 44123,
					pairing_code: "654321",
					bridge_id: "br_saved_1",
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			expect(String(input)).toBe("http://127.0.0.1:44123/v1/pair/exchange");
			return jsonResponse({
				token: "hydrated-tok-1",
				tokenId: "tok-h1",
				expiresAt: Date.now() + 86_400_000,
			});
		});

		const result = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
			fetchImpl: fetchMock as unknown as typeof fetch,
		});

		expect(result.ok).toBe(true);
		expect(invokeMock).toHaveBeenCalledWith("naia_bridge_get_config", {
			adkPath: "/tmp/naia-adk-r15",
		});
		expect(invokeMock).toHaveBeenCalledWith("naia_bridge_sidecar_start", {
			workspaceAllow: ["/tmp/ws-alpha", "/tmp/ws-beta"],
			allowExec: true,
			allowBrowser: true,
			relayUrl: "wss://api.naia.land/relay",
		});
	});

	it("forces HTTP loopback pairing in autoStartAndPairDesktopBridge even when localStorage transportMode is relay [R15-M2]", async () => {
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: false,
				transportMode: "relay",
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_relay_1",
			}),
		);

		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 45123,
					pairing_code: "112233",
					bridge_id: "br_relay_1",
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			expect(String(input)).toBe("http://127.0.0.1:45123/v1/pair/exchange");
			expect(init?.method).toBe("POST");
			return jsonResponse({
				token: "loopback-pair-tok",
				tokenId: "tok-lb-1",
				expiresAt: Date.now() + 86_400_000,
			});
		});

		const result = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
			fetchImpl: fetchMock as unknown as typeof fetch,
		});

		expect(result.ok).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(invokeMock).toHaveBeenCalledWith("naia_bridge_sidecar_start", {
			relayUrl: "wss://api.naia.land/relay",
		});
	});

	it("R11 B6: desktop embedded start-and-pair explicitly commits transportMode='http', verifies /v1/adapters 200, and renders connected pill after prior relay mode", async () => {
		await setLocale("en");
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "relay",
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_relay_prev",
			}),
		);

		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "stopped",
					host: null,
					port: null,
					pairing_code: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 46123,
					pairing_code: "778899",
					bridge_id: "br_embedded_b6",
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const requestedUrls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResponse({
					token: "tok_embedded_b6",
					tokenId: "tid_b6",
					expiresAt: Date.now() + 86_400_000,
				});
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({
					adapters: [{ id: "agy", available: true }],
				});
			}
			return jsonResponse({ ok: true });
		});

		render(
			<LocalBridgeSettingsSection
				desktopIpc={{ invokeFn: invokeMock }}
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		fireEvent.click(screen.getByTestId("local-bridge-desktop-start-btn"));

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-connected-pill")).toBeTruthy();
		});
		expect(loadLocalBridgeConfig().transportMode).toBe("http");
		expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:46123");
		expect(getLocalBridgeTokenTargetKey()).toBe("http|http://127.0.0.1:46123");
		expect(requestedUrls).toContain("http://127.0.0.1:46123/v1/adapters");
	});

	it("R12 B1/Neon #1: autoStartAndPairDesktopBridge rejects legacy untargeted token from a different prior target", async () => {
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "relay",
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_other_pc",
			}),
		);
		// Legacy untargeted token (no LOCAL_BRIDGE_TOKEN_TARGET_KEY written)
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_relay_only");

		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 47777,
					pairing_code: null,
					bridge_id: "br_local_pc",
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const result = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
		});
		expect(result.ok).toBe(false);
		expect(loadLocalBridgeConfig().transportMode).toBe("relay");
	});

	it("R12 B6: desktop loopback pairing persists across Settings unmount + remount even when desktop config initially held relay mode", async () => {
		await setLocale("en");
		localStorage.setItem("naia-adk-path", "/tmp/test-adk-b6");
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "relay",
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_relay_prev",
			}),
		);

		let storedDesktopConfig = {
			base_url: "http://127.0.0.1:3940",
			transport_mode: "relay",
			relay_url: "wss://api.naia.land/relay",
			bridge_id: "br_relay_prev",
			workspace_allow: [] as string[],
			allow_exec: false,
			allow_browser: false,
		};

		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "naia_bridge_get_config") {
				return storedDesktopConfig;
			}
			if (cmd === "naia_bridge_set_config") {
				const next = args?.config as typeof storedDesktopConfig | undefined;
				if (next) storedDesktopConfig = next;
				return true;
			}
			if (cmd === "naia_bridge_sidecar_status") {
				return {
					running: false,
					mode: "stopped",
					host: null,
					port: null,
					pairing_code: null,
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 46888,
					pairing_code: "334455",
					bridge_id: "br_embedded_b6_remount",
					error: null,
				};
			}
			throw new Error(`unexpected command: ${cmd}`);
		});

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResponse({
					token: "tok_embedded_b6_remount",
					tokenId: "tid_b6_r",
					expiresAt: Date.now() + 86_400_000,
				});
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({ adapters: [{ id: "agy", available: true }] });
			}
			return jsonResponse({ ok: true });
		});

		const { unmount } = render(
			<LocalBridgeSettingsSection
				desktopIpc={{ invokeFn: invokeMock }}
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		fireEvent.click(screen.getByTestId("local-bridge-desktop-start-btn"));

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-connected-pill")).toBeTruthy();
		});
		expect(storedDesktopConfig.transport_mode).toBe("http");
		expect(storedDesktopConfig.base_url).toBe("http://127.0.0.1:46888");

		// Even if desktop config on disk still returned stale relay mode on remount,
		// active authenticated HTTP loopback target must be preserved.
		storedDesktopConfig = {
			...storedDesktopConfig,
			transport_mode: "relay",
			relay_url: "wss://stale-relay.example/r",
		};
		unmount();

		render(
			<LocalBridgeSettingsSection
				desktopIpc={{ invokeFn: invokeMock }}
				fetchImpl={fetchMock as unknown as typeof fetch}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("local-bridge-connected-pill")).toBeTruthy();
		});
		expect(loadLocalBridgeConfig().transportMode).toBe("http");
		expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:46888");
	});

	it("R12 r1 Blocker #3 (B5 desktop-pair): clicking local-bridge-desktop-start-btn without changing Advanced Connection fields aborts pending Quick Connect and fences delayed client_pair_result", async () => {
		await setLocale("en");

		class DesktopB5FakeRelayWebSocket extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;
			static instances: DesktopB5FakeRelayWebSocket[] = [];

			readonly url: string;
			readyState = DesktopB5FakeRelayWebSocket.CONNECTING;
			sentFrames: Array<Record<string, unknown>> = [];
			onopen: ((ev: Event) => void) | null = null;
			onmessage: ((ev: MessageEvent) => void) | null = null;
			onerror: ((ev: Event) => void) | null = null;
			onclose: ((ev: CloseEvent) => void) | null = null;

			constructor(url: string) {
				super();
				this.url = url;
				DesktopB5FakeRelayWebSocket.instances.push(this);
			}

			send(data: string): void {
				this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
			}

			open(): void {
				this.readyState = DesktopB5FakeRelayWebSocket.OPEN;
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
				this.readyState = DesktopB5FakeRelayWebSocket.CLOSED;
				const ev = new CloseEvent("close");
				this.onclose?.(ev);
				this.dispatchEvent(ev);
			}
		}

		vi.stubGlobal(
			"WebSocket",
			DesktopB5FakeRelayWebSocket as unknown as typeof WebSocket,
		);
		try {
			const snapV1: AccountMasterSnapshot = {
				accountId: "acct_b5_desktop",
				masterBridgeId: "br_master_desktop_qc",
				masterEpoch: 1,
				leaseUntil: Date.now() + 60_000,
				relayUrl: "wss://relay.example/r",
				bridges: [
					{
						bridgeId: "br_master_desktop_qc",
						deviceName: "Master Relay PC",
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

			const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string) => {
				if (cmd === "naia_bridge_sidecar_status") {
					return {
						running: false,
						mode: "stopped",
						host: null,
						port: null,
						pairing_code: null,
						error: null,
					};
				}
				if (cmd === "naia_bridge_sidecar_start") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 46999,
						pairing_code: "998877",
						bridge_id: "br_embedded_b5",
						error: null,
					};
				}
				throw new Error(`unexpected command: ${cmd}`);
			});

			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === "http://127.0.0.1:46999/v1/pair/exchange") {
					return jsonResponse({
						token: "tok_desktop_b5_override",
						tokenId: "tid_desktop_b5",
						expiresAt: Date.now() + 86_400_000,
					});
				}
				if (url === "http://127.0.0.1:46999/v1/adapters") {
					return jsonResponse({
						adapters: [{ id: "agy", available: true }],
					});
				}
				return jsonResponse({ ok: true });
			});

			render(
				<LocalBridgeSettingsSection
					desktopIpc={{ invokeFn: invokeMock }}
					accountDiscoveryClient={discoveryClient}
					accountTokenOverride="tok_acct_b5_desktop"
					accountApiBaseUrlOverride="https://api-dev.naia.land"
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("account-bridge-connect-btn")).toBeDefined();
			});

			// Start Quick Connect against the account Master relay bridge and keep client_pair_result pending
			fireEvent.click(screen.getByTestId("account-bridge-connect-btn"));
			await waitFor(() => {
				expect(DesktopB5FakeRelayWebSocket.instances.length).toBe(1);
			});
			const wsQuick = DesktopB5FakeRelayWebSocket.instances[0]!;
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
				(screen.getByTestId("account-bridge-connect-btn") as HTMLButtonElement)
					.disabled,
			).toBe(true);
			expect(
				screen.getByTestId("account-bridge-connect-btn").textContent,
			).toBe("Connecting to device environment...");

			// Without changing any Advanced Connection fields, click Desktop Start & Pair
			fireEvent.click(screen.getByTestId("local-bridge-desktop-start-btn"));

			// Assert direct cancellation before delivering any delayed client_pair_result on wsQuick
			await waitFor(() => {
				expect(wsQuick.readyState).toBe(WebSocket.CLOSED);
				expect(
					screen.getByTestId("account-bridge-connect-btn").textContent,
				).toBe("Connect & Run Now");
				expect(
					(
						screen.getByTestId(
							"account-bridge-connect-btn",
						) as HTMLButtonElement
					).disabled,
				).toBe(false);
			});

			await waitFor(() => {
				expect(
					getLocalBridgeToken("http|http://127.0.0.1:46999"),
				).toBe("tok_desktop_b5_override");
			});
			expect(
				(screen.getByTestId("account-bridge-connect-btn") as HTMLButtonElement)
					.disabled,
			).toBe(false);
			expect(loadLocalBridgeConfig().transportMode).toBe("http");
			expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:46999");

			// Delayed client_pair_result on the aborted Quick Connect socket must NOT overwrite desktop loopback config/token
			wsQuick.emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "tok_stale_quick_after_desktop",
				expiresAt: Date.now() + 60_000,
			});
			await new Promise((r) => setTimeout(r, 30));

			expect(loadLocalBridgeConfig().transportMode).toBe("http");
			expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:46999");
			expect(
				getLocalBridgeToken("http|http://127.0.0.1:46999"),
			).toBe("tok_desktop_b5_override");
		} finally {
			resetLocalBridgeRelayTransport();
			vi.unstubAllGlobals();
		}
	});

	it("R13 B7: embedded desktop re-pair after revoke against a running sidecar with consumed code restarts sidecar, obtains a fresh code, and pairs cleanly", async () => {
		let startCall = 0;
		const invokeMock = vi.fn<DesktopIpcInvoke>(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "naia_bridge_sidecar_start") {
				startCall += 1;
				if (startCall === 1) {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 47111,
						pairing_code: "111111", // already consumed in prior session
						bridge_id: "br_desktop_b7",
						error: null,
					};
				}
				expect(args?.forceRestart).toBe(true);
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 47112,
					pairing_code: "222222", // fresh single-use code after restart
					bridge_id: "br_desktop_b7",
					error: null,
				};
			}
			if (cmd === "naia_bridge_sidecar_stop") {
				return undefined;
			}
			throw new Error(`unexpected cmd: ${cmd}`);
		});

		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? "{}")) as { code?: string };
			if (body.code === "111111") {
				return jsonResponse({ error: "No active pairing code" }, 400);
			}
			if (body.code === "222222") {
				return jsonResponse({
					token: "tok_desktop_b7_fresh",
					tokenId: "tid-b7",
					expiresAt: Date.now() + 86_400_000,
				});
			}
			return jsonResponse({ error: "unexpected_code" }, 400);
		});

		const result = await autoStartAndPairDesktopBridge({
			invokeFn: invokeMock,
			fetchImpl: fetchMock as unknown as typeof fetch,
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.baseUrl).toBe("http://127.0.0.1:47112");
			expect(result.token).toBe("tok_desktop_b7_fresh");
		}
		expect(invokeMock).toHaveBeenCalledWith("naia_bridge_sidecar_stop", undefined);
		expect(invokeMock).toHaveBeenCalledWith(
			"naia_bridge_sidecar_start",
			expect.objectContaining({ forceRestart: true }),
		);
		expect(getLocalBridgeToken("http|http://127.0.0.1:47112")).toBe(
			"tok_desktop_b7_fresh",
		);
	});

	it("R24 fix3: draft edits while pendingDiscoveryDraft is active never call naia_bridge_set_config, and persistDesktopPermissions writes confirmed target only after handlePair succeeds", async () => {
		await setLocale("en");
		const origHash = window.location.hash;

		const goodRelayUrl = "wss://relay.example.test/relay/client";
		const goodBridgeId = "br_good_desktop";
		const editedRelayUrl = "wss://edited-desktop.example.test/relay/client";
		const editedBridgeId = "br_edited_desktop";

		class R24DesktopDraftRelayWs extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;

			readonly url: string;
			readyState = R24DesktopDraftRelayWs.CONNECTING;
			onopen: ((ev: Event) => void) | null = null;
			onmessage: ((ev: MessageEvent) => void) | null = null;
			onerror: ((ev: Event) => void) | null = null;
			onclose: ((ev: CloseEvent) => void) | null = null;

			constructor(url: string) {
				super();
				this.url = url;
				queueMicrotask(() => {
					if (this.readyState !== R24DesktopDraftRelayWs.CONNECTING) return;
					this.readyState = R24DesktopDraftRelayWs.OPEN;
					const ev = new Event("open");
					this.onopen?.(ev);
					this.dispatchEvent(ev);
				});
			}

			send(raw: string): void {
				const msg = JSON.parse(raw) as {
					type?: string;
					requestId?: string;
					path?: string;
					code?: string;
				};
				if (msg.type === "client_pair") {
					const matchesEdited =
						this.url.includes("edited-desktop.example.test") &&
						this.url.includes(`bridgeId=${editedBridgeId}`) &&
						msg.code === "654321";
					queueMicrotask(() => {
						const payload = matchesEdited
							? {
									type: "client_pair_result",
									ok: true,
									token: "tok_confirmed_desktop",
									expiresAt: Date.now() + 86_400_000,
								}
							: {
									type: "client_pair_result",
									ok: false,
									error: "unexpected_target",
								};
						const ev = new MessageEvent("message", {
							data: JSON.stringify(payload),
						});
						this.onmessage?.(ev);
						this.dispatchEvent(ev);
					});
					return;
				}
				if (msg.type === "rpc_request" && msg.requestId) {
					queueMicrotask(() => {
						const body = msg.path?.includes("/v1/adapters")
							? { ok: true, adapters: [{ id: "agy", available: true }] }
							: { ok: true };
						const ev = new MessageEvent("message", {
							data: JSON.stringify({
								type: "rpc_response",
								requestId: msg.requestId,
								status: 200,
								headers: { "content-type": "application/json" },
								body,
							}),
						});
						this.onmessage?.(ev);
						this.dispatchEvent(ev);
					});
				}
			}

			close(): void {
				this.readyState = R24DesktopDraftRelayWs.CLOSED;
				const ev = new CloseEvent("close");
				this.onclose?.(ev);
				this.dispatchEvent(ev);
			}
		}

		vi.stubGlobal("WebSocket", R24DesktopDraftRelayWs as unknown as typeof WebSocket);
		try {
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeRelayTransport();
			localStorage.clear();
			sessionStorage.clear();

			localStorage.setItem("naia-adk-path", "/tmp/test-adk-r24-draft");
			const activeCfg = {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "relay" as const,
				relayUrl: goodRelayUrl,
				bridgeId: goodBridgeId,
			};
			saveLocalBridgeConfig(activeCfg);
			const activeTargetKey = getLocalBridgeTargetKey(activeCfg);
			setLocalBridgeToken("tok_good_desktop", true, activeTargetKey);

			let storedDesktopConfig = {
				base_url: "http://127.0.0.1:3940",
				transport_mode: "relay",
				relay_url: goodRelayUrl,
				bridge_id: goodBridgeId,
				workspace_allow: [] as string[],
				allow_exec: false,
				allow_browser: false,
			};

			const invokeMock = vi.fn<DesktopIpcInvoke>(
				async (cmd: string, args?: Record<string, unknown>) => {
					if (cmd === "naia_bridge_sidecar_status") {
						return {
							running: false,
							mode: "stopped",
							host: null,
							port: null,
							pairing_code: null,
							error: null,
						};
					}
					if (cmd === "naia_bridge_get_config") {
						return { ...storedDesktopConfig };
					}
					if (cmd === "naia_bridge_set_config") {
						const next = args?.config as typeof storedDesktopConfig | undefined;
						if (next) storedDesktopConfig = { ...next };
						return true;
					}
					throw new Error(`unexpected command: ${cmd}`);
				},
			);

			const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));

			// Discovery hash pointing to a different target creates pendingDiscoveryDraft
			// while keeping the active paired session intact.
			window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://other.example.test/relay/client")}&bridge=br_other_desktop`;

			render(
				<LocalBridgeSettingsSection
					desktopIpc={{ invokeFn: invokeMock }}
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			// Open Advanced Connection and wait for pending discovery draft to populate inputs
			fireEvent.click(
				screen.getByTestId("local-bridge-advanced-connection-summary"),
			);
			await waitFor(() => {
				expect(
					(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
						.value,
				).toBe("wss://other.example.test/relay/client");
				expect(
					(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
						.value,
				).toBe("br_other_desktop");
			});

			// Edit relay URL, bridge ID, switch transport mode to http, then back to relay
			fireEvent.change(screen.getByTestId("local-bridge-relay-url"), {
				target: { value: editedRelayUrl },
			});
			fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
				target: { value: editedBridgeId },
			});
			fireEvent.change(screen.getByTestId("local-bridge-transport-mode"), {
				target: { value: "http" },
			});
			fireEvent.change(screen.getByTestId("local-bridge-transport-mode"), {
				target: { value: "relay" },
			});
			fireEvent.change(screen.getByTestId("local-bridge-relay-url"), {
				target: { value: editedRelayUrl },
			});
			fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
				target: { value: editedBridgeId },
			});

			await new Promise((r) => setTimeout(r, 20));

			// Desktop config IPC must NEVER have been mutated during draft edits
			const setConfigCallsBeforePair = invokeMock.mock.calls.filter(
				([cmd]) => cmd === "naia_bridge_set_config",
			);
			expect(setConfigCallsBeforePair).toHaveLength(0);
			expect(storedDesktopConfig.transport_mode).toBe("relay");
			expect(storedDesktopConfig.relay_url).toBe(goodRelayUrl);
			expect(storedDesktopConfig.bridge_id).toBe(goodBridgeId);
			expect(loadLocalBridgeConfig().transportMode).toBe("relay");
			expect(loadLocalBridgeConfig().relayUrl).toBe(goodRelayUrl);
			expect(loadLocalBridgeConfig().bridgeId).toBe(goodBridgeId);
			expect(getLocalBridgeToken(activeTargetKey)).toBe("tok_good_desktop");

			// Submit a valid pairing code against the edited draft target
			fireEvent.change(screen.getByTestId("local-bridge-pair-code"), {
				target: { value: "654321" },
			});
			fireEvent.click(screen.getByTestId("local-bridge-pair-btn"));

			await waitFor(() => {
				const setConfigCallsAfterPair = invokeMock.mock.calls.filter(
					([cmd]) => cmd === "naia_bridge_set_config",
				);
				expect(setConfigCallsAfterPair.length).toBeGreaterThanOrEqual(1);
			});

			expect(storedDesktopConfig.transport_mode).toBe("relay");
			expect(storedDesktopConfig.relay_url).toBe(editedRelayUrl);
			expect(storedDesktopConfig.bridge_id).toBe(editedBridgeId);
			expect(loadLocalBridgeConfig().transportMode).toBe("relay");
			expect(loadLocalBridgeConfig().relayUrl).toBe(editedRelayUrl);
			expect(loadLocalBridgeConfig().bridgeId).toBe(editedBridgeId);
			expect(
				getLocalBridgeToken(`relay|${editedRelayUrl}|${editedBridgeId}`),
			).toBe("tok_confirmed_desktop");
		} finally {
			window.location.hash = origHash;
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeRelayTransport();
			vi.unstubAllGlobals();
		}
	});

	it("R25 Astra B1: partial relay discovery and clearing draft fields while paired to HTTP never corrupt saved config or invoke desktop IPC", async () => {
		const origHash = window.location.hash;
		try {
			localStorage.clear();
			sessionStorage.clear();
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeRelayTransport();

			const httpUrl = "http://127.0.0.1:3940";
			const activeTargetKey = `http|${httpUrl}`;
			localStorage.setItem("naia-adk-path", "/tmp/test-adk-r25-b1");
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			});
			setLocalBridgeToken("tok_http_b1", true, activeTargetKey);

			let storedDesktopConfig = {
				base_url: httpUrl,
				transport_mode: "http",
				relay_url: null as string | null,
				bridge_id: null as string | null,
				workspace_allow: [] as string[],
				allow_exec: false,
				allow_browser: false,
			};

			const invokeMock = vi.fn<DesktopIpcInvoke>(
				async (cmd: string, args?: Record<string, unknown>) => {
					if (cmd === "naia_bridge_sidecar_status") {
						return {
							running: false,
							mode: "stopped",
							host: null,
							port: null,
							pairing_code: null,
							error: null,
						};
					}
					if (cmd === "naia_bridge_get_config") {
						return { ...storedDesktopConfig };
					}
					if (cmd === "naia_bridge_set_config") {
						const next = args?.config as typeof storedDesktopConfig | undefined;
						if (next) storedDesktopConfig = { ...next };
						return true;
					}
					throw new Error(`unexpected command: ${cmd}`);
				},
			);

			const fetchMock = vi.fn(async () =>
				jsonResponse({
					ok: true,
					version: "2.0.0",
					adapters: [{ id: "agy", available: true }],
				}),
			);

			// Partial relay discovery: relayUrl only, NO bridgeId
			window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://partial.example.test/relay/client")}`;

			render(
				<LocalBridgeSettingsSection
					desktopIpc={{ invokeFn: invokeMock }}
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			fireEvent.click(
				screen.getByTestId("local-bridge-advanced-connection-summary"),
			);
			await waitFor(() => {
				expect(
					(screen.getByTestId("local-bridge-relay-url") as HTMLInputElement)
						.value,
				).toBe("wss://partial.example.test/relay/client");
				expect(
					(screen.getByTestId("local-bridge-bridge-id") as HTMLInputElement)
						.value,
				).toBe("");
			});

			// Saved config MUST stay HTTP and active token MUST stay intact
			expect(loadLocalBridgeConfig().transportMode).toBe("http");
			expect(loadLocalBridgeConfig().baseUrl).toBe(httpUrl);
			expect(getLocalBridgeToken(activeTargetKey)).toBe("tok_http_b1");

			// Type missing bridgeId, then clear bridgeId back to empty, then clear relayUrl
			fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
				target: { value: "br_partial_1" },
			});
			fireEvent.change(screen.getByTestId("local-bridge-bridge-id"), {
				target: { value: "" },
			});
			fireEvent.change(screen.getByTestId("local-bridge-relay-url"), {
				target: { value: "" },
			});

			await new Promise((r) => setTimeout(r, 20));

			// Must STILL be in draft mode (relay selector stays "relay") and NEVER mutate saved HTTP config or desktop IPC
			expect(
				(screen.getByTestId("local-bridge-transport-mode") as HTMLSelectElement)
					.value,
			).toBe("relay");
			const setConfigCalls = invokeMock.mock.calls.filter(
				([cmd]) => cmd === "naia_bridge_set_config",
			);
			expect(setConfigCalls).toHaveLength(0);
			expect(loadLocalBridgeConfig().transportMode).toBe("http");
			expect(loadLocalBridgeConfig().baseUrl).toBe(httpUrl);
			expect(getLocalBridgeToken(activeTargetKey)).toBe("tok_http_b1");
		} finally {
			window.location.hash = origHash;
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeRelayTransport();
		}
	});

	it("R25 Astra NB1: trailing slash edit and same-address HTTP discovery preserve embeddedSidecar:true and bridgeId", async () => {
		const origHash = window.location.hash;
		try {
			localStorage.clear();
			sessionStorage.clear();
			resetPendingLocalBridgeHashDiscoveryForTests();

			const httpUrl = "http://127.0.0.1:3940";
			const activeTargetKey = `http|${httpUrl}`;
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
				embeddedSidecar: true,
				bridgeId: "br_embedded_nb1",
			});
			setLocalBridgeToken("tok_embedded_nb1", true, activeTargetKey);

			const fetchMock = vi.fn(async () =>
				jsonResponse({
					ok: true,
					version: "2.0.0",
					adapters: [{ id: "agy", available: true }],
				}),
			);

			// 1. Same-address HTTP discovery with trailing slash
			window.location.hash = `#naia-bridge?url=${encodeURIComponent(`${httpUrl}/`)}`;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock as unknown as typeof fetch}
				/>,
			);

			await waitFor(() => {
				expect(loadLocalBridgeConfig().baseUrl).toBe(httpUrl);
			});
			expect(loadLocalBridgeConfig().embeddedSidecar).toBe(true);
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_embedded_nb1");

			// 2. Manual trailing-slash edit in #local-bridge-url
			fireEvent.click(
				screen.getByTestId("local-bridge-advanced-connection-summary"),
			);
			const urlInput = screen.getByTestId(
				"local-bridge-url",
			) as HTMLInputElement;
			fireEvent.change(urlInput, { target: { value: `${httpUrl}/` } });

			expect(loadLocalBridgeConfig().embeddedSidecar).toBe(true);
			expect(loadLocalBridgeConfig().bridgeId).toBe("br_embedded_nb1");
		} finally {
			window.location.hash = origHash;
			resetPendingLocalBridgeHashDiscoveryForTests();
		}
	});

	it("R26 B1: incomplete relay discovery draft disables Probe/Pair and performs zero desktop IPC writes or HTTP/WS calls", async () => {
		const origHash = window.location.hash;
		try {
			localStorage.clear();
			sessionStorage.clear();
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeRelayTransport();

			const httpUrl = "http://127.0.0.1:3940";
			const activeTargetKey = `http|${httpUrl}`;
			saveLocalBridgeConfig({
				baseUrl: httpUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
				embeddedSidecar: true,
				bridgeId: "br_embedded_b1",
			});
			setLocalBridgeToken("tok_http_r26_b1", true, activeTargetKey);

			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/pair/exchange")) {
					throw new Error("HTTP /v1/pair/exchange must not be called");
				}
				return jsonResponse({
					ok: true,
					version: "2.0.0",
					adapters: [{ id: "agy", available: true }],
				});
			});
			const ipcWriteSpy = vi.fn(async () => undefined);
			const desktopIpc = {
				invoke: vi.fn(async (cmd: string) => {
					if (cmd === "save_local_bridge_config") {
						await ipcWriteSpy();
					}
					return null;
				}),
			};

			// Relay-URL-only discovery draft (missing bridgeId)
			window.location.hash = `#naia-bridge?relay=${encodeURIComponent("wss://relay-b.example.test/relay/client")}&code=123456`;

			render(
				<LocalBridgeSettingsSection
					fetchImpl={fetchMock as unknown as typeof fetch}
					desktopIpc={desktopIpc as unknown as Parameters<typeof LocalBridgeSettingsSection>[0]["desktopIpc"]}
				/>,
			);

			const probeBtn = screen.getByTestId(
				"local-bridge-probe-btn",
			) as HTMLButtonElement;
			const pairBtn = screen.getByTestId(
				"local-bridge-pair-btn",
			) as HTMLButtonElement;

			await waitFor(() => {
				expect(probeBtn.disabled).toBe(true);
				expect(pairBtn.disabled).toBe(true);
			});
			expect(ipcWriteSpy).not.toHaveBeenCalled();
			expect(loadLocalBridgeConfig().transportMode).toBe("http");
			expect(getLocalBridgeToken(activeTargetKey)).toBe("tok_http_r26_b1");
		} finally {
			window.location.hash = origHash;
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeRelayTransport();
		}
	});

	it("R27 B1: initial autoStartAndPairDesktopBridge rolls back atomically on LOCAL_BRIDGE_CONFIG_KEY QuotaExceededError without losing prior session", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const priorUrl = "http://127.0.0.1:4999";
		const priorTargetKey = `http|${priorUrl}`;
		saveLocalBridgeConfig({
			baseUrl: priorUrl,
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			embeddedSidecar: false,
			bridgeId: "br_prior_http",
		});
		setLocalBridgeToken("tok_prior_working", true, priorTargetKey);

		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			const invokeFn: DesktopIpcInvoke = vi.fn(async (cmd) => {
				if (cmd === "naia_bridge_sidecar_start") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 3940,
						pairingCode: "654321",
						bridgeId: "br_new_embedded",
						error: null,
					};
				}
				return null;
			});
			const fetchImpl = vi.fn(async () =>
				jsonResponse({
					ok: true,
					token: "tok_new_embedded_should_rollback",
					tokenId: "tid-new",
				}),
			);

			const res = await autoStartAndPairDesktopBridge({
				invokeFn,
				fetchImpl: fetchImpl as unknown as typeof fetch,
				persistToken: true,
			});
			expect(res.ok).toBe(false);
		} finally {
			setItemSpy.mockRestore();
		}

		expect(loadLocalBridgeConfig().baseUrl).toBe(priorUrl);
		expect(loadLocalBridgeConfig().bridgeId).toBe("br_prior_http");
		expect(getLocalBridgeToken(priorTargetKey)).toBe("tok_prior_working");
		expect(getLocalBridgeToken("http|http://127.0.0.1:3940")).toBeNull();
	});

	it("R27 B1: restartSidecarAndPairOnce rolls back atomically on LOCAL_BRIDGE_CONFIG_KEY QuotaExceededError without losing prior session", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const priorUrl = "http://127.0.0.1:4998";
		const priorTargetKey = `http|${priorUrl}`;
		saveLocalBridgeConfig({
			baseUrl: priorUrl,
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			embeddedSidecar: false,
			bridgeId: "br_prior_restart",
		});
		setLocalBridgeToken("tok_prior_restart", true, priorTargetKey);

		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		let startCalls = 0;
		try {
			const invokeFn: DesktopIpcInvoke = vi.fn(async (cmd) => {
				if (cmd === "naia_bridge_sidecar_start") {
					startCalls += 1;
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: startCalls === 1 ? 3941 : 3942,
						pairingCode: startCalls === 1 ? "111111" : "222222",
						bridgeId: "br_restarted_embedded",
						error: null,
					};
				}
				return null;
			});
			let pairCalls = 0;
			const fetchImpl = vi.fn(async () => {
				pairCalls += 1;
				if (pairCalls === 1) {
					return jsonResponse({ error: "invalid_code" }, 401);
				}
				return jsonResponse({
					ok: true,
					token: "tok_restarted_should_rollback",
					tokenId: "tid-restarted",
				});
			});

			const res = await autoStartAndPairDesktopBridge({
				invokeFn,
				fetchImpl: fetchImpl as unknown as typeof fetch,
				persistToken: true,
			});
			expect(res.ok).toBe(false);
			expect(startCalls).toBe(2);
		} finally {
			setItemSpy.mockRestore();
		}

		expect(loadLocalBridgeConfig().baseUrl).toBe(priorUrl);
		expect(loadLocalBridgeConfig().bridgeId).toBe("br_prior_restart");
		expect(getLocalBridgeToken(priorTargetKey)).toBe("tok_prior_restart");
		expect(getLocalBridgeToken("http|http://127.0.0.1:3942")).toBeNull();
	});

	it("R27 B1: tryReuseExistingToken returns ok:false on config QuotaExceededError and preserves legacy untargeted token", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const sameUrl = "http://127.0.0.1:3943";
		const sameTargetKey = `http|${sameUrl}`;
		saveLocalBridgeConfig({
			baseUrl: sameUrl,
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			embeddedSidecar: false,
		});
		// Store a legacy untargeted token directly
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_reuse");

		const origSetItem = Storage.prototype.setItem;
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key: string, value: string) {
				if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
					throw new DOMException("QuotaExceededError", "QuotaExceededError");
				}
				return origSetItem.call(this, key, value);
			});

		try {
			const invokeFn: DesktopIpcInvoke = vi.fn(async (cmd) => {
				if (cmd === "naia_bridge_sidecar_start") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 3943,
						pairingCode: null,
						bridgeId: "br_embedded_reuse",
						error: null,
					};
				}
				return null;
			});

			const resLegacy = await autoStartAndPairDesktopBridge({
				invokeFn,
				persistToken: true,
			});
			expect(resLegacy.ok).toBe(false);
			// Legacy untargeted credential must NOT have been wiped
			expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
				"tok_legacy_reuse",
			);

			// Now test with a targeted token (storedTokenTarget !== null)
			setItemSpy.mockRestore();
			setLocalBridgeToken("tok_targeted_reuse", true, sameTargetKey);
			const setItemSpy2 = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (
					this: Storage,
					key: string,
					value: string,
				) {
					if (this === localStorage && key === LOCAL_BRIDGE_CONFIG_KEY) {
						throw new DOMException("QuotaExceededError", "QuotaExceededError");
					}
					return origSetItem.call(this, key, value);
				});
			try {
				const resTargeted = await autoStartAndPairDesktopBridge({
					invokeFn,
					persistToken: true,
				});
				expect(resTargeted.ok).toBe(false);
			} finally {
				setItemSpy2.mockRestore();
			}
			expect(getLocalBridgeToken(sameTargetKey)).toBe("tok_targeted_reuse");
		} finally {
			setItemSpy.mockRestore();
		}
	});

	it("R28 B5: tryReuseExistingToken atomically migrates already-targeted desktop token across persistent->session and session->persistent", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const sameUrl = "http://127.0.0.1:3944";
		const sameTargetKey = `http|${sameUrl}`;
		const invokeFn: DesktopIpcInvoke = vi.fn(async (cmd) => {
			if (cmd === "naia_bridge_sidecar_start") {
				return {
					running: true,
					mode: "embedded",
					host: "127.0.0.1",
					port: 3944,
					pairingCode: null,
					bridgeId: "br_embedded_b5",
					error: null,
				};
			}
			return null;
		});

		// 1) persistent -> session (persistToken: false)
		saveLocalBridgeConfig({
			baseUrl: sameUrl,
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			embeddedSidecar: true,
		});
		setLocalBridgeToken("tok_b5_migrate", true, sameTargetKey);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("tok_b5_migrate");
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();

		const toSession = await autoStartAndPairDesktopBridge({
			invokeFn,
			persistToken: false,
		});
		expect(toSession.ok).toBe(true);
		expect(loadLocalBridgeConfig().persistToken).toBe(false);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe(
			"tok_b5_migrate",
		);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(getLocalBridgeToken(sameTargetKey)).toBe("tok_b5_migrate");

		// 2) session -> persistent (persistToken: true)
		const toPersistent = await autoStartAndPairDesktopBridge({
			invokeFn,
			persistToken: true,
		});
		expect(toPersistent.ok).toBe(true);
		expect(loadLocalBridgeConfig().persistToken).toBe(true);
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("tok_b5_migrate");
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(getLocalBridgeToken(sameTargetKey)).toBe("tok_b5_migrate");
	});
});
