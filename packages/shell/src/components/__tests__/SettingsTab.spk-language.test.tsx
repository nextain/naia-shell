import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
	voiceHostProfile: () => Promise.resolve(ONE_CARD_WINDOWS),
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

import { strToU8, zipSync } from "fflate";
import * as assets from "../../lib/web-runtime/web-settings-assets";
import * as adk from "../../lib/adk-store";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../../lib/web-runtime/web-fs";
import { SettingsTab } from "../SettingsTab";
import { CHARCARD_APP_ID } from "../../lib/charcard-chat-start";

function gotoTab(name: "display" | "avatar" | "persona") {
	const btn = document.querySelector(
		`[data-settings-tab="${name}"]`,
	) as HTMLButtonElement | null;
	expect(btn).toBeTruthy();
	fireEvent.click(btn!);
}

describe("SP-K settings language and avatar routing (FR-CHARCARD-SPK.4)", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		setWebFsForTests(createMemoryWebFs());
		localStorage.setItem("naia-adk-path", "opfs://naia-adk");
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "nextain", model: "test", locale: "ko" }),
		);
		useAppStore.setState({
			activeApp: "settings",
			requestedSettingsTab: null,
			requestedSettingsFocus: null,
			requestedReturnApp: null,
			activeAppContext: null,
			activeAppContextOwnerId: null,
		});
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

	it("uses approved Korean labels for screen theme, wallpaper, persona, avatar and character themes", async () => {
		render(<SettingsTab />);
		gotoTab("display");
		await waitFor(() =>
			expect(screen.getByTestId("settings-bg-select")).toBeTruthy(),
		);
		expect(document.body.textContent).toContain("화면 테마");
		expect(document.body.textContent).toContain("배경화면");

		gotoTab("persona");
		await waitFor(() =>
			expect(screen.getByTestId("persona-card-shortcut")).toBeTruthy(),
		);
		expect(screen.getByTestId("persona-card-shortcut")).toHaveTextContent(
			"평소",
		);
		// Persona keeps collapsed existing-card management, not the .naia importer.
		expect(screen.getByTestId("character-card-section")).toHaveTextContent(
			"기존 카드 관리",
		);
		expect(
			screen.queryByTestId("character-theme-naia-import-btn"),
		).toBeNull();

		gotoTab("avatar");
		fireEvent.click(document.querySelector('[data-avatar-page="themes"]')!);
		await waitFor(() =>
			expect(screen.getByTestId("character-theme-section")).toBeTruthy(),
		);
		expect(screen.getByTestId("character-theme-section")).toHaveTextContent(
			"테마",
		);
		expect(
			screen.getByTestId("character-theme-naia-import-btn"),
		).toBeTruthy();
		expect(
			screen.getByTestId("character-theme-naia-file-input"),
		).toBeTruthy();
	});

	it("shows a single way back to the card when returning from the card app", async () => {
		useAppStore.setState({
			activeApp: "settings",
			requestedSettingsTab: "persona",
			requestedSettingsFocus: null,
			requestedReturnApp: "land.naia.charcard",
		});
		render(<SettingsTab />);
		await waitFor(() =>
			expect(screen.getByTestId("persona-card-shortcut")).toBeTruthy(),
		);
		// Returning from the same app: only the way back, no duplicate opener.
		expect(screen.queryByTestId("persona-open-charcard-btn")).toBeNull();
		expect(screen.getByTestId("settings-back-to-charcard-btn")).toBeTruthy();

		fireEvent.click(screen.getByTestId("settings-back-to-charcard-btn"));
		await waitFor(() =>
			expect(useAppStore.getState().activeApp).toBe(CHARCARD_APP_ID),
		);
		expect(useAppStore.getState().requestedReturnApp).toBeNull();
	});

	it("shows only the opener when the settings page was opened directly", async () => {
		render(<SettingsTab />);
		gotoTab("persona");
		await waitFor(() =>
			expect(screen.getByTestId("persona-card-shortcut")).toBeTruthy(),
		);
		expect(screen.getByTestId("persona-open-charcard-btn")).toBeTruthy();
		expect(screen.queryByTestId("settings-back-to-charcard-btn")).toBeNull();
	});

	it("activates a first import against the new asset list in the same confirmation", async () => {
		let stored = false;
		const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
		localStorage.setItem("naia-config", JSON.stringify({
			...saved, persona: "original", ttsProvider: "nextain",
			ttsVoice: "naia-voice:tpl-jina", backgroundVideo: "existing.webp",
		}));
		const originalList = adk.listNaiaAssets;
		vi.spyOn(adk, "listNaiaAssets").mockImplementation(async (kind) => {
			if (kind === "nva-files") return stored ? ["first-import.nva"] : [];
			return originalList(kind);
		});
		vi.spyOn(assets, "importWebSettingsAsset").mockImplementation(async (_, file) => {
			stored = true;
			return "opfs://naia-adk/naia-settings/nva-files/" + file.name;
		});
		render(<SettingsTab />);
		gotoTab("avatar");
		fireEvent.click(document.querySelector('[data-avatar-page="themes"]')!);
		const manifest = {
			version: 1, id: "first-import", name: "First import", mode: "assistant",
			avatar: "first-import.nva", backgrounds: [], voiceMode: "none",
		};
		const bytes = zipSync({
			"manifest.json": strToU8(JSON.stringify(manifest)),
			"first-import.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
		});
		const input = await screen.findByTestId("character-theme-naia-file-input");
		fireEvent.change(input, {
			target: { files: [new File([bytes as BlobPart], "first-import.naia")] },
		});
		fireEvent.click(await screen.findByTestId("character-theme-naia-confirm-btn"));
		await waitFor(() => expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}")
			.nvaModel).toBe("first-import.nva"));
		expect(JSON.parse(localStorage.getItem("naia-config") ?? "{}")).toMatchObject({
			persona: "original", ttsProvider: "nextain",
			ttsVoice: "naia-voice:tpl-jina", backgroundVideo: "existing.webp",
		});
		expect(screen.queryByTestId("character-theme-naia-pending")).toBeNull();
	});

	it("routes hosted theme-import focus to the expanded avatar .naia picker", async () => {
		useAppStore.setState({
			activeApp: "settings",
			requestedSettingsTab: "avatar",
			requestedSettingsFocus: "theme-import",
			requestedReturnApp: "land.naia.charcard",
		});
		render(<SettingsTab />);
		await waitFor(
			() =>
				expect(
					screen.getByTestId("character-theme-naia-import-btn"),
				).toBeTruthy(),
			{ timeout: 5000 },
		);
		await waitFor(
			() =>
				expect(document.activeElement).toBe(
					screen.getByTestId("character-theme-naia-import-btn"),
				),
			{ timeout: 5000 },
		);
		// Single way back from the avatar tab as well.
		expect(screen.getByTestId("settings-avatar-back-to-charcard-btn")).toBeTruthy();
	});
});
