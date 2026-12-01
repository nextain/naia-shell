// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as embed from "@naia-adk/dashboard/embed";
import axEmbedCss from "virtual:ax-embed-css";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoopContextBridge, type AppContext } from "../../../lib/app-registry";
import { WEB_ADK_COMMIT } from "../../../lib/web-runtime/web-adk-source";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { appendAxDecision, readAxDoc, writeAxDoc } from "../ax-store";
import { createOpfsEmbedAdapter } from "../embed-adapter";

const dir = path.resolve(__dirname, "..");

describe("single-source @naia-adk/dashboard/embed wiring", () => {
	it("imports the embed shell from the naia-adk repo (not a local copy)", () => {
		expect(typeof embed.AxDashboardEmbed).toBe("function");
		expect([...embed.EMBED_TABS]).toEqual(["docs", "work", "schedule", "decisions"]);
		expect(existsSync(path.join(dir, "AxDashboardEmbed.tsx"))).toBe(false);
		for (const obsolete of ["docs/DocsView.tsx", "work/WorkBoard.tsx", "schedule/ScheduleView.tsx", "decisions/DecisionList.tsx", "AxDocsPanel.tsx", "AxSchedulePanel.tsx"]) {
			expect(existsSync(path.join(dir, obsolete)), obsolete).toBe(false);
		}
		const vite = readFileSync(path.resolve(dir, "../../../vite.config.ts"), "utf8");
		expect(vite).toContain("NAIA_WEB_ADK_REPO");
		expect(vite).toContain("@naia-adk/dashboard/embed");
	});

	it("ships .ax-embed scoped Tailwind CSS without global preflight", () => {
		expect(axEmbedCss).toContain(".ax-embed");
		expect(axEmbedCss).toMatch(/\.bg-neutral-950|neutral-950/);
		expect(axEmbedCss).not.toMatch(/(^|[},\s])(html|body)\s*[,{]/);
		// Tailwind preflight markers must be absent (only `--tw-*` property defaults may be global).
		expect(axEmbedCss).not.toContain("-webkit-text-size-adjust");
		expect(axEmbedCss).not.toContain("tab-size: 4");
		expect(axEmbedCss).not.toMatch(/(^|[},])\s*(h1|button|img|a)\s*[,{]/);
	});

	it("emits unlayered utilities (host unlayered resets must not override them) incl. host-slot classes", () => {
		expect(axEmbedCss).not.toMatch(/@layer\s+(utilities|base|theme)\s*\{/);
		expect(axEmbedCss).not.toMatch(/@layer\s+theme\s*,/);
		// `justify-end` is only used by the host chrome (AxDashboardApp), not by the embed itself.
		expect(axEmbedCss).toContain(".justify-end");
		expect(axEmbedCss).toContain(".ax-embed");
	});

	it("keeps the embed out of the entry module (AxDashboardApp stays lazy)", () => {
		const index = readFileSync(path.join(dir, "index.tsx"), "utf8");
		expect(index).toContain('lazy(() => import("./AxDashboardApp"))');
		expect(index).not.toContain("@naia-adk/dashboard/embed");
		expect(index).not.toContain("virtual:ax-embed-css");
	});
	it("pins WEB_ADK_COMMIT to c65260eb996eb6ff603690d9a0336d1af5e28336", () => {
		expect(WEB_ADK_COMMIT).toBe("c65260eb996eb6ff603690d9a0336d1af5e28336");
	});
});

describe("OPFS AxDashboardAdapter", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;
	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});
	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("docs: tree/read/write/notes with path traversal guard", async () => {
		const a = createOpfsEmbedAdapter({ fs });
		await a.docs.writeDoc?.("work/docs/한글 문서.md", "# 제목\n본문");
		const tree = await a.docs.listTree();
		expect(JSON.stringify(tree)).toContain("한글 문서.md");
		expect(await a.docs.readDoc("work/docs/한글 문서.md")).toBe("# 제목\n본문");
		await expect(a.docs.readDoc("work/docs/../../ax/decisions.json")).rejects.toThrow();
		await expect(a.docs.writeDoc?.("../escape.md", "x")).rejects.toThrow();
		await a.docs.addNote?.("work/docs/한글 문서.md", "메모 하나");
		const notes = (await a.docs.listNotes?.("work/docs/한글 문서.md")) ?? [];
		expect(notes.map((n) => n.body)).toContain("메모 하나");
	});

	it("docs: allows files directly under work/ while rejecting traversal and ax/decisions.json", async () => {
		const a = createOpfsEmbedAdapter({ fs });
		await fs.writeBytes("naia-adk/work/root-notice.md", "# Root Notice\n본문");
		expect(await a.docs.readDoc("work/root-notice.md")).toBe("# Root Notice\n본문");
		await expect(a.docs.readDoc("work/docs/../../ax/decisions.json")).rejects.toThrow();
		await expect(a.docs.readDoc("../escape.md")).rejects.toThrow();
		await expect(a.docs.readDoc("ax/decisions.json")).rejects.toThrow();
	});

	it("docs: wires onUploadFile into work/docs/<originalName> and onDownloadDoc to browser download", async () => {
		const a = createOpfsEmbedAdapter({ fs });
		expect(typeof a.docs.onUploadFile).toBe("function");
		expect(typeof a.docs.onDownloadDoc).toBe("function");

		const file = new File(["# Uploaded\nhello"], "uploaded-note.md", {
			type: "text/markdown",
		});
		await a.docs.onUploadFile?.([file]);
		expect(await readAxDoc("work/docs/uploaded-note.md", fs)).toBe("# Uploaded\nhello");

		const createObjectURL = vi.fn(() => "blob:mock-download");
		const revokeObjectURL = vi.fn();
		const origCreate = URL.createObjectURL;
		const origRevoke = URL.revokeObjectURL;
		URL.createObjectURL = createObjectURL;
		URL.revokeObjectURL = revokeObjectURL;
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		try {
			await a.docs.onDownloadDoc?.("work/docs/uploaded-note.md");
			expect(createObjectURL).toHaveBeenCalledTimes(1);
			expect(clickSpy).toHaveBeenCalledTimes(1);
		} finally {
			clickSpy.mockRestore();
			URL.createObjectURL = origCreate;
			URL.revokeObjectURL = origRevoke;
		}
	});

	it("work/schedule/decisions are backed by ax/*.json", async () => {
		const a = createOpfsEmbedAdapter({ fs });
		expect((await a.work.loadLedger()).items).toEqual([]);
		await fs.ensureDir("naia-adk/ax").catch(() => {});
		await a.schedule.saveScheduleItem?.({ id: "s1", title: "수업", start: "2026-12-03T09:00", end: "2026-12-03T10:00", allDay: false, memo: "m" });
		const sched = await a.schedule.loadSchedule();
		expect(sched.find((s) => s.title === "수업")?.start).toBe("2026-12-03T09:00");
		await a.schedule.deleteScheduleItem?.(sched[0].id);
		expect(await a.schedule.loadSchedule()).toEqual([]);
		await a.decisions.recordDecision?.({ id: "d1", code: "APPROVE-ABCD1234", toolName: "write", target: "x", payloadHash: "h", verdict: "approved", decidedAt: "2026-12-03T00:00:00Z" });
		expect((await a.decisions.loadDecisions()).map((d) => d.code)).toEqual(["APPROVE-ABCD1234"]);
	});

	it("onPromptAgent emits ax_prompt_request and pushes naia context", () => {
		const pushContext = vi.fn();
		const seen: unknown[] = [];
		window.addEventListener("naia-ax-prompt-request", (e) => seen.push((e as CustomEvent).detail));
		const a = createOpfsEmbedAdapter({ fs, naia: { pushContext } });
		a.onPromptAgent?.({ text: "요약해줘", docPath: "work/docs/a.md", section: "개요" });
		expect(seen).toHaveLength(1);
		expect(JSON.stringify(seen[0])).toContain("요약해줘");
		expect(pushContext).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(pushContext.mock.calls[0][0])).toContain("work/docs/a.md");
	});

	it("onOpenHtmlPreview routes OPFS html to the preview panel and /preview/<port>/ urls to the SW bridge", () => {
		const openPanel = vi.fn();
		const openUrl = vi.fn();
		const a = createOpfsEmbedAdapter({ fs, openPreviewPanel: openPanel, openPreviewUrl: openUrl });
		a.onOpenHtmlPreview?.({ path: "work/docs/p.html", content: "<h1>x</h1>" });
		expect(openPanel).toHaveBeenCalledWith("work/docs/p.html");
		a.onOpenHtmlPreview?.({ path: "p.html", url: "/preview/5173/" });
		expect(openUrl).toHaveBeenCalledWith("/preview/5173/");
		expect(openPanel).toHaveBeenCalledTimes(1);
	});

	it("renderDocExtra exposes classroom actions", () => {
		const a = createOpfsEmbedAdapter({ fs });
		const el = a.renderDocExtra?.("work/docs/p.html");
		expect(isValidElement(el)).toBe(true);
		render(<>{el}</>);
		expect(screen.getByTestId("ax-extra-upload")).toBeInTheDocument();
		expect(screen.getByTestId("ax-extra-download")).toBeInTheDocument();
		expect(screen.getByTestId("ax-extra-agents-md")).toBeInTheDocument();
		expect(screen.getByTestId("ax-extra-preview-toggle")).toBeInTheDocument();
	});
});

