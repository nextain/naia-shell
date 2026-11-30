// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	appRegistry,
} from "../../../lib/app-registry";
import { isModelFacingToolAllowed } from "../../../lib/model-facing-tools";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { listDocNotes } from "../ax-opfs-adapter";
import {
	subscribeAxWorkspaceChanges,
	writeAxDoc,
	type AxWorkspaceChangedEvent,
} from "../ax-store";
import { AX_DASHBOARD_TOOLS, AX_TOOL_NAMES, executeAxTool } from "../ax-tools";
import { createOpfsEmbedAdapter } from "../embed-adapter";
import { AX_DASHBOARD_DESCRIPTOR } from "../index";

class SpyBridge extends NoopContextBridge {
	contexts: AppContext[] = [];
	override pushContext(ctx: AppContext): void {
		this.contexts.push(ctx);
	}
}

describe("AX UX: app order (ax-dashboard before workspace/explorer)", () => {
	it("imports ax-dashboard before workspace in App.tsx so appRegistry lists ax-dashboard first", () => {
		const appTsx = readFileSync(
			path.resolve(__dirname, "../../../App.tsx"),
			"utf8",
		);
		const axImportIdx = appTsx.indexOf('import "./apps/ax-dashboard/index"');
		const wsImportIdx = appTsx.indexOf('import "./apps/workspace/index"');
		expect(axImportIdx).toBeGreaterThan(-1);
		expect(wsImportIdx).toBeGreaterThan(-1);
		expect(axImportIdx).toBeLessThan(wsImportIdx);
	});

	it("renders ax-dashboard tab before workspace tab in AppBar when ax-dashboard is registered", async () => {
		const prevAx = appRegistry.get("ax-dashboard");
		appRegistry.register(AX_DASHBOARD_DESCRIPTOR);
		try {
			const { AppBar } = await import("../../../components/AppBar");
			const { container } = render(<AppBar />);
			const tabButtons = Array.from(
				container.querySelectorAll(".app-bar-tabs button[data-app-id]"),
			);
			const ids = tabButtons.map((el) => el.getAttribute("data-app-id"));
			const axIdx = ids.indexOf("ax-dashboard");
			const wsIdx = ids.indexOf("workspace");
			expect(axIdx).toBeGreaterThan(-1);
			expect(wsIdx).toBeGreaterThan(-1);
			expect(axIdx).toBeLessThan(wsIdx);
		} finally {
			cleanup();
			if (!prevAx) appRegistry.unregister("ax-dashboard");
		}
	});
});

describe("AX UX: default open doc (welcome.md when index.md is absent)", () => {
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

	it("automatically opens welcome.md on initial Docs load when index.md is absent", async () => {
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => {
			expect(screen.getByTestId("embed-doc")).toBeInTheDocument();
		});
		expect(screen.getByTestId("embed-doc").textContent).toContain("work/docs/welcome.md");
	});

	it("opens Welcome.md case-insensitively when index.md and lowercase welcome.md are absent", async () => {
		await writeAxDoc("work/docs/Welcome.md", "# Welcome Uppercase\nHello CEO");
		// Remove lowercase welcome.md after seed or pre-seed schedule so seed does not overwrite
		await fs.writeBytes(
			"naia-adk/ax/schedule.json",
			JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items: [] }),
		);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => {
			expect(screen.getByTestId("embed-doc")).toBeInTheDocument();
		});
		expect(screen.getByTestId("embed-doc").textContent).toContain("work/docs/Welcome.md");
		expect(screen.getByTestId("embed-doc").textContent).toContain("Hello CEO");
	});

	it("prefers index.md over welcome.md when both exist, and stays on doc list after clicking back", async () => {
		await writeAxDoc("work/docs/index.md", "# Index First\nStart here");
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => {
			expect(screen.getByTestId("embed-doc")).toBeInTheDocument();
		});
		expect(screen.getByTestId("embed-doc").textContent).toContain("work/docs/index.md");

		fireEvent.click(screen.getByTestId("embed-doc-back"));
		await waitFor(() => {
			expect(screen.queryByTestId("embed-doc")).toBeNull();
		});
	});
});

