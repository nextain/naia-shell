// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async () => undefined),
	convertFileSrc: vi.fn((p: string) => p),
}));
vi.mock("@tauri-apps/api/app", () => ({
	getVersion: vi.fn().mockResolvedValue("0.2.5-dev"),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: vi.fn().mockResolvedValue(undefined),
	openPath: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn().mockResolvedValue({
		get: vi.fn().mockResolvedValue(null),
		set: vi.fn().mockResolvedValue(undefined),
		delete: vi.fn().mockResolvedValue(undefined),
	}),
}));

import { setLocale } from "../../lib/i18n";
import { CUSTOM_BROWSER_VOICE_EMOTION_PRESETS } from "../../lib/tts/custom-browser-voice-store";
import * as pulipPreviewLipSync from "../../lib/tts/pulip-preview-lipsync";
import * as pulipTts from "../../lib/tts/pulip-tts";
import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	createMemoryWebFs,
	setLocalBridgeWebFs,
	setWebFsForTests,
} from "../../lib/web-runtime/web-fs";
import { SettingsTab } from "../SettingsTab";

describe("SettingsTab custom browser voice pack metadata UX", () => {
	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		setLocalBridgeWebFs(null);
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		await setLocale("ko");
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		setLocalBridgeWebFs(null);
		setWebAssetsModeForTests(null);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("hides speaker select for 1-speaker solo voice, renders named speakers for multi-speaker pack, and filters emotion pills", async () => {
		const fs = createMemoryWebFs();
		const relDir = webAdkOpfsPath("naia-settings/voice-models");
		await fs.ensureDir(relDir);

		// 1-speaker solo voice with restricted emotions ["neutral", "joy"]
		await fs.writeBytes(`${relDir}/solo-pack.onnx.gz`, new Uint8Array([0x1f, 0x8b, 1]));
		await fs.writeBytes(
			`${relDir}/solo-pack.meta.json`,
			JSON.stringify({
				id: "solo-pack",
				displayName: "솔로 보이스",
				packName: "솔로 보이스",
				fileName: "solo-pack.onnx.gz",
				sizeBytes: 1024 * 1024,
				supportsEmotion: true,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
				speakers: [{ id: 0, name: "솔로 화자" }],
				emotions: ["neutral", "joy"],
				sha256Prefix: "111111111111",
				createdAt: 2000,
			}),
		);

		// 2-speaker multi-speaker pack with named speakers and default all-5 emotions
		await fs.writeBytes(`${relDir}/duo-pack.onnx.gz`, new Uint8Array([0x1f, 0x8b, 2]));
		await fs.writeBytes(
			`${relDir}/duo-pack.meta.json`,
			JSON.stringify({
				id: "duo-pack",
				displayName: "듀오 보이스팩",
				packName: "듀오 보이스팩",
				fileName: "duo-pack.onnx.gz",
				sizeBytes: 2 * 1024 * 1024,
				supportsEmotion: true,
				voiceCount: 2,
				defaultSpeakerIndex: 0,
				speakers: [
					{ id: 0, name: "맑은톤" },
					{ id: 1, name: "차분톤" },
				],
				sha256Prefix: "222222222222",
				createdAt: 1000,
			}),
		);

		setWebFsForTests(fs);

		render(<SettingsTab />);

		const voiceTab = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="voice"]',
		);
		expect(voiceTab).not.toBeNull();
		fireEvent.click(voiceTab!);

		await waitFor(() => {
			expect(screen.getByTestId("custom-browser-voice-item-solo-pack")).toBeDefined();
			expect(screen.getByTestId("custom-browser-voice-item-duo-pack")).toBeDefined();
		});

		// 1-speaker solo voice MUST NOT render speaker <select>
		expect(screen.queryByTestId("custom-browser-voice-speaker-solo-pack")).toBeNull();

		// 2-speaker pack MUST render named speakers ("맑은톤", "차분톤") instead of "화자 0/1"
		const duoSelect = screen.getByTestId(
			"custom-browser-voice-speaker-duo-pack",
		) as HTMLSelectElement;
		const duoOptions = Array.from(duoSelect.options).map((o) => o.textContent);
		expect(duoOptions).toEqual(["맑은톤", "차분톤"]);

		// Dropdown optgroup labels: solo has no speaker suffix, duo shows "displayName · speakerName"
		const voiceDropdown = screen.getByTestId("browser-tts-voice") as HTMLSelectElement;
		const dropdownTexts = Array.from(voiceDropdown.options).map((o) => o.textContent ?? "");
		expect(dropdownTexts.some((txt) => txt.includes("솔로 보이스") && !txt.includes("솔로 화자"))).toBe(true);
		expect(dropdownTexts.some((txt) => txt.includes("듀오 보이스팩 · 맑은톤"))).toBe(true);

		// Select 1-speaker solo voice -> emotion pills filtered to ["neutral", "joy"] only
		fireEvent.click(screen.getByTestId("custom-browser-voice-select-solo-pack"));
		await waitFor(() => {
			expect(screen.getByTestId("custom-voice-emotion-preset-neutral")).toBeDefined();
			expect(screen.getByTestId("custom-voice-emotion-preset-joy")).toBeDefined();
		});
		expect(screen.queryByTestId("custom-voice-emotion-preset-anger")).toBeNull();
		expect(screen.queryByTestId("custom-voice-emotion-preset-sadness")).toBeNull();
		expect(screen.queryByTestId("custom-voice-emotion-preset-fear")).toBeNull();

		// Select 2-speaker pack (unspecified emotions) -> falls back to all 5 emotion pills
		fireEvent.click(screen.getByTestId("custom-browser-voice-select-duo-pack"));
		await waitFor(() => {
			expect(screen.getByTestId("custom-voice-emotion-preset-anger")).toBeDefined();
			expect(screen.getByTestId("custom-voice-emotion-preset-sadness")).toBeDefined();
			expect(screen.getByTestId("custom-voice-emotion-preset-fear")).toBeDefined();
		});
	});

	it("clamps selected customVoiceEmotionPreset to first supported emotion when switching from a 5-emotion model to a restricted model", async () => {
		const fs = createMemoryWebFs();
		const relDir = webAdkOpfsPath("naia-settings/voice-models");
		await fs.ensureDir(relDir);

		await fs.writeBytes(`${relDir}/solo-pack.onnx.gz`, new Uint8Array([0x1f, 0x8b, 1]));
		await fs.writeBytes(
			`${relDir}/solo-pack.meta.json`,
			JSON.stringify({
				id: "solo-pack",
				displayName: "솔로 보이스",
				packName: "솔로 보이스",
				fileName: "solo-pack.onnx.gz",
				sizeBytes: 1024 * 1024,
				supportsEmotion: true,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
				speakers: [{ id: 0, name: "솔로 화자" }],
				emotions: ["neutral", "joy"],
				sha256Prefix: "111111111111",
				createdAt: 2000,
			}),
		);

		await fs.writeBytes(`${relDir}/duo-pack.onnx.gz`, new Uint8Array([0x1f, 0x8b, 2]));
		await fs.writeBytes(
			`${relDir}/duo-pack.meta.json`,
			JSON.stringify({
				id: "duo-pack",
				displayName: "듀오 보이스팩",
				packName: "듀오 보이스팩",
				fileName: "duo-pack.onnx.gz",
				sizeBytes: 2 * 1024 * 1024,
				supportsEmotion: true,
				voiceCount: 2,
				defaultSpeakerIndex: 0,
				speakers: [
					{ id: 0, name: "맑은톤" },
					{ id: 1, name: "차분톤" },
				],
				sha256Prefix: "222222222222",
				createdAt: 1000,
			}),
		);

		setWebFsForTests(fs);
		const speakSpy = vi
			.spyOn(pulipTts, "speakWithPulipTts")
			.mockResolvedValue({ played: true });

		render(<SettingsTab />);

		const voiceTab = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="voice"]',
		);
		expect(voiceTab).not.toBeNull();
		fireEvent.click(voiceTab!);

		await waitFor(() => {
			expect(screen.getByTestId("custom-browser-voice-item-duo-pack")).toBeDefined();
			expect(screen.getByTestId("custom-browser-voice-item-solo-pack")).toBeDefined();
		});

		// Select 5-emotion model and choose "anger"
		fireEvent.click(screen.getByTestId("custom-browser-voice-select-duo-pack"));
		const angerBtn = await screen.findByTestId("custom-voice-emotion-preset-anger");
		fireEvent.click(angerBtn);
		expect(angerBtn.getAttribute("aria-pressed")).toBe("true");

		// Switch to restricted ["neutral", "joy"] model -> must clamp to "neutral"
		fireEvent.click(screen.getByTestId("custom-browser-voice-select-solo-pack"));
		await waitFor(() => {
			expect(screen.queryByTestId("custom-voice-emotion-preset-anger")).toBeNull();
			expect(
				screen
					.getByTestId("custom-voice-emotion-preset-neutral")
					.getAttribute("aria-pressed"),
			).toBe("true");
			expect(
				screen
					.getByTestId("custom-voice-emotion-preset-joy")
					.getAttribute("aria-pressed"),
			).toBe("false");
		});

		// Preview playback must send the clamped "neutral" emotion vector, never "anger"
		fireEvent.click(screen.getByTestId("custom-browser-voice-preview-solo-pack"));
		await waitFor(() => {
			expect(speakSpy).toHaveBeenCalledTimes(1);
		});
		expect(speakSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				voice: "custom:solo-pack:0",
				emotion: CUSTOM_BROWSER_VOICE_EMOTION_PRESETS.neutral,
			}),
		);
	});

	it("renders built-in 5-emotion preview pills only when builtinSupportsEmotion is true and forwards speaker + emotion to preview", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		vi.spyOn(pulipTts, "isPulipRuntimeSupported").mockReturnValue(true);
		const previewSpy = vi
			.spyOn(pulipPreviewLipSync, "speakPulipPreviewWithLipSync")
			.mockResolvedValue({ played: true });

		// Case 1: builtinSupportsEmotion is false/undefined -> built-in emotion pills are hidden
		vi.spyOn(pulipTts, "getPulipStatus").mockReturnValue({
			phase: "ready",
			progress: 1,
		});
		vi.spyOn(pulipTts, "subscribePulipStatus").mockReturnValue(() => {});

		const firstRender = render(<SettingsTab />);
		fireEvent.click(
			document.querySelector<HTMLButtonElement>('[data-settings-tab="voice"]')!,
		);
		await waitFor(() => {
			expect(screen.getByTestId("browser-tts-voice")).toBeDefined();
		});
		expect(screen.queryByTestId("builtin-pulip-emotion-presets")).toBeNull();
		firstRender.unmount();

		// Case 2: builtinSupportsEmotion === true -> 5 emotion pills appear, speaker choice preserved
		vi.spyOn(pulipTts, "getPulipStatus").mockReturnValue({
			phase: "ready",
			progress: 1,
			builtinSupportsEmotion: true,
		});

		render(<SettingsTab />);
		fireEvent.click(
			document.querySelector<HTMLButtonElement>('[data-settings-tab="voice"]')!,
		);

		await waitFor(() => {
			expect(screen.getByTestId("builtin-pulip-emotion-presets")).toBeDefined();
		});
		for (const id of ["neutral", "joy", "anger", "sadness", "fear"]) {
			expect(
				screen.getByTestId(`builtin-voice-emotion-preset-${id}`),
			).toBeDefined();
		}

		// Choose built-in speaker "seori" and emotion "joy"
		const voiceSelect = screen.getByTestId(
			"browser-tts-voice",
		) as HTMLSelectElement;
		fireEvent.change(voiceSelect, { target: { value: "seori" } });
		expect(voiceSelect.value).toBe("seori");

		const joyPill = screen.getByTestId("builtin-voice-emotion-preset-joy");
		fireEvent.click(joyPill);
		expect(joyPill.getAttribute("aria-pressed")).toBe("true");

		// Click "미리 듣기" -> forwards speaker "seori", emotionPreset "joy", and joy vector [1,0,0,0]
		fireEvent.click(screen.getByTestId("browser-tts-preview-btn"));
		await waitFor(() => {
			expect(previewSpy).toHaveBeenCalledTimes(1);
		});
		expect(previewSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				voice: "seori",
				emotionPreset: "joy",
				emotion: CUSTOM_BROWSER_VOICE_EMOTION_PRESETS.joy,
			}),
		);
	});

	it("keeps browser-tts-preview-btn enabled as a Stop button during active preview and cancels immediately on Stop click or unmount", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		vi.spyOn(pulipTts, "isPulipRuntimeSupported").mockReturnValue(true);
		vi.spyOn(pulipTts, "getPulipStatus").mockReturnValue({
			phase: "ready",
			progress: 1,
		});
		vi.spyOn(pulipTts, "subscribePulipStatus").mockReturnValue(() => {});

		let resolvePreview!: (res: { played: boolean }) => void;
		vi.spyOn(pulipPreviewLipSync, "speakPulipPreviewWithLipSync").mockImplementation(
			() =>
				new Promise<{ played: boolean }>((resolve) => {
					resolvePreview = resolve;
				}),
		);
		const cancelSpy = vi
			.spyOn(pulipPreviewLipSync, "cancelPulipPreviewLipSync")
			.mockImplementation(() => {});

		const rendered = render(<SettingsTab />);
		fireEvent.click(
			document.querySelector<HTMLButtonElement>('[data-settings-tab="voice"]')!,
		);

		const previewBtn = (await screen.findByTestId(
			"browser-tts-preview-btn",
		)) as HTMLButtonElement;
		expect(previewBtn.getAttribute("data-preview-state")).toBe("idle");
		expect(previewBtn.disabled).toBe(false);

		// Click Preview -> switches to enabled Stop button while preview is active
		fireEvent.click(previewBtn);
		await waitFor(() => {
			expect(previewBtn.getAttribute("data-preview-state")).toBe("playing");
		});
		expect(previewBtn.disabled).toBe(false);
		expect(previewBtn.textContent).toBe("중단");

		// Clicking Stop immediately cancels Pulip preview and restores idle state
		fireEvent.click(previewBtn);
		expect(cancelSpy).toHaveBeenCalledTimes(1);
		await waitFor(() => {
			expect(previewBtn.getAttribute("data-preview-state")).toBe("idle");
		});
		expect(previewBtn.textContent).toBe("미리 듣기");

		// Resolve first stale promise; state remains idle
		resolvePreview({ played: false });

		// Start preview again and unmount SettingsTab -> must cancel immediately
		cancelSpy.mockClear();
		fireEvent.click(previewBtn);
		await waitFor(() => {
			expect(previewBtn.getAttribute("data-preview-state")).toBe("playing");
		});

		rendered.unmount();
		expect(cancelSpy).toHaveBeenCalledTimes(1);
		resolvePreview({ played: false });
	});

	it('defines a non-empty "settings.voicePreviewStop" label across all 14 locale tables', async () => {
		const locales = [
			"ko",
			"en",
			"ja",
			"zh",
			"fr",
			"de",
			"ru",
			"es",
			"ar",
			"hi",
			"bn",
			"pt",
			"id",
			"vi",
		] as const;

		for (const locale of locales) {
			const mod = (await import(`../../lib/locales/${locale}.ts`)) as {
				default: Record<string, string | undefined>;
			};
			const value = mod.default["settings.voicePreviewStop"];
			expect(
				Object.prototype.hasOwnProperty.call(
					mod.default,
					"settings.voicePreviewStop",
				),
				`${locale} is missing settings.voicePreviewStop`,
			).toBe(true);
			expect(
				typeof value === "string" && value.trim().length > 0,
				`${locale} has empty settings.voicePreviewStop`,
			).toBe(true);
		}
	});
});
