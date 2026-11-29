// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSharedChatCodeApprovalManager } from "../../lib/web-runtime/chat-code-approval";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
	};
});

import { ChatArea } from "../ChatArea";

describe("ChatArea approvalNotice auto-dismiss & clear on new turn (Fix 2)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetSharedChatCodeApprovalManager();
		Element.prototype.scrollIntoView = vi.fn();
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
		resetSharedChatCodeApprovalManager();
	});

	it("auto-dismisses approvalNotice after 4500ms", async () => {
		const { getSharedChatCodeApprovalManager } = await import(
			"../../lib/web-runtime/chat-code-approval"
		);
		const mgr = getSharedChatCodeApprovalManager();
		const pending = mgr.requestApproval({
			title: "Test write",
			summary: "Write file",
			action: vi.fn().mockResolvedValue({ ok: true }),
		});

		render(<ChatArea />);
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: pending.code } });
		await act(async () => {
			fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
			await Promise.resolve();
		});

		expect(screen.getByText(/승인 코드\(.*\)가 확인되어/)).toBeDefined();

		await act(async () => {
			vi.advanceTimersByTime(4499);
		});
		expect(screen.getByText(/승인 코드\(.*\)가 확인되어/)).toBeDefined();

		await act(async () => {
			vi.advanceTimersByTime(2);
		});
		expect(screen.queryByText(/승인 코드\(.*\)가 확인되어/)).toBeNull();
	});

	it("clears approvalNotice immediately when a normal user message is sent", async () => {
		const { getSharedChatCodeApprovalManager } = await import(
			"../../lib/web-runtime/chat-code-approval"
		);
		const mgr = getSharedChatCodeApprovalManager();
		const pending = mgr.requestApproval({
			title: "Test write",
			summary: "Write file",
			action: vi.fn().mockResolvedValue({ ok: true }),
		});

		render(<ChatArea />);
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: pending.code } });
		await act(async () => {
			fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
			await Promise.resolve();
		});
		expect(screen.getByText(/승인 코드\(.*\)가 확인되어/)).toBeDefined();

		fireEvent.change(input, { target: { value: "안녕하세요" } });
		await act(async () => {
			fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
			await Promise.resolve();
		});
		expect(screen.queryByText(/승인 코드\(.*\)가 확인되어/)).toBeNull();
	});
});