describe("AX UX: document memo -> AI immediate feedback & skill_ax_doc_note_add", () => {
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

	it("addNote persists the note and immediately triggers chat AI prompt with doc path and memo text", async () => {
		const pushContext = vi.fn();
		const events: Array<{ prompt: string; autoSend?: boolean }> = [];
		const onPrompt = (e: Event) => {
			events.push((e as CustomEvent<{ prompt: string; autoSend?: boolean }>).detail);
		};
		window.addEventListener("naia-ax-prompt-request", onPrompt);
		try {
			const adapter = createOpfsEmbedAdapter({ fs, naia: { pushContext } });
			await adapter.docs.addNote?.(
				"work/docs/welcome.md",
				"3번 항목에 이번 주 일정 링크 추가해줘",
			);

			const notes = await listDocNotes("work/docs/welcome.md", fs);
			expect(notes).toHaveLength(1);
			expect(notes[0]?.body).toBe("3번 항목에 이번 주 일정 링크 추가해줘");

			expect(events).toHaveLength(1);
			expect(events[0]?.autoSend).toBe(true);
			expect(events[0]?.prompt).toContain("work/docs/welcome.md");
			expect(events[0]?.prompt).toContain("3번 항목에 이번 주 일정 링크 추가해줘");
			expect(events[0]?.prompt).toContain("skill_ax_doc_note_add");

			expect(pushContext).toHaveBeenCalledTimes(1);
			expect(JSON.stringify(pushContext.mock.calls[0]?.[0])).toContain(
				"work/docs/welcome.md",
			);
		} finally {
			window.removeEventListener("naia-ax-prompt-request", onPrompt);
		}
	});

	it("skill_ax_doc_note_add is registered, allowed for models, appends AI reply note, and emits notes sync event", async () => {
		expect(AX_TOOL_NAMES).toContain("skill_ax_doc_note_add");
		expect(
			AX_DASHBOARD_TOOLS.some((t) => t.name === "skill_ax_doc_note_add"),
		).toBe(true);
		expect(isModelFacingToolAllowed("skill_ax_doc_note_add")).toBe(true);

		const syncEvents: AxWorkspaceChangedEvent[] = [];
		const unsub = subscribeAxWorkspaceChanges((ev) => syncEvents.push(ev));
		try {
			const res = await executeAxTool(
				"skill_ax_doc_note_add",
				{
					path: "work/docs/welcome.md",
					text: "확인했습니다! 3번 항목에 주간 일정 링크를 반영했습니다.",
					author: "ai",
				},
				{ fs },
			);
			expect(res.isError).toBeFalsy();
			const parsed = JSON.parse(res.output) as {
				ok: boolean;
				note: { body: string; author?: string; path: string };
			};
			expect(parsed.ok).toBe(true);
			expect(parsed.note.path).toBe("work/docs/welcome.md");
			expect(parsed.note.author).toBe("ai");
			expect(parsed.note.body).toBe(
				"확인했습니다! 3번 항목에 주간 일정 링크를 반영했습니다.",
			);

			const stored = await listDocNotes("work/docs/welcome.md", fs);
			expect(stored).toHaveLength(1);
			expect(stored[0]?.author).toBe("ai");
			expect(stored[0]?.body).toBe(
				"확인했습니다! 3번 항목에 주간 일정 링크를 반영했습니다.",
			);

			expect(syncEvents.some((e) => e.scope === "notes")).toBe(true);

			// Path traversal guard
			const bad = await executeAxTool(
				"skill_ax_doc_note_add",
				{ path: "../ax/decisions.json", text: "escape" },
				{ fs },
			);
			expect(bad.isError).toBe(true);
		} finally {
			unsub();
		}
	});
});
