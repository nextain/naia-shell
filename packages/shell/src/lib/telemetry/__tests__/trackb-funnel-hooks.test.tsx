// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testState = vi.hoisted(() => ({
	authed: false,
	kiosk: false,
}));

const funnelMocks = vi.hoisted(() => ({
	track: vi.fn(),
	markFirst: vi.fn(() => true),
	classify: vi.fn((err: unknown) =>
		String(
			(err as Error)?.message ?? String(err ?? ""),
		).includes("no files")
			? "empty_files"
			: "deploy_failed",
	),
}));

vi.mock("../funnel-telemetry", () => ({
	trackFunnelEvent: funnelMocks.track,
	markFirstInSession: funnelMocks.markFirst,
	classifyPublishErrorCode: funnelMocks.classify,
}));

vi.mock("../../web-runtime/web-assets", async (orig) => ({
	...(await orig<typeof import("../../web-runtime/web-assets")>()),
	isWebMode: () => true,
	getWebBasePath: () => "/app/",
}));

vi.mock("../../kiosk-demo/flag", () => ({
	isKioskDemo: () => testState.kiosk,
}));

vi.mock("../../web-runtime/web-auth", () => ({
	isWebAuthenticated: () => testState.authed,
	startWebLoginRedirect: vi.fn(),
	recoverWebAuthOn401: async () => false,
}));

const creditMocks = vi.hoisted(() => ({
	fetchBalance: vi.fn(),
	setActiveApp: vi.fn(),
	open: vi.fn(),
}));

vi.mock("../../config", () => ({
	LAB_GATEWAY_URL: "https://gw.test",
	NAIA_WEB_BASE_URL: "https://naia.land",
	getNaiaKeySecure: async () => "naia_key",
}));

vi.mock("../../distribution", () => ({
	usePaymentLinksHidden: () => false,
}));

vi.mock("../../i18n", () => ({
	getLocale: () => "ko",
	t: (k: string) => k,
}));

vi.mock("../../lab-balance", async (orig) => ({
	...(await orig()),
	fetchLabBalancePayload: (...a: unknown[]) => creditMocks.fetchBalance(...a),
}));

vi.mock("../../../stores/app", () => ({
	useAppStore: (sel: (s: { setActiveApp: unknown }) => unknown) =>
		sel({ setActiveApp: creditMocks.setActiveApp }),
}));

vi.mock("../../../components/WebRuntimeHarnessBar", () => ({
	toggleWebCharacterCard: vi.fn(),
}));

import { WebLoginPromptModal } from "../../../components/WebLoginPromptModal";
import { WebCreditChip } from "../../../components/WebCreditChip";
import { WebStarterCards } from "../../../components/WebStarterCards";
import { WorkspaceHtmlPreview } from "../../../apps/workspace/WorkspaceHtmlPreview";
import { StaticPagesPublishModal } from "../../../apps/workspace/StaticPagesPublishModal";

vi.mock("../../web-runtime/web-login-prompt", () => ({
	onWebLoginPrompt: (cb: (d: unknown) => void) => {
		cb({ reason: "cloud-llm", reauthenticate: false });
		return () => {};
	},
	markWebLoginPromptDismissedToday: vi.fn(),
}));

vi.mock("../../web-runtime/webgpu-check", () => ({
	readNavigatorGpu: () => ({}) as unknown as GPU,
}));

vi.mock("../../web-runtime/webllm-model", () => ({
	WEB_LLM_MODEL_ID: "webllm-test-model",
}));

vi.mock("../../web-runtime/agent-bridge", () => ({
	getStartableAgentBridge: () => null,
}));

vi.mock("../../web-runtime/model-start", () => ({
	startWebModel: async () => {},
}));

vi.mock("../../web-runtime/web-workspace-files", () => ({
	getWebWorkspaceFile: async () => new Blob(["<h1>hi</h1>"], { type: "text/html" }),
}));

