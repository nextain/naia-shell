// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { setLocale } from "../../../lib/i18n";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AxVibeCodeEditor,
	detectVibeLanguage,
	getVibeLanguageExtension,
} from "../AxVibeCodeEditor";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";

beforeEach(() => setLocale("ko"));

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

	it("mounts real CodeMirror 6 editor, syncs external value, and fires Shift+Alt+F / Ctrl+S shortcuts", () => {
		const origUserAgent = Object.getOwnPropertyDescriptor(
			window.navigator,
			"userAgent",
		);
		const origGetClientRects = Range.prototype.getClientRects;
		const origGetBoundingClientRect = Range.prototype.getBoundingClientRect;

		Object.defineProperty(window.navigator, "userAgent", {
			value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0",
			configurable: true,
		});
		Range.prototype.getClientRects = (() =>
			({
				length: 0,
				item: () => null,
				[Symbol.iterator]: function* () {},
			}) as unknown as DOMRectList) as typeof Range.prototype.getClientRects;
		Range.prototype.getBoundingClientRect = (() =>
			({
				x: 0,
				y: 0,
				width: 0,
				height: 0,
				top: 0,
				right: 0,
				bottom: 0,
				left: 0,
				toJSON: () => ({}),
			}) as DOMRect) as typeof Range.prototype.getBoundingClientRect;

		try {
			const onChange = vi.fn();
			const onFormat = vi.fn();
			const onSave = vi.fn();

			const { container, rerender } = render(
				<AxVibeCodeEditor
					filePath="work/vibe/app.js"
					value="const x = 1;"
					onChange={onChange}
					onFormat={onFormat}
					onSave={onSave}
				/>,
			);

			const wrapper = screen.getByTestId("ax-vibe-code-editor");
			expect(wrapper).toHaveAttribute("data-language", "javascript");
			expect(container.querySelector("textarea")).toBeNull();

			const cmEditor = container.querySelector(".cm-editor");
			const cmContent = container.querySelector(".cm-content");
			expect(cmEditor).not.toBeNull();
			expect(cmContent).not.toBeNull();
			expect(cmContent?.textContent).toContain("const x = 1;");

			// External value sync must update CM doc without firing onChange
			rerender(
				<AxVibeCodeEditor
					filePath="work/vibe/app.js"
					value="const y = 2;"
					onChange={onChange}
					onFormat={onFormat}
					onSave={onSave}
				/>,
			);
			expect(cmContent?.textContent).toContain("const y = 2;");
			expect(onChange).not.toHaveBeenCalled();

			// CodeMirror keymap: Shift-Alt-f and Ctrl-s
			fireEvent.keyDown(cmContent as Element, {
				key: "f",
				code: "KeyF",
				shiftKey: true,
				altKey: true,
			});
			expect(onFormat).toHaveBeenCalledTimes(1);

			fireEvent.keyDown(cmContent as Element, {
				key: "s",
				code: "KeyS",
				ctrlKey: true,
			});
			expect(onSave).toHaveBeenCalledTimes(1);
		} finally {
			if (origUserAgent) {
				Object.defineProperty(window.navigator, "userAgent", origUserAgent);
			}
			Range.prototype.getClientRects = origGetClientRects;
			Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
		}
	});
});
