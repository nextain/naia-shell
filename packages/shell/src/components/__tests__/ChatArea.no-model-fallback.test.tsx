// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendChatMessage } from "../../lib/chat-service";
import { getDefaultLlmModel } from "../../lib/llm";
import type { AgentResponseChunk } from "../../lib/types";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

const capturedCalls: Array<{
	requestId: string;
	message: string;
	provider: { provider: string; model: string };
	onChunk: (chunk: AgentResponseChunk) => void;
}> = [];
const sentTtsSentences: string[] = [];

vi.mock("../../lib/chat-service", () => ({
	sendChatMessage: vi.fn().mockImplementation(
		(opts: {
			requestId: string;
			message: string;
			provider: { provider: string; model: string };
			onChunk: (chunk: AgentResponseChunk) => void;
		}) => {
			capturedCalls.push({
				requestId: opts.requestId,
				message: opts.message,
				provider: opts.provider,
				onChunk: opts.onChunk,
			});
			return Promise.resolve();
		},
	),
	cancelChat: vi.fn().mockResolvedValue(undefined),
	directToolCall: vi.fn().mockResolvedValue({ success: false }),
	fetchAgentSkills: vi.fn().mockResolvedValue([]),
	sendAppSkills: vi.fn().mockResolvedValue(true),
	sendAppSkillsClear: vi.fn().mockResolvedValue(true),
	sendApprovalResponse: vi.fn().mockResolvedValue(undefined),
	sendAppToolResult: vi.fn().mockResolvedValue(undefined),
	configureSpeechProfile: vi.fn().mockResolvedValue(undefined),
	yieldSpeechActivity: vi.fn().mockResolvedValue(undefined),
	controlSpeechActivity: vi.fn().mockResolvedValue(undefined),
	stopSpeechActivity: vi.fn().mockResolvedValue(undefined),
	isNewCore: vi.fn(() => false),
}));
vi.mock("@tauri-apps/plugin-store", () => {
	const store = {
		get: vi.fn().mockResolvedValue(null),
		set: vi.fn().mockResolvedValue(undefined),
		delete: vi.fn().mockResolvedValue(undefined),
	};
	return { load: vi.fn().mockResolvedValue(store) };
});
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, args?: { name?: string }) => {
		if (command === "secure_store_get") {
			const fixture = JSON.parse(localStorage.getItem("naia-config") || "{}");
			return Promise.resolve(fixture[args?.name ?? ""] ?? null);
		}
		return Promise.resolve(undefined);
	},
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/gateway-sessions", () => ({
	getGatewayHistory: vi.fn().mockResolvedValue([]),
	resetGatewaySession: vi.fn().mockResolvedValue(true),
	patchGatewaySession: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../lib/bgm-sidecar-url", () => ({
	ensureBgmSidecar: vi.fn().mockResolvedValue("http://localhost:18791"),
	bgmSidecarBaseUrl: () => "http://localhost:18791",
	BGM_SIDECAR_BASE_URL: "http://localhost:18791",
}));
vi.mock("../../lib/tts/synthesize", () => ({
	synthesizeTts: vi.fn().mockResolvedValue({ audioBase64: "x", costUsd: 0 }),
	streamsAvatarPcm: vi.fn(() => false),
}));
vi.mock("../../lib/tts/sentence-pipeline", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/tts/sentence-pipeline")>();
	return {
		...actual,
		createSentenceTtsPipeline: (
			...args: Parameters<typeof actual.createSentenceTtsPipeline>
		) => {
			const real = actual.createSentenceTtsPipeline(...args);
			const origSend = real.sendSentence.bind(real);
			return {
				...real,
				sendSentence: (
					sentence: Parameters<typeof real.sendSentence>[0],
					opts?: Parameters<typeof real.sendSentence>[1],
				) => {
					sentTtsSentences.push(sentence);
					return origSend(sentence, opts);
				},
			};
		},
	};
});
vi.stubGlobal(
	"Audio",
	class {
		src = "";
		currentTime = 0;
		play() {
			return Promise.resolve();
		}
		pause() {}
		load() {}
	},
);

Element.prototype.scrollIntoView = vi.fn();

function setConfig(config: Record<string, unknown>) {
	localStorage.setItem("naia-config", JSON.stringify(config));
}

async function sendPromptWithoutModel(text: string) {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key: "Enter" });
	// The no-model guidance bubble ends the turn; no request ever leaves.
	expect(await screen.findByText(/No model is selected/)).toBeTruthy();
	// Let any stray async send settle, then prove nothing was sent.
	await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("ChatArea no-model fallback (no saved model, no provider default)", () => {
	beforeEach(() => {
		capturedCalls.length = 0;
		sentTtsSentences.length = 0;
		vi.mocked(sendChatMessage).mockClear();
		localStorage.clear();
		localStorage.setItem("naia-adk-path", "/tmp/chat-area-no-model-test-adk");
		setWebAssetsModeForTests(false);
		useChatStore.setState(useChatStore.getInitialState());
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("sends no request and shows guidance when neither saved nor default model exists", async () => {
		// "unknown-provider" has no registry entry, so getDefaultLlmModel()
		// is "" here: neither a saved model nor a provider default exists.
		// Neutral ids on purpose — no real model name may appear here.
		setConfig({ apiKey: "test-key", provider: "unknown-provider", ttsEnabled: true });
		await sendPromptWithoutModel("안녕 나이아");
		expect(vi.mocked(sendChatMessage)).not.toHaveBeenCalled();
		expect(capturedCalls.length).toBe(0);
		// The guidance bubble is never read aloud (bridge auth-terminal
		// contract: failure/notice turns bypass the sentence chunker).
		expect(sentTtsSentences).toEqual([]);
	});

	it("still sends with the saved model when one is configured", async () => {
		setConfig({
			apiKey: "test-key",
			provider: "unknown-provider",
			model: "test-saved-model-1",
			ttsEnabled: true,
		});
		render(<ChatArea />);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "자기소개해 줘" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(capturedCalls.length).toBe(1));
		expect(capturedCalls[0]!.provider.model).toBe("test-saved-model-1");
	});

	it("still sends with the provider default when no model is saved", async () => {
		// claude-code-cli ships a registry default, so the ordinary path
		// must keep resolving it when nothing is saved. The expected value
		// is read live from the registry — no model name is spelled out here.
		setConfig({ apiKey: "test-key", provider: "claude-code-cli" });
		render(<ChatArea />);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "안녕 나이아" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(capturedCalls.length).toBe(1));
		expect(capturedCalls[0]!.provider.model).toBe(
			getDefaultLlmModel("claude-code-cli"),
		);
		expect(capturedCalls[0]!.provider.model.length).toBeGreaterThan(0);
	});
});
