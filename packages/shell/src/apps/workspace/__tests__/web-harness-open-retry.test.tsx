// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mocks ────────────────────────────────────────────────────────────────────

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => mockInvoke(...args),
	convertFileSrc: (path: string) => `asset://${path}`,
}));

vi.mock("../../../lib/logger", () => ({
	Logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Mock CodeMirror — not available in jsdom
vi.mock("@codemirror/view", () => {
	class EditorView {
		destroy() {}
		state = {
			doc: {
				toString: () => "",
				lines: 1,
				line: () => ({ from: 0, length: 0 }),
			},
		};
		dispatch() {}
		focus() {}
		static lineWrapping = {};
		static updateListener = { of: () => ({}) };
		static scrollIntoView = (anchor: number) => ({ anchor });
	}
	return {
		EditorView,
		keymap: { of: () => ({}) },
		lineNumbers: () => ({}),
	};
});
vi.mock("@codemirror/state", () => ({
	EditorState: { create: () => ({}), readOnly: { of: () => ({}) } },
	Transaction: { addToHistory: { of: () => ({}) } },
}));
vi.mock("@codemirror/commands", () => ({
	defaultKeymap: [],
	history: () => ({}),
	historyKeymap: [],
}));
vi.mock("@codemirror/theme-one-dark", () => ({ oneDark: {} }));
vi.mock("@codemirror/lang-markdown", () => ({ markdown: () => ({}) }));

// Mock react-pdf — pdf.js requires canvas/worker not available in jsdom
vi.mock("react-pdf", () => {
	function Document({ children }: { children?: React.ReactNode }) {
		return <div data-testid="pdf-document">{children}</div>;
	}
	function Page({ pageNumber }: { pageNumber: number }) {
		return <div data-testid={`pdf-page-${pageNumber}`}>PDF Page</div>;
	}
	return { Document, Page, pdfjs: { GlobalWorkerOptions: { workerSrc: "" } } };
});
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

// Mock mermaid — rendering requires DOM APIs not available in jsdom
vi.mock("mermaid", () => ({
	default: { initialize: vi.fn(), render: vi.fn() },
}));

// ─── Subject ──────────────────────────────────────────────────────────────────

import { Editor } from "../Editor";
import { setLocale } from "../../../lib/i18n";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../../lib/web-runtime/web-adk-status";

const AGENTS_PATH = "opfs://naia-adk/AGENTS.md";
const SEEDED_BODY = "# Harness Retry Probe\n\nhello harness open retry\n";
const missingFile = new DOMException(
	"A requested file or directory could not be found at the time an operation was processed.",
	"NotFoundError",
);

function mockSeededReads() {
	mockInvoke.mockImplementation((cmd: string) => {
		if (cmd === "workspace_file_size")
			return Promise.resolve(SEEDED_BODY.length);
		if (cmd === "workspace_read_file") return Promise.resolve(SEEDED_BODY);
		return Promise.resolve("");
	});
}

function mockMissingReads() {
	mockInvoke.mockImplementation((cmd: string) => {
		if (cmd === "workspace_file_size" || cmd === "workspace_read_file")
			return Promise.reject(missingFile);
		return Promise.resolve("");
	});
}

beforeEach(async () => {
	resetWebAdkStatusForTests();
	mockInvoke.mockReset();
	vi.stubEnv("MODE", "web");
	vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
	await setLocale("ko");
});

afterEach(() => {
	cleanup();
	vi.unstubAllEnvs();
});

describe("web harness open retry (install finishes after open)", () => {
	it("reloads the open file when the workspace install reaches ready", async () => {
		setWebAdkStatus({ phase: "installing", done: 97, total: 116 });
		mockMissingReads();
		render(<Editor filePath={AGENTS_PATH} />);

		// Seed has not written AGENTS.md yet: the editor shows the open failure.
		await waitFor(() =>
			expect(screen.getByText(/파일을 열 수 없습니다/)).toBeInTheDocument(),
		);

		// Install completes (seed writes AGENTS.md afterwards).
		mockSeededReads();
		await act(async () => {
			setWebAdkStatus({ phase: "ready" });
		});

		// The seeded body appears without clicking Retry.
		await waitFor(() =>
			expect(screen.getByText("hello harness open retry")).toBeInTheDocument(),
		);
		expect(
			screen.queryByText(/파일을 열 수 없습니다/),
		).not.toBeInTheDocument();
	});

	it("keeps the proper error when the file is still missing after ready", async () => {
		setWebAdkStatus({ phase: "installing", done: 97, total: 116 });
		mockMissingReads();
		render(<Editor filePath={AGENTS_PATH} />);
		await waitFor(() =>
			expect(screen.getByText(/파일을 열 수 없습니다/)).toBeInTheDocument(),
		);

		await act(async () => {
			setWebAdkStatus({ phase: "ready" });
		});

		// Still missing: the error stays, and the editor does not poll in a loop.
		await waitFor(() =>
			expect(screen.getByText(/파일을 열 수 없습니다/)).toBeInTheDocument(),
		);
		const sizeChecks = mockInvoke.mock.calls.filter(
			([cmd]) => cmd === "workspace_file_size",
		);
		expect(sizeChecks).toHaveLength(2);
		expect(mockInvoke).not.toHaveBeenCalledWith("workspace_read_file", {
			path: AGENTS_PATH,
		});
	});

	it("does not retry a file first opened after the workspace is ready", async () => {
		setWebAdkStatus({ phase: "ready" });
		mockMissingReads();
		render(<Editor filePath={AGENTS_PATH} />);

		await act(async () => {});
		expect(screen.getByText(/NotFoundError/)).toBeInTheDocument();
		expect(mockInvoke.mock.calls).toEqual([
			["workspace_file_size", { path: AGENTS_PATH }],
		]);
	});

	it("checks the Markdown size limit when the initially missing file arrives", async () => {
		setWebAdkStatus({ phase: "installing" });
		mockMissingReads();
		render(<Editor filePath={AGENTS_PATH} />);
		expect(await screen.findByText(/NotFoundError/)).toBeInTheDocument();

		mockInvoke.mockImplementation((cmd: string) =>
			Promise.resolve(cmd === "workspace_file_size" ? 5 * 1024 * 1024 + 1 : SEEDED_BODY),
		);
		await act(async () => {
			setWebAdkStatus({ phase: "ready" });
		});

		expect(screen.getByText(/5 MiB/)).toBeInTheDocument();
		expect(mockInvoke).not.toHaveBeenCalledWith("workspace_read_file", {
			path: AGENTS_PATH,
		});
	});

	it("recovers when a pre-ready size check rejects after the phase changes", async () => {
		setWebAdkStatus({ phase: "installing" });
		let rejectSizeCheck!: (error: DOMException) => void;
		mockInvoke.mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					rejectSizeCheck = reject;
				}),
		);
		render(<Editor filePath={AGENTS_PATH} />);

		mockSeededReads();
		await act(async () => {
			setWebAdkStatus({ phase: "ready" });
			rejectSizeCheck(missingFile);
		});

		expect(await screen.findByText("hello harness open retry")).toBeInTheDocument();
		expect(mockInvoke).toHaveBeenCalledWith("workspace_read_file", {
			path: AGENTS_PATH,
		});
	});

	it("keeps the current file when the formerly missing file finishes retrying", async () => {
		setWebAdkStatus({ phase: "installing" });
		mockMissingReads();
		const { rerender } = render(<Editor filePath={AGENTS_PATH} />);
		expect(await screen.findByText(/NotFoundError/)).toBeInTheDocument();

		let finishRetry!: (text: string) => void;
		const retryRead = new Promise<string>((resolve) => {
			finishRetry = resolve;
		});
		const nextBody = "# A different file";
		mockInvoke.mockImplementation((cmd: string, { path }: { path: string }) => {
			if (cmd === "workspace_file_size") return Promise.resolve(64);
			return path === AGENTS_PATH ? retryRead : Promise.resolve(nextBody);
		});
		await act(async () => {
			setWebAdkStatus({ phase: "ready" });
		});
		expect(mockInvoke).toHaveBeenCalledWith("workspace_read_file", {
			path: AGENTS_PATH,
		});

		rerender(<Editor filePath="opfs://naia-adk/README.md" />);
		expect(await screen.findByText("A different file")).toBeInTheDocument();
		await act(async () => {
			finishRetry(SEEDED_BODY);
		});

		expect(screen.getByText("A different file")).toBeInTheDocument();
		expect(screen.queryByText("hello harness open retry")).not.toBeInTheDocument();
	});

	it("does not auto-retry outside web mode (native regression guard)", async () => {
		vi.stubEnv("MODE", "desktop");
		setWebAdkStatus({ phase: "installing", done: 97, total: 116 });
		mockMissingReads();
		render(<Editor filePath={AGENTS_PATH} />);
		await waitFor(() =>
			expect(screen.getByText(/파일을 열 수 없습니다/)).toBeInTheDocument(),
		);

		await act(async () => {
			setWebAdkStatus({ phase: "ready" });
		});
		expect(mockInvoke.mock.calls).toEqual([
			["workspace_file_size", { path: AGENTS_PATH }],
		]);
		expect(screen.getByText(/파일을 열 수 없습니다/)).toBeInTheDocument();
	});
});
