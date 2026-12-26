// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureAxSeedData,
	readAxDoc,
} from "../../../apps/ax-dashboard/ax-store";
import { WebVivariTerminalPanel } from "../../../apps/workspace/WebVivariTerminalPanel";
import { useAppStore } from "../../../stores/app";
import { useChatStore } from "../../../stores/chat";
import { saveConfig } from "../../config";
import { setLocale } from "../../i18n";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../web-assets", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
	};
});
vi.mock("../../kiosk-demo/flag", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../kiosk-demo/flag")>();
	return {
		...actual,
		isKioskDemo: () => false,
	};
});

const READY_ADK_STATUS = { phase: "ready" as const, message: "" };
vi.mock("../web-adk-status", () => ({
	getWebAdkStatus: () => READY_ADK_STATUS,
	subscribeWebAdkStatus: () => () => {},
}));

vi.mock("../../../apps/workspace/Editor", () => ({
	Editor: (props: { filePath: string }) => (
		<div data-testid="mock-workspace-editor" data-file-path={props.filePath} />
	),
}));

import { ChatArea } from "../../../components/ChatArea";
import WebWorkspace, { WEB_WORKSPACE_LAST_FILE_KEY } from "../../../apps/workspace/WebWorkspace";

describe("Wave 4.20b: working badge -> terminal, static pages publish modal, welcome.md seed removal", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(async () => {
		await setLocale("ko");
		saveConfig({ provider: "openai", model: "gpt-4o", apiKey: "", locale: "ko" });
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		useAppStore.setState({ activeApp: "ax-dashboard" });
		useChatStore.setState({
			messages: [],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
		});
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		window.localStorage.removeItem(WEB_WORKSPACE_LAST_FILE_KEY);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("1) clicking [작업 중] badge switches to workspace, dispatches naia:open-vivari-terminal, and expands WebVivariTerminalPanel", async () => {
		const openTerminalSpy = vi.fn();
		window.addEventListener("naia:open-vivari-terminal", openTerminalSpy);

		try {
			render(
				<>
					<ChatArea />
					<WebVivariTerminalPanel fs={fs} guest={null} defaultExpanded={false} />
				</>,
			);

			// Initially collapsed
			const toggleBtn = screen.getByTestId("web-vivari-panel-toggle");
			expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

			await act(async () => {
				useChatStore.setState({
					isStreaming: true,
					streamingContent: "",
					streamingThinking: "",
					streamingToolCalls: [],
				});
			});

			const badge = screen.getByTestId("chat-live-progress");
			expect(badge.tagName).toBe("BUTTON");
			expect(badge.textContent).toContain("[작업 중]");

			fireEvent.click(badge);

			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(openTerminalSpy).toHaveBeenCalledTimes(1);
			await waitFor(() => {
				expect(screen.getByTestId("web-vivari-panel-toggle")).toHaveAttribute(
					"aria-expanded",
					"true",
				);
			});
		} finally {
			window.removeEventListener("naia:open-vivari-terminal", openTerminalSpy);
		}
	});

	it("2) clicking [페이지 배포] in WebWorkspace opens StaticPagesPublishModal", async () => {
		await fs.writeBytes("naia-adk/work/index.md", "# Hello Workspace");
		await fs.writeBytes("naia-adk/work/demo.html", "<!doctype html><html><body>Demo</body></html>");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({
					pages: [],
					used_bytes: 0,
					quota_bytes: 5 * 1024 * 1024,
					page_count: 0,
					max_pages: 20,
					base_url: "https://p.naia.land",
					user_slug: "tester",
				}),
			}),
		);

		window.localStorage.setItem(WEB_WORKSPACE_LAST_FILE_KEY, "work/demo.html");
		render(<WebWorkspace />);
		const publishBtn = await screen.findByTestId("ax-vibe-publish-page");
		expect(publishBtn).not.toBeDisabled();
		expect(publishBtn.getAttribute("aria-label")).toContain("페이지 배포");

		fireEvent.click(publishBtn);

		await waitFor(() => {
			expect(
				screen.getByTestId("static-pages-modal-card"),
			).toBeInTheDocument();
		});
	});

	it("3) ensureAxSeedData creates work/index.md and does NOT create work/docs/welcome.md", async () => {
		await ensureAxSeedData(fs);

		const indexDoc = await readAxDoc("work/index.md", fs);
		expect(indexDoc).not.toBeNull();
		expect(indexDoc).toContain("#");

		const welcomeDoc = await readAxDoc("work/docs/welcome.md", fs);
		expect(welcomeDoc).toBeNull();
	});
});
