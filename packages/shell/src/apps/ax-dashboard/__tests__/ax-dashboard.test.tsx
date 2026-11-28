// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	type ToolHandler,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { formatLocalDateTime, readAxFileBytes, uploadAxFile, upsertScheduleItem } from "../ax-store";

class SpyBridge extends NoopContextBridge {
	contexts: AppContext[] = [];
	handlers = new Map<string, ToolHandler>();

	override pushContext(ctx: AppContext): void {
		this.contexts.push(ctx);
	}

	override onToolCall(toolName: string, handler: ToolHandler): () => void {
		this.handlers.set(toolName, handler);
		return () => {
			this.handlers.delete(toolName);
		};
	}
}

describe("AxDashboardApp UI", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;
	let bridge: SpyBridge;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		bridge = new SpyBridge();
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("switches across 3 tabs, shows due reminder banner, and converts doc to sandboxed web preview", async () => {
		const now = new Date();
		await upsertScheduleItem(
			{
				title: "지금 알림 테스트 일정",
				kind: "schedule",
				start: formatLocalDateTime(now),
				reminderMinutesBefore: 5,
			},
			fs,
		);

		render(<AxDashboardApp naia={bridge} />);

		// Reminder banner appears for due schedule
		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});
		expect(screen.getByTestId("ax-due-badge")).toHaveTextContent("1");

		// Switch to Docs tab and verify welcome.md + AGENTS.md reflection + 1-click download + web conversion
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-doc-item-welcome.md")).toBeInTheDocument();
		});

		const createObjectURL = vi.fn(() => "blob:ax-ui-test");
		const revokeObjectURL = vi.fn();
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = createObjectURL;
		URL.revokeObjectURL = revokeObjectURL;
		const anchorClickSpy = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(() => {});
		try {
			fireEvent.click(screen.getByTestId("ax-doc-download-btn"));
			await waitFor(() => {
				expect(anchorClickSpy).toHaveBeenCalledTimes(1);
			});
			expect(createObjectURL).toHaveBeenCalledTimes(1);

			fireEvent.click(screen.getByTestId("ax-reflect-agents-btn"));
			await waitFor(() => {
				expect(screen.getByText("AGENTS.md 반영됨")).toBeInTheDocument();
			});

			// Convert doc to interactive web preview -> switches to Vibe tab with sandbox="allow-scripts"
			fireEvent.click(screen.getByTestId("ax-doc-to-web-btn"));
			await waitFor(() => {
				expect(screen.getByTestId("ax-vibe-panel")).toBeInTheDocument();
			});
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

			fireEvent.click(screen.getByTestId("ax-vibe-download-btn"));
			await waitFor(() => {
				expect(anchorClickSpy).toHaveBeenCalledTimes(2);
			});
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}

		// Verify Naia bridge context and tool registration
		expect(bridge.contexts.some((c) => c.type === "ax-dashboard")).toBe(true);
		expect(bridge.handlers.has("skill_ax_schedule_list")).toBe(true);
		expect(bridge.handlers.has("skill_ax_doc_write")).toBe(true);
	});

	it("opens Hangul originals read-only and clears their preview when a reload fails", async () => {
		const { URL: NodeURL } = await import("node:url");
		const original = new Uint8Array(readFileSync(new NodeURL("./fixtures/career-notice/career-notice-original.hwp", import.meta.url)));
		const { path } = await uploadAxFile("원본.hwp", original, "docs", undefined, fs);
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		fireEvent.click(await screen.findByTestId("ax-doc-item-원본.hwp"));
		await screen.findByRole("heading", { name: "지역 진로체험 프로그램 공지 (실습용)" });
		expect(screen.getByRole("cell", { name: "2026-12-07" })).toBeVisible();
		expect(screen.queryByRole("textbox", { name: "문서 편집기" })).toBeNull();
		expect(screen.queryByTestId("ax-doc-to-web-btn")).toBeNull();
		expect(screen.getByTestId("ax-doc-download-btn")).toBeEnabled();
		expect((await readAxFileBytes(path, fs))?.bytes).toEqual(original);

		await fs.writeBytes(`naia-adk/${path}`, new Uint8Array([1, 2, 3]));
		fireEvent.focus(window);
		expect(await screen.findByRole("alert")).toHaveTextContent("한글 파일 읽기 실패");
		expect(screen.queryByText("2026-12-07")).toBeNull();
	});

	it("does not apply an earlier document read over a newer selection", async () => {
		await uploadAxFile("first.md", "# 현재 문서", "docs", undefined, fs);
		await uploadAxFile("slow.md", "# 먼저 선택", "docs", undefined, fs);
		await uploadAxFile("fast.md", "# 마지막 선택", "docs", undefined, fs);
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		const slow = await screen.findByTestId("ax-doc-item-slow.md");
		const fast = await screen.findByTestId("ax-doc-item-fast.md");
		fireEvent.click(screen.getByTestId("ax-doc-item-first.md"));
		const editor = () => screen.getByRole("textbox", { name: "문서 편집기" });
		await waitFor(() => expect(editor()).toHaveValue("# 현재 문서"));
		const readText = fs.readText.bind(fs);
		let finishSlow: () => void = () => {};
		let finishRefresh: () => void = () => {};
		const slowRead = new Promise<void>((resolve) => { finishSlow = resolve; });
		const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
		let fastReads = 0;
		vi.spyOn(fs, "readText").mockImplementation(async (path) => {
			if (path.endsWith("/slow.md")) await slowRead;
			if (path.endsWith("/fast.md") && ++fastReads > 1) await refresh;
			return readText(path);
		});
		try {
			act(() => {
				fireEvent.click(slow);
				fireEvent.click(fast);
			});
			await waitFor(() => expect(editor()).toHaveValue("# 마지막 선택"));
			await act(async () => { finishSlow(); });
			expect(editor()).toHaveValue("# 마지막 선택");
		} finally {
			await act(async () => {
				finishSlow();
				finishRefresh();
			});
		}
	});

	it("reports AX document tool errors through the app bridge", async () => {
		render(<AxDashboardApp naia={bridge} />);
		await screen.findByTestId("ax-tab-docs");
		const read = bridge.handlers.get("skill_ax_hwp_read");
		expect(read).toBeDefined();
		await expect(read?.({ path: "work/docs/없음.hwp" })).rejects.toThrow(/not found/i);
	});
});
