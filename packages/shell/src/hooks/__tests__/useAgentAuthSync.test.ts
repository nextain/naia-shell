// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../lib/config";

type StartupMessageArgs = {
	adkPath: string | null;
	message: string;
};

const mocks = vi.hoisted(() => ({
	invoke: vi.fn<(command: string, args: StartupMessageArgs) => Promise<void>>(
		() => Promise.resolve(),
	),
	listen: vi.fn(() => Promise.resolve(vi.fn())),
	loadConfig: vi.fn(),
	loadConfigWithSecrets: vi.fn<() => Promise<AppConfig | null>>(() =>
		Promise.resolve(null),
	),
	saveConfig: vi.fn(),
	sendAuthUpdate: vi.fn(() => Promise.resolve()),
	sendCredsUpdate: vi.fn(() => Promise.resolve()),
	sendNotifyConfig: vi.fn(() => Promise.resolve()),
	loggerWarn: vi.fn(),
	getAdkPath: vi.fn<() => string | null>(() => null),
	fetchNaiaModelMetadata: vi.fn(),
	isWebMode: vi.fn(() => false),
	writeNaiaConfigAtPath: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../lib/adk-store", () => ({
	getAdkPath: mocks.getAdkPath,
	writeNaiaConfigAtPath: mocks.writeNaiaConfigAtPath,
}));
vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/web-runtime/web-assets")>()),
	isWebMode: mocks.isWebMode,
}));
vi.mock("../../lib/chat-service", () => ({
	sendAuthUpdate: mocks.sendAuthUpdate,
	sendCredsUpdate: mocks.sendCredsUpdate,
	sendNotifyConfig: mocks.sendNotifyConfig,
}));
vi.mock("../../lib/config", () => ({
	LAB_GATEWAY_URL: "https://gateway.test",
	loadConfig: mocks.loadConfig,
	loadConfigWithSecrets: mocks.loadConfigWithSecrets,
	saveConfig: mocks.saveConfig,
}));
vi.mock("../../lib/llm/registry", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/llm/registry")>()),
	fetchNaiaModelMetadata: mocks.fetchNaiaModelMetadata,
}));
vi.mock("../../lib/logger", () => ({
	Logger: { warn: mocks.loggerWarn },
}));

import { useAgentAuthSync } from "../useAgentAuthSync";

