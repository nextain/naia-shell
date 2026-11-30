// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AppContext,
	NoopContextBridge,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import type { AxDashboardAdapter } from "@naia-adk/dashboard/embed";

let capturedAdapter: AxDashboardAdapter | null = null;
let capturedInitialTabs: string[] = [];

vi.mock("@naia-adk/dashboard/embed", () => ({
	AxDashboardEmbed: ({
		adapter,
		initialTab,
	}: {
		adapter: AxDashboardAdapter;
		initialTab?: string;
	}) => {
		capturedAdapter = adapter;
		capturedInitialTabs.push(initialTab ?? "docs");
		return <div data-testid="mock-ax-embed" data-initial-tab={initialTab ?? "docs"} />;
	},
}));

vi.mock("virtual:ax-embed-css", () => ({ default: "" }));

import AxDashboardApp from "../AxDashboardApp";
import { writeAxDoc } from "../ax-store";

class SpyBridge extends NoopContextBridge {
	contexts: AppContext[] = [];
	override pushContext(ctx: AppContext): void {
		this.contexts.push(ctx);
	}
}

describe("AxDashboardApp live context tracking (activeTab + activeDocPath)", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(async () => {
		vi.stubGlobal("BroadcastChannel", undefined);
		capturedAdapter = null;
		capturedInitialTabs = [];
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		await writeAxDoc("work/docs/welcome.md", "# Welcome", fs);
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("pushes activeDocPath on docs.readDoc and docs.writeDoc, and clears it on tab switch", async () => {
		const bridge = new SpyBridge();
		render(<AxDashboardApp naia={bridge} />);
		expect(capturedAdapter).not.toBeNull();

		// Open a document -> pushes activeTab: "docs" + activeDocPath
		await act(async () => {
			await capturedAdapter!.docs.readDoc("work/docs/welcome.md");
		});
		const afterRead = bridge.contexts[bridge.contexts.length - 1];
		expect(afterRead).toEqual({
			type: "ax-dashboard",
			data: { activeTab: "docs", activeDocPath: "work/docs/welcome.md" },
		});

		// Save a document -> updates activeDocPath
		await act(async () => {
			await capturedAdapter!.docs.writeDoc?.("work/docs/plan.md", "# Plan");
		});
		const afterWrite = bridge.contexts[bridge.contexts.length - 1];
		expect(afterWrite).toEqual({
			type: "ax-dashboard",
			data: { activeTab: "docs", activeDocPath: "work/docs/plan.md" },
		});

		// Lazy work.loadLedger() from docs side-panel must NOT overwrite activeTab or clear activeDocPath
		await act(async () => {
			await capturedAdapter!.work.loadLedger();
			await capturedAdapter!.schedule.loadSchedule();
			await capturedAdapter!.decisions.loadDecisions();
		});
		const afterLazyFetches = bridge.contexts[bridge.contexts.length - 1];
		expect(afterLazyFetches).toEqual({
			type: "ax-dashboard",
			data: { activeTab: "docs", activeDocPath: "work/docs/plan.md" },
		});

		// Explicit tab switch via onActiveDocChange updates activeTab and clears activeDocPath
		await act(async () => {
			capturedAdapter!.onActiveDocChange?.({ tab: "work", docPath: null });
		});
		const afterSwitch = bridge.contexts[bridge.contexts.length - 1];
		expect(afterSwitch).toEqual({
			type: "ax-dashboard",
			data: { activeTab: "work" },
		});
		expect(afterSwitch?.data.activeDocPath).toBeUndefined();
	});

	it("keeps initialTab stable within the same rev even after lazy loadLedger or tab change re-render", async () => {
		const bridge = new SpyBridge();
		const { rerender } = render(<AxDashboardApp naia={bridge} />);
		await act(async () => {
			await Promise.resolve();
		});
		expect(capturedAdapter).not.toBeNull();

		// Trigger lazy work.loadLedger() while on docs tab, then re-render within same rev
		capturedInitialTabs = [];
		await act(async () => {
			await capturedAdapter!.work.loadLedger();
		});
		rerender(<AxDashboardApp naia={bridge} />);
		expect(capturedInitialTabs).toEqual(["docs"]);

		// Even after explicit onActiveDocChange switches to work, initialTab stays pinned to the current rev snapshot
		capturedInitialTabs = [];
		await act(async () => {
			capturedAdapter!.onActiveDocChange?.({ tab: "work", docPath: null });
		});
		rerender(<AxDashboardApp naia={bridge} />);
		expect(capturedInitialTabs).toEqual(["docs"]);
	});
});
