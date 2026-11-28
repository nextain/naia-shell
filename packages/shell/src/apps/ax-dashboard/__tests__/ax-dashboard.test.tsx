// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	type ToolHandler,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import { formatLocalDateTime, readAxDoc, readAxFileBytes, uploadAxFile, upsertScheduleItem } from "../ax-store";

class SpyBridge extends NoopContextBridge {
	contexts: AppContext[] = [];
	handlers = new Map<string, ToolHandler>();

	override pushContext(ctx: AppContext): void {
		this.contexts.push(ctx);
	}

	override onToolCall(toolName: string, handler: ToolHandler): () => void {
		this.handlers.set(toolName, handler);
		return () => {
			this.handlers.delete(toolName);
		};
	}
}

describe("AxDashboardApp UI", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;
	let bridge: SpyBridge;

	beforeEach(() => {
		vi.stubGlobal("BroadcastChannel", undefined);
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		bridge = new SpyBridge();
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("switches across 3 tabs, shows due reminder banner, and converts doc to sandboxed web preview", async () => {
		const now = new Date();
		await upsertScheduleItem(
			{
				title: "지금 알림 테스트 일정",
				kind: "schedule",
				start: formatLocalDateTime(now),
				reminderMinutesBefore: 5,
			},
			fs,
		);

		render(<AxDashboardApp naia={bridge} />);

		// Reminder banner appears for due schedule
		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});
		expect(screen.getByTestId("ax-due-badge")).toHaveTextContent("1");

		// Switch to Docs tab and verify welcome.md + AGENTS.md reflection + 1-click download + web conversion
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-doc-item-welcome.md")).toBeInTheDocument();
		});

		const createObjectURL = vi.fn(() => "blob:ax-ui-test");
		const revokeObjectURL = vi.fn();
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = createObjectURL;
		URL.revokeObjectURL = revokeObjectURL;
		const anchorClickSpy = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(() => {});
		try {
			fireEvent.click(screen.getByTestId("ax-doc-download-btn"));
			await waitFor(() => {
				expect(anchorClickSpy).toHaveBeenCalledTimes(1);
			});
			expect(createObjectURL).toHaveBeenCalledTimes(1);

			fireEvent.click(screen.getByTestId("ax-reflect-agents-btn"));
			await waitFor(() => {
				expect(screen.getByText("AGENTS.md 반영됨")).toBeInTheDocument();
			});

			// Convert doc to interactive web preview -> switches to Vibe tab with sandbox="allow-scripts"
			fireEvent.click(screen.getByTestId("ax-doc-to-web-btn"));
			await waitFor(() => {
				expect(screen.getByTestId("ax-vibe-panel")).toBeInTheDocument();
			});
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

			fireEvent.click(screen.getByTestId("ax-vibe-download-btn"));
			await waitFor(() => {
				expect(anchorClickSpy).toHaveBeenCalledTimes(2);
			});
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}

		// Verify Naia bridge context and tool registration
		expect(bridge.contexts.some((c) => c.type === "ax-dashboard")).toBe(true);
		expect(bridge.handlers.has("skill_ax_schedule_list")).toBe(true);
		expect(bridge.handlers.has("skill_ax_doc_write")).toBe(true);
	});

	it("opens Hangul originals read-only and clears their preview when a reload fails", async () => {
		const { URL: NodeURL } = await import("node:url");
		const original = new Uint8Array(readFileSync(new NodeURL("./fixtures/career-notice/career-notice-original.hwp", import.meta.url)));
		const { path } = await uploadAxFile("원본.hwp", original, "docs", undefined, fs);
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		fireEvent.click(await screen.findByTestId("ax-doc-item-원본.hwp"));
		await screen.findByRole("heading", { name: "지역 진로체험 프로그램 공지 (실습용)" });
		expect(screen.getByRole("cell", { name: "2026-12-07" })).toBeVisible();
		expect(screen.queryByRole("textbox", { name: "문서 편집기" })).toBeNull();
		expect(screen.queryByTestId("ax-doc-to-web-btn")).toBeNull();
		expect(screen.getByTestId("ax-doc-download-btn")).toBeEnabled();
		expect((await readAxFileBytes(path, fs))?.bytes).toEqual(original);

		await fs.writeBytes(`naia-adk/${path}`, new Uint8Array([1, 2, 3]));
		fireEvent.focus(window);
		expect(await screen.findByRole("alert")).toHaveTextContent("한글 파일 읽기 실패");
		expect(screen.queryByText("2026-12-07")).toBeNull();
	});

	it("does not apply an earlier document read over a newer selection", async () => {
		await uploadAxFile("first.md", "# 현재 문서", "docs", undefined, fs);
		await uploadAxFile("slow.md", "# 먼저 선택", "docs", undefined, fs);
		await uploadAxFile("fast.md", "# 마지막 선택", "docs", undefined, fs);
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		const slow = await screen.findByTestId("ax-doc-item-slow.md");
		const fast = await screen.findByTestId("ax-doc-item-fast.md");
		fireEvent.click(screen.getByTestId("ax-doc-item-first.md"));
		const editor = () => screen.getByRole("textbox", { name: "문서 편집기" });
		await waitFor(() => expect(editor()).toHaveValue("# 현재 문서"));
		const readText = fs.readText.bind(fs);
		let finishSlow: () => void = () => {};
		let finishRefresh: () => void = () => {};
		const slowRead = new Promise<void>((resolve) => { finishSlow = resolve; });
		const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
		let fastReads = 0;
		vi.spyOn(fs, "readText").mockImplementation(async (path) => {
			if (path.endsWith("/slow.md")) await slowRead;
			if (path.endsWith("/fast.md") && ++fastReads > 1) await refresh;
			return readText(path);
		});
		try {
			act(() => {
				fireEvent.click(slow);
				fireEvent.click(fast);
			});
			await waitFor(() => expect(editor()).toHaveValue("# 마지막 선택"));
			await act(async () => { finishSlow(); });
			expect(editor()).toHaveValue("# 마지막 선택");
		} finally {
			await act(async () => {
				finishSlow();
				finishRefresh();
			});
		}
	});

	it.each(["same", "other", "reselected"] as const)(
		"preserves a newer edit when an earlier save completes (%s document)",
		async (selection) => {
			const first = await uploadAxFile("승인본.md", "# 저장된 승인본", "docs", undefined, fs);
			const other = await uploadAxFile("別の文書.md", "# 다른 문서", "docs", undefined, fs);
			render(<AxDashboardApp naia={bridge} />);
			fireEvent.click(screen.getByTestId("ax-tab-docs"));
			const firstItem = await screen.findByTestId("ax-doc-item-승인본.md");
			const otherItem = screen.getByTestId("ax-doc-item-別の文書.md");
			const editor = () => screen.getByRole("textbox", { name: "문서 편집기" });
			fireEvent.click(firstItem);
			await waitFor(() => expect(editor()).toHaveValue("# 저장된 승인본"));

			const writeBytes = fs.writeBytes.bind(fs);
			let release!: () => void;
			const pending = new Promise<void>((resolve) => { release = resolve; });
			const write = vi.spyOn(fs, "writeBytes").mockImplementation(async (path, data) => {
				if (path === `naia-adk/${first.path}`) await pending;
				await writeBytes(path, data);
			});
			try {
				fireEvent.change(editor(), { target: { value: "# 저장 요청한 승인본" } });
				fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
				await waitFor(() => expect(write).toHaveBeenCalledWith(
					`naia-adk/${first.path}`, "# 저장 요청한 승인본",
				));
				expect(await readAxDoc(first.path, fs)).toBe("# 저장된 승인본");

				if (selection !== "same") {
					fireEvent.click(otherItem);
					await waitFor(() => expect(editor()).toHaveValue("# 다른 문서"));
				}
				if (selection === "reselected") {
					fireEvent.click(firstItem);
					await screen.findByRole("textbox", { name: "문서 편집기" });
				}
				fireEvent.change(editor(), { target: { value: "# 더 늦은 수정" } });

				await act(async () => { release(); });
				expect(await readAxDoc(first.path, fs)).toBe("# 저장 요청한 승인본");
				expect(await readAxDoc(other.path, fs)).toBe("# 다른 문서");
				expect(editor()).toHaveValue("# 더 늦은 수정");
				expect(screen.getByRole("button", { name: "저장 *" })).toBeEnabled();
			} finally {
				await act(async () => { release(); });
			}
		},
	);

	it("keeps a failed save editable and can retry after reselecting from an empty search", async () => {
		const document = await uploadAxFile("재시도.md", "# 저장됨", "docs", undefined, fs);
		await uploadAxFile("보관.md", "# 다른 문서", "docs", undefined, fs);
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		fireEvent.click(await screen.findByTestId("ax-doc-item-재시도.md"));
		const editor = await screen.findByRole("textbox", { name: "문서 편집기" });
		const search = screen.getByRole("searchbox");
		fireEvent.change(search, { target: { value: "일치하는 문서 없음" } });
		expect(await screen.findByText("에 문서가 없습니다.")).toBeVisible();
		fireEvent.change(search, { target: { value: "" } });
		await screen.findByTestId("ax-doc-item-재시도.md");

		vi.spyOn(fs, "writeBytes").mockRejectedValueOnce(new Error("시험 쓰기 실패"));
		fireEvent.change(editor, { target: { value: "# 다시 저장할 수정" } });
		fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
		expect(await screen.findByText(/문서 저장 실패.*시험 쓰기 실패/)).toBeVisible();
		expect(await readAxDoc(document.path, fs)).toBe("# 저장됨");
		fireEvent.click(screen.getByTestId("ax-doc-item-보관.md"));
		fireEvent.click(screen.getByTestId("ax-doc-item-재시도.md"));
		expect(await screen.findByRole("textbox", { name: "문서 편집기" })).toHaveValue("# 다시 저장할 수정");

		fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
		expect(await screen.findByRole("button", { name: "저장됨" })).toBeDisabled();
		expect(await readAxDoc(document.path, fs)).toBe("# 다시 저장할 수정");
	});

	it.each(["download", "preview"] as const)(
		"pins the loaded Markdown revision when %s is requested from a saved state",
		async (action) => {
			const original = "# Approved A";
			const later = "# Later B";
			const { path } = await uploadAxFile("審査.md", original, "docs", undefined, fs);
			render(<AxDashboardApp naia={bridge} />);
			fireEvent.click(screen.getByTestId("ax-tab-docs"));
			fireEvent.click(await screen.findByTestId("ax-doc-item-審査.md"));
			const editor = () => screen.getByRole("textbox", { name: "문서 편집기" });
			await waitFor(() => expect(editor()).toHaveValue(original));
			expect(screen.getByRole("button", { name: "저장됨" })).toBeDisabled();

			let releaseRead = () => {};
			const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
			let blockedRead = false;
			const pauseRead = async (key: string) => {
				if (!blockedRead && key.endsWith("/審査.md")) {
					blockedRead = true;
					await readGate;
				}
			};
			let releasePreviewWrite = () => {};
			const previewWriteGate = new Promise<void>((resolve) => { releasePreviewWrite = resolve; });
			let blockedPreviewWrite = false;
			const readText = fs.readText.bind(fs);
			const readBytes = fs.readBytes!.bind(fs);
			const writeBytes = fs.writeBytes.bind(fs);
			if (action === "preview") {
				vi.spyOn(fs, "readText").mockImplementation(async (key) => {
					await pauseRead(key);
					return readText(key);
				});
				vi.spyOn(fs, "writeBytes").mockImplementation(async (key, data) => {
					if (!blockedPreviewWrite && key.endsWith("/審査.html")) {
						blockedPreviewWrite = true;
						await previewWriteGate;
					}
					await writeBytes(key, data);
				});
			} else {
				vi.spyOn(fs, "readBytes").mockImplementation(async (key) => {
					await pauseRead(key);
					return readBytes(key);
				});
			}

			let downloaded: Blob | undefined;
			const OrigURL = URL;
			class BlobUrl extends OrigURL {
				static override createObjectURL(blob: Blob) {
					downloaded = blob;
					return "blob:clean-revision";
				}
				static override revokeObjectURL() {}
			}
			vi.stubGlobal("URL", BlobUrl);
			vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
			try {
				fireEvent.click(screen.getByTestId(action === "download" ? "ax-doc-download-btn" : "ax-doc-to-web-btn"));
				if (action === "preview") {
					await waitFor(() => expect(blockedRead || blockedPreviewWrite).toBe(true));
				}
				fireEvent.change(editor(), { target: { value: later } });
				fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
				if (action === "download" || blockedRead) {
					await waitFor(() => expect(screen.getByRole("button", { name: "저장됨" })).toBeDisabled());
					expect(await readAxDoc(path, fs)).toBe(later);
				}

				await act(async () => {
					releaseRead();
					releasePreviewWrite();
				});
				await waitFor(async () => {
					expect(await readAxDoc(path, fs)).toBe(later);
				});
				if (action === "preview") {
					await waitFor(async () => {
						const html = await readAxDoc("work/vibe/審査.html", fs);
						expect(html).not.toBeNull();
					});
					const html = await readAxDoc("work/vibe/審査.html", fs);
					expect(html?.match(/<title>(.*?)<\/title>/)?.[1]).toBe("Approved A");
				} else {
					await waitFor(() => expect(downloaded).toBeDefined());
					const text = await new Promise<string>((resolve, reject) => {
						const reader = new FileReader();
						reader.onload = () => resolve(String(reader.result));
						reader.onerror = () => reject(reader.error);
						reader.readAsText(downloaded!);
					});
					expect(text).toBe(original);
				}
			} finally {
				await act(async () => {
					releaseRead();
					releasePreviewWrite();
				});
			}
		},
	);

	it("downloads from storage while Markdown is loading and preserves binary bytes", async () => {
		const { URL: NodeURL } = await import("node:url");
		const originalHwp = new Uint8Array(
			readFileSync(new NodeURL("./fixtures/career-notice/career-notice-original.hwp", import.meta.url)),
		);
		await uploadAxFile("읽기중.md", "# 저장된 본문", "docs", undefined, fs);
		await uploadAxFile("원본.hwp", originalHwp, "docs", undefined, fs);

		const downloads: Blob[] = [];
		const OrigURL = URL;
		class BlobUrl extends OrigURL {
			static override createObjectURL(blob: Blob) {
				downloads.push(blob);
				return `blob:download-${downloads.length}`;
			}
			static override revokeObjectURL() {}
		}
		vi.stubGlobal("URL", BlobUrl);
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

		const readBlobBytes = (blob: Blob) =>
			new Promise<Uint8Array>((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
				reader.onerror = () => reject(reader.error);
				reader.readAsArrayBuffer(blob);
			});

		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		const loadingItem = await screen.findByTestId("ax-doc-item-읽기중.md");
		await waitFor(() =>
			expect(screen.queryByText("문서를 읽는 중입니다.")).not.toBeInTheDocument(),
		);

		const readText = fs.readText.bind(fs);
		let releaseLoad = () => {};
		const loadGate = new Promise<void>((resolve) => { releaseLoad = resolve; });
		let loadBlocked = false;
		vi.spyOn(fs, "readText").mockImplementation(async (key) => {
			if (!loadBlocked && key.endsWith("/읽기중.md")) {
				loadBlocked = true;
				await loadGate;
			}
			return readText(key);
		});
		try {
			fireEvent.click(loadingItem);
			await waitFor(() => expect(loadBlocked).toBe(true));
			expect(screen.getByText("문서를 읽는 중입니다.")).toBeVisible();

			fireEvent.click(screen.getByTestId("ax-doc-download-btn"));
			await waitFor(() => expect(downloads).toHaveLength(1));
			expect(new TextDecoder().decode(await readBlobBytes(downloads[0]))).toBe("# 저장된 본문");

			await act(async () => { releaseLoad(); });
			await waitFor(() =>
				expect(screen.getByRole("textbox", { name: "문서 편집기" })).toHaveValue("# 저장된 본문"),
			);

			fireEvent.click(screen.getByTestId("ax-doc-item-원본.hwp"));
			await screen.findByRole("heading", { name: "지역 진로체험 프로그램 공지 (실습용)" });
			fireEvent.click(screen.getByTestId("ax-doc-download-btn"));
			await waitFor(() => expect(downloads).toHaveLength(2));
			expect(await readBlobBytes(downloads[1])).toEqual(originalHwp);
		} finally {
			await act(async () => { releaseLoad(); });
		}
	});

	it("reports AX document tool errors through the app bridge", async () => {
		render(<AxDashboardApp naia={bridge} />);
		await screen.findByTestId("ax-tab-docs");
		const read = bridge.handlers.get("skill_ax_hwp_read");
		expect(read).toBeDefined();
		await expect(read?.({ path: "work/docs/없음.hwp" })).rejects.toThrow(/not found/i);
	});
});