describe("useAgentAuthSync — structured main model preservation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isWebMode.mockReturnValue(false);
		mocks.getAdkPath.mockReturnValue(null);
		mocks.fetchNaiaModelMetadata.mockResolvedValue(null);
		mocks.loadConfig.mockReturnValue(undefined);
		mocks.loadConfigWithSecrets.mockResolvedValue(null);
	});

	it.each([
		["structured Terra", { provider: "nextain", model: "gpt-6.1-terra", llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra" } } }],
		["legacy flat", { provider: "nextain", model: "retired-flat-model" }],
	])("IT-SM-05 preserves an unmarked %s even when absent from the catalog", async (_name, config) => {
		mocks.loadConfig.mockReturnValue(config);
		mocks.fetchNaiaModelMetadata.mockResolvedValue(new Map([["gpt-5.6-luna", { capabilities: ["llm"], operationalStatus: "live" }]]));
		renderHook(() => useAgentAuthSync(false, false, true));
		await vi.waitFor(() => expect(mocks.loadConfigWithSecrets).toHaveBeenCalled());
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});

	it("preserves an unmarked web selection and migrates a marked default", async () => {
		mocks.isWebMode.mockReturnValue(true);
		const config = { provider: "nextain", model: "gpt-6.1-terra" };
		mocks.loadConfig.mockReturnValue(config);
		renderHook(() => useAgentAuthSync(false, false, true));
		expect(mocks.fetchNaiaModelMetadata).not.toHaveBeenCalled();
		mocks.loadConfig.mockReturnValue({ ...config, webAutoDefaultModel: true });
		mocks.fetchNaiaModelMetadata.mockResolvedValue(new Map([["gpt-5.6-luna", { capabilities: ["llm"], operationalStatus: "live" }]]));
		renderHook(() => useAgentAuthSync(false, false, true));
		await vi.waitFor(() => expect(mocks.writeNaiaConfigAtPath).toHaveBeenCalledWith(expect.objectContaining({ model: "gpt-5.6-luna" }), null));
	});

	it("does not migrate the legacy flat model over a dynamic structured main", () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			model: "retired-flat-model",
			llmRoles: {
				main: {
					provider: "nextain",
					model: "gemini-3.7-flash",
					inherit: false,
				},
			},
		});

		renderHook(() => useAgentAuthSync(false, false, true));

		expect(mocks.saveConfig).not.toHaveBeenCalled();
		expect(mocks.fetchNaiaModelMetadata).not.toHaveBeenCalled();
	});

	it("still migrates a genuinely retired flat model", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "retired-flat-model",
		});
		mocks.fetchNaiaModelMetadata.mockResolvedValue(
			new Map([
				["gpt-5.6-luna", { capabilities: ["llm"], operationalStatus: "live" }],
			]),
		);

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() => {
			expect(mocks.saveConfig).toHaveBeenCalledWith(
				expect.objectContaining({ model: "gpt-5.6-luna" }),
			);
		});
		expect(mocks.fetchNaiaModelMetadata).toHaveBeenCalledWith(
			"https://gateway.test",
		);
	});

	it("waits for Terra catalog migration before restoring authentication", async () => {
		let resolveCatalog!: (value: Map<string, unknown>) => void;
		mocks.fetchNaiaModelMetadata.mockReturnValue(
			new Promise((resolve) => {
				resolveCatalog = resolve;
			}),
		);
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "gpt-6.1-terra",
			llmRoles: { main: { provider: "nextain", model: "gpt-6.1-terra" } },
		});
		renderHook(() => useAgentAuthSync(false, false, true));
		expect(mocks.loadConfigWithSecrets).not.toHaveBeenCalled();
		resolveCatalog(
			new Map([
				["gpt-5.6-luna", { capabilities: ["llm"], operationalStatus: "live" }],
			]),
		);
		await vi.waitFor(() =>
			expect(mocks.loadConfigWithSecrets).toHaveBeenCalled(),
		);
		expect(mocks.saveConfig).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "gpt-5.6-luna",
				llmRoles: { main: { provider: "nextain", model: "gpt-5.6-luna" } },
			}),
		);
	});

	it("keeps a gateway-served flat main model (#707)", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "gpt-5.4-nano",
		});
		mocks.fetchNaiaModelMetadata.mockResolvedValue(
			new Map([
				[
					"gpt-5.4-nano",
					{
						capabilities: ["llm"],
						operationalStatus: "live",
					},
				],
			]),
		);

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.fetchNaiaModelMetadata).toHaveBeenCalled(),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});

	it("migrates a retired id only to a live recommendation", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "grok-4.3",
		});
		mocks.fetchNaiaModelMetadata.mockResolvedValue(
			new Map([
				["gpt-5.6-luna", { capabilities: ["llm"], operationalStatus: "live" }],
			]),
		);
		renderHook(() => useAgentAuthSync(false, false, true));
		await vi.waitFor(() =>
			expect(mocks.saveConfig).toHaveBeenCalledWith(
				expect.objectContaining({ model: "gpt-5.6-luna" }),
			),
		);
	});

	it("leaves the model alone when the gateway catalog is unavailable", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "retired-flat-model",
		});
		mocks.fetchNaiaModelMetadata.mockResolvedValue(null);

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.fetchNaiaModelMetadata).toHaveBeenCalled(),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});

	it("does not overwrite a model changed during the catalog fetch", async () => {
		mocks.loadConfig
			.mockReturnValueOnce({
				provider: "nextain",
			webAutoDefaultModel: true,
				model: "retired-flat-model",
			})
			.mockReturnValue({
				provider: "nextain",
				model: "other-unlisted-model",
			});
		mocks.fetchNaiaModelMetadata.mockResolvedValue(new Map());

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.fetchNaiaModelMetadata).toHaveBeenCalled(),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});

	it("leaves the model alone when the catalog fetch throws", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "retired-flat-model",
		});
		mocks.fetchNaiaModelMetadata.mockRejectedValue(new Error("offline"));

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.fetchNaiaModelMetadata).toHaveBeenCalled(),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});

	it("does not save when the ADK changed during the catalog fetch", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			webAutoDefaultModel: true,
			model: "retired-flat-model",
		});
		mocks.getAdkPath.mockImplementation(() =>
			mocks.fetchNaiaModelMetadata.mock.calls.length === 0 ? "adk-a" : "adk-b",
		);
		mocks.fetchNaiaModelMetadata.mockResolvedValue(new Map());

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.fetchNaiaModelMetadata).toHaveBeenCalled(),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});

	it("does not replay a Nextain direct key as naia-anyllm credentials", async () => {
		mocks.loadConfigWithSecrets.mockResolvedValue({
			provider: "nextain",
			model: "test-model",
			apiKey: "direct-key",
			naiaKey: "naia-key",
			gatewayToken: "gateway-token",
		});

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.sendCredsUpdate).toHaveBeenCalledTimes(1),
		);
		expect(mocks.sendAuthUpdate).toHaveBeenCalledWith("naia-key", null);
		expect(mocks.sendCredsUpdate).toHaveBeenCalledWith(
			{
				keys: {},
				ttsKeys: {},
				gatewayToken: "gateway-token",
			},
			null,
		);

		const startupMessages = mocks.invoke.mock.calls
			.filter(([command]) => command === "store_startup_message")
			.map(([, args]) => JSON.parse(args.message));
		expect(startupMessages).toContainEqual({
			type: "auth_update",
			naiaKey: "naia-key",
		});
		expect(startupMessages).toContainEqual({
			type: "creds_update",
			keys: {},
			ttsKeys: {},
			gatewayToken: "gateway-token",
		});
	});

	it("preserves a direct provider key alongside TTS credentials", async () => {
		mocks.loadConfigWithSecrets.mockResolvedValue({
			provider: "openai",
			model: "test-model",
			apiKey: "direct-key",
		});

		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.sendCredsUpdate).toHaveBeenCalledTimes(1),
		);
		expect(mocks.sendCredsUpdate).toHaveBeenCalledWith(
			{
				keys: { openai: "direct-key" },
				ttsKeys: {},
			},
			null,
		);
	});
});

