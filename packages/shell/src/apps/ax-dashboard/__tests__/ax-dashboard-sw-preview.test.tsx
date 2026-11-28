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

type PreviewHandoffStatus = { ok: boolean; reason?: string };

const previewSwMocks = vi.hoisted(() => ({
	shouldUseServiceWorkerPreview: vi.fn((): boolean => true),
	putPreviewDoc: vi.fn(async (): Promise<boolean> => true),
	putPreviewDocResult: vi.fn(
		async (): Promise<PreviewHandoffStatus> => ({ ok: true }),
	),
	deletePreviewDoc: vi.fn(async (): Promise<void> => {}),
	onPreviewWorkerChange: vi.fn(
		(_listener?: () => void): (() => void) => () => {},
	),
}));

vi.mock("../preview-sw", async (importOriginal) => {
	const mod = await importOriginal<typeof import("../preview-sw")>();
	return {
		...mod,
		...previewSwMocks,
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
		for (const mock of Object.values(previewSwMocks)) mock.mockClear();
		previewSwMocks.shouldUseServiceWorkerPreview.mockReturnValue(true);
		previewSwMocks.putPreviewDoc.mockResolvedValue(true);
		previewSwMocks.putPreviewDocResult.mockResolvedValue({ ok: true });
		previewSwMocks.deletePreviewDoc.mockResolvedValue(undefined);
		previewSwMocks.onPreviewWorkerChange.mockReturnValue(() => {});
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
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

	it("shows a retry action instead of a silent blocked frame when handoff fails", async () => {
		previewSwMocks.putPreviewDocResult.mockResolvedValue({
			ok: false,
			reason: "ack-timeout",
		});
		await writeAxDoc(`${AX_VIBE_DIR}/fail.html`, "<h1>fail</h1>", fs);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		fireEvent.click(screen.getByTestId("ax-tab-vibe"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-fail.html")).toBeInTheDocument();
		});
		fireEvent.click(screen.getByTestId("ax-vibe-item-fail.html"));
		const retry = await screen.findByRole("button", { name: "다시 열기" });
		expect(
			screen.getByTestId("ax-preview-error"),
		).toBeInTheDocument();
		const callsBeforeRetry = previewSwMocks.putPreviewDocResult.mock.calls.length;
		expect(callsBeforeRetry).toBeGreaterThan(0);
		previewSwMocks.putPreviewDocResult.mockResolvedValue({ ok: true });
		fireEvent.click(retry);
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe.getAttribute("src") ?? "").toMatch(/__ax_preview\//);
		});
		expect(
			previewSwMocks.putPreviewDocResult.mock.calls.length,
		).toBeGreaterThan(callsBeforeRetry);
	});

	it("re-delivers the document when the worker is replaced", async () => {
		const changeFns: Array<() => void> = [];
		previewSwMocks.onPreviewWorkerChange.mockImplementation(
			(fn?: () => void) => {
				if (fn) changeFns.push(fn);
				return () => {};
			},
		);
		await writeAxDoc(`${AX_VIBE_DIR}/swap.html`, "<h1>swap</h1>", fs);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		fireEvent.click(screen.getByTestId("ax-tab-vibe"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-swap.html")).toBeInTheDocument();
		});
		fireEvent.click(screen.getByTestId("ax-vibe-item-swap.html"));
		await waitFor(() => {
			expect(previewSwMocks.putPreviewDocResult).toHaveBeenCalled();
		});
		const callsBeforeSwap = previewSwMocks.putPreviewDocResult.mock.calls.length;
		expect(changeFns.length).toBeGreaterThan(0);
		for (const fireChange of changeFns) fireChange();
		await waitFor(() => {
			expect(
				previewSwMocks.putPreviewDocResult.mock.calls.length,
			).toBeGreaterThan(callsBeforeSwap);
		});
	});

	it("uses srcdoc instead of blob on the Tauri desktop host", async () => {
		// The desktop build is not the web mode, so the worker route is off
		// and the Tauri frame policy (no `blob:`) forces the srcdoc path.
		previewSwMocks.shouldUseServiceWorkerPreview.mockReturnValue(false);
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		const createObjectURL = vi.fn(() => "blob:ax-tauri-test");
		const origCreateObjectURL = URL.createObjectURL;
		URL.createObjectURL = createObjectURL;
		try {
			await writeAxDoc(`${AX_VIBE_DIR}/desk.html`, "<h1>desk</h1>", fs);
			render(<AxDashboardApp naia={new SpyBridge()} />);
			fireEvent.click(screen.getByTestId("ax-tab-vibe"));
			await waitFor(() => {
				expect(
					screen.getByTestId("ax-vibe-item-desk.html"),
				).toBeInTheDocument();
			});
			fireEvent.click(screen.getByTestId("ax-vibe-item-desk.html"));
			await waitFor(() => {
				expect(screen.getByTestId("ax-vibe-iframe")).toHaveAttribute(
					"srcdoc",
				);
			});
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe).not.toHaveAttribute("src");
			expect(createObjectURL).not.toHaveBeenCalled();
			expect(iframe.getAttribute("srcdoc") ?? "").toContain(
				"Content-Security-Policy",
			);
			expect(previewSwMocks.putPreviewDocResult).not.toHaveBeenCalled();
		} finally {
			URL.createObjectURL = origCreateObjectURL;
		}
	});

	it("clears the previous SW preview URL immediately when switching files so A is never shown as B", async () => {
		await writeAxDoc(`${AX_VIBE_DIR}/a.html`, "<h1>A preview</h1>", fs);
		await writeAxDoc(`${AX_VIBE_DIR}/b.html`, "<h1>B preview</h1>", fs);

		render(<AxDashboardApp naia={new SpyBridge()} />);
		fireEvent.click(screen.getByTestId("ax-tab-vibe"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-a.html")).toBeInTheDocument();
			expect(screen.getByTestId("ax-vibe-item-b.html")).toBeInTheDocument();
		});

		fireEvent.click(screen.getByTestId("ax-vibe-item-a.html"));
		let urlA = "";
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			const src = iframe.getAttribute("src") ?? "";
			expect(src).toMatch(/__ax_preview\/[A-Za-z0-9_-]+/);
			urlA = src;
		});

		// Hold the SW handoff for B so we can inspect the transition state
		let releasePutB!: (res: PreviewHandoffStatus) => void;
		const putBPromise = new Promise<PreviewHandoffStatus>((resolve) => {
			releasePutB = resolve;
		});
		previewSwMocks.putPreviewDocResult.mockClear();
		previewSwMocks.putPreviewDocResult.mockImplementation(() => putBPromise);

		fireEvent.click(screen.getByTestId("ax-vibe-item-b.html"));
		await waitFor(() => {
			expect(screen.getByText(`${AX_VIBE_DIR}/b.html`)).toBeInTheDocument();
		});

		// While B is preparing, the old SW URL for A must NOT stay mounted under B
		const midIframe = screen.queryByTestId("ax-vibe-iframe");
		if (midIframe) {
			expect(midIframe.getAttribute("src")).not.toBe(urlA);
		}
		// Any SW PUT triggered for B must contain B's content, never A's content
		await waitFor(() => {
			expect(previewSwMocks.putPreviewDocResult).toHaveBeenCalled();
		});
		for (const call of previewSwMocks.putPreviewDocResult.mock.calls as unknown as Array<
			[string, string]
		>) {
			expect(call[1]).not.toContain("<h1>A preview</h1>");
		}

		releasePutB({ ok: true });
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			const src = iframe.getAttribute("src") ?? "";
			expect(src).toMatch(/__ax_preview\/[A-Za-z0-9_-]+/);
			expect(src).not.toBe(urlA);
		});
	});
});
