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
import { WEBGPU_VOXCPM2_CONFIG_KEY } from "../../lib/tts/webgpu-voxcpm2";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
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
		clearLocalBridgeToken();
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		sessionStorage.clear();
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

	it("gates desktop RefAudioSection strictly to naia-omni sessions (hidden for retired naia-local-voice and ordinary chat)", () => {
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
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-notice")).toBeNull();
	});

	it("keeps the browser WebGPU voice UI hidden, even for users who turned it on earlier", () => {
		setWebAssetsModeForTests(true);
		Object.defineProperty(navigator, "gpu", {
			value: { requestAdapter: vi.fn(async () => ({})) },
			configurable: true,
		});
		localStorage.setItem(
			WEBGPU_VOXCPM2_CONFIG_KEY,
			JSON.stringify({ enabled: true }),
		);
		saveConfig(
			makeBaseConfig({
				provider: "openai",
				model: "gpt-4o-mini",
				ttsProvider: "browser",
			}),
		);

		render(<SettingsTab />);
		gotoVoiceTab();

		expect(screen.queryByTestId("webgpu-voxcpm2-section")).toBeNull();
		expect(screen.queryByTestId("webgpu-voxcpm2-toggle")).toBeNull();
		// A stale ON flag must not open the voice reference section either.
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-notice")).toBeNull();
	});

	it("hides naia-local-bridge option and RefAudioSection in Web mode even when bridge is paired", () => {
		setWebAssetsModeForTests(true);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			useLocalBridgeVoice: false,
		});
		setLocalBridgeToken("tok-web-bridge-ui-1", true);
		saveConfig(makeBaseConfig({ ttsProvider: "browser" }));

		render(<SettingsTab />);
		gotoVoiceTab();

		const providerSelect = screen.getByTestId(
			"gateway-tts-provider",
		) as HTMLSelectElement;
		const optionValues = Array.from(providerSelect.options).map((o) => o.value);
		expect(optionValues).not.toContain("naia-local-bridge");
		expect(optionValues).not.toContain("naia-local-voice");
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();

		const forbiddenCalls = fetchSpy.mock.calls.filter(([url]) => {
			const s = String(url);
			return s.includes(":8910") || s.includes("/v1/ref-audio");
		});
		expect(forbiddenCalls).toHaveLength(0);
	});

	it("keeps RefAudioSection hidden in Web mode even when paired with legacy useLocalBridgeVoice=true", () => {
		setWebAssetsModeForTests(true);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-web-bridge-ui-2", true);
		saveConfig(makeBaseConfig({ ttsProvider: "browser" }));

		render(<SettingsTab />);
		gotoVoiceTab();

		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
		expect(screen.queryByTestId("web-ref-audio-login")).toBeNull();

		const forbiddenCalls = fetchSpy.mock.calls.filter(([url]) => {
			const s = String(url);
			return s.includes(":8910") || s.includes("/v1/ref-audio");
		});
		expect(forbiddenCalls).toHaveLength(0);
	});

	it("hides naia-local-bridge option and RefAudioSection in Web mode when unpaired", () => {
		setWebAssetsModeForTests(true);
		clearLocalBridgeToken();
		saveConfig(makeBaseConfig({ ttsProvider: "browser" }));

		render(<SettingsTab />);
		gotoVoiceTab();

		const providerSelect = screen.getByTestId(
			"gateway-tts-provider",
		) as HTMLSelectElement;
		const optionValues = Array.from(providerSelect.options).map((o) => o.value);
		expect(optionValues).not.toContain("naia-local-bridge");
		expect(screen.queryByTestId("ref-audio-file-button")).toBeNull();
	});
});