describe("useAgentAuthSync — web auth-change live key sync", () => {
	beforeEach(() => {
		cleanup();
		vi.clearAllMocks();
		localStorage.clear();
		mocks.isWebMode.mockReturnValue(true);
		mocks.getAdkPath.mockReturnValue("opfs://naia-adk");
		mocks.fetchNaiaModelMetadata.mockResolvedValue(null);
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
		});
		mocks.loadConfigWithSecrets.mockResolvedValue({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			naiaKey: "gw-stale-initial-key-0001",
		});
	});

	afterEach(() => {
		cleanup();
	});

	it("pushes refreshed naiaKey on naia-web-auth-changed and deduplicates identical naia_auth_ready events", async () => {
		const { unmount } = renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.sendAuthUpdate).toHaveBeenCalledWith(
				"gw-stale-initial-key-0001",
				"opfs://naia-adk",
			),
		);
		expect(mocks.sendAuthUpdate).toHaveBeenCalledTimes(1);

		// Simulate recoverWebAuthOn401 storing a fresh key and emitting both events
		localStorage.setItem("naia-remote-key", "gw-fresh-recovered-key-0002");
		mocks.loadConfigWithSecrets.mockResolvedValue({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			naiaKey: "gw-fresh-recovered-key-0002",
		});
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		window.dispatchEvent(new CustomEvent("naia_auth_ready"));

		await vi.waitFor(() =>
			expect(mocks.sendAuthUpdate).toHaveBeenCalledWith(
				"gw-fresh-recovered-key-0002",
				"opfs://naia-adk",
			),
		);
		await new Promise((r) => setTimeout(r, 20));
		// Deduplicated: initial + 1 refreshed push (not 3)
		expect(mocks.sendAuthUpdate).toHaveBeenCalledTimes(2);

		const authStartupMsgs = mocks.invoke.mock.calls
			.filter(([cmd]) => cmd === "store_startup_message")
			.map(([, args]) => JSON.parse(args.message))
			.filter((msg: { type?: string }) => msg.type === "auth_update");
		expect(authStartupMsgs).toEqual([
			{ type: "auth_update", naiaKey: "gw-stale-initial-key-0001" },
			{ type: "auth_update", naiaKey: "gw-fresh-recovered-key-0002" },
		]);

		// Unmount removes listeners
		unmount();
		localStorage.setItem("naia-remote-key", "gw-after-unmount-key-0003");
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await new Promise((r) => setTimeout(r, 20));
		expect(mocks.sendAuthUpdate).toHaveBeenCalledTimes(2);
	});

	it("does not subscribe to web auth-change events in desktop mode", async () => {
		mocks.isWebMode.mockReturnValue(false);
		renderHook(() => useAgentAuthSync(false, false, true));

		await vi.waitFor(() =>
			expect(mocks.sendAuthUpdate).toHaveBeenCalledTimes(1),
		);
		localStorage.setItem("naia-remote-key", "gw-desktop-ignored-key-0004");
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await new Promise((r) => setTimeout(r, 20));
		expect(mocks.sendAuthUpdate).toHaveBeenCalledTimes(1);
	});
});

