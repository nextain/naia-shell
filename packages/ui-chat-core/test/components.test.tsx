// @vitest-environment jsdom
import {
	cleanup,
	createEvent,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ChatApprovalCard,
	ChatAttachmentBar,
	ChatComposer,
	ChatCore,
	ChatTimeline,
	ChatToolCallGroup,
} from "../src/index.js";
import type {
	ChatApprovalRequest,
	ChatStreamEvent,
	ChatStreamTransport,
	ChatTurnAttachment,
} from "../src/types.js";

afterEach(() => {
	cleanup();
});

function createMockTransport(events: ChatStreamEvent[]): ChatStreamTransport {
	return {
		async *sendTurn() {
			for (const evt of events) {
				yield evt;
			}
		},
		cancelTurn: vi.fn(async () => {}),
	};
}

describe("ui-chat-core shared React UI components", () => {
	it("ChatToolCallGroup toggles collapsed/expanded tool call details", () => {
		render(
			<ChatToolCallGroup
				toolCalls={[
					{
						callId: "c1",
						name: "word.read_section",
						summary: "Reading section 2",
						status: "succeeded",
						resultSummary: "Read 420 bytes",
					},
					{
						callId: "c2",
						name: "word.apply_patch",
						summary: "Applying table update",
						status: "running",
					},
				]}
			/>,
		);

		const group = screen.getByTestId("chat-tool-call-group");
		expect(group.getAttribute("data-status")).toBe("running");
		expect(screen.queryByTestId("chat-tool-call-list")).toBeNull();

		const toggle = screen.getByTestId("chat-tool-call-group-toggle");
		expect(toggle.textContent).toContain("2 tool calls");
		fireEvent.click(toggle);

		const list = screen.getByTestId("chat-tool-call-list");
		expect(list.textContent).toContain("word.read_section");
		expect(list.textContent).toContain("Read 420 bytes");
		expect(list.textContent).toContain("word.apply_patch");

		fireEvent.click(toggle);
		expect(screen.queryByTestId("chat-tool-call-list")).toBeNull();
	});

	it("ChatApprovalCard hides and redacts APPROVE-... tokens on confirm tier and supports 1-click actions", async () => {
		const onResolve = vi.fn(async () => {});
		const approval: ChatApprovalRequest = {
			requestId: "req-confirm-dom",
			toolName: "skill_ax_doc_write",
			tier: "confirm",
			target: "proposal.hwpx (APPROVE-9F2A1B3C)",
			summary: "Apply patch with APPROVE-9F2A1B3C to section 1",
			expiresAt: Date.now() + 60_000,
			code: "APPROVE-9F2A1B3C",
		};

		const { container } = render(
			<ChatApprovalCard approval={approval} onResolveApproval={onResolve} />,
		);

		expect(container.textContent).not.toContain("APPROVE-9F2A1B3C");
		expect(screen.queryByTestId("approval-explicit-code")).toBeNull();
		expect(screen.queryByTestId("approval-code-input")).toBeNull();

		fireEvent.click(screen.getByTestId("approval-allow-once"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith(
				"req-confirm-dom",
				"allow_once",
				undefined,
			);
		});

		fireEvent.click(screen.getByTestId("approval-allow-session"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith(
				"req-confirm-dom",
				"allow_session",
				undefined,
			);
		});

		fireEvent.click(screen.getByTestId("approval-deny"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith("req-confirm-dom", "deny", undefined);
		});
	});

	it("ChatApprovalCard renders explicit_code input, gates copy button by DLP, and renders null for auto tier", async () => {
		const onResolve = vi.fn(async () => {});
		const explicitApproval: ChatApprovalRequest = {
			requestId: "req-explicit-1",
			toolName: "gmail.send",
			tier: "explicit_code",
			target: "external@partner.example",
			summary: "Send external email",
			expiresAt: Date.now() + 60_000,
			code: "APPROVE-778899",
		};

		const { rerender } = render(
			<ChatApprovalCard
				approval={explicitApproval}
				dlpPolicy={{ mode: "none" }}
				onResolveApproval={onResolve}
			/>,
		);

		expect(screen.getByTestId("approval-explicit-code").textContent).toBe(
			"APPROVE-778899",
		);
		expect(screen.getByTestId("approval-copy-code")).toBeTruthy();

		fireEvent.change(screen.getByTestId("approval-code-input"), {
			target: { value: "APPROVE-778899" },
		});
		fireEvent.click(screen.getByTestId("approval-submit-code"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith(
				"req-explicit-1",
				"allow_once",
				"APPROVE-778899",
			);
		});

		// Under mode-c without explicit clipboard block, copy button remains available
		rerender(
			<ChatApprovalCard
				approval={explicitApproval}
				dlpPolicy={{ mode: "mode-c" }}
				onResolveApproval={onResolve}
			/>,
		);
		expect(screen.getByTestId("approval-copy-code")).toBeTruthy();

		// Under mode-c with explicit blockClipboardCopy tightening, copy button must be hidden
		rerender(
			<ChatApprovalCard
				approval={explicitApproval}
				dlpPolicy={{ mode: "mode-c", blockClipboardCopy: true }}
				onResolveApproval={onResolve}
			/>,
		);
		expect(screen.queryByTestId("approval-copy-code")).toBeNull();

		// Under mode-a (strictest isolation), copy button must be hidden even without explicit flag
		rerender(
			<ChatApprovalCard
				approval={explicitApproval}
				dlpPolicy={{ mode: "mode-a" }}
				onResolveApproval={onResolve}
			/>,
		);
		expect(screen.queryByTestId("approval-copy-code")).toBeNull();

		// Auto tier renders nothing
		rerender(
			<ChatApprovalCard
				approval={{ ...explicitApproval, tier: "auto" }}
				onResolveApproval={onResolve}
			/>,
		);
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
	});

	it("ChatAttachmentBar renders chips with docKey and returns null when attachmentsEnabled is false", () => {
		const onRemove = vi.fn();
		const attachments: ChatTurnAttachment[] = [
			{
				id: "att-1",
				name: "spec.hwpx",
				mimeType: "application/hwp+zip",
				byteLength: 2048,
				docKey: "local:abc:sess-1",
			},
		];

		const { rerender } = render(
			<ChatAttachmentBar
				attachments={attachments}
				features={{ attachmentsEnabled: true }}
				onRemoveAttachment={onRemove}
			/>,
		);

		expect(screen.getByTestId("chat-attachment-bar")).toBeTruthy();
		expect(screen.getByTestId("chat-attachment-name").textContent).toBe(
			"spec.hwpx",
		);
		expect(screen.getByTestId("chat-attachment-size").textContent).toContain(
			"2.0 KB",
		);
		expect(screen.getByTestId("chat-attachment-dockey").textContent).toContain(
			"local:abc:sess-1",
		);

		fireEvent.click(screen.getByTestId("chat-attachment-remove-att-1"));
		expect(onRemove).toHaveBeenCalledWith("att-1");

		rerender(
			<ChatAttachmentBar
				attachments={attachments}
				features={{ attachmentsEnabled: false }}
				onRemoveAttachment={onRemove}
			/>,
		);
		expect(screen.queryByTestId("chat-attachment-bar")).toBeNull();
	});

	it("ChatTimeline strips external links and blocks clipboard copy under DLP", () => {
		const messages = [
			{
				id: "m1",
				role: "assistant" as const,
				text: "See [Docs](https://example.com/docs) for details.",
				createdAtIso: "2026-12-31T00:00:00.000Z",
			},
		];

		const { rerender } = render(
			<ChatTimeline
				messages={messages}
				features={{ approvalCardsEnabled: true, markdownLinksEnabled: true }}
				dlpPolicy={{ mode: "none" }}
			/>,
		);
		expect(screen.getByTestId("chat-external-link").getAttribute("href")).toBe(
			"https://example.com/docs",
		);

		// Flexible mode-c without explicit blocks allows external links and clipboard copy
		rerender(
			<ChatTimeline
				messages={messages}
				features={{ approvalCardsEnabled: true, markdownLinksEnabled: true }}
				dlpPolicy={{ mode: "mode-c" }}
			/>,
		);
		expect(screen.getByTestId("chat-external-link").getAttribute("href")).toBe(
			"https://example.com/docs",
		);
		const modeCTimeline = screen.getByTestId("chat-timeline");
		const modeCCopyEvent = createEvent.copy(modeCTimeline);
		fireEvent(modeCTimeline, modeCCopyEvent);
		expect(modeCCopyEvent.defaultPrevented).toBe(false);

		// mode-c with explicit blockClipboardCopy tightening blocks copy while keeping external link
		rerender(
			<ChatTimeline
				messages={messages}
				features={{ approvalCardsEnabled: true, markdownLinksEnabled: true }}
				dlpPolicy={{ mode: "mode-c", blockClipboardCopy: true }}
			/>,
		);
		expect(screen.getByTestId("chat-external-link").getAttribute("href")).toBe(
			"https://example.com/docs",
		);
		const tightenedTimeline = screen.getByTestId("chat-timeline");
		const tightenedCopyEvent = createEvent.copy(tightenedTimeline);
		fireEvent(tightenedTimeline, tightenedCopyEvent);
		expect(tightenedCopyEvent.defaultPrevented).toBe(true);

		// Strictest mode-a strips external links and blocks clipboard copy even without explicit flags
		rerender(
			<ChatTimeline
				messages={messages}
				features={{ approvalCardsEnabled: true, markdownLinksEnabled: true }}
				dlpPolicy={{ mode: "mode-a" }}
			/>,
		);
		expect(screen.queryByTestId("chat-external-link")).toBeNull();
		expect(screen.getByTestId("dlp-blocked-link").textContent).toBe("Docs");

		const timeline = screen.getByTestId("chat-timeline");
		const copyEvent = createEvent.copy(timeline);
		fireEvent(timeline, copyEvent);
		expect(copyEvent.defaultPrevented).toBe(true);
	});

	it("ChatComposer hides voice button when features.voiceEnabled is false", () => {
		const onSend = vi.fn();
		const { rerender } = render(
			<ChatComposer features={{ voiceEnabled: true }} onSend={onSend} />,
		);
		expect(screen.getByTestId("chat-voice-button")).toBeTruthy();

		rerender(
			<ChatComposer features={{ voiceEnabled: false }} onSend={onSend} />,
		);
		expect(screen.queryByTestId("chat-voice-button")).toBeNull();
	});

	it("ChatCore wires streaming, attachments, approvals, and host-specific DLP across land.naia.app, land.naia.word, and io.naia.team", async () => {
		const onResolve = vi.fn(async () => {});
		const transport = createMockTransport([
			{ type: "thinking_delta", delta: "Analyzing request..." },
			{ type: "tool_call", callId: "tc-1", name: "word.apply_patch", summary: "Patching" },
			{ type: "tool_result", callId: "tc-1", ok: true, summary: "Patched" },
			{
				type: "approval_required",
				approval: {
					requestId: "apr-1",
					toolName: "word.apply_patch",
					tier: "confirm",
					target: "draft.hwpx APPROVE-9F2A1B3C",
					summary: "Confirm write APPROVE-9F2A1B3C",
					expiresAt: Date.now() + 60_000,
					code: "APPROVE-9F2A1B3C",
				},
			},
			{ type: "text_delta", delta: "Ready to apply changes." },
		]);

		// 1. land.naia.word with attachments + voiceEnabled
		const { rerender, container } = render(
			<ChatCore
				appId="land.naia.word"
				sessionId="sess-word"
				locale="ko-KR"
				transport={transport}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: true,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
				initialAttachments={[
					{
						id: "doc-att-1",
						name: "draft.hwpx",
						mimeType: "application/hwp+zip",
						byteLength: 1024,
						docKey: "local:hash1:sess-word",
					},
				]}
				onResolveApproval={onResolve}
			/>,
		);

		expect(screen.getByTestId("chat-voice-button")).toBeTruthy();
		expect(screen.getByTestId("chat-attachment-bar")).toBeTruthy();
		expect(
			screen.getByTestId("chat-core").getAttribute("data-app-id"),
		).toBe("land.naia.word");

		fireEvent.change(screen.getByTestId("chat-composer-input"), {
			target: { value: "Update table" },
		});
		fireEvent.click(screen.getByTestId("chat-composer-send"));

		await waitFor(() => {
			expect(screen.getByTestId("chat-approval-card")).toBeTruthy();
		});
		expect(container.textContent).not.toContain("APPROVE-9F2A1B3C");
		expect(screen.getByTestId("chat-streaming-text").textContent).toContain(
			"Ready to apply changes.",
		);

		fireEvent.click(screen.getByTestId("approval-allow-once"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith("apr-1", "allow_once", undefined);
		});

		// 2. io.naia.team strict mode-a: watermark visible, voice absent even if features requests voice, clipboard & link blocked
		rerender(
			<ChatCore
				appId="io.naia.team"
				sessionId="sess-team"
				locale="en-US"
				transport={createMockTransport([])}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: true,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
				dlpPolicy={{
					mode: "mode-a",
					watermarkText: "CONFIDENTIAL-TEAM",
				}}
			/>,
		);

		expect(screen.queryByTestId("chat-voice-button")).toBeNull();
		expect(screen.getByTestId("chat-dlp-watermark").textContent).toBe(
			"CONFIDENTIAL-TEAM",
		);
		expect(
			screen.getByTestId("chat-core").getAttribute("data-app-id"),
		).toBe("io.naia.team");
		expect(
			screen.getByTestId("chat-core").getAttribute("data-dlp-mode"),
		).toBe("mode-a");

		// 3. land.naia.app standard consumer mode
		rerender(
			<ChatCore
				appId="land.naia.app"
				sessionId="sess-app"
				locale="en-US"
				transport={createMockTransport([])}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: false,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
			/>,
		);
		expect(screen.getByTestId("chat-voice-button")).toBeTruthy();
		expect(screen.queryByTestId("chat-dlp-watermark")).toBeNull();
		expect(screen.queryByTestId("chat-attachment-bar")).toBeNull();
		expect(
			screen.getByTestId("chat-core").getAttribute("data-app-id"),
		).toBe("land.naia.app");
	});

	it("ChatCore disables composer during awaiting_approval, commits resolved approval turns to history, and preserves Turn 1 across Turn 2", async () => {
		const onResolve = vi.fn(async () => {});
		let callCount = 0;
		const sendTurnSpy = vi.fn(async function* () {
			callCount += 1;
			if (callCount === 1) {
				yield { type: "tool_call" as const, callId: "tc-t1", name: "file.read", summary: "Reading spec" };
				yield { type: "tool_result" as const, callId: "tc-t1", ok: true, summary: "Read OK" };
				yield {
					type: "approval_required" as const,
					approval: {
						requestId: "apr-t1",
						toolName: "word.apply_patch",
						tier: "confirm" as const,
						target: "spec.docx",
						summary: "Apply patch to spec.docx",
						expiresAt: Date.now() + 60_000,
						code: "APPROVE-112233",
					},
				};
				yield { type: "text_delta" as const, delta: "Turn 1 assistant response." };
			} else {
				yield { type: "text_delta" as const, delta: "Turn 2 assistant response." };
				yield { type: "finish" as const };
			}
		});
		const transport: ChatStreamTransport = {
			sendTurn: sendTurnSpy,
			cancelTurn: vi.fn(async () => {}),
		};

		const { container } = render(
			<ChatCore
				appId="land.naia.app"
				sessionId="sess-multi"
				locale="en-US"
				transport={transport}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: false,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
				onResolveApproval={onResolve}
			/>,
		);

		const input = screen.getByTestId("chat-composer-input") as HTMLTextAreaElement;
		const sendBtn = screen.getByTestId("chat-composer-send") as HTMLButtonElement;

		// Send Turn 1
		fireEvent.change(input, { target: { value: "First turn message" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			expect(screen.getByTestId("chat-approval-card")).toBeTruthy();
		});

		// 1. Composer input & send MUST be disabled while awaiting_approval,
		//    and attempting to send another message MUST NOT invoke transport.sendTurn
		expect(input.disabled).toBe(true);
		expect(sendBtn.disabled).toBe(true);
		fireEvent.change(input, { target: { value: "Blocked message" } });
		fireEvent.submit(screen.getByTestId("chat-composer"));
		expect(sendTurnSpy).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("chat-approval-card")).toBeTruthy();

		// 2. Resolving all pending approvals commits Turn 1 assistant response (text + tool calls)
		//    into messages history and re-enables composer
		fireEvent.click(screen.getByTestId("approval-allow-once"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith("apr-t1", "allow_once", undefined);
			expect(screen.queryByTestId("chat-approval-card")).toBeNull();
			expect(input.disabled).toBe(false);
		});

		const assistantMessagesAfterT1 = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(assistantMessagesAfterT1).toHaveLength(1);
		expect(assistantMessagesAfterT1[0]?.textContent).toContain(
			"Turn 1 assistant response.",
		);
		expect(
			assistantMessagesAfterT1[0]?.querySelector('[data-testid="chat-tool-call-group"]'),
		).toBeTruthy();

		// 3. Sending Turn 2 appends Turn 2 user + assistant messages while preserving Turn 1
		fireEvent.change(input, { target: { value: "Second turn message" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			const assistantMessages = container.querySelectorAll(
				'[data-testid="chat-message-item"][data-role="assistant"]',
			);
			expect(assistantMessages).toHaveLength(2);
		});

		const allAssistantMessages = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(allAssistantMessages[0]?.textContent).toContain(
			"Turn 1 assistant response.",
		);
		expect(allAssistantMessages[1]?.textContent).toContain(
			"Turn 2 assistant response.",
		);
		expect(sendTurnSpy).toHaveBeenCalledTimes(2);
	});

	it("ChatCore keeps awaiting_approval when finish arrives after approval_required, commits on resolve, and preserves Turn 1 across Turn 2", async () => {
		const onResolve = vi.fn(async () => {});
		let callCount = 0;
		const sendTurnSpy = vi.fn(async function* () {
			callCount += 1;
			if (callCount === 1) {
				yield {
					type: "approval_required" as const,
					approval: {
						requestId: "apr-with-finish",
						toolName: "word.apply_patch",
						tier: "confirm" as const,
						target: "spec.docx",
						summary: "Apply patch before finish",
						expiresAt: Date.now() + 60_000,
						code: "APPROVE-445566",
					},
				};
				yield { type: "text_delta" as const, delta: "Turn 1 finished awaiting approval." };
				yield { type: "finish" as const, usage: { inputTokens: 20, outputTokens: 10 } };
			} else {
				yield { type: "text_delta" as const, delta: "Turn 2 after approval+finish." };
				yield { type: "finish" as const };
			}
		});
		const transport: ChatStreamTransport = {
			sendTurn: sendTurnSpy,
			cancelTurn: vi.fn(async () => {}),
		};

		const { container } = render(
			<ChatCore
				appId="land.naia.app"
				sessionId="sess-approval-finish"
				locale="en-US"
				transport={transport}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: false,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
				onResolveApproval={onResolve}
			/>,
		);

		const input = screen.getByTestId("chat-composer-input") as HTMLTextAreaElement;
		const sendBtn = screen.getByTestId("chat-composer-send") as HTMLButtonElement;

		fireEvent.change(input, { target: { value: "Run Turn 1" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			expect(screen.getByTestId("chat-approval-card")).toBeTruthy();
			expect(screen.getByTestId("chat-streaming-text").textContent).toContain(
				"Turn 1 finished awaiting approval.",
			);
		});

		// Even though { type: "finish" } was emitted, composer MUST stay disabled and card visible
		expect(input.disabled).toBe(true);
		expect(sendBtn.disabled).toBe(true);
		expect(
			container.querySelectorAll('[data-testid="chat-message-item"][data-role="assistant"]'),
		).toHaveLength(0);

		// Resolving the approval commits Turn 1 to messages and re-enables composer
		fireEvent.click(screen.getByTestId("approval-allow-once"));
		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledWith("apr-with-finish", "allow_once", undefined);
			expect(screen.queryByTestId("chat-approval-card")).toBeNull();
			expect(input.disabled).toBe(false);
		});

		const assistantAfterT1 = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(assistantAfterT1).toHaveLength(1);
		expect(assistantAfterT1[0]?.textContent).toContain(
			"Turn 1 finished awaiting approval.",
		);

		// Turn 2 preserves Turn 1 and appends Turn 2
		fireEvent.change(input, { target: { value: "Run Turn 2" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			const assistantMessages = container.querySelectorAll(
				'[data-testid="chat-message-item"][data-role="assistant"]',
			);
			expect(assistantMessages).toHaveLength(2);
		});

		const allAssistant = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(allAssistant[0]?.textContent).toContain(
			"Turn 1 finished awaiting approval.",
		);
		expect(allAssistant[1]?.textContent).toContain(
			"Turn 2 after approval+finish.",
		);
	});

	it("ChatCore resolves approval mid-stream without resurrecting the card when follow-up deltas arrive", async () => {
		let releaseApprovalGate!: () => void;
		const approvalGate = new Promise<void>((resolve) => {
			releaseApprovalGate = resolve;
		});
		let releaseFinishGate!: () => void;
		const finishGate = new Promise<void>((resolve) => {
			releaseFinishGate = resolve;
		});

		const onResolve = vi.fn(async () => {
			releaseApprovalGate();
		});

		let callCount = 0;
		const sendTurnSpy = vi.fn(async function* () {
			callCount += 1;
			if (callCount === 1) {
				yield {
					type: "approval_required" as const,
					approval: {
						requestId: "apr-paused-stream",
						toolName: "word.apply_patch",
						tier: "confirm" as const,
						target: "report.docx",
						summary: "Patch report mid-stream",
						expiresAt: Date.now() + 60_000,
						code: "APPROVE-778800",
					},
				};
				await approvalGate;
				yield { type: "text_delta" as const, delta: "Mid-stream delta after approval. " };
				await finishGate;
				yield { type: "text_delta" as const, delta: "Final delta." };
				yield { type: "finish" as const };
			} else {
				yield { type: "text_delta" as const, delta: "Turn 2 after mid-stream approval." };
				yield { type: "finish" as const };
			}
		});
		const transport: ChatStreamTransport = {
			sendTurn: sendTurnSpy,
			cancelTurn: vi.fn(async () => {}),
		};

		const { container } = render(
			<ChatCore
				appId="land.naia.app"
				sessionId="sess-paused-stream"
				locale="en-US"
				transport={transport}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: false,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
				onResolveApproval={onResolve}
			/>,
		);

		const input = screen.getByTestId("chat-composer-input") as HTMLTextAreaElement;
		const sendBtn = screen.getByTestId("chat-composer-send") as HTMLButtonElement;

		fireEvent.change(input, { target: { value: "Start paused turn" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			expect(screen.getByTestId("chat-approval-card")).toBeTruthy();
		});
		expect(input.disabled).toBe(true);

		// Resolve approval while stream is still open
		fireEvent.click(screen.getByTestId("approval-allow-once"));

		// Follow-up delta arrives while stream is still open: approval card MUST NOT resurrect
		await waitFor(() => {
			expect(screen.getByTestId("chat-streaming-text").textContent).toContain(
				"Mid-stream delta after approval.",
			);
		});
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();

		// Now let the stream finish
		releaseFinishGate();

		await waitFor(() => {
			const assistantMessages = container.querySelectorAll(
				'[data-testid="chat-message-item"][data-role="assistant"]',
			);
			expect(assistantMessages).toHaveLength(1);
			expect(input.disabled).toBe(false);
		});

		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
		const committedT1 = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(committedT1[0]?.textContent).toContain(
			"Mid-stream delta after approval. Final delta.",
		);

		// Turn 2 works cleanly
		fireEvent.change(input, { target: { value: "Follow-up turn 2" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			const assistantMessages = container.querySelectorAll(
				'[data-testid="chat-message-item"][data-role="assistant"]',
			);
			expect(assistantMessages).toHaveLength(2);
		});

		const allAssistant = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(allAssistant[0]?.textContent).toContain(
			"Mid-stream delta after approval. Final delta.",
		);
		expect(allAssistant[1]?.textContent).toContain(
			"Turn 2 after mid-stream approval.",
		);
	});

	it("ChatCore keeps approval card intact and allows retry when delayed onResolveApproval rejects after stream emits delta and finishes", async () => {
		let releaseStreamContinue!: () => void;
		const streamContinueGate = new Promise<void>((resolve) => {
			releaseStreamContinue = resolve;
		});
		let markStreamDone!: () => void;
		const streamDone = new Promise<void>((resolve) => {
			markStreamDone = resolve;
		});
		let rejectFirstResolve!: (err: Error) => void;
		const firstResolvePromise = new Promise<void>((_resolve, reject) => {
			rejectFirstResolve = reject;
		});

		const onError = vi.fn();
		let resolveAttempt = 0;
		const onResolve = vi.fn(async () => {
			resolveAttempt += 1;
			if (resolveAttempt === 1) {
				releaseStreamContinue();
				return firstResolvePromise;
			}
		});

		const transport: ChatStreamTransport = {
			sendTurn: vi.fn(async function* () {
				yield {
					type: "approval_required" as const,
					approval: {
						requestId: "req-delay-1",
						toolName: "word.apply_patch",
						tier: "confirm" as const,
						target: "delayed.docx",
						summary: "Apply delayed patch",
						expiresAt: Date.now() + 60_000,
						code: "APPROVE-556677",
					},
				};
				await streamContinueGate;
				yield {
					type: "text_delta" as const,
					delta: "Follow-up delta while approval pending.",
				};
				yield { type: "finish" as const };
				markStreamDone();
			}),
			cancelTurn: vi.fn(async () => {}),
		};

		const { container } = render(
			<ChatCore
				appId="land.naia.app"
				sessionId="sess-delayed-reject"
				locale="en-US"
				transport={transport}
				features={{
					voiceEnabled: true,
					attachmentsEnabled: false,
					approvalCardsEnabled: true,
					markdownLinksEnabled: true,
				}}
				onResolveApproval={onResolve}
				onError={onError}
			/>,
		);

		const input = screen.getByTestId("chat-composer-input") as HTMLTextAreaElement;
		const sendBtn = screen.getByTestId("chat-composer-send") as HTMLButtonElement;

		fireEvent.change(input, { target: { value: "Trigger delayed approval" } });
		fireEvent.click(sendBtn);

		await waitFor(() => {
			expect(screen.getByTestId("chat-approval-card")).toBeTruthy();
		});

		// Click Allow Once (first attempt stays pending while stream emits delta + finish)
		const allowOnceBtn = screen.getByTestId(
			"approval-allow-once",
		) as HTMLButtonElement;
		fireEvent.click(allowOnceBtn);

		// Wait until stream has emitted follow-up delta and finished
		await streamDone;
		await waitFor(() => {
			expect(screen.getByTestId("chat-streaming-text").textContent).toContain(
				"Follow-up delta while approval pending.",
			);
		});

		// Reject the pending first approval callback
		rejectFirstResolve(new Error("network timeout"));

		await waitFor(() => {
			expect(onError).toHaveBeenCalledWith(
				"approval_resolve_failed",
				"network timeout",
			);
			expect(allowOnceBtn.disabled).toBe(false);
		});

		// Approval card stays visible, turn is not prematurely committed, composer stays disabled
		const card = screen.getByTestId("chat-approval-card");
		expect(card.getAttribute("data-request-id")).toBe("req-delay-1");
		expect(
			container.querySelectorAll(
				'[data-testid="chat-message-item"][data-role="assistant"]',
			),
		).toHaveLength(0);
		expect(input.disabled).toBe(true);
		expect(sendBtn.disabled).toBe(true);

		// Retry Allow Once: second attempt succeeds and commits full turn cleanly
		fireEvent.click(allowOnceBtn);

		await waitFor(() => {
			expect(onResolve).toHaveBeenCalledTimes(2);
			expect(screen.queryByTestId("chat-approval-card")).toBeNull();
			expect(input.disabled).toBe(false);
		});

		const assistantMessages = container.querySelectorAll(
			'[data-testid="chat-message-item"][data-role="assistant"]',
		);
		expect(assistantMessages).toHaveLength(1);
		expect(assistantMessages[0]?.textContent).toContain(
			"Follow-up delta while approval pending.",
		);
	});
});
