// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { isWebModeMock, openWebWorkspaceFileMock } = vi.hoisted(() => ({
	isWebModeMock: vi.fn(() => true),
	openWebWorkspaceFileMock: vi.fn(),
}));

vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => isWebModeMock(),
	};
});

vi.mock("../../apps/workspace/WebWorkspace", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../apps/workspace/WebWorkspace")>();
	return {
		...actual,
		openWebWorkspaceFile: (...args: unknown[]) =>
			openWebWorkspaceFileMock(...args),
	};
});

import { useAppStore } from "../../stores/app";
import { ChatMarkdown } from "../ChatMarkdown";

describe("ChatMarkdown local file link blocking & safe handling", () => {
	let writeTextMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		isWebModeMock.mockReturnValue(true);
		openWebWorkspaceFileMock.mockReset();
		useAppStore.getState().setActiveApp("chat");
		writeTextMock = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: writeTextMock },
			configurable: true,
			writable: true,
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it.each([
		["file:// Windows path", "[보고서](file:///D:/work/report.md)", "file:///D:/work/report.md"],
		["file:// POSIX path", "[노트](file:///Users/dev/notes.txt)", "file:///Users/dev/notes.txt"],
		["Windows forward-slash drive path", "[문서](D:/work/test.md)", "D:/work/test.md"],
		["Windows backslash drive path", "[문서](C:\\Users\\dev\\todo.md)", "C:\\Users\\dev\\todo.md"],
		["Unix absolute path", "[설정](/etc/passwd)", "/etc/passwd"],
		["Unix user path", "[코드](/Users/dev/app.ts)", "/Users/dev/app.ts"],
		["Relative dot-slash path", "[리드미](./README.md)", "./README.md"],
		["Relative parent path", "[상위](../secret.txt)", "../secret.txt"],
		["Bare filename relative path", "[파일](notes.md)", "notes.md"],
	])(
		"blocks %s from rendering a navigable <a href> and copies path safely on click",
		async (_label, markdown, expectedPath) => {
			const { container } = render(<ChatMarkdown>{markdown}</ChatMarkdown>);

			// Must NEVER emit <a href=""> or any navigable <a> for unopenable local paths
			expect(container.querySelector("a")).toBeNull();

			const btn = screen.getByRole("button");
			expect(btn.getAttribute("type")).toBe("button");
			expect(btn.getAttribute("title")).toContain(expectedPath);

			const clickEvent = new MouseEvent("click", {
				bubbles: true,
				cancelable: true,
			});
			const stopSpy = vi.spyOn(clickEvent, "stopPropagation");
			btn.dispatchEvent(clickEvent);

			expect(clickEvent.defaultPrevented).toBe(true);
			expect(stopSpy).toHaveBeenCalled();

			await waitFor(() => {
				expect(writeTextMock).toHaveBeenCalledWith(expectedPath);
			});
		},
	);

	it("blocks dangerous schemes (javascript:, data:, vbscript:) without rendering <a> or copy button", () => {
		const dangerous = [
			"[xss](javascript:alert(1))",
			"[xss-case](JavaScript:alert(1))",
			"[xss-tab](java\tscript:alert(1))",
			"[data-link](data:text/html,<script>alert(1)</script>)",
			"[vbs](vbscript:msgbox(1))",
		];
		for (const md of dangerous) {
			cleanup();
			const { container } = render(<ChatMarkdown>{md}</ChatMarkdown>);
			expect(container.querySelector("a")).toBeNull();
			expect(container.querySelector("button")).toBeNull();
		}
	});

	it("preserves external http(s)/mailto links, # anchors, and web workspace /work/* links", () => {
		const { container } = render(
			<ChatMarkdown>
				{
					"[HTTP](http://example.com/a) · [HTTPS](https://example.com/b) · [Mail](mailto:support@example.com) · [Anchor](#sec-1) · [Work](/work/vibe/app.html)"
				}
			</ChatMarkdown>,
		);

		const httpLink = screen.getByRole("link", { name: "HTTP" });
		expect(httpLink.getAttribute("href")).toBe("http://example.com/a");
		expect(httpLink.getAttribute("target")).toBe("_blank");
		expect(httpLink.getAttribute("rel")).toContain("noopener");

		const httpsLink = screen.getByRole("link", { name: "HTTPS" });
		expect(httpsLink.getAttribute("href")).toBe("https://example.com/b");
		expect(httpsLink.getAttribute("target")).toBe("_blank");
		expect(httpsLink.getAttribute("rel")).toContain("noreferrer");

		const mailLink = screen.getByRole("link", { name: "Mail" });
		expect(mailLink.getAttribute("href")).toBe("mailto:support@example.com");
		expect(mailLink.getAttribute("target")).toBe("_blank");
		expect(mailLink.getAttribute("rel")).toContain("noopener");

		const anchorLink = screen.getByRole("link", { name: "Anchor" });
		expect(anchorLink.getAttribute("href")).toBe("#sec-1");
		expect(anchorLink.getAttribute("target")).toBeNull();

		const workLink = screen.getByRole("link", { name: "Work" });
		fireEvent.click(workLink);
		expect(openWebWorkspaceFileMock).toHaveBeenCalledWith(
			"naia-adk/work/vibe/app.html",
		);
		expect(container.querySelector("button")).toBeNull();
	});

	it("does not throw when navigator.clipboard is missing or rejects", () => {
		Object.defineProperty(navigator, "clipboard", {
			value: undefined,
			configurable: true,
			writable: true,
		});
		render(<ChatMarkdown>{"[로컬](file:///D:/work/a.txt)"}</ChatMarkdown>);
		const btn = screen.getByRole("button");
		expect(() => fireEvent.click(btn)).not.toThrow();
	});
});
