// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	readNaiaThemeVoiceRefViaTauri,
	type TauriNaiaInvoke,
} from "../naia-theme-import";

/**
 * Regression for review finding #2 (rv-...-agy-neon-medium), part 1:
 * the Tauri command `read_naia_theme_voice_ref` was never invoked from
 * TypeScript. This helper wires the desktop voice-ref read path so the
 * active theme's `voiceRef` can be played back / looked up via IPC.
 */
describe("readNaiaThemeVoiceRefViaTauri (desktop voice-ref read)", () => {
	it("invokes read_naia_theme_voice_ref and returns the bytes", async () => {
		const invoke = vi.fn(async () => [1, 2, 3]) as TauriNaiaInvoke;
		const bytes = await readNaiaThemeVoiceRefViaTauri("luna__voice-ref.wav", {
			adkPath: "/fake/adk",
			invoke,
		});
		expect(invoke).toHaveBeenCalledTimes(1);
		expect(invoke).toHaveBeenCalledWith("read_naia_theme_voice_ref", {
			adkPath: "/fake/adk",
			filename: "luna__voice-ref.wav",
		});
		expect(Array.from(bytes)).toEqual([1, 2, 3]);
	});

	it("propagates IPC rejections (e.g. path traversal refusal)", async () => {
		const invoke = vi.fn(async () => {
			throw new Error("invalid filename");
		}) as TauriNaiaInvoke;
		await expect(
			readNaiaThemeVoiceRefViaTauri("../escape.wav", {
				adkPath: "/fake/adk",
				invoke,
			}),
		).rejects.toThrow("invalid filename");
	});
});
