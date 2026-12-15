// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, notifyAxMock, isWebModeMock, clipboardWriteMock } =
	vi.hoisted(() => ({
		invokeMock: vi.fn(),
		notifyAxMock: vi.fn(),
		isWebModeMock: vi.fn(() => true),
		clipboardWriteMock: vi.fn().mockResolvedValue(undefined),
	}));

const bridgeStore = vi.hoisted(() => ({
	files: new Map<string, string>(),
}));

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
		isLocalBridgeWebFsActive: () => true,
		getWebFs: () => ({
			exists: (path: string) =>
				Promise.resolve(bridgeStore.files.has(path)),
			readText: (path: string) =>
				Promise.resolve(bridgeStore.files.get(path) ?? null),
			writeBytes: (path: string, data: string | Uint8Array) => {
				const text =
					typeof data === "string"
						? data
						: new TextDecoder().decode(data);
				bridgeStore.files.set(path, text);
				return Promise.resolve();
			},
		}),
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

import { WEB_WORKSPACE_OPEN_FILE_EVENT } from "../../apps/workspace/WebWorkspace";
import { useAppStore } from "../../stores/app";
import {
	ChatMarkdown,
	extractBridgeWorkspaceRelPath,
} from "../ChatMarkdown";

describe("ChatMarkdown bridge mode (PC workspace)", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		notifyAxMock.mockReset();
		clipboardWriteMock.mockClear().mockResolvedValue(undefined);
		isWebModeMock.mockReturnValue(true);
		bridgeStore.files.clear();
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: clipboardWriteMock },
			configurable: true,
		});
		useAppStore.getState().setActiveApp("chat");
	});

	afterEach(() => {
		cleanup();
	});

	describe("extractBridgeWorkspaceRelPath", () => {
		it("keeps workspace-relative paths without the OPFS alias rewrite", () => {
			expect(extractBridgeWorkspaceRelPath("./foo.ts")).toBe("foo.ts");
			expect(extractBridgeWorkspaceRelPath("sub/bar.md")).toBe("sub/bar.md");
			expect(extractBridgeWorkspaceRelPath("docs/보고.hwp")).toBe(
				"docs/보고.hwp",
			);
			expect(extractBridgeWorkspaceRelPath("vibe/app.html")).toBe(
				"vibe/app.html",
			);
			expect(extractBridgeWorkspaceRelPath("/work/vibe/a.html")).toBe(
				"work/vibe/a.html",
			);
		});

		it("rejects external local paths that must stay clipboard-only", () => {
			expect(extractBridgeWorkspaceRelPath("file:///D:/x.md")).toBeNull();
			expect(extractBridgeWorkspaceRelPath("D:/work/x.md")).toBeNull();
			expect(extractBridgeWorkspaceRelPath("../secret.md")).toBeNull();
			expect(extractBridgeWorkspaceRelPath("work\\docs\\evil.md")).toBeNull();
			expect(extractBridgeWorkspaceRelPath("")).toBeNull();
		});
	});

	it("opens inline docs/* path without rewriting to work/docs/*", async () => {
		bridgeStore.files.set("docs/보고.hwp", "binary-stub");
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"문서: `docs/보고.hwp`"}</ChatMarkdown>);
			fireEvent.click(
				screen.getByRole("button", { name: "docs/보고.hwp" }),
			);
			await waitFor(() => {
				expect(opened).toEqual(["opfs://naia-adk/docs/보고.hwp"]);
			});
			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(clipboardWriteMock).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("opens markdown link hrefs against the PC root without alias rewrite", async () => {
		bridgeStore.files.set("docs/plan.md", "# plan");
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"[계획](docs/plan.md)"}</ChatMarkdown>);
			const link = screen.getByRole("link", { name: "계획" });
			link.dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true }),
			);
			await waitFor(() => {
				expect(opened).toEqual(["opfs://naia-adk/docs/plan.md"]);
			});
			expect(useAppStore.getState().activeApp).toBe("workspace");
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("opens plain-text /work/* paths in bridge mode", async () => {
		bridgeStore.files.set("work/vibe/landing.html", "<h1>hi</h1>");
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(
				<ChatMarkdown>{"생성 완료: /work/vibe/landing.html"}</ChatMarkdown>,
			);
			fireEvent.click(
				screen.getByRole("button", { name: "/work/vibe/landing.html" }),
			);
			await waitFor(() => {
				expect(opened).toEqual(["opfs://naia-adk/work/vibe/landing.html"]);
			});
			expect(useAppStore.getState().activeApp).toBe("workspace");
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("copies unresolvable bridge paths to clipboard without navigation", async () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		const before = window.location.href;
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"생성 완료: /work/vibe/missing.html"}</ChatMarkdown>);
			fireEvent.click(
				screen.getByRole("button", { name: "/work/vibe/missing.html" }),
			);
			await waitFor(() => {
				expect(clipboardWriteMock).toHaveBeenCalledWith(
					"/work/vibe/missing.html",
				);
			});
			expect(opened).toEqual([]);
			expect(window.location.href).toBe(before);
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("keeps file:// links as clipboard-only buttons in bridge mode", async () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"[덤프](file:///D:/dump/x.md)"}</ChatMarkdown>);
			fireEvent.click(screen.getByRole("button", { name: "덤프" }));
			await waitFor(() => {
				expect(clipboardWriteMock).toHaveBeenCalled();
			});
			expect(opened).toEqual([]);
			expect(useAppStore.getState().activeApp).toBe("chat");
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("writes fenced code to the bridge workspace root without naia-adk/ prefix", async () => {
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			render(<ChatMarkdown>{"```ts\nexport const x = 1;\n```"}</ChatMarkdown>);
			fireEvent.click(
				screen.getByRole("button", { name: /워크스페이스에서 열기/ }),
			);
			await waitFor(() => {
				expect(
					[...bridgeStore.files.keys()].some((key) =>
						key.match(/^work\/docs\/naia-code-\d+\.ts$/),
					),
				).toBe(true);
			});
			for (const key of bridgeStore.files.keys()) {
				expect(key.startsWith("naia-adk/")).toBe(false);
			}
			expect(opened).toEqual([
				expect.stringMatching(/^opfs:\/\/naia-adk\/work\/docs\/naia-code-\d+\.ts$/),
			]);
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});
});
