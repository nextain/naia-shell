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

vi.mock("@naia-adk/dashboard/embed", () => ({
	AxDashboardEmbed: ({ adapter }: { adapter: AxDashboardAdapter }) => {
		capturedAdapter = adapter;
		return <div data-testid="mock-ax-embed" />;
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

		// Switch to work tab -> updates activeTab and clears activeDocPath
		await act(async () => {
			await capturedAdapter!.work.loadLedger();
		});
		const afterSwitch = bridge.contexts[bridge.contexts.length - 1];
		expect(afterSwitch).toEqual({
			type: "ax-dashboard",
			data: { activeTab: "work" },
		});
		expect(afterSwitch?.data.activeDocPath).toBeUndefined();
	});
});
