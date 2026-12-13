// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { loadConfig, saveConfig, type AppConfig } from "../../lib/config";
import { applyStudioEmbeddedVoiceRefUrl } from "../StudioApp";

function seedConfig(): AppConfig {
	const base = {
		version: 1,
		provider: "browser",
		ttsProvider: "browser",
		ttsVoice: "",
	} as unknown as AppConfig;
	saveConfig(base);
	const loaded = loadConfig();
	if (!loaded) throw new Error("config seed failed");
	return loaded;
}

/**
 * Regression for review finding #3 (rv-...-agy-neon-medium):
 * `StudioApp`'s embedded `.naia` apply path saved `voiceRefUrl` but never
 * dispatched `naia:voice-ref-url`, so `ChatArea` kept the stale voice for a
 * live session (unlike `RefAudioSection`, which dispatches it).
 */
describe("applyStudioEmbeddedVoiceRefUrl (live voice-ref event)", () => {
	it("persists voiceRefUrl and notifies live voice sessions", () => {
		seedConfig();
		const seen: Array<CustomEvent> = [];
		const onUrl = (event: Event) => {
			seen.push(event as CustomEvent);
		};
		window.addEventListener("naia:voice-ref-url", onUrl);
		try {
			applyStudioEmbeddedVoiceRefUrl(
				"opfs://naia-adk/naia-settings/voice-ref/luna__voice-ref.wav",
			);
		} finally {
			window.removeEventListener("naia:voice-ref-url", onUrl);
		}
		expect(loadConfig()?.voiceRefUrl).toBe(
			"opfs://naia-adk/naia-settings/voice-ref/luna__voice-ref.wav",
		);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.detail).toBe(
			"opfs://naia-adk/naia-settings/voice-ref/luna__voice-ref.wav",
		);
	});
});
