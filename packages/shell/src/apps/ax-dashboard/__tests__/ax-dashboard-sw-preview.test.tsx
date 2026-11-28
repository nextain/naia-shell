// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	type ToolHandler,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { AX_VIBE_DIR, writeAxDoc } from "../ax-store";

vi.mock("../preview-sw", async (importOriginal) => {
	const mod = await importOriginal<typeof import("../preview-sw")>();
	return {
		...mod,
		shouldUseServiceWorkerPreview: () => true,
		putPreviewDoc: vi.fn(async () => true),
		deletePreviewDoc: vi.fn(async () => {}),
	};
});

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

describe("AxDashboardApp vibe preview service-worker route", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	it("loads the preview from the SW route in web builds", async () => {
		await writeAxDoc(`${AX_VIBE_DIR}/sw.html`, "<h1>sw</h1>", fs);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		fireEvent.click(screen.getByTestId("ax-tab-vibe"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-sw.html")).toBeInTheDocument();
		});
		fireEvent.click(screen.getByTestId("ax-vibe-item-sw.html"));
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe.getAttribute("src") ?? "").toMatch(
				/__ax_preview\/[A-Za-z0-9_-]+/,
			);
		});
		const iframe = screen.getByTestId("ax-vibe-iframe");
		// Same-origin outer frame so the worker serves its navigation; the
		// lesson itself stays one level down in an opaque srcdoc frame.
		expect(iframe).toHaveAttribute(
			"sandbox",
			"allow-scripts allow-same-origin",
		);
		expect(iframe).not.toHaveAttribute("srcdoc");
	});
});
