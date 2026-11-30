// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "../Editor";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../../../lib/i18n", () => ({
	t: (key: string) => key,
	tKo: (key: string) => key,
}));

vi.mock("../../../lib/logger", () => ({
	Logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	},
}));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	mockInvoke.mockReset();
	for (const frame of document.querySelectorAll(
		'iframe[data-naia-print-frame="true"]',
	)) {
		frame.remove();
	}
});

describe("Explorer Markdown Viewer isolated print", () => {
	it("prints rendered Markdown inside an isolated hidden iframe without calling window.print()", async () => {
		const markdownSample = [
			"# Quarterly Report",
			"",
			"| Metric | Value |",
			"| --- | --- |",
			"| Revenue | $1M |",
			"",
			"```ts",
			"const answer = 42;",
			"```",
		].join("\n");

		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "workspace_read_file") {
				return Promise.resolve(markdownSample);
			}
			return Promise.resolve();
		});

		const windowPrintSpy = vi
			.spyOn(window, "print")
			.mockImplementation(() => {});

		const iframePrintCalls: Array<{ html: string; frame: HTMLIFrameElement }> =
			[];
		const origCreateElement = document.createElement.bind(document);
		vi.spyOn(document, "createElement").mockImplementation(((
			tagName: string,
			options?: ElementCreationOptions,
		) => {
			const el = origCreateElement(tagName, options);
			if (tagName.toLowerCase() === "iframe") {
				const frame = el as HTMLIFrameElement;
				const origAppend = document.body.appendChild.bind(document.body);
				// Ensure contentWindow.print is spyable once mounted
				vi.spyOn(document.body, "appendChild").mockImplementationOnce(
					<T extends Node>(node: T): T => {
						const result = origAppend(node);
						if ((node as Node) === frame && frame.contentWindow) {
							vi.spyOn(frame.contentWindow, "print").mockImplementation(() => {
								iframePrintCalls.push({
									html: frame.contentDocument?.documentElement?.outerHTML ?? "",
									frame,
								});
							});
						}
						return result;
					},
				);
			}
			return el;
		}) as typeof document.createElement);

		render(<Editor filePath="/work/report.md" workspaceRoot="/work" />);

		await waitFor(() => {
			expect(
				screen.getByRole("heading", { name: "Quarterly Report" }),
			).toBeInTheDocument();
		});

		const printBtn = screen.getByTitle("g1b.editorPrint");
		fireEvent.click(printBtn);

		expect(windowPrintSpy).not.toHaveBeenCalled();
		expect(iframePrintCalls).toHaveLength(1);

		const [{ html, frame }] = iframePrintCalls;
		expect(frame.getAttribute("data-naia-print-frame")).toBe("true");
		expect(html).toContain("Quarterly Report");
		expect(html).toContain("Revenue");
		expect(html).toContain("const answer = 42;");
		expect(html).toMatch(/@page\s*\{/);
		expect(html).toMatch(/background:\s*#fff(?:fff)?\s*!important/i);
		expect(html).toMatch(/background-image:\s*none\s*!important/i);
		expect(html).not.toContain("avatar-canvas-layer");
		expect(html).not.toContain("app-bar");

		// Cleanup after afterprint
		frame.contentWindow?.dispatchEvent(new Event("afterprint"));
		expect(
			document.querySelector('iframe[data-naia-print-frame="true"]'),
		).toBeNull();
	});
});

describe("Explorer scrollbar theme styling", () => {
	it("defines thin (6px / scrollbar-width: thin) theme-matched scrollbar rules for Explorer containers", () => {
		const testDir = dirname(fileURLToPath(import.meta.url));
		const globalCss = readFileSync(
			resolve(testDir, "../../../styles/global.css"),
			"utf8",
		);

		// Firefox thin scrollbar + transparent track on Explorer containers
		expect(globalCss).toMatch(
			/\.web-workspace-tree[\s\S]*?\.workspace-editor__preview[\s\S]*?\{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:[^;]*transparent;/,
		);

		// WebKit/Chromium 6px thin scrollbar on Explorer containers
		expect(globalCss).toMatch(
			/\.web-workspace-tree::-webkit-scrollbar[\s\S]*?\.workspace-editor__preview::-webkit-scrollbar[\s\S]*?\{[^}]*width:\s*6px;[^}]*height:\s*6px;/,
		);

		// Transparent track + subtle translucent thumb + hover state
		expect(globalCss).toMatch(
			/\.web-workspace-tree::-webkit-scrollbar-track[\s\S]*?\{[^}]*background:\s*transparent;/,
		);
		expect(globalCss).toMatch(
			/\.web-workspace-tree::-webkit-scrollbar-thumb[\s\S]*?\{[^}]*border-radius:\s*999px;/,
		);
		expect(globalCss).toMatch(
			/\.web-workspace-tree::-webkit-scrollbar-thumb:hover[\s\S]*?\{[^}]*background:/,
		);
	});
});
