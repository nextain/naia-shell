// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as agentBridge from "../agent-bridge";
import { bootWebRuntimeAndModel } from "../auto-install";
import * as modelStart from "../model-start";
import { webAdkOpfsPath } from "../web-adk-path";
import {
	getWebAdkStatus,
	resetWebAdkStatusForTests,
} from "../web-adk-status";
import { setWebAssetsModeForTests } from "../web-assets";
import { deactivateLocalBridgeEngine } from "../local-bridge-lifecycle";
import {
	createMemoryWebFs,
	isLocalBridgeWebFsActive,
	setLocalBridgeWebFs,
	setWebFsForTests,
} from "../web-fs";
import {
	clearLocalBridgeToken,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
} from "../local-bridge-client";
import { resetLocalBridgeAutoPairForTests } from "../local-bridge-autopair";
import { useAppStore } from "../../../stores/app";
import { resetWebModelStatusForTests } from "../web-model-status";
import { INITIAL_WEB_WORKSPACE_CONFIG } from "../web-workspace-commands";
import { WEB_LLM_FALLBACK_F32 } from "../webllm-model";

describe("auto-install — Option 1 unauthenticated boot never auto-loads WebGPU", () => {
	const postMessage = vi.fn();
	const gpuDescriptor = Object.getOwnPropertyDescriptor(navigator, "gpu");

	beforeEach(() => {
		localStorage.clear();
		postMessage.mockClear();
		Object.defineProperty(navigator, "gpu", {
			configurable: true,
			value: {
				requestAdapter: vi.fn(async () => ({
					features: new Set(["shader-f16"]),
				})),
			},
		});
		vi.spyOn(agentBridge, "getStartableAgentBridge").mockReturnValue(
			agentBridge.createAgentBridge({
				createWorker: () => ({ postMessage, addEventListener: vi.fn() }),
				emit: vi.fn(),
			}),
		);
	});

	afterEach(() => {
		if (gpuDescriptor) Object.defineProperty(navigator, "gpu", gpuDescriptor);
		else Reflect.deleteProperty(navigator, "gpu");
		deactivateLocalBridgeEngine();
		setLocalBridgeWebFs(null);
		expect(isLocalBridgeWebFsActive()).toBe(false);
		setWebFsForTests(null);
		setWebAssetsModeForTests(null);
		delete (window as unknown as { Capacitor?: unknown }).Capacitor;
		resetWebModelStatusForTests();
		resetWebAdkStatusForTests();
		resetLocalBridgeAutoPairForTests();
		useAppStore.setState({ activeApp: null, requestedSettingsTab: null });
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("never invokes startWebModel on fresh unauthenticated boot with INITIAL_WEB_WORKSPACE_CONFIG", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify(INITIAL_WEB_WORKSPACE_CONFIG),
		);
		const startModelSpy = vi.spyOn(modelStart, "startWebModel");

		const res = await bootWebRuntimeAndModel({
			consumeAuthCallback: async () => {},
			syncPortalSession: async () => {},
			checkAdkStartup: async () => {},
			isLoginRequired: () => false,
			isAuthenticated: () => false,
		});

		expect(res.startedImmediately).toBe(true);
		await vi.waitFor(() => {
			expect(postMessage).toHaveBeenCalledWith(
				{ kind: "naia-agent-connect", model: null },
				[expect.any(MessagePort)],
			);
		});
		expect(startModelSpy).not.toHaveBeenCalled();
	});

	it("invokes startWebModel only when workspace explicitly selects provider=webllm", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({
				...INITIAL_WEB_WORKSPACE_CONFIG,
				provider: "webllm",
				llmRoles: {
					main: { provider: "webllm", model: WEB_LLM_FALLBACK_F32 },
				},
			}),
		);
		const startModelSpy = vi
			.spyOn(modelStart, "startWebModel")
			.mockResolvedValue(undefined);

		await bootWebRuntimeAndModel({
			consumeAuthCallback: async () => {},
			syncPortalSession: async () => {},
			checkAdkStartup: async () => {},
			isLoginRequired: () => false,
			isAuthenticated: () => false,
		});

		await vi.waitFor(() => {
			expect(startModelSpy).toHaveBeenCalledTimes(1);
		});
	});

	it("fires zero network requests on airplane-mode/offline boot even with a pending bridge hash, then auto-pairs on online", async () => {
		setWebAssetsModeForTests(true);
		resetWebAdkStatusForTests();
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify(INITIAL_WEB_WORKSPACE_CONFIG),
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/.web-adk-source.json"),
			JSON.stringify({ source: "bundle", commit: "outdated-offline-commit" }),
		);
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/pair/exchange")) {
					return new Response(
						JSON.stringify({
							token: "tok_test_123456",
							bridgeId: "brg_test",
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				if (url.endsWith("/v1/adapters")) {
					return new Response(
						JSON.stringify({
							adapters: [{ id: "agy", available: true }],
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			});
		const onLineDescriptor = Object.getOwnPropertyDescriptor(
			navigator,
			"onLine",
		);
		Object.defineProperty(navigator, "onLine", {
			configurable: true,
			value: false,
		});
		const {
			bootstrapLocalBridgeHashDiscovery,
			hasPendingLocalBridgeHashDiscovery,
			resetPendingLocalBridgeHashDiscoveryForTests,
		} = await import("../local-bridge-hash");
		const { resetDeferredOnlineBridgeListenerForTests } = await import(
			"../auto-install"
		);
		window.location.hash = "#url=http://127.0.0.1:4177&code=123456";
		bootstrapLocalBridgeHashDiscovery();
		expect(hasPendingLocalBridgeHashDiscovery()).toBe(true);
		try {
			const startModelSpy = vi.spyOn(modelStart, "startWebModel");

			// NOTE: checkAdkStartup, consumeAuthCallback and syncPortalSession
			// are intentionally NOT mocked here so the real offline guards
			// (real checkWebAdkStartup, bridge discovery guard, auth paths —
			// including the real zero-fetch consumeWebAuthCallbackFromLocation)
			// must hold zero-network on their own.
			const res = await bootWebRuntimeAndModel({
				isLoginRequired: () => false,
				isAuthenticated: () => false,
				isOnline: () => false,
			});

			expect(res.startedImmediately).toBe(true);
			await vi.waitFor(() => {
				expect(postMessage).toHaveBeenCalledWith(
					{ kind: "naia-agent-connect", model: null },
					[expect.any(MessagePort)],
				);
			});
			expect(fetchSpy).not.toHaveBeenCalled();
			await vi.waitFor(() => {
				expect(getWebAdkStatus().phase).toBe("ready");
			});
			expect(getWebAdkStatus().phase).toBe("ready");
			expect(hasPendingLocalBridgeHashDiscovery()).toBe(true);
			expect(startModelSpy).not.toHaveBeenCalled();

			// Simulate connectivity returning: the deferred one-shot
			// "online" listener must auto-pair the preserved discovery.
			const openSettingsTabSpy = vi.spyOn(
				useAppStore.getState(),
				"openSettingsTab",
			);
			Object.defineProperty(navigator, "onLine", {
				configurable: true,
				value: true,
			});
			window.dispatchEvent(new Event("online"));
			await vi.waitFor(() => {
				expect(fetchSpy).toHaveBeenCalled();
			});
			expect(
				fetchSpy.mock.calls.some(([input]) =>
					String(input).startsWith("http://127.0.0.1:4177"),
				),
			).toBe(true);
			await vi.waitFor(() => {
				expect(hasPendingLocalBridgeHashDiscovery()).toBe(false);
			});
			// 1. Pairing succeeded and persisted/activated the bridge state.
			await vi.waitFor(() => {
				expect(getLocalBridgeToken()).toBe("tok_test_123456");
			});
			expect(loadLocalBridgeConfig().baseUrl).toBe("http://127.0.0.1:4177");
			expect(loadLocalBridgeConfig().transportMode).toBe("http");
			// 2. The paired boot opened the "brain" settings tab.
			await vi.waitFor(() => {
				expect(openSettingsTabSpy).toHaveBeenCalledWith("brain");
			});
			expect(useAppStore.getState().requestedSettingsTab).toBe("brain");
		} finally {
			if (onLineDescriptor)
				Object.defineProperty(navigator, "onLine", onLineDescriptor);
			else Reflect.deleteProperty(navigator, "onLine");
			deactivateLocalBridgeEngine();
			setLocalBridgeWebFs(null);
			expect(isLocalBridgeWebFsActive()).toBe(false);
			resetDeferredOnlineBridgeListenerForTests();
			resetPendingLocalBridgeHashDiscoveryForTests();
			resetLocalBridgeAutoPairForTests();
			resetWebAdkStatusForTests();
			clearLocalBridgeToken();
			localStorage.clear();
			sessionStorage.clear();
			useAppStore.setState({ activeApp: null, requestedSettingsTab: null });
			window.location.hash = "";
			window.history.replaceState({}, "", "/");
		}
	});

	it("never invokes startWebModel on Capacitor mobile (allowOnDeviceLlm false) even when workspace selects provider=webllm", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await fs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({
				...INITIAL_WEB_WORKSPACE_CONFIG,
				provider: "webllm",
				llmRoles: {
					main: { provider: "webllm", model: WEB_LLM_FALLBACK_F32 },
				},
			}),
		);
		const startModelSpy = vi
			.spyOn(modelStart, "startWebModel")
			.mockResolvedValue(undefined);

		await bootWebRuntimeAndModel({
			consumeAuthCallback: async () => {},
			syncPortalSession: async () => {},
			checkAdkStartup: async () => {},
			isLoginRequired: () => false,
			isAuthenticated: () => false,
			allowOnDeviceLlm: () => false,
		});

		await vi.waitFor(() => {
			expect(postMessage).toHaveBeenCalledWith(
				{ kind: "naia-agent-connect", model: null },
				[expect.any(MessagePort)],
			);
		});
		expect(startModelSpy).not.toHaveBeenCalled();
	});

	it("never invokes startWebModel on Capacitor native runtime via window.Capacitor even without allowOnDeviceLlm override", async () => {
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
		};
		try {
			const fs = createMemoryWebFs();
			setWebFsForTests(fs);
			await fs.writeBytes(
				"naia-adk/naia-settings/config.json",
				JSON.stringify({
					...INITIAL_WEB_WORKSPACE_CONFIG,
					provider: "webllm",
					llmRoles: {
						main: { provider: "webllm", model: WEB_LLM_FALLBACK_F32 },
					},
				}),
			);
			const startModelSpy = vi
				.spyOn(modelStart, "startWebModel")
				.mockResolvedValue(undefined);

			await bootWebRuntimeAndModel({
				consumeAuthCallback: async () => {},
				syncPortalSession: async () => {},
				checkAdkStartup: async () => {},
				isLoginRequired: () => false,
				isAuthenticated: () => false,
			});

			await vi.waitFor(() => {
				expect(postMessage).toHaveBeenCalledWith(
					{ kind: "naia-agent-connect", model: null },
					[expect.any(MessagePort)],
				);
			});
			expect(startModelSpy).not.toHaveBeenCalled();
		} finally {
			delete (window as unknown as { Capacitor?: unknown }).Capacitor;
		}
	});
});
