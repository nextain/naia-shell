// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	type ToolHandler,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { visibleTopNavTabs } from "../nav-tabs";
import {
	AX_DECISIONS_REL_PATH,
	AX_WORK_LEDGER_REL_PATH,
	appendDecisionRecord,
	listDecisionRecords,
	listWorkLedgerCards,
	upsertWorkLedgerCard,
} from "../ax-opfs-adapter";
import { computeMemoButtonPosition } from "../docs/selection-popup";
import { convertWikiLinks, splitFrontmatter } from "../docs/markdown";
import { normalizeDocHash } from "../docs/doc-hash";
import {
	AX_WRITE_LOCK_NAME,
	notifyAxWorkspaceChanged,
	uploadAxFile,
	validateAxRelativePath,
} from "../ax-store";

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

describe("@naia-adk/dashboard 4-tab OPFS port", () => {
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

	it("exposes exactly 4 top nav tabs (docs, work, schedule, decisions) and hides messenger tabs", () => {
		const tabsKo = visibleTopNavTabs(false, false, "ko");
		expect(tabsKo.map((t) => t.id)).toEqual(["docs", "work", "schedule", "decisions"]);
		expect(tabsKo.map((t) => t.label)).toEqual(["문서", "작업", "일정", "결정"]);
		const tabsEn = visibleTopNavTabs(false, false, "en");
		expect(tabsEn.map((t) => t.label)).toEqual(["Docs", "Work", "Schedule", "Decisions"]);
	});

	it("persists work-ledger.json and decisions.json via OPFS adapter with navigator.locks and path guards", async () => {
		const lockNames: string[] = [];
		const origLocks = (navigator as unknown as { locks?: unknown }).locks;
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: async <R,>(name: string, cb: () => Promise<R>): Promise<R> => {
					lockNames.push(name);
					return cb();
				},
			},
		});
		try {
			const card = await upsertWorkLedgerCard(
				{
					title: "주간 보고서 초안 정리",
					role: "naia",
					status: "open",
					due: "2026-12-03T18:00:00+09:00",
					note: "핵심 성과 요약 포함",
					resultDocPath: "work/docs/weekly-report.md",
				},
				fs,
			);
			expect(card.id).toBeTruthy();
			const loadedCards = await listWorkLedgerCards(fs);
			expect(loadedCards.some((c) => c.id === card.id && c.title === "주간 보고서 초안 정리")).toBe(true);
			expect(await fs.readText(`naia-adk/${AX_WORK_LEDGER_REL_PATH}`)).toContain("주간 보고서 초안 정리");

			const decision = await appendDecisionRecord(
				{
					id: "dec-001",
					code: "APPROVE-7F3A9C12",
					toolName: "skill_ax_doc_write",
					target: "work/docs/weekly-report.md",
					payloadHash: "a".repeat(64),
					verdict: "approved",
					decidedAt: "2026-11-28T12:00:00.000Z",
				},
				fs,
			);
			expect(decision.code).toBe("APPROVE-7F3A9C12");
			const decisions = await listDecisionRecords(fs);
			expect(decisions).toHaveLength(1);
			expect(decisions[0]).toMatchObject({
				id: "dec-001",
				code: "APPROVE-7F3A9C12",
				toolName: "skill_ax_doc_write",
				target: "work/docs/weekly-report.md",
				verdict: "approved",
			});
			expect(await fs.readText(`naia-adk/${AX_DECISIONS_REL_PATH}`)).toContain("APPROVE-7F3A9C12");
			expect(lockNames.every((n) => n === AX_WRITE_LOCK_NAME)).toBe(true);
			expect(lockNames.length).toBeGreaterThanOrEqual(2);

			// Path traversal guards
			expect(() => validateAxRelativePath("../secret.json")).toThrow();
			expect(() => validateAxRelativePath("/etc/passwd")).toThrow();
			expect(() => validateAxRelativePath("work\\docs\\a.md")).toThrow();
			expect(() => validateAxRelativePath("work/docs/a\0.md")).toThrow();
		} finally {
			Object.defineProperty(navigator, "locks", {
				configurable: true,
				value: origLocks,
			});
		}
	});

	it("ports canonical pure helpers for markdown, doc-hash, and selection-popup positioning", () => {
		const split = splitFrontmatter("---\ntitle: 테스트\n---\n본문 [[참고문서]]");
		expect(split.meta).toBe("title: 테스트");
		expect(convertWikiLinks(split.body)).toContain("(#wiki:%EC%B0%B8%EA%B3%A0%EB%AC%B8%EC%84%9C)");

		const hash = "A".repeat(64);
		expect(normalizeDocHash(`W/"${hash}"`)).toBe("a".repeat(64));
		expect(normalizeDocHash("invalid")).toBe("");

		const pos = computeMemoButtonPosition({
			rect: { top: 100, bottom: 120, left: 200, right: 320 },
			viewportWidth: 1024,
			viewportHeight: 768,
		});
		expect(pos.top).toBeGreaterThanOrEqual(120);
		expect(pos.left).toBeGreaterThanOrEqual(8);
	});

	it("renders 4 tabs, opens result doc from Work tab, and updates Decisions tab on ax_workspace_changed", async () => {
		await uploadAxFile("report.md", "# 결과 보고서\n\n중요한 요약 문단입니다.", "docs", undefined, fs);
		await upsertWorkLedgerCard(
			{
				title: "보고서 검수 작업",
				role: "naia",
				status: "waiting_human",
				note: "결과 문서 확인 필요",
				resultDocPath: "work/docs/report.md",
			},
			fs,
		);
		await appendDecisionRecord(
			{
				id: "dec-ui-1",
				code: "APPROVE-1A2B3C4D",
				toolName: "skill_ax_doc_write",
				target: "work/docs/report.md",
				payloadHash: "b".repeat(64),
				verdict: "approved",
				decidedAt: "2026-11-28T13:00:00.000Z",
			},
			fs,
		);

		render(<AxDashboardApp naia={bridge} />);

		// 4 tabs exist, messenger tabs do not
		expect(await screen.findByTestId("ax-tab-docs")).toBeInTheDocument();
		expect(screen.getByTestId("ax-tab-work")).toBeInTheDocument();
		expect(screen.getByTestId("ax-tab-schedule")).toBeInTheDocument();
		expect(screen.getByTestId("ax-tab-decisions")).toBeInTheDocument();
		expect(screen.queryByTestId("ax-tab-messages")).toBeNull();
		expect(screen.queryByTestId("ax-tab-ax-messenger")).toBeNull();

		// Switch to Work tab and click result doc link -> opens report.md in Docs tab
		fireEvent.click(screen.getByTestId("ax-tab-work"));
		expect(await screen.findByText("보고서 검수 작업")).toBeInTheDocument();
		const resultLink = screen.getByTestId("ax-work-doc-link-report.md");
		fireEvent.click(resultLink);
		await waitFor(() => {
			expect(screen.getByTestId("ax-docs-panel")).toBeInTheDocument();
			expect(screen.getByRole("textbox", { name: "문서 편집기" })).toHaveValue(
				"# 결과 보고서\n\n중요한 요약 문단입니다.",
			);
		});

		// Switch to Decisions tab and verify record + live update
		fireEvent.click(screen.getByTestId("ax-tab-decisions"));
		expect(await screen.findByText("APPROVE-1A2B3C4D")).toBeInTheDocument();

		await appendDecisionRecord(
			{
				id: "dec-ui-2",
				code: "APPROVE-99887766",
				toolName: "skill_ax_schedule_upsert",
				target: "ax/schedule.json",
				payloadHash: "c".repeat(64),
				verdict: "rejected",
				decidedAt: "2026-11-28T13:05:00.000Z",
			},
			fs,
		);
		await act(async () => {
			notifyAxWorkspaceChanged({
				scope: "decisions",
				path: AX_DECISIONS_REL_PATH,
				action: "write",
			});
		});
		expect(await screen.findByText("APPROVE-99887766")).toBeInTheDocument();
	});

	it("shows selection popup in document preview and dispatches ax_prompt_request + pushContext", async () => {
		await uploadAxFile("guide.md", "# 안내 문서\n\n이 문장을 나이아에게 다듬어 달라고 요청합니다.", "docs", undefined, fs);
		const promptEvents: CustomEvent[] = [];
		const onPrompt = (e: Event) => promptEvents.push(e as CustomEvent);
		window.addEventListener("naia-ax-prompt-request", onPrompt);

		try {
			render(<AxDashboardApp naia={bridge} />);
			fireEvent.click(await screen.findByTestId("ax-tab-docs"));
			fireEvent.click(await screen.findByTestId("ax-doc-item-guide.md"));
			await waitFor(() => {
				expect(screen.getByRole("textbox", { name: "문서 편집기" })).toHaveValue(
					"# 안내 문서\n\n이 문장을 나이아에게 다듬어 달라고 요청합니다.",
				);
			});

			// Switch to preview mode and simulate text selection
			fireEvent.click(screen.getByRole("button", { name: "미리보기" }));
			const preview = await screen.findByTestId("ax-doc-markdown");
			const paragraph = within(preview).getByText(/이 문장을 나이아에게 다듬어 달라고 요청합니다/);

			const fakeRange = {
				commonAncestorContainer: paragraph,
				getClientRects: () => [{ top: 100, bottom: 120, left: 100, right: 260 }],
				getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 100, right: 260 }),
			};
			vi.spyOn(window, "getSelection").mockReturnValue({
				isCollapsed: false,
				rangeCount: 1,
				toString: () => "이 문장을 나이아에게 다듬어 달라고 요청합니다.",
				getRangeAt: () => fakeRange,
				removeAllRanges: vi.fn(),
			} as unknown as Selection);

			fireEvent.mouseUp(preview);
			const askBtn = await screen.findByTestId("ax-selection-ask-btn");
			fireEvent.click(askBtn);

			expect(promptEvents.length).toBeGreaterThanOrEqual(1);
			expect(String(promptEvents[0].detail.prompt)).toContain("이 문장을 나이아에게 다듬어 달라고 요청합니다.");
			expect(String(promptEvents[0].detail.prompt)).toContain("work/docs/guide.md");
			expect(
				bridge.contexts.some(
					(c) =>
						c.type === "ax-dashboard" &&
						(c.data as Record<string, unknown>)?.selection === "이 문장을 나이아에게 다듬어 달라고 요청합니다.",
				),
			).toBe(true);
		} finally {
			window.removeEventListener("naia-ax-prompt-request", onPrompt);
		}
	});
});
