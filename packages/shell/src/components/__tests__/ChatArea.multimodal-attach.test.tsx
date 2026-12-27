// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../stores/chat";

const sendChatMessageMock = vi.fn();
const stageTurnAttachmentsMock = vi.fn();
const clearTurnAttachmentsMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../lib/chat-service", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/chat-service")>();
	return {
		...actual,
		sendChatMessage: (...args: unknown[]) => sendChatMessageMock(...args),
		cancelChat: vi.fn().mockResolvedValue(undefined),
		sendAppSkills: vi.fn().mockResolvedValue(true),
		sendAppSkillsClear: vi.fn().mockResolvedValue(true),
	};
});

vi.mock("../../lib/web-runtime/agent-bridge", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/agent-bridge")>();
	return {
		...actual,
		stageTurnAttachments: (...args: unknown[]) =>
			stageTurnAttachmentsMock(...args),
		clearTurnAttachments: (...args: unknown[]) =>
			clearTurnAttachmentsMock(...args),
	};
});

vi.mock("../../lib/config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/config")>();
	const cfg = {
		provider: "nextain",
		model: "gpt-5.6-luna",
		apiKey: "test-key",
		naiaKey: "gw-test-key",
		enableTools: false,
		ttsEnabled: false,
		llmRoles: {
			main: { provider: "nextain", model: "gpt-5.6-luna", inherit: false },
		},
	};
	return {
		...actual,
		loadConfig: () => cfg,
		loadConfigWithSecrets: async () => cfg,
	};
});

vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
		usesWebAgentCore: () => true,
	};
});

vi.mock("../../lib/web-runtime/web-auth", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-auth")>();
	return {
		...actual,
		isWebAuthenticated: () => true,
		getWebAuthKey: () => "gw-test-key",
	};
});

const READY_ADK_STATUS = { phase: "ready" } as const;
vi.mock("../WebWorkspaceSetup", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../WebWorkspaceSetup")>();
	return {
		...actual,
		useWebAdkStatus: () => READY_ADK_STATUS,
	};
});

const IDLE_WEB_MODEL_STATUS = { phase: "idle" } as const;

vi.mock("../../lib/web-runtime/web-model-status", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../lib/web-runtime/web-model-status")
		>();
	return {
		...actual,
		isWebSendBlocked: () => false,
		getWebModelStatus: () => IDLE_WEB_MODEL_STATUS,
		subscribeWebModelStatus: () => () => {},
	};
});

import { ChatArea } from "../ChatArea";

describe("ChatArea multimodal attachments & composer placement", () => {
	beforeEach(() => {
		sendChatMessageMock.mockReset();
		sendChatMessageMock.mockImplementation(
			async (opts: { onChunk: (c: Record<string, unknown>) => void }) => {
				opts.onChunk({ type: "text", text: "확인했습니다." });
				opts.onChunk({ type: "finish" });
			},
		);
		stageTurnAttachmentsMock.mockReset();
		clearTurnAttachmentsMock.mockReset();
		useChatStore.getState().newConversation(null);
	});

	afterEach(() => {
		cleanup();
	});

	it("renders attach button inside .chat-input-bar and hides MultimodalAttachmentBar when empty", () => {
		const { container } = render(<ChatArea />);

		// No floating attachment bar when 0 attachments
		expect(screen.queryByTestId("multimodal-attachment-bar")).toBeNull();
		expect(container.querySelector(".chat-multimodal-bar-wrap")).toBeNull();

		// Attach button sits cleanly inside .chat-input-bar
		const attachBtn = screen.getByTestId("chat-attach-btn");
		expect(attachBtn.getAttribute("data-track-id")).toBe("web.chat.attach-file");
		expect(attachBtn.closest(".chat-input-bar")).not.toBeNull();
	});

	it("handles clipboard image paste, stages inline bytes on send, passes AttachmentRef[], and clears chips immediately", async () => {
		const { container } = render(<ChatArea />);
		const textarea = container.querySelector(
			"textarea.chat-input",
		) as HTMLTextAreaElement;
		expect(textarea).not.toBeNull();

		// Plain text paste is NOT prevented
		const textPasteEvent = new Event("paste", {
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(textPasteEvent, "clipboardData", {
			value: {
				items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
				files: [],
			},
		});
		textarea.dispatchEvent(textPasteEvent);
		expect(textPasteEvent.defaultPrevented).toBe(false);

		// Clipboard image paste IS captured and renders preview chip above .chat-input-bar
		const pngFile = new File(
			[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
			"",
			{ type: "image/png" },
		);
		const imgPasteEvent = new Event("paste", {
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(imgPasteEvent, "clipboardData", {
			value: {
				items: [
					{
						kind: "file",
						type: "image/png",
						getAsFile: () => pngFile,
					},
				],
				files: [pngFile],
			},
		});
		textarea.dispatchEvent(imgPasteEvent);
		expect(imgPasteEvent.defaultPrevented).toBe(true);

		await waitFor(() => {
			expect(
				screen.getByTestId("multimodal-attachment-preview-list"),
			).toBeTruthy();
		});
		expect(container.querySelector(".chat-multimodal-dock")).not.toBeNull();

		// Send button is enabled even when textarea is empty because attachment exists
		const sendBtn = container.querySelector(
			"button.chat-send-btn",
		) as HTMLButtonElement;
		expect(sendBtn.disabled).toBe(false);

		fireEvent.change(textarea, { target: { value: "이거 뭔줄 알아?" } });
		fireEvent.click(sendBtn);

		// Preview chips clear immediately on send
		await waitFor(() => {
			expect(screen.queryByTestId("multimodal-attachment-preview-list")).toBeNull();
		});

		await waitFor(() => {
			expect(sendChatMessageMock).toHaveBeenCalledTimes(1);
		});

		expect(stageTurnAttachmentsMock).toHaveBeenCalledTimes(1);
		const [stagedRequestId, stagedItems] = stageTurnAttachmentsMock.mock.calls[0];
		expect(typeof stagedRequestId).toBe("string");
		expect(stagedItems).toHaveLength(1);
		expect(stagedItems[0]).toMatchObject({
			mimeType: "image/png",
		});
		expect(stagedItems[0].dataBase64.length).toBeGreaterThan(0);

		const sendCall = sendChatMessageMock.mock.calls[0][0] as {
			requestId: string;
			message: string;
			attachments?: Array<{ localRef: string; mimeType: string; kind: string }>;
		};
		expect(sendCall.requestId).toBe(stagedRequestId);
		expect(sendCall.message).toContain("이거 뭔줄 알아?");
		expect(sendCall.attachments).toHaveLength(1);
		expect(sendCall.attachments?.[0]).toMatchObject({
			kind: "image",
			mimeType: "image/png",
			localRef: stagedItems[0].localRef,
		});
		expect("dataBase64" in (sendCall.attachments?.[0] ?? {})).toBe(false);

		// User bubble displays compact attachment badge
		await waitFor(() => {
			expect(screen.getByTestId("chat-message-attachments")).toBeTruthy();
		});
	});
});
