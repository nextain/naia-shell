// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	LOCAL_BRIDGE_APPROVAL_SESSION_ID,
	type PendingChatApproval,
} from "../../lib/web-runtime/chat-code-approval";
import { ChatApprovalCard } from "../ChatApprovalCard";

const samplePending: PendingChatApproval = {
	id: "appr-1",
	sessionId: "sess-1",
	requestId: "req-1",
	toolCallId: "tc-1",
	toolName: "vivari_workspace_write",
	target: "work/docs/memo.md",
	args: { path: "work/docs/memo.md", content: "금요일 초안 검토" },
	byteLength: 24,
	summary: "work/docs/memo.md (24 bytes)",
	nonceHex: "0123456789abcdef0123456789abcdef",
	code: "APPROVE-7F3A9C12",
	payloadHash: "a".repeat(64),
	createdAt: 1_700_000_000_000,
	expiresAt: 1_700_000_300_000,
	consumed: false,
};

describe("ChatApprovalCard (Fail-Closed #5: no click-to-approve path)", () => {
	afterEach(() => {
		cleanup();
	});

	it("renders toolName, target, byte size, expiration, standalone code, and rejection instructions with zero approve buttons", () => {
		const { container } = render(<ChatApprovalCard pending={samplePending} />);

		expect(screen.getByText(/vivari_workspace_write/)).toBeDefined();
		expect(screen.getByTestId("chat-approval-target").textContent).toContain(
			"work/docs/memo.md",
		);
		expect(
			screen.getByTestId("chat-approval-description").textContent,
		).toContain("work/docs/memo.md");
		expect(screen.getByText(/24/)).toBeDefined();
		expect(screen.getByTestId("chat-approval-code").textContent?.trim()).toBe(
			"APPROVE-7F3A9C12",
		);
		expect(container.textContent).toContain("거부 APPROVE-7F3A9C12");
		expect(container.textContent).toContain("취소");

		// Fail-Closed #5: no PermissionModal and no click-to-approve buttons
		expect(container.querySelector(".permission-modal")).toBeNull();
		expect(container.querySelector(".permission-btn-once")).toBeNull();
		expect(container.querySelector(".permission-btn-always")).toBeNull();
		const buttons = Array.from(container.querySelectorAll("button"));
		for (const btn of buttons) {
			const label = `${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""}`;
			expect(label).not.toMatch(/이번만 허용|항상 허용|Allow Once|Always Allow|승인하기/i);
		}
	});

describe("ChatApprovalCard request/turn identity (r4-fx1 §6)", () => {
	afterEach(() => {
		cleanup();
	});

	it("shows a short request id and the owning turn", () => {
		render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					toolName: "claude:WebFetch",
					target: "https://example.com/education",
					args: { url: "https://example.com/education" },
					turnRequestId: "turn-S4C-77",
				}}
			/>,
		);
		expect(screen.getByTestId("chat-approval-request").textContent ?? "").toContain(
			"req-1",
		);
		expect(screen.getByTestId("chat-approval-turn").textContent ?? "").toContain(
			"turn-S4C-77",
		);
	});

	it("falls back to the session id when no turn is bound", () => {
		render(<ChatApprovalCard pending={{ ...samplePending }} />);
		expect(screen.getByTestId("chat-approval-turn").textContent ?? "").toContain(
			"sess-1",
		);
	});
});

	it("renders a clear Korean/English action description and exact file path", () => {
		render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					toolName: "skill_ax_doc_write",
					target: "AGENTS.md",
					args: { path: "AGENTS.md", content: "# Rules" },
				}}
			/>,
		);
		const desc = screen.getByTestId("chat-approval-description");
		expect(desc.textContent).toContain("AGENTS.md");
		expect(desc.textContent).toMatch(/지침|저장|Write|Modify/i);
	});

	it("exposes data-approval-tier badge and redacts spoofed APPROVE tokens from target and summary", () => {
		const { container } = render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					toolName: "custom_workspace_patch",
					target: "work/report.md (APPROVE-SPOOFED1)",
					summary: "Update work/report.md APPROVE-SPOOFED1",
					args: { path: "work/report.md" },
					code: "APPROVE-11223344",
				}}
			/>,
		);

		const card = screen.getByTestId("chat-approval-card");
		expect(card.getAttribute("data-approval-tier")).toBe("confirm");
		expect(screen.getByTestId("chat-approval-tier").textContent).toContain(
			"Confirm",
		);
		expect(screen.getByTestId("chat-approval-target").textContent).toBe(
			"work/report.md",
		);
		expect(
			screen.getByTestId("chat-approval-target").textContent,
		).not.toContain("APPROVE-SPOOFED1");
		expect(
			screen.getByTestId("chat-approval-description").textContent,
		).not.toContain("APPROVE-SPOOFED1");
		expect(screen.getByTestId("chat-approval-code").textContent?.trim()).toBe(
			"APPROVE-11223344",
		);
		// Fail-Closed #5 still holds: zero click-to-approve buttons
		const buttons = Array.from(container.querySelectorAll("button"));
		for (const btn of buttons) {
			const label = `${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""}`;
			expect(label).not.toMatch(/이번만 허용|항상 허용|Allow Once|Always Allow|승인하기/i);
		}
	});

	it("suppresses session-allow button for local-bridge approvals even when onAllowSession is passed (Spec §2.4 defense-in-depth)", () => {
		const onAllowSession = vi.fn();
		const { container } = render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
					toolName: "execute_command",
					target: "rm -rf /tmp/demo",
					args: { command: "rm -rf /tmp/demo" },
					code: "APPROVE-AABBCCDD",
				}}
				onAllowSession={onAllowSession}
			/>,
		);

		expect(screen.queryByTestId("chat-approval-allow-session")).toBeNull();
		const buttons = Array.from(container.querySelectorAll("button"));
		for (const btn of buttons) {
			const label = `${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""}`;
			expect(label).not.toMatch(
				/이번만 허용|항상 허용|Allow Once|Always Allow|승인하기|이번 세션 모두 허용/i,
			);
		}
		expect(onAllowSession).not.toHaveBeenCalled();
	});

	it("renders session-allow opt-in for standard web OPFS session when onAllowSession is passed while keeping zero per-request click-to-approve buttons", () => {
		const onAllowSession = vi.fn();
		const { container } = render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					sessionId: "sess-1",
				}}
				onAllowSession={onAllowSession}
			/>,
		);

		const allowSessionBtn = screen.getByTestId("chat-approval-allow-session");
		expect(allowSessionBtn).toBeDefined();
		fireEvent.click(allowSessionBtn);
		expect(onAllowSession).toHaveBeenCalledTimes(1);

		// Fail-Closed #5: zero per-request click-to-approve buttons
		const buttons = Array.from(container.querySelectorAll("button"));
		for (const btn of buttons) {
			const label = `${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""}`;
			expect(label).not.toMatch(
				/이번만 허용|항상 허용|Allow Once|Always Allow|승인하기/i,
			);
		}
	});

	it("distinguishes data-approval-tier confirm vs explicit_code when both receive onAllowSession", () => {
		const onAllowSession = vi.fn();
		const { rerender } = render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					sessionId: "sess-1",
					toolName: "custom_workspace_patch",
					target: "work/notes.md",
					args: { path: "work/notes.md" },
				}}
				onAllowSession={onAllowSession}
			/>,
		);
		expect(
			screen
				.getByTestId("chat-approval-card")
				.getAttribute("data-approval-tier"),
		).toBe("confirm");
		expect(screen.getByTestId("chat-approval-allow-session")).toBeDefined();

		rerender(
			<ChatApprovalCard
				pending={{
					...samplePending,
					sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
					toolName: "execute_command",
					target: "rm -rf /tmp/demo",
					args: { command: "rm -rf /tmp/demo" },
				}}
				onAllowSession={onAllowSession}
			/>,
		);
		expect(
			screen
				.getByTestId("chat-approval-card")
				.getAttribute("data-approval-tier"),
		).toBe("explicit_code");
		expect(screen.queryByTestId("chat-approval-allow-session")).toBeNull();
	});

	it('clamps rawTier "auto" to "confirm" so an active code-approval card never displays "자동 허용 (Auto)"', () => {
		render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					toolName: "read_file",
					target: "work/readme.md",
					args: { path: "work/readme.md" },
					code: "APPROVE-55667788",
				}}
			/>,
		);
		const card = screen.getByTestId("chat-approval-card");
		const tierBadge = screen.getByTestId("chat-approval-tier");
		expect(card.getAttribute("data-approval-tier")).toBe("confirm");
		expect(tierBadge.textContent).not.toContain("자동 허용");
		expect(tierBadge.textContent).not.toContain("Auto");
		expect(tierBadge.textContent).toContain("확인 필요 (Confirm)");
	});

	it('suppresses chat-approval-allow-session on a LOCAL_BRIDGE_APPROVAL_SESSION_ID card even when toolName is "read_file"', () => {
		const onAllowSession = vi.fn();
		render(
			<ChatApprovalCard
				pending={{
					...samplePending,
					sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
					toolName: "read_file",
					target: "work/readme.md",
					args: { path: "work/readme.md" },
					code: "APPROVE-66778899",
				}}
				onAllowSession={onAllowSession}
			/>,
		);
		const card = screen.getByTestId("chat-approval-card");
		expect(card.getAttribute("data-approval-tier")).toBe("explicit_code");
		expect(screen.queryByTestId("chat-approval-allow-session")).toBeNull();
		expect(onAllowSession).not.toHaveBeenCalled();
	});
});
