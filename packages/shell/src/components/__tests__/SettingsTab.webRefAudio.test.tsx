// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveConfig, type AppConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { SettingsTab } from "../SettingsTab";

const { mockInvoke } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
	save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn(),
	openUrl: vi.fn(),
}));

function gotoVoiceTab() {
	const btn = document.querySelector<HTMLButtonElement>(
		'[data-settings-tab="voice"]',
	);
	expect(btn).not.toBeNull();
	fireEvent.click(btn as HTMLButtonElement);
}

function makeBaseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
	return {
		provider: "openai",
		model: "gpt-4o-mini",
		ttsProvider: "browser",
		ttsVoice: "",
		sttProvider: "web-speech",
		...overrides,
	} as AppConfig;
}

describe("SettingsTab voice tab — Web mode RefAudioSection visibility", () => {
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
		fetchSpy = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1/ref-audio/presets")) {
				return new Response(JSON.stringify({ presets: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/v1/ref-audio")) {
				return new Response(JSON.stringify({ active: null, history_count: 0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchSpy);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.clearAllMocks();
	});

	it("hides RefAudioSection in Web mode for ordinary chat (non-omni DragonHD) while Azure Personal Voice is pending approval", () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem("naia-remote-key", "web-test-naia-key-20261205");
		saveConfig(makeBaseConfig({ ttsProvider: "browser" }));

		render(<SettingsTab />);
		gotoVoiceTab();

		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-notice")).toBeNull();
		const refAudioCalls = fetchSpy.mock.calls.filter(([url]) =>
			String(url).includes("/v1/ref-audio"),
		);
		expect(refAudioCalls).toHaveLength(0);
	});

	it("keeps RefAudioSection hidden in Web mode when signed out", () => {
		setWebAssetsModeForTests(true);
		saveConfig(makeBaseConfig({ ttsProvider: "browser" }));

		render(<SettingsTab />);
		gotoVoiceTab();

		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-notice")).toBeNull();
	});

	it("preserves desktop supportsRefAudio gating (shown for naia-local-voice / naia-omni, hidden otherwise)", () => {
		setWebAssetsModeForTests(false);
		saveConfig(
			makeBaseConfig({
				provider: "openai",
				model: "gpt-4o-mini",
				ttsProvider: "browser",
			}),
		);

		const { unmount } = render(<SettingsTab />);
		gotoVoiceTab();
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();
		unmount();

		saveConfig(
			makeBaseConfig({
				provider: "openai",
				model: "gpt-4o-mini",
				ttsProvider: "naia-local-voice",
			}),
		);
		render(<SettingsTab />);
		gotoVoiceTab();
		expect(screen.getByTestId("ref-audio-file-button")).toBeTruthy();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-notice")).toBeNull();
	});

	it("blocks WebGPU VoxCPM2 toggle when active LLM is webllm (VRAM mutual exclusion) and shows RefAudioSection when enabled on cloud LLM", () => {
		setWebAssetsModeForTests(true);
		Object.defineProperty(navigator, "gpu", {
			value: { requestAdapter: vi.fn(async () => ({})) },
			configurable: true,
		});

		// 1) Active LLM = webllm -> VRAM mutual exclusion guard active
		saveConfig(
			makeBaseConfig({
				provider: "webllm",
				model: "Qwen3-4B-q4f32_1-MLC",
				ttsProvider: "browser",
			}),
		);
		const { unmount } = render(<SettingsTab />);
		gotoVoiceTab();
		const blockedToggle = screen.getByTestId(
			"webgpu-voxcpm2-toggle",
		) as HTMLInputElement;
		expect(blockedToggle.disabled).toBe(true);
		expect(screen.getByTestId("webgpu-voxcpm2-vram-guard")).toBeTruthy();
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		unmount();

		// 2) Active LLM = openai -> toggle enabled; turning it ON activates RefAudioSection
		saveConfig(
			makeBaseConfig({
				provider: "openai",
				model: "gpt-4o-mini",
				ttsProvider: "browser",
			}),
		);
		render(<SettingsTab />);
		gotoVoiceTab();
		const toggle = screen.getByTestId(
			"webgpu-voxcpm2-toggle",
		) as HTMLInputElement;
		expect(toggle.disabled).toBe(false);
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		fireEvent.click(toggle);
		expect(toggle.checked).toBe(true);
		expect(screen.getByTestId("ref-audio-file-button")).toBeTruthy();
		expect(screen.queryByTestId("web-ref-audio-notice")).toBeNull();
		const sectionText = screen.getByTestId("webgpu-voxcpm2-section").textContent ?? "";
		expect(sectionText).not.toMatch(/VoxCPM2|WebGPU|OPFS/i);
	});
});