class SpyBridge extends NoopContextBridge {
	contexts: AppContext[] = [];
	override pushContext(ctx: AppContext): void {
		this.contexts.push(ctx);
	}
}

describe("AxDashboardApp (single-source embed host)", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;
	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});
	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("renders the 3-tab embed (schedule, work, decisions) inside .ax-embed and live-refreshes decisions", async () => {
		const { container } = render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => expect(screen.getByTestId("embed-schedule-month-label")).toBeInTheDocument());
		expect(container.querySelector(".ax-embed")).not.toBeNull();
		expect(screen.queryByTestId("embed-tab-docs")).toBeNull();
		for (const id of ["schedule", "work", "decisions"]) expect(screen.getByTestId(`embed-tab-${id}`)).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("embed-tab-decisions"));
		await waitFor(() => expect(screen.getByTestId("embed-decisions-summary")).toBeInTheDocument());
		expect(screen.queryByText("APPROVE-LIVE0001")).toBeNull();
		await appendAxDecision({ id: "d-live", code: "APPROVE-LIVE0001", toolName: "write", target: "t", payloadHash: "h", verdict: "approved", decidedAt: "2026-12-03T00:00:00Z" });
		await waitFor(() => expect(screen.getByText(/APPROVE-LIVE0001/)).toBeInTheDocument());
	});

	it("opens an OPFS html doc in AxVibePreviewPanel via AX_OPEN_VIBE_EVENT", async () => {
		await writeAxDoc("work/docs/page.html", "<html><head></head><body>hi</body></html>");
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => expect(screen.getByTestId("embed-tab-schedule")).toBeInTheDocument());
		window.dispatchEvent(
			new CustomEvent("naia-ax-open-vibe", {
				detail: { path: "work/docs/page.html" },
			}),
		);
		await waitFor(() => expect(screen.getByTestId("ax-vibe-preview-host")).toBeInTheDocument());
	});

	it("renders full 3-tab embed UI (7-day schedule calendar, work, decisions) without docs tab", async () => {
		const { container } = render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => expect(screen.getByTestId("embed-schedule-month-label")).toBeInTheDocument());
		expect(screen.queryByTestId("embed-tab-docs")).toBeNull();
		expect(container.querySelector(".grid-cols-7")).not.toBeNull();

		// Work tab renders canonical WorkBoard + embed-work-summary
		fireEvent.click(screen.getByTestId("embed-tab-work"));
		await waitFor(() => expect(screen.getByTestId("embed-work-summary")).toBeInTheDocument());
		expect(screen.getByTestId("work-ledger-board")).toBeInTheDocument();

		// Decisions tab renders summary & filters
		fireEvent.click(screen.getByTestId("embed-tab-decisions"));
		await waitFor(() => expect(screen.getByTestId("embed-decisions-summary")).toBeInTheDocument());
	});

	it("keeps schedule tab stable across host rerenders within the same rev", async () => {
		const bridge = new SpyBridge();
		const { rerender } = render(<AxDashboardApp naia={bridge} />);
		await waitFor(() =>
			expect(screen.getByTestId("embed-schedule-month-label")).toBeInTheDocument(),
		);

		rerender(<AxDashboardApp naia={bridge} />);
		await waitFor(() => {
			expect(screen.getByTestId("embed-tab-schedule")).toHaveAttribute("aria-selected", "true");
			expect(screen.getByTestId("embed-tab-work")).toHaveAttribute("aria-selected", "false");
		});
		expect(screen.queryByTestId("embed-tab-docs")).toBeNull();
		const latestCtx = bridge.contexts[bridge.contexts.length - 1];
		expect(latestCtx?.data.activeTab).toBe("schedule");
	});
});
