// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";
import { PREVIEW_CSP } from "../preview-csp";

const TRICKY_LESSON_HTML =
	'<!-- <head><title>fake</title></head> --><!doctype html><html><head data-caption="a > b"><title>견적서</title></head><body><main><h1>명함 500매</h1></main></body></html>';

function renderPanel(content: string) {
	return render(
		<AxVibePreviewPanel
			files={[
				{
					path: "work/vibe/lesson.html",
					name: "lesson.html",
					scope: "vibe",
					size: content.length,
					preview: "",
				},
			]}
			selectedPath="work/vibe/lesson.html"
			content={content}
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
}

describe("AxVibePreviewPanel fallback CSP head placement", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("places the CSP meta in the parsed head for desktop srcdoc preview", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel(TRICKY_LESSON_HTML);
		const iframe = screen.getByTestId("ax-vibe-iframe");
		const srcdoc = iframe.getAttribute("srcdoc");
		expect(srcdoc).not.toBeNull();
		const doc = new DOMParser().parseFromString(srcdoc ?? "", "text/html");
		const meta = doc.head.querySelector(
			'meta[http-equiv="Content-Security-Policy"]',
		);
		expect(meta?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc.head.getAttribute("data-caption")).toBe("a > b");
		expect(doc.title).toBe("견적서");
		expect(doc.body.querySelector("h1")?.textContent).toBe("명함 500매");
	});

	it("places the CSP meta in the parsed head for dev blob preview", async () => {
		const capturedBlobs: Blob[] = [];
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
			if (blob instanceof Blob) capturedBlobs.push(blob);
			return "blob:ax-dev-preview-test";
		});
		URL.revokeObjectURL = vi.fn();
		try {
			renderPanel(TRICKY_LESSON_HTML);
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe).toHaveAttribute("src", "blob:ax-dev-preview-test");
			expect(capturedBlobs).toHaveLength(1);
			const blobHtml = await capturedBlobs[0].text();
			const doc = new DOMParser().parseFromString(blobHtml, "text/html");
			const meta = doc.head.querySelector(
				'meta[http-equiv="Content-Security-Policy"]',
			);
			expect(meta?.getAttribute("content")).toBe(PREVIEW_CSP);
			expect(doc.head.getAttribute("data-caption")).toBe("a > b");
			expect(doc.title).toBe("견적서");
			expect(doc.body.querySelector("h1")?.textContent).toBe("명함 500매");
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}
	});
});
