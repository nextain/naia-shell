// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CharCardApp } from "../../../apps/charcard/CharCardApp";
import { createMemoryCardStorage } from "../../../apps/charcard/card-store";
import { buildRoleplayPrompt } from "../../../apps/charcard/prompt-builder";
import { getBundledSampleCardRecords } from "../../../apps/charcard/sample-cards";
import { WebVivariTerminalPanel } from "../../../apps/workspace/WebVivariTerminalPanel";
import { toggleWebCharacterCard } from "../../../components/WebRuntimeHarnessBar";
import {
	invalidateInstalledApps,
	loadInstalledApps,
	refreshInstalledAppsIfChanged,
	removeInstalledApp,
} from "../../app-loader";
import { appRegistry } from "../../app-registry";
import {
	WebHttpAppStoreAdapter,
	setPlatformAppStoreAdapterForTests,
} from "../../app-store-adapter";
import { CHARCARD_APP_ID } from "../../charcard-chat-start";
import { extractCardAvatarImageUrl } from "../../character-theme";
import { loadConfig, saveConfig } from "../../config";
import { isModelFacingToolAllowed } from "../../model-facing-tools";
import { useAppStore } from "../../../stores/app";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import { resetVivariSessionMonitorForTests } from "../vivari-session-monitor";
import { createVivariWorkspaceDispatcher } from "../vivari-workspace-rpc";
import { setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";

const DummyCenter = () => null;

function createStage1Adapter(openStoreSpy?: (storeUrl: string) => Promise<void>) {
	const adapter = new WebHttpAppStoreAdapter({
		stage1HostedCatalog: true,
		getShellOrigin: () => "https://naia.land",
		getShellBasePath: () => "/",
		fetchImpl: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
	});
	if (openStoreSpy) {
		vi.spyOn(adapter, "openStoreSurface").mockImplementation(openStoreSpy);
	}
	return adapter;
}

describe("CEO live-QA: App Store skill, CharCard uninstall, 2D presets, default-open terminal", () => {
	beforeEach(() => {
		localStorage.clear();
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		setWebAssetsModeForTests(true);
		resetVivariSessionMonitorForTests();
		useAppStore.setState({ activeApp: null, activeAppContext: null, activeAppContextOwnerId: null });
		appRegistry.unregister(CHARCARD_APP_ID);
		appRegistry.unregister("land.naia.slides");
		appRegistry.unregister("land.naia.ieumoffice");
		appRegistry.unregister("land.naia.cafelua-tarot");
		invalidateInstalledApps(true);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setPlatformAppStoreAdapterForTests(null);
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		resetVivariSessionMonitorForTests();
		appRegistry.unregister(CHARCARD_APP_ID);
		appRegistry.unregister("land.naia.slides");
		appRegistry.unregister("land.naia.ieumoffice");
		appRegistry.unregister("land.naia.cafelua-tarot");
		invalidateInstalledApps(true);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("1. exposes Naia App Store tools to model and returns real catalog + installed status via workspace RPC", async () => {
		expect(isModelFacingToolAllowed("skill_appstore_list")).toBe(true);
		expect(isModelFacingToolAllowed("skill_appstore_open")).toBe(true);
		expect(isModelFacingToolAllowed("skill_appstore_install")).toBe(true);
		expect(isModelFacingToolAllowed("skill_appstore_uninstall")).toBe(true);

		const fs = createMemoryWebFs();
		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain("skill_appstore_list");
		expect(instructions).toContain("appstore_tool");

		const adapter = createStage1Adapter();
		setPlatformAppStoreAdapterForTests(adapter);
		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			installedWebApps: [CHARCARD_APP_ID],
		});
		appRegistry.register({
			id: CHARCARD_APP_ID,
			name: "캐릭터 카드",
			source: "installed",
			center: DummyCenter,
		});

		const dispatch = createVivariWorkspaceDispatcher({ fs });
		const res = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_list",
					args: {},
				},
			},
		});

		expect(res).toBeDefined();
		expect("result" in res!.params).toBe(true);
		const output = (res!.params as { result: { output: string; isError: boolean } }).result;
		expect(output.isError).toBe(false);
		const parsed = JSON.parse(output.output) as {
			source: string;
			apps: Array<{ appId: string; name: string; description: string; installed: boolean }>;
			installedCount: number;
		};
		expect(parsed.source).toBe("live");
		expect(parsed.apps.length).toBeGreaterThanOrEqual(4);
		const charcard = parsed.apps.find((a) => a.appId === CHARCARD_APP_ID);
		const slides = parsed.apps.find((a) => a.appId === "land.naia.slides");
		expect(charcard?.installed).toBe(true);
		expect(charcard?.description.length).toBeGreaterThan(0);
		expect(slides?.installed).toBe(false);
		expect(parsed.installedCount).toBe(1);
	});

	it("1b. reports degraded fallback source and catalogError when listCatalog fails", async () => {
		const fs = createMemoryWebFs();
		const adapter = createStage1Adapter();
		vi.spyOn(adapter, "listCatalog").mockRejectedValueOnce(new Error("gateway_timeout"));
		setPlatformAppStoreAdapterForTests(adapter);

		const dispatch = createVivariWorkspaceDispatcher({ fs });
		const res = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-2",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_list",
					args: {},
				},
			},
		});

		expect(res).toBeDefined();
		const output = (res!.params as { result: { output: string; isError: boolean } }).result;
		expect(output.isError).toBe(false);
		const parsed = JSON.parse(output.output) as {
			source: string;
			catalogError?: string;
			apps: Array<{ appId: string }>;
		};
		expect(parsed.source).toBe("fallback");
		expect(parsed.catalogError).toContain("gateway_timeout");
		expect(parsed.apps.length).toBeGreaterThanOrEqual(4);
	});

	it("1c. enforces write approval, prevents credit purchases, and handles open/install/uninstall RPC errors", async () => {
		const fs = createMemoryWebFs();
		const openStoreSpy = vi.fn(async () => {});
		const adapter = createStage1Adapter(openStoreSpy);
		const installSpy = vi.spyOn(adapter, "installApp");
		setPlatformAppStoreAdapterForTests(adapter);

		// Without authorizeWrite -> write tools are denied with vivari_workspace_write_denied
		const unapprovedDispatch = createVivariWorkspaceDispatcher({ fs });
		const deniedInstall = await unapprovedDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-3",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_install",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		expect(deniedInstall?.params).toMatchObject({ error: "vivari_workspace_write_denied" });
		expect(installSpy).not.toHaveBeenCalled();

		const deniedUninstall = await unapprovedDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-4",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_uninstall",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		expect(deniedUninstall?.params).toMatchObject({ error: "vivari_workspace_write_denied" });

		// Explicitly denying authorizeWrite also blocks writes
		const rejectingDispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite: vi.fn(async () => false),
		});
		const rejectedInstall = await rejectingDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-5",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_install",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		expect(rejectedInstall?.params).toMatchObject({ error: "vivari_workspace_write_denied" });

		// Approved dispatcher: test open, invalid appId, install (purchaseIfNeeded: false), uninstall
		const approveWrite = vi.fn(async () => true);
		const dispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite: approveWrite,
		});

		// open with no appId opens store surface
		const openStoreRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-6",
				request: { operation: "appstore_tool", tool: "skill_appstore_open", args: {} },
			},
		});
		expect((openStoreRes!.params as { result: { isError: boolean } }).result.isError).toBe(false);
		expect(openStoreSpy).toHaveBeenCalledTimes(1);

		// open uninstalled app -> isError: true (app_not_installed)
		const openMissingRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-7",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_open",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		const openMissingResult = (openMissingRes!.params as { result: { output: string; isError: boolean } }).result;
		expect(openMissingResult.isError).toBe(true);
		expect(JSON.parse(openMissingResult.output)).toMatchObject({ error: "app_not_installed" });

		// invalid appId -> isError: true (invalid_app_id)
		const invalidInstallRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-8",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_install",
					args: { appId: "bad id!!" },
				},
			},
		});
		const invalidInstallResult = (invalidInstallRes!.params as { result: { output: string; isError: boolean } }).result;
		expect(invalidInstallResult.isError).toBe(true);
		expect(JSON.parse(invalidInstallResult.output)).toMatchObject({ error: "invalid_app_id" });

		// install with approval -> passes { purchaseIfNeeded: false } and registers app
		const installRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-9",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_install",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		const installResult = (installRes!.params as { result: { output: string; isError: boolean } }).result;
		expect(installResult.isError).toBe(false);
		expect(installSpy).toHaveBeenCalledWith(CHARCARD_APP_ID, { purchaseIfNeeded: false });
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeDefined();
		expect(JSON.parse(installResult.output)).toMatchObject({ installed: true, appId: CHARCARD_APP_ID });

		// open installed app -> sets activeApp
		const openAppRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-10",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_open",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		expect((openAppRes!.params as { result: { isError: boolean } }).result.isError).toBe(false);
		expect(useAppStore.getState().activeApp).toBe(CHARCARD_APP_ID);

		// uninstall with approval -> removes from registry
		const uninstallRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-11",
				request: {
					operation: "appstore_tool",
					tool: "skill_appstore_uninstall",
					args: { appId: CHARCARD_APP_ID },
				},
			},
		});
		const uninstallResult = (uninstallRes!.params as { result: { output: string; isError: boolean } }).result;
		expect(uninstallResult.isError).toBe(false);
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeUndefined();
		expect(JSON.parse(uninstallResult.output)).toMatchObject({ uninstalled: true, appId: CHARCARD_APP_ID });
	});

	it("2b. first-run Character Card click (no saved config) loads and opens Character Card", async () => {
		const openStoreSpy = vi.fn(async () => {});
		const adapter = createStage1Adapter(openStoreSpy);
		setPlatformAppStoreAdapterForTests(adapter);
		localStorage.clear();

		await toggleWebCharacterCard();
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeDefined();
		expect(useAppStore.getState().activeApp).toBe(CHARCARD_APP_ID);
		expect(openStoreSpy).not.toHaveBeenCalled();
	});

	it("2. uninstalling Character Card keeps it uninstalled when clicking Character Card button, and allows clean reinstall", async () => {
		const openStoreSpy = vi.fn(async () => {});
		const adapter = createStage1Adapter(openStoreSpy);
		setPlatformAppStoreAdapterForTests(adapter);

		await loadInstalledApps();
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeDefined();

		await removeInstalledApp(CHARCARD_APP_ID);
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeUndefined();
		expect(loadConfig()?.installedWebApps).not.toContain(CHARCARD_APP_ID);

		const installSpy = vi.spyOn(adapter, "installApp");
		await toggleWebCharacterCard();

		// Must NOT silently reinstall or open Character Card as already installed
		expect(installSpy).not.toHaveBeenCalled();
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeUndefined();
		expect(useAppStore.getState().activeApp).not.toBe(CHARCARD_APP_ID);
		expect(openStoreSpy).toHaveBeenCalledTimes(1);
		expect(openStoreSpy).toHaveBeenCalledWith(
			expect.stringMatching(new RegExp(`/apps/${CHARCARD_APP_ID.replaceAll(".", "\\.")}$`)),
		);

		// Re-installing explicitly works cleanly and refreshes registry
		await adapter.installApp(CHARCARD_APP_ID);
		const changed = await refreshInstalledAppsIfChanged();
		expect(changed).toBe(true);
		expect(appRegistry.get(CHARCARD_APP_ID)).toBeDefined();
	});

	it("3. Baek Hajin and Seo Yunha presets use 2D image avatar mode instead of 3D VRM", async () => {
		const records = getBundledSampleCardRecords();
		const hajin = records.find((r) => r.card.name === "백하진");
		const yunha = records.find((r) => r.card.name === "서윤하");

		expect(hajin).toBeDefined();
		expect(yunha).toBeDefined();
		expect(hajin?.imageBlob).toBeInstanceOf(Blob);
		expect(yunha?.imageBlob).toBeInstanceOf(Blob);

		const hajinExt = (hajin?.rawJson.data as Record<string, unknown>)?.extensions as Record<string, unknown>;
		const yunhaExt = (yunha?.rawJson.data as Record<string, unknown>)?.extensions as Record<string, unknown>;
		expect(hajinExt?.avatarMode).toBe("image");
		expect(yunhaExt?.avatarMode).toBe("image");

		const hajinImgUrl = extractCardAvatarImageUrl(hajin?.card);
		const yunhaImgUrl = extractCardAvatarImageUrl(yunha?.card);
		expect(hajinImgUrl).toBe("/charcard/baek-hajin.png");
		expect(yunhaImgUrl).toBe("/charcard/seo-yunha.png");
		expect(hajinImgUrl).not.toContain("/nva/naia/");
		expect(yunhaImgUrl).not.toContain("/nva/jina-anime/");
		expect(hajinImgUrl).not.toMatch(/\.vrm$/i);
		expect(yunhaImgUrl).not.toMatch(/\.vrm$/i);
		expect(hajinImgUrl).not.toContain("03-OL_Woman");
		expect(yunhaImgUrl).not.toContain("03-OL_Woman");

		const hajinPrompt = buildRoleplayPrompt(hajin!.card, { locale: "ko" });
		const yunhaPrompt = buildRoleplayPrompt(yunha!.card, { locale: "ko" });
		expect(hajinPrompt.context.data.avatarMode).toBe("image");
		expect(hajinPrompt.context.data.avatarImageUrl).toBe(hajinImgUrl);
		expect(yunhaPrompt.context.data.avatarMode).toBe("image");
		expect(yunhaPrompt.context.data.avatarImageUrl).toBe(yunhaImgUrl);

		const storage = createMemoryCardStorage();
		render(<CharCardApp storage={storage} localeOverride="ko" />);
		await waitFor(() => {
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled();
		});

		fireEvent.click(screen.getByTestId("charcard-item-sample:clockwork-tinker-json-v3"));
		expect(screen.getByTestId("charcard-detail-name")).toHaveTextContent("백하진");
		expect(screen.getByTestId("charcard-avatar-img")).toBeInTheDocument();

		fireEvent.click(screen.getByTestId("charcard-item-sample:starlight-archivist-v2"));
		expect(screen.getByTestId("charcard-detail-name")).toHaveTextContent("서윤하");
		expect(screen.getByTestId("charcard-avatar-img")).toBeInTheDocument();
	});

	it("4. opens bottom terminal panel (터미널 + naia-agent) by default on desktop web viewports and keeps mobile collapsed", () => {
		const origInnerWidth = window.innerWidth;
		try {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
			const { unmount } = render(<WebVivariTerminalPanel />);
			const panel = screen.getByTestId("web-vivari-panel");
			const toggle = screen.getByTestId("web-vivari-panel-toggle");

			expect(panel).toHaveAttribute("data-panel-collapsed", "false");
			expect(toggle).toHaveAttribute("aria-expanded", "true");
			expect(screen.getByTestId("web-vivari-agent-tab")).toHaveAttribute("aria-selected", "true");
			expect(screen.getByTestId("web-vivari-terminal-tab")).toHaveAttribute("aria-selected", "false");
			expect(screen.getByTestId("web-vivari-session-list")).toBeInTheDocument();
			fireEvent.click(screen.getByTestId("web-vivari-terminal-tab"));
			expect(screen.getByTestId("web-vivari-terminal-input")).toBeInTheDocument();
			unmount();

			Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
			render(<WebVivariTerminalPanel />);
			expect(screen.getByTestId("web-vivari-panel")).toHaveAttribute("data-panel-collapsed", "true");
			expect(screen.getByTestId("web-vivari-panel-toggle")).toHaveAttribute("aria-expanded", "false");
		} finally {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: origInnerWidth });
		}
	});
});
