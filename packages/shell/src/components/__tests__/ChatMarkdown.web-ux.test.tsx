// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, writeBytesMock, notifyAxMock, isWebModeMock } = vi.hoisted(
	() => ({
		invokeMock: vi.fn(),
		writeBytesMock: vi.fn().mockResolvedValue(undefined),
		notifyAxMock: vi.fn(),
		isWebModeMock: vi.fn(() => true),
	}),
);

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => isWebModeMock(),
	};
});

vi.mock("../../lib/web-runtime/web-fs", () => ({
	getWebFs: () => ({
		writeBytes: writeBytesMock,
	}),
}));

vi.mock("../../apps/ax-dashboard/ax-store", () => ({
	notifyAxWorkspaceChanged: (...args: unknown[]) => notifyAxMock(...args),
}));

import {
	AX_OPEN_VIBE_EVENT,
	consumePendingAxVibePath,
} from "../../apps/ax-dashboard/ax-vibe-open";
import { WEB_WORKSPACE_OPEN_FILE_EVENT } from "../../apps/workspace/WebWorkspace";
import { useAppStore } from "../../stores/app";
import {
	ChatMarkdown,
	extractWebWorkspacePathFromHref,
} from "../ChatMarkdown";

describe("ChatMarkdown web UX fixes (Fix 1 & Fix 3)", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		writeBytesMock.mockReset().mockResolvedValue(undefined);
		notifyAxMock.mockReset();
		isWebModeMock.mockReturnValue(true);
		consumePendingAxVibePath();
		useAppStore.getState().setActiveApp("chat");
	});

	afterEach(() => {
		cleanup();
		consumePendingAxVibePath();
	});

	describe("extractWebWorkspacePathFromHref", () => {
		it("normalizes relative, root-relative, and naia.land / same-origin /work/* URLs", () => {
			expect(extractWebWorkspacePathFromHref("/work/vibe/foo.html")).toBe(
				"work/vibe/foo.html",
			);
			expect(extractWebWorkspacePathFromHref("work/vibe/foo.html")).toBe(
				"work/vibe/foo.html",
			);
			expect(extractWebWorkspacePathFromHref("/work/docs/bar.md")).toBe(
				"work/docs/bar.md",
			);
			expect(extractWebWorkspacePathFromHref("work/docs/bar.md")).toBe(
				"work/docs/bar.md",
			);
			expect(extractWebWorkspacePathFromHref("/work/foo.md")).toBe(
				"work/foo.md",
			);
			expect(
				extractWebWorkspacePathFromHref(
					"https://www.naia.land/work/vibe/seraphina.html",
				),
			).toBe("work/vibe/seraphina.html");
			expect(
				extractWebWorkspacePathFromHref(
					"https://dev.naia.land/work/vibe/seraphina.html?v=1#top",
				),
			).toBe("work/vibe/seraphina.html");
			expect(
				extractWebWorkspacePathFromHref(
					`${window.location.origin}/work/vibe/local.html`,
				),
			).toBe("work/vibe/local.html");
		});

		it("rejects path traversal and unrelated external URLs", () => {
			expect(extractWebWorkspacePathFromHref("/work/../secret.txt")).toBeNull();
			expect(
				extractWebWorkspacePathFromHref("/work/vibe/../../etc/passwd"),
			).toBeNull();
			expect(
				extractWebWorkspacePathFromHref(
					"https://www.naia.land/work/vibe/%2e%2e/secret.html",
				),
			).toBeNull();
			expect(
				extractWebWorkspacePathFromHref("https://example.com/work/vibe/a.html"),
			).toBeNull();
			expect(extractWebWorkspacePathFromHref("/other/path.html")).toBeNull();
		});
	});

	it("Fix 1: intercepts /work/vibe/*.html markdown link and opens AxVibeHost via ax-dashboard", () => {
		const events: string[] = [];
		const onOpenVibe = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) events.push(detail.path);
		};
		window.addEventListener(AX_OPEN_VIBE_EVENT, onOpenVibe);
		try {
			render(
				<ChatMarkdown>{"[미리보기](/work/vibe/seraphina.html)"}</ChatMarkdown>,
			);
			const link = screen.getByRole("link", { name: "미리보기" });
			const clickEvent = new MouseEvent("click", {
				bubbles: true,
				cancelable: true,
			});
			link.dispatchEvent(clickEvent);

			expect(clickEvent.defaultPrevented).toBe(true);
			expect(useAppStore.getState().activeApp).toBe("ax-dashboard");
			expect(events).toEqual(["work/vibe/seraphina.html"]);
			expect(consumePendingAxVibePath()).toBe("work/vibe/seraphina.html");
		} finally {
			window.removeEventListener(AX_OPEN_VIBE_EVENT, onOpenVibe);
		}
	});

	it("Fix 1: intercepts non-HTML /work/docs/*.md link and opens it in web workspace", () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"[노트](/work/docs/plan.md)"}</ChatMarkdown>);
			const link = screen.getByRole("link", { name: "노트" });
			const clickEvent = new MouseEvent("click", {
				bubbles: true,
				cancelable: true,
			});
			link.dispatchEvent(clickEvent);

			expect(clickEvent.defaultPrevented).toBe(true);
			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(opened).toEqual(["opfs://naia-adk/work/docs/plan.md"]);
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("Fix 1: preserves target=_blank rel=noopener noreferrer on external links", () => {
		render(<ChatMarkdown>{"[외부](https://example.com/docs)"}</ChatMarkdown>);
		const link = screen.getByRole("link", { name: "외부" });
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toContain("noopener");
		expect(link.getAttribute("rel")).toContain("noreferrer");
	});

	it("Fix 1: recognizes plain-text /work/vibe/*.html paths and opens AxVibeHost", () => {
		render(<ChatMarkdown>{"생성 완료: /work/vibe/landing.html"}</ChatMarkdown>);
		const btn = screen.getByRole("button", { name: "/work/vibe/landing.html" });
		fireEvent.click(btn);
		expect(useAppStore.getState().activeApp).toBe("ax-dashboard");
		expect(consumePendingAxVibePath()).toBe("work/vibe/landing.html");
	});

	it("Fix 3: openCodeInWorkspace writes HTML to OPFS work/vibe and opens web workspace without write_temp_text", async () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(
				<ChatMarkdown>{"```html\n<h1>Hello</h1>\n```"}</ChatMarkdown>,
			);
			const btn = screen.getByRole("button", { name: /워크스페이스에서 열기/ });
			fireEvent.click(btn);

			await waitFor(() => {
				expect(writeBytesMock).toHaveBeenCalledTimes(1);
			});
			expect(invokeMock).not.toHaveBeenCalledWith(
				"write_temp_text",
				expect.anything(),
			);
			const [writtenPath, writtenContent] = writeBytesMock.mock.calls[0] as [
				string,
				string,
			];
			expect(writtenPath).toMatch(/^naia-adk\/work\/vibe\/naia-code-\d+\.html$/);
			expect(writtenContent).toContain("<h1>Hello</h1>");
			expect(notifyAxMock).toHaveBeenCalledWith(
				expect.objectContaining({ scope: "vibe" }),
			);
			expect(opened).toEqual([`opfs://${writtenPath}`]);
			expect(useAppStore.getState().activeApp).toBe("workspace");
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("Fix 3: openCodeInWorkspace writes non-HTML code to OPFS work/docs and opens web workspace", async () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(
				<ChatMarkdown>{"```ts\nexport const x = 1;\n```"}</ChatMarkdown>,
			);
			const btn = screen.getByRole("button", { name: /워크스페이스에서 열기/ });
			fireEvent.click(btn);

			await waitFor(() => {
				expect(writeBytesMock).toHaveBeenCalledTimes(1);
			});
			const [writtenPath] = writeBytesMock.mock.calls[0] as [string, string];
			expect(writtenPath).toMatch(/^naia-adk\/work\/docs\/naia-code-\d+\.ts$/);
			expect(notifyAxMock).toHaveBeenCalledWith(
				expect.objectContaining({ scope: "docs" }),
			);
			expect(opened).toEqual([`opfs://${writtenPath}`]);
			expect(useAppStore.getState().activeApp).toBe("workspace");
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});
});
