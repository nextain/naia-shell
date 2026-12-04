// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildBugReportPayload } from "../../lib/diagnostics/bug-report";
import { requestBugReportWithConsent } from "../../lib/diagnostics/bug-report-bus";
import {
	BugReportConsentHost,
	BugReportConsentModal,
} from "../BugReportConsentModal";

describe("BugReportConsentModal", () => {
	afterEach(() => {
		cleanup();
	});

	it("renders masked preview using explicit inline styles and toggles included sections", () => {
		const onApprove = vi.fn();
		const onCancel = vi.fn();
		const payload = buildBugReportPayload({
			summary: "Audio stops when speaking with sk-live-secret987654321",
			conversation_excerpt: [
				{ role: "user", content: "hi naia_tok_secret12345" },
			],
			agent_logs: ["[INFO] agent started"],
			app_logs: ["[WARN] mic interrupted"],
		});

		render(
			<BugReportConsentModal
				open={true}
				payload={payload}
				onApprove={onApprove}
				onCancel={onCancel}
			/>,
		);

		const dialog = screen.getByRole("dialog");
		expect(dialog.getAttribute("style")).toBeTruthy();
		expect(dialog.getAttribute("class")).toBeNull();

		const preview = screen.getByTestId("bug-report-preview");
		expect(preview.textContent).not.toContain("sk-live-secret987654321");
		expect(preview.textContent).not.toContain("naia_tok_secret12345");
		expect(preview.textContent).toContain("agent started");
		expect(preview.textContent).toContain("mic interrupted");

		// Uncheck agent logs and verify preview + approved payload exclude agent_logs
		const agentToggle = screen.getByTestId("bug-report-toggle-agent-logs");
		fireEvent.click(agentToggle);
		expect(screen.getByTestId("bug-report-preview").textContent).not.toContain(
			"agent started",
		);

		fireEvent.click(screen.getByTestId("bug-report-approve"));
		expect(onApprove).toHaveBeenCalledTimes(1);
		const approvedPayload = onApprove.mock.calls[0]?.[0];
		expect(approvedPayload.agent_logs).toBeUndefined();
		expect(approvedPayload.conversation_excerpt).toHaveLength(1);
		expect(approvedPayload.app_logs).toHaveLength(1);
		expect(onCancel).not.toHaveBeenCalled();
	});

	it("calls onCancel and never calls onApprove when cancelled", () => {
		const onApprove = vi.fn();
		const onCancel = vi.fn();
		const payload = buildBugReportPayload({ summary: "Cancel test" });

		render(
			<BugReportConsentModal
				open={true}
				payload={payload}
				onApprove={onApprove}
				onCancel={onCancel}
			/>,
		);

		fireEvent.click(screen.getByTestId("bug-report-cancel"));
		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
	});

	it("wires BugReportConsentHost to requestBugReportWithConsent for cancel and approve", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 201,
			json: async () => ({
				ok: true,
				report_id: "bug-20261204-host1",
				received_at: "2026-12-04T04:30:00Z",
				redaction_count: 2,
			}),
		});

		render(<BugReportConsentHost />);

		// 1. Cancel flow -> 0 network requests
		const cancelPromise = requestBugReportWithConsent(
			{ summary: "Host cancel test" },
			{ gatewayUrl: "https://gw.example.com", fetchImpl: fetchMock },
		);

		await waitFor(() => {
			expect(screen.getByTestId("bug-report-cancel")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("bug-report-cancel"));
		const cancelRes = await cancelPromise;
		expect(cancelRes).toEqual({ ok: false, cancelled: true });
		expect(fetchMock).not.toHaveBeenCalled();

		// 2. Approve flow -> sends POST to gateway
		const approvePromise = requestBugReportWithConsent(
			{ summary: "Host approve test" },
			{
				gatewayUrl: "https://gw.example.com",
				authToken: "gw-test-token",
				fetchImpl: fetchMock,
			},
		);

		await waitFor(() => {
			expect(screen.getByTestId("bug-report-approve")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("bug-report-approve"));
		const approveRes = await approvePromise;
		expect(approveRes).toEqual({
			ok: true,
			reportId: "bug-20261204-host1",
			receivedAt: "2026-12-04T04:30:00Z",
			redactionCount: 2,
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
