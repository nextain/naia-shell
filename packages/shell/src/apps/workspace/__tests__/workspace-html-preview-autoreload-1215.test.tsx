// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceHtmlPreview } from "../WorkspaceHtmlPreview";

vi.mock("../../ax-dashboard/ax-store", async (importOriginal) => {
	const mod =
		await importOriginal<typeof import("../../ax-dashboard/ax-store")>();
	return { ...mod, readAxDoc: vi.fn() };
});

import { readAxDoc } from "../../ax-dashboard/ax-store";

const mockedReadAxDoc = vi.mocked(readAxDoc);

describe("WorkspaceHtmlPreview auto reload 1215", () => {
	let storeText: string;

	beforeEach(() => {
		storeText = "<h1>v1</h1>";
		mockedReadAxDoc.mockImplementation(async () => storeText);
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("hides the duplicate sidebar and offers manual reload", async () => {
		render(
			<WorkspaceHtmlPreview path="opfs://naia-adk/work/vibe/app.html" />,
		);
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-panel")).toBeInTheDocument();
		});
		expect(
			document.querySelector(
				'[data-testid="web-workspace-html-preview"] aside.ax-sidebar',
			),
		).toBeNull();
		expect(screen.queryByTestId("ax-vibe-sidebar-toggle")).toBeNull();
		expect(screen.getByTestId("ax-vibe-reload-btn")).toBeInTheDocument();
	});

	it("auto refreshes on workspace change events when clean", async () => {
		render(
			<WorkspaceHtmlPreview path="opfs://naia-adk/work/vibe/app.html" />,
		);
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-iframe")).toBeInTheDocument();
		});
		storeText = "<h1>v2 auto</h1>";
		window.dispatchEvent(new Event("web-workspace-changed"));
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			const srcdoc = iframe.getAttribute("srcdoc") ?? "";
			expect(srcdoc).toContain("v2 auto");
		});
	});

	it("protects user edits from auto reload but manual reload applies store", async () => {
		render(
			<WorkspaceHtmlPreview path="opfs://naia-adk/work/vibe/app.html" />,
		);
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-iframe")).toBeInTheDocument();
		});
		fireEvent.click(screen.getByText("코드 편집"));
		const textarea = document.querySelector(
			"textarea.ax-editor-textarea",
		) as HTMLTextAreaElement | null;
		expect(textarea).not.toBeNull();
		fireEvent.change(textarea!, { target: { value: "<h1>edited</h1>" } });
		storeText = "<h1>v2 blocked</h1>";
		window.dispatchEvent(new Event("naia-workspace-changed"));
		await new Promise((resolve) => setTimeout(resolve, 100));
		fireEvent.click(screen.getByText("미리보기"));
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			const srcdoc = iframe.getAttribute("srcdoc") ?? "";
			expect(srcdoc).toContain("edited");
			expect(srcdoc).not.toContain("v2 blocked");
		});
		fireEvent.click(screen.getByTestId("ax-vibe-reload-btn"));
		await waitFor(() => {
			const iframe = screen.getByTestId("ax-vibe-iframe");
			const srcdoc = iframe.getAttribute("srcdoc") ?? "";
			expect(srcdoc).toContain("v2 blocked");
		});
	});
});
