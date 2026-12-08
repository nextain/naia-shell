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
import { CONFIG_STORAGE_KEY } from "../../lib/config";
import { setLocale, t } from "../../lib/i18n";
import * as labBalance from "../../lib/lab-balance";
import type { AgentResponseChunk } from "../../lib/types";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../lib/web-runtime/web-auth";
import * as webLoginPrompt from "../../lib/web-runtime/web-login-prompt";
import {
	resetWebModelStatusForTests,
	setWebModelStatus,
} from "../../lib/web-runtime/web-model-status";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

let capturedOnChunk: ((chunk: AgentResponseChunk) => void) | null = null;
const capturedRequestIds: string[] = [];

vi.mock("../../lib/chat-service", () => ({
	sendChatMessage: vi.fn().mockImplementation(
		(opts: {
			requestId: string;
			onChunk: (chunk: AgentResponseChunk) => void;
		}) => {
			capturedOnChunk = opts.onChunk;
			capturedRequestIds.push(opts.requestId);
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
vi.stubGlobal(
	"Audio",
	class {
		src = "";
		play() {
			return Promise.resolve();
		}
	},
);

Element.prototype.scrollIntoView = vi.fn();

async function sendWebPrompt(text = "안녕 나이아"): Promise<string> {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => {
		expect(capturedRequestIds.length).toBeGreaterThan(0);
	});
	return capturedRequestIds[capturedRequestIds.length - 1]!;
}

describe("ChatArea web auth error handling (Bug B)", () => {
	beforeEach(async () => {
		setWebAssetsModeForTests(true);
		setWebAdkStatus({ phase: "ready" });
		setWebModelStatus({ phase: "ready" });
		await setLocale("ko");
		localStorage.clear();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia-stale-key-12345");
		localStorage.setItem(
			CONFIG_STORAGE_KEY,
			JSON.stringify({
				provider: "nextain",
				model: "naia-chat",
				naiaKey: "naia-stale-key-12345",
				onboardingComplete: true,
			}),
		);
		useChatStore.setState({
			messages: [],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
			pendingApproval: null,
			messageQueue: [],
		});
		capturedOnChunk = null;
		capturedRequestIds.length = 0;
		vi.mocked(sendChatMessage).mockImplementation(
			(opts: {
				requestId: string;
				onChunk: (chunk: AgentResponseChunk) => void;
			}) => {
				capturedOnChunk = opts.onChunk;
				capturedRequestIds.push(opts.requestId);
				return Promise.resolve();
			},
		);
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		resetWebAdkStatusForTests();
		resetWebModelStatusForTests();
		vi.restoreAllMocks();
	});

	it("opens reauthenticate login prompt and renders friendly Login CTA instead of raw error on PROVIDER_AUTH_EXPIRED chunk", async () => {
		const loginSpy = vi.spyOn(webLoginPrompt, "openWebLoginPrompt");
		const unauthSpy = vi.spyOn(labBalance, "markNaiaKeyUnauthorized");

		const requestId = await sendWebPrompt();

		act(() => {
			capturedOnChunk?.({
				type: "error",
				requestId,
				code: "PROVIDER_AUTH_EXPIRED",
				message: "HTTP 401: Invalid API key",
			});
		});

		expect(unauthSpy).toHaveBeenCalledTimes(1);
		expect(loginSpy).toHaveBeenCalledWith("cloud-llm", {
			reauthenticate: true,
		});

		const notice = await screen.findByTestId("chat-auth-error-notice");
		expect(notice.textContent).toContain(t("loginPrompt.reasonCloudLlm"));
		expect(notice.textContent).not.toContain("Invalid API key");
		expect(notice.textContent).not.toContain("401");
		expect(notice.textContent).not.toContain(t("chat.answerFailed.lead"));
		expect(notice.querySelector("details")).toBeNull();

		const loginCta = screen.getByTestId("chat-auth-error-login-cta");
		expect(loginCta.textContent).toBe(t("loginPrompt.loginCta"));

		fireEvent.click(loginCta);
		expect(loginSpy).toHaveBeenCalledTimes(2);
		expect(loginSpy).toHaveBeenLastCalledWith("cloud-llm", {
			reauthenticate: true,
		});
	});

	it("handles raw 401 / invalid api key error chunk without wire code in web mode", async () => {
		const loginSpy = vi.spyOn(webLoginPrompt, "openWebLoginPrompt");
		const unauthSpy = vi.spyOn(labBalance, "markNaiaKeyUnauthorized");

		const requestId = await sendWebPrompt();

		act(() => {
			capturedOnChunk?.({
				type: "error",
				requestId,
				message: "Gateway error 401: invalid api key",
			});
		});

		expect(unauthSpy).toHaveBeenCalledTimes(1);
		expect(loginSpy).toHaveBeenCalledWith("cloud-llm", {
			reauthenticate: true,
		});
		expect(
			await screen.findByTestId("chat-auth-error-login-cta"),
		).toBeTruthy();
		expect(screen.queryByText(/invalid api key/i)).toBeNull();
	});

	it("catches sendChatMessage 401/PROVIDER_LOGIN_REQUIRED rejection in web mode and renders friendly Login CTA instead of raw [오류] text", async () => {
		const loginSpy = vi.spyOn(webLoginPrompt, "openWebLoginPrompt");
		const unauthSpy = vi.spyOn(labBalance, "markNaiaKeyUnauthorized");

		vi.mocked(sendChatMessage).mockRejectedValueOnce(
			new Error("PROVIDER_LOGIN_REQUIRED: 401 Unauthorized"),
		);

		render(<ChatArea />);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "클라우드 질문" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() => {
			expect(unauthSpy).toHaveBeenCalledTimes(1);
			expect(loginSpy).toHaveBeenCalledWith("cloud-llm", {
				reauthenticate: true,
			});
		});

		const notice = await screen.findByTestId("chat-auth-error-notice");
		expect(notice.textContent).toContain(t("loginPrompt.reasonCloudLlm"));
		expect(screen.getByTestId("chat-auth-error-login-cta")).toBeTruthy();
		expect(screen.queryByText(/PROVIDER_LOGIN_REQUIRED/i)).toBeNull();
		expect(screen.queryByText(/\[오류\]/)).toBeNull();
	});

	it("keeps standard retry + details error notice for non-auth errors", async () => {
		const loginSpy = vi.spyOn(webLoginPrompt, "openWebLoginPrompt");
		const requestId = await sendWebPrompt();

		act(() => {
			capturedOnChunk?.({
				type: "error",
				requestId,
				code: "PROVIDER_NETWORK",
				message: "upstream connection reset",
			});
		});

		expect(loginSpy).not.toHaveBeenCalled();
		expect(screen.queryByTestId("chat-auth-error-notice")).toBeNull();
		expect(
			await screen.findByText(t("chat.answerFailed.lead")),
		).toBeTruthy();
		expect(screen.getByText(t("chat.answerFailed.retry"))).toBeTruthy();
	});
});
