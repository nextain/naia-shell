// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncWebSttOnSpeakingChange } from "../../components/ChatArea";
import {
	getAgentBridge,
	getPendingWorkerBridgeConfigForTests,
} from "../web-runtime/agent-bridge";
import { emitWebEvent, resetEventBus } from "../web-runtime/event-bus";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../web-runtime/local-bridge-client";
import {
	activateLocalBridgeEngine,
	deactivateLocalBridgeEngine,
	subscribeWebEvent,
} from "../web-runtime/local-bridge-lifecycle";
import {
	setMasWebCoreForTests,
	setWebAssetsModeForTests,
} from "../web-runtime/web-assets";
import {
	getLocalBridgeAgent,
	getWebChatEngine,
} from "../web-runtime/web-engine-select";
import { isLocalBridgeWebFsActive } from "../web-runtime/web-fs";

describe("B-FIX-8C local-bridge lifecycle, web event bus, and MAS web-agent-core regressions", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetEventBus();
		clearLocalBridgeToken();
		deactivateLocalBridgeEngine();
		setWebAssetsModeForTests(null);
		setMasWebCoreForTests(null);
	});

	afterEach(() => {
		clearLocalBridgeToken();
		deactivateLocalBridgeEngine();
		setWebAssetsModeForTests(null);
		setMasWebCoreForTests(null);
		resetEventBus();
		vi.restoreAllMocks();
	});

	it("[R6-H8] activateLocalBridgeEngine & deactivateLocalBridgeEngine atomically manage agent, WebFS, engine, and worker config", () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:41901",
			adapter: "agy",
			persistToken: true,
		});
		setLocalBridgeToken("tok-8c-test", true);

		const engineChanges: string[] = [];
		const onEngineChanged = (ev: Event) => {
			const detail = (ev as CustomEvent<{ engine?: string }>).detail;
			if (detail?.engine) engineChanges.push(detail.engine);
		};
		window.addEventListener("naia-web-chat-engine-changed", onEngineChanged);

		try {
			activateLocalBridgeEngine();

			expect(getLocalBridgeAgent()).not.toBeNull();
			expect(isLocalBridgeWebFsActive()).toBe(true);
			expect(getWebChatEngine()).toBe("local-bridge");
			expect(getPendingWorkerBridgeConfigForTests()).toEqual({
				baseUrl: "http://127.0.0.1:41901",
				token: "tok-8c-test",
			});

			// Deactivate without revoking token (e.g. switching #provider-select or toggling off)
			deactivateLocalBridgeEngine();

			expect(getLocalBridgeAgent()).toBeNull();
			expect(isLocalBridgeWebFsActive()).toBe(false);
			expect(getWebChatEngine()).toBe("direct");
			// Worker bridge config MUST be cleared even though token remains stored
			expect(getPendingWorkerBridgeConfigForTests()).toBeNull();
			// [R14-M2] Calling getAgentBridge() after explicit deactivation must NOT re-hydrate pendingBridgeConfig
			getAgentBridge();
			expect(getPendingWorkerBridgeConfigForTests()).toBeNull();
			// Re-activating restores pendingBridgeConfig
			activateLocalBridgeEngine();
			expect(getPendingWorkerBridgeConfigForTests()).toEqual({
				baseUrl: "http://127.0.0.1:41901",
				token: "tok-8c-test",
			});
			deactivateLocalBridgeEngine();
			expect(getPendingWorkerBridgeConfigForTests()).toBeNull();
			expect(engineChanges).toEqual([
				"local-bridge",
				"direct",
				"local-bridge",
				"direct",
			]);
		} finally {
			window.removeEventListener(
				"naia-web-chat-engine-changed",
				onEngineChanged,
			);
		}
	});

	it("[R6-H7] subscribeWebEvent delivers matching emitWebEvent payloads and cleans up on unsubscribe", () => {
		const received: string[] = [];
		const unsub = subscribeWebEvent<string>("agent_response", (ev) => {
			received.push(ev.payload);
		});

		emitWebEvent("other_event", "ignored");
		emitWebEvent("agent_response", JSON.stringify({ type: "bgm_youtube_volume", volume: 0.4 }));
		expect(received).toHaveLength(1);
		expect(JSON.parse(received[0])).toEqual({
			type: "bgm_youtube_volume",
			volume: 0.4,
		});

		unsub();
		emitWebEvent("agent_response", JSON.stringify({ type: "bgm_youtube_volume", volume: 0.9 }));
		expect(received).toHaveLength(1);
	});

	it("[R6-H6] syncWebSttOnSpeakingChange runs in MAS mode (usesWebAgentCore) and stays no-op on standard desktop", () => {
		const clearCooldownTimer = vi.fn();
		const pauseStt = vi.fn();
		const scheduleResumeStt = vi.fn();

		// Standard desktop: no-op
		setWebAssetsModeForTests(false);
		setMasWebCoreForTests(false);
		syncWebSttOnSpeakingChange({
			isSpeaking: true,
			pipelineActive: true,
			hasActiveSpeechActivity: true,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(clearCooldownTimer).not.toHaveBeenCalled();
		expect(pauseStt).not.toHaveBeenCalled();

		// MAS Web+Bridge mode: pauses on speaking start and schedules resume on speaking end
		setMasWebCoreForTests(true);
		syncWebSttOnSpeakingChange({
			isSpeaking: true,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			bargeInEnabled: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(clearCooldownTimer).toHaveBeenCalledTimes(1);
		expect(pauseStt).toHaveBeenCalledTimes(1);

		syncWebSttOnSpeakingChange({
			isSpeaking: false,
			pipelineActive: true,
			hasActiveSpeechActivity: false,
			bargeInEnabled: false,
			clearCooldownTimer,
			pauseStt,
			scheduleResumeStt,
		});
		expect(scheduleResumeStt).toHaveBeenCalledWith(800);
	});
});
