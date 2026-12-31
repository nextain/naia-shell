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

const {
	DEFAULT_MOCK_CONFIG,
	IDLE_WEB_MODEL_STATUS,
	mockState,
} = vi.hoisted(() => {
	const defaultCfg = {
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
	const idleStatus = { phase: "idle" } as const;
	return {
		DEFAULT_MOCK_CONFIG: defaultCfg,
		IDLE_WEB_MODEL_STATUS: idleStatus,
		mockState: {
			config: {
				...defaultCfg,
				llmRoles: { main: { ...defaultCfg.llmRoles.main } },
			},
			webModelStatus: idleStatus as { phase: string; message?: string },
		},
	};
});

vi.mock("../../lib/config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/config")>();
	return {
		...actual,
		loadConfig: () => mockState.config,
		loadConfigWithSecrets: async () => mockState.config,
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

vi.mock("../../lib/web-runtime/web-model-status", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../lib/web-runtime/web-model-status")
		>();
	return {
		...actual,
		isWebSendBlocked: () => mockState.webModelStatus.phase === "error",
		getWebModelStatus: () => mockState.webModelStatus,
		subscribeWebModelStatus: () => () => {},
	};
});

import { ChatArea } from "../ChatArea";

describe("ChatArea multimodal attachments & composer placement", () => {
	beforeEach(() => {
		mockState.config = {
			...DEFAULT_MOCK_CONFIG,
			llmRoles: { main: { ...DEFAULT_MOCK_CONFIG.llmRoles.main } },
		};
		mockState.webModelStatus = IDLE_WEB_MODEL_STATUS;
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

	it("preserves attachments across mid-stream queued attachment-only sends and defers previewUrl revocation until success", async () => {
		const revokeSpy = vi
			.spyOn(URL, "revokeObjectURL")
			.mockImplementation(() => {});
		const createSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:queued-preview-1");

		const finishTurn1Ref: { current: (() => void) | null } = { current: null };
		sendChatMessageMock.mockImplementationOnce(
			(opts: { onChunk: (c: Record<string, unknown>) => void }) =>
				new Promise<void>((resolve) => {
					opts.onChunk({ type: "text", text: "첫 번째 응답 중..." });
					finishTurn1Ref.current = () => {
						opts.onChunk({ type: "finish" });
						resolve();
					};
				}),
		);

		try {
			const { container } = render(<ChatArea />);
			const textarea = container.querySelector(
				"textarea.chat-input",
			) as HTMLTextAreaElement;
			const sendBtn = container.querySelector(
				"button.chat-send-btn",
			) as HTMLButtonElement;

			// Start Turn 1 (keeps stream active)
			fireEvent.change(textarea, { target: { value: "첫 번째 질문" } });
			fireEvent.click(sendBtn);

			await waitFor(() => {
				expect(sendChatMessageMock).toHaveBeenCalledTimes(1);
			});

			// Paste an image while Turn 1 is still streaming, with EMPTY text
			const pngFile = new File(
				[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
				"queued.png",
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

			await waitFor(() => {
				expect(
					screen.getByTestId("multimodal-attachment-preview-list"),
				).toBeTruthy();
			});

			// Send attachment-only message mid-stream -> queued, NOT revoked yet
			fireEvent.click(sendBtn);
			await waitFor(() => {
				expect(
					screen.queryByTestId("multimodal-attachment-preview-list"),
				).toBeNull();
			});
			expect(revokeSpy).not.toHaveBeenCalledWith("blob:queued-preview-1");
			expect(sendChatMessageMock).toHaveBeenCalledTimes(1);

			// Finish Turn 1 -> Turn 2 drains from queue with the exact attachment intact
			finishTurn1Ref.current?.();

			await waitFor(() => {
				expect(sendChatMessageMock).toHaveBeenCalledTimes(2);
			});
			expect(stageTurnAttachmentsMock).toHaveBeenCalledTimes(1);
			const turn2Call = sendChatMessageMock.mock.calls[1][0] as {
				attachments?: Array<{ name?: string; mimeType: string }>;
			};
			expect(turn2Call.attachments).toHaveLength(1);
			expect(turn2Call.attachments?.[0]).toMatchObject({
				name: "queued.png",
				mimeType: "image/png",
			});

			// previewUrl is revoked only AFTER Turn 2 succeeds
			await waitFor(() => {
				expect(revokeSpy).toHaveBeenCalledWith("blob:queued-preview-1");
			});
		} finally {
			revokeSpy.mockRestore();
			createSpy.mockRestore();
		}
	});

	it("restores pendingAttachments and input without revoking previewUrl when sendChatMessage fails", async () => {
		const revokeSpy = vi
			.spyOn(URL, "revokeObjectURL")
			.mockImplementation(() => {});
		const createSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:restore-preview-1");

		sendChatMessageMock.mockRejectedValueOnce(new Error("network_down"));

		try {
			const { container } = render(<ChatArea />);
			const textarea = container.querySelector(
				"textarea.chat-input",
			) as HTMLTextAreaElement;
			const sendBtn = container.querySelector(
				"button.chat-send-btn",
			) as HTMLButtonElement;

			const pngFile = new File(
				[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
				"retry-me.png",
				{ type: "image/png" },
			);
			const attachInput = screen.getByTestId(
				"chat-attach-input",
			) as HTMLInputElement;
			fireEvent.change(attachInput, { target: { files: [pngFile] } });

			await waitFor(() => {
				expect(
					screen.getByTestId("multimodal-attachment-preview-list"),
				).toBeTruthy();
			});

			fireEvent.change(textarea, { target: { value: "재시도 테스트" } });
			fireEvent.click(sendBtn);

			await waitFor(() => {
				expect(clearTurnAttachmentsMock).toHaveBeenCalledTimes(1);
			});

			// Both attachment chip and input text are restored cleanly without revoking previewUrl
			await waitFor(() => {
				expect(
					screen.getByTestId("multimodal-attachment-preview-list"),
				).toBeTruthy();
				expect(textarea.value).toBe("재시도 테스트");
			});
			expect(revokeSpy).not.toHaveBeenCalledWith("blob:restore-preview-1");
		} finally {
			revokeSpy.mockRestore();
			createSpy.mockRestore();
		}
	});

	it("preserves attachment metadata in multi-turn history for follow-up questions", async () => {
		const { container } = render(<ChatArea />);
		const textarea = container.querySelector(
			"textarea.chat-input",
		) as HTMLTextAreaElement;
		const sendBtn = container.querySelector(
			"button.chat-send-btn",
		) as HTMLButtonElement;

		const pngFile = new File(
			[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
			"diagram.png",
			{ type: "image/png" },
		);
		const attachInput = screen.getByTestId(
			"chat-attach-input",
		) as HTMLInputElement;
		fireEvent.change(attachInput, { target: { files: [pngFile] } });

		await waitFor(() => {
			expect(
				screen.getByTestId("multimodal-attachment-preview-list"),
			).toBeTruthy();
		});

		// Turn 1: send with attachment
		fireEvent.change(textarea, { target: { value: "이거 봐줘" } });
		fireEvent.click(sendBtn);
		await waitFor(() => {
			expect(sendChatMessageMock).toHaveBeenCalledTimes(1);
		});

		// Turn 2: follow-up question referencing the prior attachment
		fireEvent.change(textarea, { target: { value: "방금 보낸 파일 이름이 뭐였지?" } });
		fireEvent.click(sendBtn);
		await waitFor(() => {
			expect(sendChatMessageMock).toHaveBeenCalledTimes(2);
		});

		const turn2Call = sendChatMessageMock.mock.calls[1][0] as {
			history: Array<{ role: string; content: string }>;
		};
		const priorUserTurn = turn2Call.history.find((m) => m.role === "user");
		expect(priorUserTurn?.content).toContain("이거 봐줘");
		expect(priorUserTurn?.content).toContain("[첨부 파일: diagram.png (image, image/png)]");
	});

	it("blocks clipboard image paste and file drop when webChatBlocked is true", async () => {
		mockState.config = {
			...DEFAULT_MOCK_CONFIG,
			provider: "webllm",
			model: "local-qwen",
			llmRoles: {
				main: { provider: "webllm", model: "local-qwen", inherit: false },
			},
		};
		mockState.webModelStatus = { phase: "error", message: "WebGPU unavailable" };

		const { container } = render(<ChatArea />);
		const textarea = container.querySelector(
			"textarea.chat-input",
		) as HTMLTextAreaElement;
		const inputBar = container.querySelector(".chat-input-bar") as HTMLElement;
		const attachBtn = screen.getByTestId(
			"chat-attach-btn",
		) as HTMLButtonElement;
		expect(attachBtn.disabled).toBe(true);

		const pngFile = new File(
			[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
			"blocked.png",
			{ type: "image/png" },
		);

		// Clipboard image paste must be ignored when webChatBlocked is true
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
		expect(imgPasteEvent.defaultPrevented).toBe(false);

		// Drag-and-drop file must also be ignored when webChatBlocked is true
		fireEvent.drop(inputBar, {
			dataTransfer: {
				getData: () => "",
				files: [pngFile],
				types: ["Files"],
			},
		});

		await new Promise((r) => setTimeout(r, 30));
		expect(screen.queryByTestId("multimodal-attachment-preview-list")).toBeNull();
	});

	it("revokes attachment previewUrl on early return in runSendTurn (e.g. missing naiaKey)", async () => {
		const revokeSpy = vi
			.spyOn(URL, "revokeObjectURL")
			.mockImplementation(() => {});
		const createSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:early-return-preview-1");

		mockState.config = {
			...DEFAULT_MOCK_CONFIG,
			naiaKey: "",
		};

		try {
			const { container } = render(<ChatArea />);
			const sendBtn = container.querySelector(
				"button.chat-send-btn",
			) as HTMLButtonElement;
			const attachInput = screen.getByTestId(
				"chat-attach-input",
			) as HTMLInputElement;

			const pngFile = new File(
				[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
				"early-return.png",
				{ type: "image/png" },
			);
			fireEvent.change(attachInput, { target: { files: [pngFile] } });

			await waitFor(() => {
				expect(
					screen.getByTestId("multimodal-attachment-preview-list"),
				).toBeTruthy();
			});

			fireEvent.click(sendBtn);

			await waitFor(() => {
				expect(revokeSpy).toHaveBeenCalledWith("blob:early-return-preview-1");
			});
			expect(sendChatMessageMock).not.toHaveBeenCalled();
		} finally {
			revokeSpy.mockRestore();
			createSpy.mockRestore();
		}
	});
});