describe("useAgentAuthSync — retired Claude ids migrate regardless of provenance", () => {
	const served = () =>
		new Map([["gpt-5.6-luna", { capabilities: ["llm"], operationalStatus: "live" }]]);
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isWebMode.mockReturnValue(true);
		mocks.getAdkPath.mockReturnValue(null);
		mocks.loadConfigWithSecrets.mockResolvedValue(null);
		mocks.fetchNaiaModelMetadata.mockResolvedValue(served());
	});

	it("IT-SM-06 migrates an explicitly chosen flat claude id (webAutoDefaultModel=false)", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			model: "claude-opus-5-5",
			webAutoDefaultModel: false,
		});
		renderHook(() => useAgentAuthSync(false, false, true));
		await vi.waitFor(() =>
			expect(mocks.writeNaiaConfigAtPath).toHaveBeenCalledWith(
				expect.objectContaining({ model: "gpt-5.6-luna" }),
				null,
			),
		);
		expect(mocks.saveConfig).toHaveBeenCalledWith(
			expect.objectContaining({ model: "gpt-5.6-luna" }),
		);
	});

	it("IT-SM-07 migrates an explicit structured main claude id", async () => {
		const config = {
			provider: "nextain",
			model: "claude-sonnet-5-5",
			llmRoles: {
				main: { provider: "nextain", model: "claude-sonnet-5-5", inherit: false },
			},
		};
		mocks.loadConfig.mockReturnValue(config);
		renderHook(() => useAgentAuthSync(false, false, true));
		await vi.waitFor(() =>
			expect(mocks.saveConfig).toHaveBeenCalledWith(
				expect.objectContaining({
					model: "gpt-5.6-luna",
					llmRoles: expect.objectContaining({
						main: expect.objectContaining({ model: "gpt-5.6-luna" }),
					}),
				}),
			),
		);
	});

	it("IT-SM-08 still preserves an explicit non-retired structured choice", async () => {
		mocks.loadConfig.mockReturnValue({
			provider: "nextain",
			model: "gemini-3.7-flash",
			llmRoles: {
				main: { provider: "nextain", model: "gemini-3.7-flash", inherit: false },
			},
		});
		renderHook(() => useAgentAuthSync(false, false, true));
		await vi.waitFor(() => expect(mocks.loadConfigWithSecrets).toHaveBeenCalled());
		expect(mocks.saveConfig).not.toHaveBeenCalled();
	});
});
