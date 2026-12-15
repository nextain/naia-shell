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

vi.mock("../../lib/web-runtime/web-fs", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-fs")>();
	return {
		...actual,
		getWebFs: () => ({ writeBytes: writeBytesMock }),
	};
});

vi.mock("../../apps/ax-dashboard/ax-store", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../apps/ax-dashboard/ax-store")>();
	return {
		...actual,
		notifyAxWorkspaceChanged: (...args: unknown[]) => notifyAxMock(...args),
	};
});

import { consumePendingAxVibePath } from "../../apps/ax-dashboard/ax-vibe-open";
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

		it("normalizes /workspace/vibe/, vibe/, /workspace/docs/, and docs/ aliases to work/* while rejecting traversal", () => {
			expect(
				extractWebWorkspacePathFromHref(
					"/workspace/vibe/fieldtrip-dashboard.html",
				),
			).toBe("work/vibe/fieldtrip-dashboard.html");
			expect(
				extractWebWorkspacePathFromHref("vibe/fieldtrip-dashboard.html"),
			).toBe("work/vibe/fieldtrip-dashboard.html");
			expect(
				extractWebWorkspacePathFromHref("/workspace/docs/최종_예산안.xlsx"),
			).toBe("work/docs/최종_예산안.xlsx");
			expect(extractWebWorkspacePathFromHref("docs/공고.hwp")).toBe(
				"work/docs/공고.hwp",
			);
			expect(
				extractWebWorkspacePathFromHref(
					"https://www.naia.land/workspace/vibe/fieldtrip-dashboard.html",
				),
			).toBe("work/vibe/fieldtrip-dashboard.html");
			expect(
				extractWebWorkspacePathFromHref("/workspace/vibe/../secret.html"),
			).toBeNull();
			expect(
				extractWebWorkspacePathFromHref("/workspace/docs/../../etc/passwd"),
			).toBeNull();
			expect(extractWebWorkspacePathFromHref("vibe/../secret.html")).toBeNull();
			expect(extractWebWorkspacePathFromHref("/etc/passwd")).toBeNull();
		});
	});

	it("Fix 1 (w420e): intercepts /work/vibe/*.html markdown link and opens directly in web workspace Explorer", () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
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
			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(opened).toEqual(["opfs://naia-adk/work/vibe/seraphina.html"]);
			expect(consumePendingAxVibePath()).toBeNull();
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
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

	it("Fix 1 (w420e): recognizes plain-text /work/vibe/*.html paths and opens in web workspace Explorer", () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"생성 완료: /work/vibe/landing.html"}</ChatMarkdown>);
			const btn = screen.getByRole("button", { name: "/work/vibe/landing.html" });
			fireEvent.click(btn);
			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(opened).toEqual(["opfs://naia-adk/work/vibe/landing.html"]);
			expect(consumePendingAxVibePath()).toBeNull();
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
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

	describe("inline code workspace file path click", () => {
		it("opens Korean .hwpx, /workspace/ .xlsx, projects/ .md, and spaced paths in workspace viewer", () => {
			const cases: Array<{ raw: string; expectedOpfs: string }> = [
				{
					raw: "work/02_학부모회_독서토론동아리_운영계획서_초안.hwpx",
					expectedOpfs:
						"opfs://naia-adk/work/02_학부모회_독서토론동아리_운영계획서_초안.hwpx",
				},
				{
					raw: "/workspace/work/docs/01_학교내부_견적서_및_예산산출내역.xlsx",
					expectedOpfs:
						"opfs://naia-adk/work/docs/01_학교내부_견적서_및_예산산출내역.xlsx",
				},
				{
					raw: "projects/gongmo-rules-note.md",
					expectedOpfs: "opfs://naia-adk/projects/gongmo-rules-note.md",
				},
				{
					raw: "work/docs/2026 학부모회 운영 계획서.docx",
					expectedOpfs:
						"opfs://naia-adk/work/docs/2026 학부모회 운영 계획서.docx",
				},
				{
					raw: "ax/schedule.json",
					expectedOpfs: "opfs://naia-adk/ax/schedule.json",
				},
			];

			for (const { raw, expectedOpfs } of cases) {
				cleanup();
				useAppStore.getState().setActiveApp("chat");
				const opened: string[] = [];
				const onOpenWs = (e: Event) => {
					const detail = (e as CustomEvent<{ path?: string }>).detail;
					if (detail?.path) opened.push(detail.path);
				};
				window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
				try {
					render(<ChatMarkdown>{`생성된 파일: \`${raw}\``}</ChatMarkdown>);
					const btn = screen.getByRole("button", { name: raw });
					expect(btn.getAttribute("title")).toBe("파일 탐색기에서 열기");
					expect(btn.querySelector("code")).not.toBeNull();
					fireEvent.click(btn);
					expect(opened).toEqual([expectedOpfs]);
					expect(useAppStore.getState().activeApp).toBe("workspace");
				} finally {
					window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
				}
			}
		});

		it("opens .html inline code path directly in workspace Explorer", () => {
			const opened: string[] = [];
			const onOpenWs = (e: Event) => {
				const detail = (e as CustomEvent<{ path?: string }>).detail;
				if (detail?.path) opened.push(detail.path);
			};
			window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
			try {
				render(
					<ChatMarkdown>{"대시보드: `work/vibe/dashboard.html`"}</ChatMarkdown>,
				);
				const btn = screen.getByRole("button", {
					name: "work/vibe/dashboard.html",
				});
				expect(btn.getAttribute("title")).toBe("파일 탐색기에서 열기");
				fireEvent.click(btn);
				expect(useAppStore.getState().activeApp).toBe("workspace");
				expect(opened).toEqual(["opfs://naia-adk/work/vibe/dashboard.html"]);
				expect(consumePendingAxVibePath()).toBeNull();
			} finally {
				window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
			}
		});

		it("blocks path traversal, backslashes, sensitive files, and non-workspace inline code", () => {
			const blocked = [
				"work/../secret.md",
				"/workspace/work/../../etc/passwd",
				"/workspace/vibe/../secret.html",
				"vibe/../../etc/passwd",
				"docs/../secret.xlsx",
				"/etc/passwd",
				"work\\docs\\evil.md",
				"AGENTS.md",
				"/workspace/AGENTS.md",
				"npm run build",
				"work/docs/",
			];
			for (const raw of blocked) {
				cleanup();
				const { container } = render(
					<ChatMarkdown>{`경로: \`${raw}\``}</ChatMarkdown>,
				);
				expect(screen.queryByRole("button", { name: raw })).toBeNull();
				expect(container.querySelector("code")?.textContent).toBe(raw);
			}
		});

		it("normalizes /workspace/vibe/ and vibe/ inline code and plain-text paths to work/vibe/* in workspace Explorer", () => {
			for (const raw of [
				"/workspace/vibe/fieldtrip-dashboard.html",
				"vibe/fieldtrip-dashboard.html",
			]) {
				cleanup();
				consumePendingAxVibePath();
				useAppStore.getState().setActiveApp("chat");
				const opened: string[] = [];
				const onOpenWs = (e: Event) => {
					const detail = (e as CustomEvent<{ path?: string }>).detail;
					if (detail?.path) opened.push(detail.path);
				};
				window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
				try {
					render(<ChatMarkdown>{`대시보드: \`${raw}\``}</ChatMarkdown>);
					const btn = screen.getByRole("button", { name: raw });
					fireEvent.click(btn);
					expect(useAppStore.getState().activeApp).toBe("workspace");
					expect(opened).toEqual([
						"opfs://naia-adk/work/vibe/fieldtrip-dashboard.html",
					]);
					expect(consumePendingAxVibePath()).toBeNull();
				} finally {
					window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
				}
			}

			cleanup();
			consumePendingAxVibePath();
			useAppStore.getState().setActiveApp("chat");
			const plainOpened: string[] = [];
			const onOpenWsPlain = (e: Event) => {
				const detail = (e as CustomEvent<{ path?: string }>).detail;
				if (detail?.path) plainOpened.push(detail.path);
			};
			window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWsPlain);
			try {
				render(
					<ChatMarkdown>
						{"생성 완료: /workspace/vibe/fieldtrip-dashboard.html"}
					</ChatMarkdown>,
				);
				const plainBtn = screen.getByRole("button", {
					name: "/workspace/vibe/fieldtrip-dashboard.html",
				});
				fireEvent.click(plainBtn);
				expect(useAppStore.getState().activeApp).toBe("workspace");
				expect(plainOpened).toEqual([
					"opfs://naia-adk/work/vibe/fieldtrip-dashboard.html",
				]);
				expect(consumePendingAxVibePath()).toBeNull();
			} finally {
				window.removeEventListener(
					WEB_WORKSPACE_OPEN_FILE_EVENT,
					onOpenWsPlain,
				);
			}
		});

		it("normalizes /workspace/docs/ and docs/ inline code paths to work/docs/* in workspace viewer", () => {
			const cases = [
				{
					raw: "/workspace/docs/최종_예산안.xlsx",
					expectedOpfs: "opfs://naia-adk/work/docs/최종_예산안.xlsx",
				},
				{
					raw: "docs/공고.hwp",
					expectedOpfs: "opfs://naia-adk/work/docs/공고.hwp",
				},
			];
			for (const { raw, expectedOpfs } of cases) {
				cleanup();
				useAppStore.getState().setActiveApp("chat");
				const opened: string[] = [];
				const onOpenWs = (e: Event) => {
					const detail = (e as CustomEvent<{ path?: string }>).detail;
					if (detail?.path) opened.push(detail.path);
				};
				window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
				try {
					render(<ChatMarkdown>{`문서: \`${raw}\``}</ChatMarkdown>);
					const btn = screen.getByRole("button", { name: raw });
					fireEvent.click(btn);
					expect(opened).toEqual([expectedOpfs]);
					expect(useAppStore.getState().activeApp).toBe("workspace");
				} finally {
					window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
				}
			}
		});
	});
});
