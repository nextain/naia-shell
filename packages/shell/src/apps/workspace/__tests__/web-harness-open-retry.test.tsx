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

function mockSeededReads() {
	mockInvoke.mockImplementation((cmd: string) => {
		if (cmd === "workspace_file_size") return Promise.resolve(64);
		if (cmd === "workspace_read_file") return Promise.resolve(SEEDED_BODY);
		return Promise.resolve("");
	});
}

function mockMissingReads() {
	const error = new DOMException(
		"A requested file or directory could not be found at the time an operation was processed.",
		"NotFoundError",
	);
	mockInvoke.mockImplementation((cmd: string) => {
		if (cmd === "workspace_file_size") return Promise.resolve(64);
		if (cmd === "workspace_read_file") return Promise.reject(error);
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
		const reads = mockInvoke.mock.calls.filter(
			([cmd]) => cmd === "workspace_read_file",
		);
		expect(reads).toHaveLength(2);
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
		await new Promise((resolve) => setTimeout(resolve, 50));

		const reads = mockInvoke.mock.calls.filter(
			([cmd]) => cmd === "workspace_read_file",
		);
		expect(reads).toHaveLength(1);
		expect(screen.getByText(/파일을 열 수 없습니다/)).toBeInTheDocument();
	});
});
