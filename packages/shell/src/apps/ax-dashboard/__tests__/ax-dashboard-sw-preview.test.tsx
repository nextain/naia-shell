// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { setLocale } from "../../../lib/i18n";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	type ToolHandler,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";
import { AX_DOCS_DIR, writeAxDoc } from "../ax-store";

beforeEach(() => setLocale("ko"));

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
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	async function openVibePreviewViaDocsTab(fileName: string) {
		expect(screen.queryByTestId("ax-open-vibe-btn")).toBeNull();
		// Wait for ensureAxSeedData() -> setRev(1) remount to settle before dispatching preview open.
		await act(async () => {
			await new Promise((r) => setTimeout(r, 30));
		});
		act(() => {
			window.dispatchEvent(
				new CustomEvent("naia-ax-open-vibe", {
					detail: { path: `${AX_DOCS_DIR}/${fileName}` },
				}),
			);
		});
		await screen.findByTestId("ax-vibe-preview-host");
	}

	it("does not render the standalone top HTML preview button on initial AX Dashboard render", async () => {
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await waitFor(() => {
			expect(screen.getByTestId("ax-dashboard-root")).toBeInTheDocument();
		});
		expect(screen.queryByTestId("ax-open-vibe-btn")).toBeNull();
	});

	it("loads the preview from the SW route in web builds", async () => {
		await writeAxDoc(`${AX_DOCS_DIR}/sw.html`, "<h1>sw</h1>", fs);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await openVibePreviewViaDocsTab("sw.html");
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-sw.html")).toBeInTheDocument();
		});
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe.getAttribute("src") ?? "").toMatch(
				/__ax_preview\/[A-Za-z0-9_-]+/,
			);
		});
		const iframe = screen.getByTestId("ax-vibe-iframe");
		// Same-origin outer frame so the worker serves its navigation, but it
		// must still pass allow-forms/allow-popups down to #lesson (nested
		// sandbox inheritance); the lesson itself stays one level down in an
		// opaque frame without allow-same-origin.
		expect(iframe).toHaveAttribute(
			"sandbox",
			"allow-scripts allow-same-origin allow-forms allow-popups",
		);
		expect(iframe).not.toHaveAttribute("srcdoc");
	});

	it("keeps the inner #lesson frame opaque (forms/popups allowed, no same-origin)", () => {
		const sw = readFileSync(
			resolve(import.meta.dirname, "../../../../public/sw.js"),
			"utf8",
		);
		expect(sw).toContain('sandbox="allow-scripts allow-forms allow-popups"');
		const lessonMatch = sw.match(/id="lesson"[^>]*>/);
		expect(lessonMatch?.[0] ?? "").toContain("allow-forms");
		expect(lessonMatch?.[0] ?? "").toContain("allow-popups");
		expect(lessonMatch?.[0] ?? "").not.toContain("allow-same-origin");
	});

	it("shows a retry action instead of a silent blocked frame when handoff fails", async () => {
		previewSwMocks.putPreviewDocResult.mockResolvedValue({
			ok: false,
			reason: "ack-timeout",
		});
		await writeAxDoc(`${AX_DOCS_DIR}/fail.html`, "<h1>fail</h1>", fs);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await openVibePreviewViaDocsTab("fail.html");
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-fail.html")).toBeInTheDocument();
		});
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
		await writeAxDoc(`${AX_DOCS_DIR}/swap.html`, "<h1>swap</h1>", fs);
		render(<AxDashboardApp naia={new SpyBridge()} />);
		await openVibePreviewViaDocsTab("swap.html");
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-swap.html")).toBeInTheDocument();
		});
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
			await writeAxDoc(`${AX_DOCS_DIR}/desk.html`, "<h1>desk</h1>", fs);
			render(<AxDashboardApp naia={new SpyBridge()} />);
			await openVibePreviewViaDocsTab("desk.html");
			await waitFor(() => {
				expect(
					screen.getByTestId("ax-vibe-item-desk.html"),
				).toBeInTheDocument();
			});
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
		await writeAxDoc(`${AX_DOCS_DIR}/a.html`, "<h1>A preview</h1>", fs);
		await writeAxDoc(`${AX_DOCS_DIR}/b.html`, "<h1>B preview</h1>", fs);

		render(<AxDashboardApp naia={new SpyBridge()} />);
		await openVibePreviewViaDocsTab("a.html");
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-item-a.html")).toBeInTheDocument();
			expect(screen.getByTestId("ax-vibe-item-b.html")).toBeInTheDocument();
		});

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
			expect(screen.getByText(`${AX_DOCS_DIR}/b.html`)).toBeInTheDocument();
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

	it("shows unsupported error without mounting blob or srcdoc when SW API is missing in web mode", async () => {
		vi.stubEnv("MODE", "web");
		vi.stubGlobal("navigator", {});
		previewSwMocks.shouldUseServiceWorkerPreview.mockReturnValue(false);
		const createObjectURL = vi.fn(() => "blob:forbidden-web-fallback");
		const origCreateObjectURL = URL.createObjectURL;
		URL.createObjectURL = createObjectURL;
		try {
			render(
				<AxVibePreviewPanel
					files={[{ path: "work/vibe/a.html", name: "a.html", size: 10, scope: "vibe" as const, preview: "" }]}
					selectedPath="work/vibe/a.html"
					content="<h1>a</h1>"
					dirty={false}
					onSelectFile={() => {}}
					onContentChange={() => {}}
					onSave={async () => {}}
					onCreateHtml={async () => {}}
					onUploadFile={async () => {}}
					onDownloadFile={async () => {}}
					onDeleteFile={async () => {}}
					onRequestEditWithNaia={() => {}}
				/>,
			);
			expect(await screen.findByTestId("ax-preview-error")).toBeInTheDocument();
			expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();
			expect(createObjectURL).not.toHaveBeenCalled();
		} finally {
			URL.createObjectURL = origCreateObjectURL;
		}
	});

	it("shows unsupported error without mounting blob or srcdoc when crypto.randomUUID is missing in web mode", async () => {
		vi.stubEnv("MODE", "web");
		vi.stubGlobal("crypto", {});
		const createObjectURL = vi.fn(() => "blob:forbidden-uuid-fallback");
		const origCreateObjectURL = URL.createObjectURL;
		URL.createObjectURL = createObjectURL;
		try {
			render(
				<AxVibePreviewPanel
					files={[{ path: "work/vibe/a.html", name: "a.html", size: 10, scope: "vibe" as const, preview: "" }]}
					selectedPath="work/vibe/a.html"
					content="<h1>a</h1>"
					dirty={false}
					onSelectFile={() => {}}
					onContentChange={() => {}}
					onSave={async () => {}}
					onCreateHtml={async () => {}}
					onUploadFile={async () => {}}
					onDownloadFile={async () => {}}
					onDeleteFile={async () => {}}
					onRequestEditWithNaia={() => {}}
				/>,
			);
			expect(await screen.findByTestId("ax-preview-error")).toBeInTheDocument();
			expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();
			expect(createObjectURL).not.toHaveBeenCalled();
		} finally {
			URL.createObjectURL = origCreateObjectURL;
		}
	});

	it("does not mount a fallback iframe while registration or handoff is pending", async () => {
		let resolveHandoff!: (v: PreviewHandoffStatus) => void;
		previewSwMocks.putPreviewDocResult.mockImplementation(
			() =>
				new Promise<PreviewHandoffStatus>((resolve) => {
					resolveHandoff = resolve;
				}),
		);
		const createObjectURL = vi.fn(() => "blob:should-not-use");
		const origCreateObjectURL = URL.createObjectURL;
		URL.createObjectURL = createObjectURL;
		try {
			render(
				<AxVibePreviewPanel
					files={[{ path: "work/vibe/wait.html", name: "wait.html", size: 10, scope: "vibe" as const, preview: "" }]}
					selectedPath="work/vibe/wait.html"
					content="<h1>wait</h1>"
					dirty={false}
					onSelectFile={() => {}}
					onContentChange={() => {}}
					onSave={async () => {}}
					onCreateHtml={async () => {}}
					onUploadFile={async () => {}}
					onDownloadFile={async () => {}}
					onDeleteFile={async () => {}}
					onRequestEditWithNaia={() => {}}
				/>,
			);
			expect(await screen.findByTestId("ax-preview-loading")).toBeInTheDocument();
			expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();
			expect(createObjectURL).not.toHaveBeenCalled();

			await act(async () => {
				resolveHandoff({ ok: true });
			});
			await waitFor(() => {
				const iframe = screen.getByTestId("ax-vibe-iframe");
				expect(iframe.getAttribute("src") ?? "").toMatch(/__ax_preview\//);
			});
		} finally {
			URL.createObjectURL = origCreateObjectURL;
		}
	});

	it("distinguishes ACK from frame load completion, fails after bounded load timeouts, and recovers on reopen", async () => {
		vi.useFakeTimers();
		render(
			<AxVibePreviewPanel
				files={[{ path: "work/vibe/load.html", name: "load.html", size: 10, scope: "vibe" as const, preview: "" }]}
				selectedPath="work/vibe/load.html"
				content="<h1>load</h1>"
				dirty={false}
				onSelectFile={() => {}}
				onContentChange={() => {}}
				onSave={async () => {}}
				onCreateHtml={async () => {}}
				onUploadFile={async () => {}}
				onDownloadFile={async () => {}}
				onDeleteFile={async () => {}}
				onRequestEditWithNaia={() => {}}
			/>,
		);

		// Flush initial handoff ACK
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		const initialIframe = screen.getByTestId("ax-vibe-iframe");
		expect(initialIframe).toHaveAttribute("data-preview-state", "loading-frame");
		expect(screen.getByTestId("ax-preview-loading")).toBeInTheDocument();

		// Never fire onLoad: 3 total attempts (initial + 2 auto-retries) should exhaust and fail
		for (let i = 0; i < 3; i += 1) {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(11_000);
			});
		}
		expect(screen.getByTestId("ax-preview-error")).toBeInTheDocument();
		expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();
		expect(previewSwMocks.putPreviewDocResult).toHaveBeenCalledTimes(3);

		// User clicks "다시 열기" -> recovery starts fresh
		fireEvent.click(screen.getByRole("button", { name: "다시 열기" }));
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		const recoveredIframe = screen.getByTestId("ax-vibe-iframe");
		expect(recoveredIframe).toHaveAttribute("data-preview-state", "loading-frame");
		Object.defineProperty(recoveredIframe, "contentDocument", {
			configurable: true,
			value: { getElementById: (id: string) => (id === "lesson" ? {} : null) },
		});
		fireEvent.load(recoveredIframe);
		expect(recoveredIframe).toHaveAttribute("data-preview-state", "ready");
		expect(screen.queryByTestId("ax-preview-loading")).not.toBeInTheDocument();
	});

	it("retries on unreadable contentDocument (null) and resets retry count when user clicks reopen", async () => {
		render(
			<AxVibePreviewPanel
				files={[{ path: "work/vibe/err.html", name: "err.html", size: 10, scope: "vibe" as const, preview: "" }]}
				selectedPath="work/vibe/err.html"
				content="<h1>err</h1>"
				dirty={false}
				onSelectFile={() => {}}
				onContentChange={() => {}}
				onSave={async () => {}}
				onCreateHtml={async () => {}}
				onUploadFile={async () => {}}
				onDownloadFile={async () => {}}
				onDeleteFile={async () => {}}
				onRequestEditWithNaia={() => {}}
			/>,
		);

		// 3 unreadable (contentDocument === null) loads -> retries 2 times then fails
		for (let attempt = 1; attempt <= 3; attempt += 1) {
			await waitFor(() => {
				expect(previewSwMocks.putPreviewDocResult).toHaveBeenCalledTimes(attempt);
				expect(screen.getByTestId("ax-vibe-iframe")).toBeInTheDocument();
			});
			const iframe = screen.getByTestId("ax-vibe-iframe");
			Object.defineProperty(iframe, "contentDocument", {
				configurable: true,
				value: null,
			});
			fireEvent.load(iframe);
		}

		expect(await screen.findByTestId("ax-preview-error")).toBeInTheDocument();
		expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();

		// User clicks "다시 열기": retry counter must be reset so a single bad load still auto-retries
		fireEvent.click(screen.getByRole("button", { name: "다시 열기" }));
		await waitFor(() => {
			expect(previewSwMocks.putPreviewDocResult).toHaveBeenCalledTimes(4);
			expect(screen.getByTestId("ax-vibe-iframe")).toBeInTheDocument();
		});
		const afterReopen = screen.getByTestId("ax-vibe-iframe");
		Object.defineProperty(afterReopen, "contentDocument", {
			configurable: true,
			value: { getElementById: () => null },
		});
		fireEvent.load(afterReopen);

		// Should auto-retry (5th call) instead of immediately failing
		await waitFor(() => {
			expect(previewSwMocks.putPreviewDocResult).toHaveBeenCalledTimes(5);
			expect(screen.getByTestId("ax-vibe-iframe")).toBeInTheDocument();
		});
		const retriedIframe = screen.getByTestId("ax-vibe-iframe");
		Object.defineProperty(retriedIframe, "contentDocument", {
			configurable: true,
			value: { getElementById: (id: string) => (id === "lesson" ? {} : null) },
		});
		fireEvent.load(retriedIframe);
		expect(retriedIframe).toHaveAttribute("data-preview-state", "ready");
	});

	it("isolates stale handoff and load events and resets retry count on a new file request", async () => {
		const pending: Array<(v: PreviewHandoffStatus) => void> = [];
		previewSwMocks.putPreviewDocResult.mockImplementation(
			() =>
				new Promise<PreviewHandoffStatus>((resolve) => {
					pending.push(resolve);
				}),
		);

		const props = {
			files: [
				{ path: "work/vibe/a.html", name: "a.html", size: 10, scope: "vibe" as const, preview: "" },
				{ path: "work/vibe/b.html", name: "b.html", size: 10, scope: "vibe" as const, preview: "" },
			],
			content: "<h1>a</h1>",
			dirty: false,
			onSelectFile: () => {},
			onContentChange: () => {},
			onSave: async () => {},
			onCreateHtml: async () => {},
			onUploadFile: async () => {},
			onDownloadFile: async () => {},
			onDeleteFile: async () => {},
			onRequestEditWithNaia: () => {},
		};

		const { rerender } = render(
			<AxVibePreviewPanel {...props} selectedPath="work/vibe/a.html" />,
		);
		await waitFor(() => expect(pending).toHaveLength(1));

		// Resolve A, then fail A's frame load once (consuming 1 retry)
		await act(async () => {
			pending[0]({ ok: true });
		});
		const iframeA = await screen.findByTestId("ax-vibe-iframe");
		Object.defineProperty(iframeA, "contentDocument", {
			configurable: true,
			value: { getElementById: () => null },
		});
		fireEvent.load(iframeA);
		await waitFor(() => expect(pending).toHaveLength(2));

		// Switch to B while A's retry handoff is still in flight
		rerender(
			<AxVibePreviewPanel
				{...props}
				selectedPath="work/vibe/b.html"
				content="<h1>b</h1>"
			/>,
		);
		await waitFor(() => expect(pending).toHaveLength(3));
		// Old iframe URL must be cleared immediately while B is preparing
		expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();

		// Late ACK from A's stale retry must be ignored
		await act(async () => {
			pending[1]({ ok: true });
		});
		expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();

		// Resolve B -> B mounts fresh and gets its own full retry budget
		await act(async () => {
			pending[2]({ ok: true });
		});
		const iframeB = await screen.findByTestId("ax-vibe-iframe");
		Object.defineProperty(iframeB, "contentDocument", {
			configurable: true,
			value: { getElementById: (id: string) => (id === "lesson" ? {} : null) },
		});
		fireEvent.load(iframeB);
		expect(iframeB).toHaveAttribute("data-preview-state", "ready");
	});

	it("preserves the split-mode editor during preparing, error, and unsupported states", async () => {
		previewSwMocks.putPreviewDocResult.mockResolvedValue({
			ok: false,
			reason: "ack-timeout",
		});
		const onContentChange = vi.fn();
		render(
			<AxVibePreviewPanel
				files={[{ path: "work/vibe/split.html", name: "split.html", size: 10, scope: "vibe" as const, preview: "" }]}
				selectedPath="work/vibe/split.html"
				content="<h1>split</h1>"
				dirty={false}
				onSelectFile={() => {}}
				onContentChange={onContentChange}
				onSave={async () => {}}
				onCreateHtml={async () => {}}
				onUploadFile={async () => {}}
				onDownloadFile={async () => {}}
				onDeleteFile={async () => {}}
				onRequestEditWithNaia={() => {}}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "분할" }));
		expect(await screen.findByTestId("ax-preview-error")).toBeInTheDocument();
		const editor = screen.getByLabelText("웹 미리보기 코드 편집기");
		expect(editor).toBeInTheDocument();
		fireEvent.change(editor, { target: { value: "<h1>edited</h1>" } });
		expect(onContentChange).toHaveBeenCalledWith("<h1>edited</h1>");
	});

	it("re-navigates after worker replacement and requires fresh lesson load before ready", async () => {
		const changeFns: Array<() => void> = [];
		previewSwMocks.onPreviewWorkerChange.mockImplementation(
			(fn?: () => void) => {
				if (fn) changeFns.push(fn);
				return () => {};
			},
		);
		let resolveSecond!: (v: PreviewHandoffStatus) => void;
		previewSwMocks.putPreviewDocResult
			.mockResolvedValueOnce({ ok: true })
			.mockImplementationOnce(
				() =>
					new Promise<PreviewHandoffStatus>((resolve) => {
						resolveSecond = resolve;
					}),
			);

		render(
			<AxVibePreviewPanel
				files={[{ path: "work/vibe/swap2.html", name: "swap2.html", size: 10, scope: "vibe" as const, preview: "" }]}
				selectedPath="work/vibe/swap2.html"
				content="<h1>swap2</h1>"
				dirty={false}
				onSelectFile={() => {}}
				onContentChange={() => {}}
				onSave={async () => {}}
				onCreateHtml={async () => {}}
				onUploadFile={async () => {}}
				onDownloadFile={async () => {}}
				onDeleteFile={async () => {}}
				onRequestEditWithNaia={() => {}}
			/>,
		);

		const firstIframe = await screen.findByTestId("ax-vibe-iframe");
		Object.defineProperty(firstIframe, "contentDocument", {
			configurable: true,
			value: { getElementById: (id: string) => (id === "lesson" ? {} : null) },
		});
		fireEvent.load(firstIframe);
		expect(firstIframe).toHaveAttribute("data-preview-state", "ready");

		// Simulate worker replacement: old frame must unmount while re-delivering
		expect(changeFns.length).toBeGreaterThan(0);
		await act(async () => {
			for (const fn of changeFns) fn();
		});
		expect(await screen.findByTestId("ax-preview-loading")).toBeInTheDocument();
		expect(screen.queryByTestId("ax-vibe-iframe")).not.toBeInTheDocument();

		// Resolve second handoff -> new iframe mounts in loading-frame until onLoad
		await act(async () => {
			resolveSecond({ ok: true });
		});
		const secondIframe = await screen.findByTestId("ax-vibe-iframe");
		expect(secondIframe).not.toBe(firstIframe);
		expect(secondIframe).toHaveAttribute("data-preview-state", "loading-frame");
		Object.defineProperty(secondIframe, "contentDocument", {
			configurable: true,
			value: { getElementById: (id: string) => (id === "lesson" ? {} : null) },
		});
		fireEvent.load(secondIframe);
		expect(secondIframe).toHaveAttribute("data-preview-state", "ready");
	});

	it("builds /app/__ax_preview/<token> iframe src on /visual-agent/<slug> when BASE_URL is /", async () => {
		const prevPath = window.location.pathname;
		try {
			window.history.replaceState({}, "", "/visual-agent/qa3");
			expect(import.meta.env.BASE_URL).toBe("/");
			render(
				<AxVibePreviewPanel
					files={[
						{
							path: "work/vibe/visual-agent.html",
							name: "visual-agent.html",
							size: 20,
							scope: "vibe" as const,
							preview: "",
						},
					]}
					selectedPath="work/vibe/visual-agent.html"
					content="<h1>visual agent</h1>"
					dirty={false}
					onSelectFile={() => {}}
					onContentChange={() => {}}
					onSave={async () => {}}
					onCreateHtml={async () => {}}
					onUploadFile={async () => {}}
					onDownloadFile={async () => {}}
					onDeleteFile={async () => {}}
					onRequestEditWithNaia={() => {}}
				/>,
			);
			await waitFor(() => {
				const iframe = screen.getByTestId("ax-vibe-iframe");
				expect(iframe.getAttribute("src") ?? "").toMatch(
					/^\/app\/__ax_preview\/[A-Za-z0-9_-]+$/,
				);
			});
		} finally {
			window.history.replaceState({}, "", prevPath || "/");
		}
	});
});