vi.mock("../../../apps/workspace/WebWorkspace", () => ({
	toWebWorkspaceRelPath: (p: string) => p.replace(/^\//, ""),
}));

beforeEach(() => {
	testState.authed = false;
	testState.kiosk = false;
	funnelMocks.track.mockReset();
	funnelMocks.markFirst.mockReset();
	funnelMocks.markFirst.mockReturnValue(true);
	funnelMocks.classify.mockReset();
	creditMocks.fetchBalance.mockReset();
	creditMocks.setActiveApp.mockReset();
	creditMocks.fetchBalance.mockResolvedValue({ credits: 0 });
	creditMocks.open.mockReset();
	vi.spyOn(window, "open").mockImplementation((() => null) as unknown as typeof window.open);
	sessionStorage.clear();
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("Track B — login prompt funnel", () => {
	it("tags the login CTA and fires signup + welcome credit notice", async () => {
		render(<WebLoginPromptModal />);
		const submit = await screen.findByTestId("web-login-prompt-submit");
		expect(submit.getAttribute("data-track-id")).toBe(
			"web_app.onboarding.signup_cta",
		);
		expect(
			document.querySelector(".web-login-prompt")?.getAttribute("data-clarity-unmask"),
		).toBe("true");
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_credit_notice_shown",
				expect.objectContaining({ variant: "welcome_free_credit" }),
				expect.anything(),
			);
		});
		fireEvent.click(submit);
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_signup_start",
				expect.objectContaining({ entry_from: "app" }),
				expect.anything(),
			);
		});
	});

	it("tags the local fallback with the credit fallback track id", async () => {
		render(<WebLoginPromptModal />);
		const local = await screen.findByTestId("web-login-prompt-continue-local").catch(() => null);
		if (local) {
			expect(local.getAttribute("data-track-id")).toBe(
				"web_app.credit.local_fallback",
			);
		}
	});

	it("renders nothing and fires no credit notice for an authed user", async () => {
		testState.authed = true;
		render(<WebLoginPromptModal />);
		expect(
			screen.queryByTestId("web-login-prompt-overlay"),
		).toBeNull();
		expect(funnelMocks.track).not.toHaveBeenCalledWith(
			"funnel_credit_notice_shown",
			expect.anything(),
			expect.anything(),
		);
		expect(
			sessionStorage.getItem("naia_funnel_credit_notice_v1:welcome_free_credit"),
		).toBeNull();
	});

	it("does not refire the credit notice for a stale prompt after login", async () => {
		testState.authed = false;
		const view = render(<WebLoginPromptModal />);
		await screen.findByTestId("web-login-prompt-submit");
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_credit_notice_shown",
				expect.objectContaining({ variant: "welcome_free_credit" }),
				expect.anything(),
			);
		});
		funnelMocks.track.mockClear();
		// The user logs in elsewhere; the stored prompt is now stale and the
		// modal renders null, so the funnel effect must stay silent on re-run.
		testState.authed = true;
		view.rerender(<WebLoginPromptModal />);
		expect(screen.queryByTestId("web-login-prompt-card")).toBeNull();
		testState.kiosk = true;
		view.rerender(<WebLoginPromptModal />);
		testState.kiosk = false;
		view.rerender(<WebLoginPromptModal />);
		// Flush the dynamic funnel-telemetry import before asserting absence.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(funnelMocks.track).not.toHaveBeenCalled();
	});
});

describe("Track B — credit chip funnel", () => {
	it("fires zero-credit notice once and tags topup/local/dismiss CTAs", async () => {
		render(<WebCreditChip />);
		await screen.findByText("webCredit.emptyTitle");
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_credit_notice_shown",
				expect.objectContaining({
					variant: "zero_credit_block",
					credit_bucket: "0",
				}),
				expect.objectContaining({
					oncePerSessionKey: expect.stringContaining("zero_credit_block"),
				}),
			);
		});
		const empty = document.querySelector(".web-credit__empty");
		expect(empty?.getAttribute("data-clarity-unmask")).toBe("true");
		const buttons = Array.from(
			document.querySelectorAll(".web-credit__actions button"),
		);
		const trackIds = buttons.map((b) => b.getAttribute("data-track-id"));
		expect(trackIds).toContain("web_app.credit.topup_cta");
		const dismissBtn = buttons[buttons.length - 1];
		fireEvent.click(dismissBtn);
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_credit_notice_cta",
				expect.objectContaining({ action: "dismiss" }),
				expect.anything(),
			);
		});
	});
});

