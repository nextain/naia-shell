// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendChatMessage } from "../../lib/chat-service";
import type { AgentResponseChunk } from "../../lib/types";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

const capturedCalls: Array<{
	requestId: string;
	message: string;
	onChunk: (chunk: AgentResponseChunk) => void;
}> = [];
const sentTtsSentences: string[] = [];

vi.mock("../../lib/chat-service", () => ({
	sendChatMessage: vi.fn().mockImplementation(
		(opts: {
			requestId: string;
			message: string;
			onChunk: (chunk: AgentResponseChunk) => void;
		}) => {
			capturedCalls.push({
				requestId: opts.requestId,
				message: opts.message,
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

// 2070 실기기 claude 만료 출력: 영어 원문이 assistant 델타로 먼저
// 흘러나온 뒤 adapter_auth_required 오류로 끝난다.
const ENGLISH_ORIGINAL =
	"Failed to authenticate: OAuth session expired and could not be refreshed";
const AUTH_ERROR_MESSAGE = `claude 로그인이 만료됐습니다. 터미널에서 \`claude login\` 을 다시 해 주세요. / claude login expired or missing. Run \`claude login\` in a terminal. (${ENGLISH_ORIGINAL})`;

async function sendPrompt(text: string) {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => expect(capturedCalls.length).toBe(1));
	return capturedCalls[capturedCalls.length - 1]!;
}

describe("ChatArea local-bridge auth-error turn (2070 expiry)", () => {
	beforeEach(() => {
		capturedCalls.length = 0;
		sentTtsSentences.length = 0;
		vi.mocked(sendChatMessage).mockClear();
		localStorage.clear();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				apiKey: "test-key",
				provider: "gemini",
				model: "gemini-2.5-flash",
				ttsEnabled: true,
			}),
		);
		localStorage.setItem("naia-adk-path", "/tmp/chat-area-autherr-test-adk");
		setWebAssetsModeForTests(false);
		useChatStore.setState(useChatStore.getInitialState());
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("error prose shown first is removed from the bubble and never spoken", async () => {
		const call = await sendPrompt("안녕 나이아");

		act(() => {
			call.onChunk({ type: "text", requestId: call.requestId, text: ENGLISH_ORIGINAL });
			call.onChunk({
				type: "error",
				requestId: call.requestId,
				code: "adapter_auth_required",
				message: AUTH_ERROR_MESSAGE,
			});
		});

		// Korean guidance is shown; the English original lives only in details.
		await waitFor(() => {
			expect(screen.queryByText(/로그인이 만료/)).toBeTruthy();
		});
		const englishNodes = screen.queryAllByText(/Failed to authenticate/);
		expect(englishNodes.length).toBeGreaterThan(0);
		for (const node of englishNodes) {
			expect(node.closest("details")).not.toBeNull();
		}
		// The failed turn is never read aloud (mac missing-binary path behaves so).
		expect(sentTtsSentences).toEqual([]);
	});

	it("error turn is never read aloud (mac missing-binary path behaves so)", async () => {
		const call = await sendPrompt("안녕 나이아");

		act(() => {
			call.onChunk({ type: "text", requestId: call.requestId, text: ENGLISH_ORIGINAL });
			call.onChunk({
				type: "error",
				requestId: call.requestId,
				code: "adapter_auth_required",
				message: AUTH_ERROR_MESSAGE,
			});
		});

		await waitFor(() => {
			expect(screen.queryByText(/로그인이 만료/)).toBeTruthy();
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(sentTtsSentences).toEqual([]);
	});

	it("normal turn still shows the answer and speaks it (pre-fix green)", async () => {
		const call = await sendPrompt("자기소개해 줘");

		act(() => {
			call.onChunk({
				type: "text",
				requestId: call.requestId,
				text: "자기소개 파일을 만들었어요.",
			});
			call.onChunk({ type: "finish", requestId: call.requestId });
		});

		expect(await screen.findByText("자기소개 파일을 만들었어요.")).toBeTruthy();
		await waitFor(() => {
			expect(sentTtsSentences.length).toBeGreaterThan(0);
		});
		expect(sentTtsSentences.join("")).toContain("자기소개 파일을 만들었어요.");
	});
});
