// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	detectVibeLanguage,
	getVibeLanguageExtension,
} from "../AxVibeCodeEditor";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";

afterEach(() => {
	cleanup();
});

function renderPanel(options: {
	name: string;
	content: string;
	onContentChange?: (v: string) => void;
}) {
	const path = `work/vibe/${options.name}`;
	const onContentChange = options.onContentChange ?? vi.fn();
	render(
		<AxVibePreviewPanel
			files={[
				{
					path,
					name: options.name,
					size: options.content.length,
					scope: "vibe",
					preview: "",
				},
			]}
			selectedPath={path}
			content={options.content}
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
	return { onContentChange };
}

describe("AxVibePreviewPanel code editor & format integration", () => {
	it.each([
		["index.html", "html"],
		["styles.css", "css"],
		["script.js", "javascript"],
		["data.json", "json"],
		["notes.md", "markdown"],
	])(
		"renders ax-vibe-code-editor with data-language=%s in code and split modes",
		(fileName, expectedLang) => {
			renderPanel({ name: fileName, content: "hello" });

			fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
			const codeEditor = screen.getByTestId("ax-vibe-code-editor");
			expect(codeEditor).toBeInTheDocument();
			expect(codeEditor).toHaveAttribute("data-language", expectedLang);

			fireEvent.click(screen.getByRole("button", { name: "분할" }));
			const splitEditor = screen.getByTestId("ax-vibe-code-editor");
			expect(splitEditor).toBeInTheDocument();
			expect(splitEditor).toHaveAttribute("data-language", expectedLang);
		},
	);

	it("formats minified HTML when clicking 코드 정렬 button and enables/disables button by mode & file type", () => {
		const onContentChange = vi.fn();
		const minifiedHtml =
			"<!DOCTYPE html><html><head><title>T</title></head><body><div><p>Hi</p></div></body></html>";

		renderPanel({
			name: "minified.html",
			content: minifiedHtml,
			onContentChange,
		});

		const formatBtn = screen.getByTestId("ax-vibe-format-btn");
		// Disabled in preview mode
		expect(formatBtn).toBeDisabled();

		// Enabled in code mode
		fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
		expect(formatBtn).not.toBeDisabled();

		fireEvent.click(formatBtn);
		expect(onContentChange).toHaveBeenCalledTimes(1);
		const formatted = onContentChange.mock.calls[0]?.[0] as string;
		expect(formatted).toContain("\n");
		expect(formatted).toContain("  <head>");
		expect(formatted).toContain("    <p>Hi</p>");
	});

	it("disables 코드 정렬 button for non-formattable files such as markdown", () => {
		renderPanel({ name: "notes.md", content: "# Hello" });
		fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
		const formatBtn = screen.getByTestId("ax-vibe-format-btn");
		expect(formatBtn).toBeDisabled();
	});

	it("triggers format on Shift+Alt+F and resolves CodeMirror language extensions for supported files", () => {
		const onContentChange = vi.fn();
		renderPanel({
			name: "short.html",
			content: "<div><p>hi</p></div>",
			onContentChange,
		});
		fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
		const editor = screen.getByLabelText("웹 미리보기 코드 편집기");
		fireEvent.keyDown(editor, { key: "F", shiftKey: true, altKey: true });
		expect(onContentChange).toHaveBeenCalledTimes(1);
		expect(onContentChange.mock.calls[0]?.[0]).toContain("\n");

		for (const file of [
			"a.html",
			"a.xml",
			"a.svg",
			"a.css",
			"a.js",
			"a.tsx",
			"a.json",
			"a.md",
			"a.py",
			"a.yaml",
			"a.sh",
		]) {
			expect(getVibeLanguageExtension(file)).not.toBeNull();
		}
		expect(getVibeLanguageExtension("plain.txt")).toBeNull();
		expect(detectVibeLanguage("plain.txt")).toBe("plaintext");
	});
});