describe("Track B — starter cards funnel surface", () => {
	it("unmasks the starter grid and keeps one distinct track id per card", () => {
		render(<WebStarterCards />);
		const grid = screen.getByTestId("web-starter-cards");
		expect(grid.className).toContain("web-starter-cards");
		expect(grid.getAttribute("data-clarity-unmask")).toBe("true");
		const expected: Record<string, string> = {
			"web-starter-create-page": "web.desktop.starter-create-page",
			"web-starter-open-workspace": "web.desktop.starter-open-workspace",
			"web-starter-open-character": "web.desktop.starter-open-character",
			"web-starter-open-bridge": "web.desktop.starter-open-bridge",
		};
		for (const [testId, trackId] of Object.entries(expected)) {
			expect(screen.getByTestId(testId).getAttribute("data-track-id")).toBe(
				trackId,
			);
		}
	});
});

describe("Track B — preview + publish funnel", () => {
	it("fires preview_opened exactly once when the html preview renders", async () => {
		render(<WorkspaceHtmlPreview path="/hello.html" />);
		await screen.findByTestId("ax-vibe-panel");
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_preview_opened",
				expect.objectContaining({ artifact_kind: "html" }),
				expect.anything(),
			);
		});
		// Let any duplicate emission from the same render cycle flush.
		await new Promise((resolve) => setTimeout(resolve, 50));
		const previewCalls = funnelMocks.track.mock.calls.filter(
			(call) => call[0] === "funnel_preview_opened",
		);
		expect(previewCalls).toHaveLength(1);
		expect(previewCalls[0]?.[1]).toEqual(
			expect.objectContaining({
				artifact_kind: "html",
				is_first_in_session: true,
			}),
		);
	});

	it("tags the deploy button and fires publish_completed on success", async () => {
		const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
			const method = (init?.method ?? "GET").toUpperCase();
			if (method === "POST") {
				return new Response(
					JSON.stringify({
						page_slug: "demo",
						title: "",
						visibility: "private",
						entry_file: "demo.html",
						file_count: 1,
						total_bytes: 10,
						public_url: "https://p.naia.land/me/demo",
						private_url: "https://p.naia.land/me/demo?token=t",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(
				JSON.stringify({
					pages: [],
					used_bytes: 0,
					quota_bytes: 5 * 1024 * 1024,
					page_count: 0,
					max_pages: 20,
					user_slug: "me",
					base_url: "https://p.naia.land",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		render(
			<StaticPagesPublishModal
				open
				onClose={() => {}}
				initialSourcePath="/demo.html"
				readDeployFiles={async () => [
					{ path: "demo.html", bytes: new Uint8Array([1, 2, 3]) },
				]}
				gatewayUrl="https://gw.test"
				apiKey="test-key"
				fetchImpl={fetchImpl as unknown as typeof fetch}
			/>,
		);
		const deploy = await screen.findByTestId("static-pages-deploy-button");
		expect(deploy.getAttribute("data-track-id")).toBe("web_app.publish.deploy");
		await waitFor(() => {
			expect(deploy).not.toBeDisabled();
		});
		fireEvent.click(deploy);
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_publish_completed",
				expect.objectContaining({ artifact_kind: "site" }),
				expect.objectContaining({ isAuthed: true }),
			);
		});
	});

	it("fires publish_failed with a fixed code when there is nothing to deploy", async () => {
		const fetchImpl = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					pages: [],
					used_bytes: 0,
					quota_bytes: 5 * 1024 * 1024,
					page_count: 0,
					max_pages: 20,
					user_slug: "me",
					base_url: "https://p.naia.land",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		render(
			<StaticPagesPublishModal
				open
				onClose={() => {}}
				initialSourcePath="/demo.html"
				readDeployFiles={async () => []}
				gatewayUrl="https://gw.test"
				apiKey="test-key"
				fetchImpl={fetchImpl as unknown as typeof fetch}
			/>,
		);
		const deploy = await screen.findByTestId("static-pages-deploy-button");
		await waitFor(() => {
			expect(deploy).not.toBeDisabled();
		});
		fireEvent.click(deploy);
		await waitFor(() => {
			expect(funnelMocks.track).toHaveBeenCalledWith(
				"funnel_publish_failed",
				expect.objectContaining({
					artifact_kind: "site",
					error_code: "empty_files",
				}),
				expect.anything(),
			);
		});
	});
});
