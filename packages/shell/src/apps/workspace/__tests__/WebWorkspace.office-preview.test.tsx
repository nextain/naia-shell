// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../../lib/i18n";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { createHwpxFromMarkdown } from "../../ax-dashboard/ax-hwp";
import {
	buildPptxFromSlides,
	buildXlsxFromSheets,
} from "../../ax-dashboard/ax-office";

const binaryFilesByPath = new Map<string, Uint8Array>();

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async (cmd: string, args?: { path?: string }) => {
		if (cmd === "workspace_read_file" && args?.path) {
			const bytes = binaryFilesByPath.get(args.path);
			if (bytes) {
				// Simulate naive UTF-8 text decode of binary bytes (the bug we prevent)
				return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
			}
		}
		if (cmd === "workspace_read_file_bytes" && args?.path) {
			const bytes = binaryFilesByPath.get(args.path);
			if (bytes) return Array.from(bytes);
		}
		return "";
	}),
}));

vi.mock("../../../lib/kiosk-demo/flag", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../../lib/kiosk-demo/flag")>();
	return {
		...actual,
		isKioskDemo: () => false,
	};
});

const READY_ADK_STATUS = { phase: "ready" as const, message: "" };
vi.mock("../../../lib/web-runtime/web-adk-status", () => ({
	getWebAdkStatus: () => READY_ADK_STATUS,
	subscribeWebAdkStatus: () => () => {},
}));

vi.mock("../WebVivariTerminalPanel", () => ({
	WebVivariTerminalPanel: () => null,
}));

import WebWorkspace from "../WebWorkspace";

interface MockFileNode {
	kind: "file";
	name: string;
	content: Uint8Array;
	getFile: () => Promise<File>;
}

interface MockDirNode {
	kind: "directory";
	name: string;
	children: Map<string, MockDirNode | MockFileNode>;
	values: () => AsyncIterableIterator<MockDirNode | MockFileNode>;
	entries: () => AsyncIterableIterator<[string, MockDirNode | MockFileNode]>;
	isSameEntry: (other: unknown) => Promise<boolean>;
	getDirectoryHandle: (
		name: string,
		opts?: { create?: boolean },
	) => Promise<MockDirNode>;
	getFileHandle: (name: string) => Promise<MockFileNode>;
}

function makeBinaryFileNode(name: string, bytes: Uint8Array): MockFileNode {
	return {
		kind: "file",
		name,
		content: bytes,
		async getFile() {
			const copy = bytes.slice();
			const file = new File([copy], name);
			Object.defineProperty(file, "arrayBuffer", {
				configurable: true,
				value: async () => copy.buffer.slice(0),
			});
			return file;
		},
	};
}

function makeDirNode(name: string): MockDirNode {
	const children = new Map<string, MockDirNode | MockFileNode>();
	const dir: MockDirNode = {
		kind: "directory",
		name,
		children,
		async *values() {
			for (const entry of children.values()) {
				yield entry;
			}
		},
		async *entries() {
			for (const entry of children.entries()) {
				yield entry;
			}
		},
		async isSameEntry(other: unknown) {
			return other === dir;
		},
		async getDirectoryHandle(childName: string, opts?: { create?: boolean }) {
			const hit = children.get(childName);
			if (hit && hit.kind === "directory") return hit;
			if (opts?.create) {
				const created = makeDirNode(childName);
				children.set(childName, created);
				return created;
			}
			throw new DOMException("Not found", "NotFoundError");
		},
		async getFileHandle(childName: string) {
			const hit = children.get(childName);
			if (hit && hit.kind === "file") return hit;
			throw new DOMException("Not found", "NotFoundError");
		},
	};
	return dir;
}

function buildMinimalDocxBytes(heading: string, body: string): Uint8Array {
	const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>${heading}</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>${body}</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;
	return zipSync({
		"[Content_Types].xml": strToU8(
			'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
		),
		"word/document.xml": strToU8(documentXml),
	});
}

describe("WebWorkspace binary office document preview", () => {
	const originalStorage = navigator.storage;

	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		binaryFilesByPath.clear();
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(false);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		vi.restoreAllMocks();
	});

	function setupOpfsWithFiles(files: Record<string, Uint8Array>) {
		const opfsRoot = makeDirNode("");
		const naiaAdk = makeDirNode("naia-adk");
		const work = makeDirNode("work");
		for (const [name, bytes] of Object.entries(files)) {
			work.children.set(name, makeBinaryFileNode(name, bytes));
			binaryFilesByPath.set(`/naia-adk/work/${name}`, bytes);
		}
		naiaAdk.children.set("work", work);
		opfsRoot.children.set("naia-adk", naiaAdk);

		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: vi.fn().mockResolvedValue(opfsRoot),
			},
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: vi.fn((_name: string, cb: () => unknown) =>
					Promise.resolve(cb()),
				),
			},
		});
	}

	async function expandWorkFolder() {
		const workSummary = await screen.findByText("work", { selector: "summary" });
		const workDetails = workSummary.closest("details")!;
		workDetails.open = true;
		fireEvent(workDetails, new Event("toggle"));
	}

	it("renders parsed readable preview for .xlsx without raw PK binary garbage and keeps download working", async () => {
		const xlsxBytes = buildXlsxFromSheets([
			{
				name: "매출현황",
				rows: [
					["항목", "금액"],
					["클라우드", 1200],
				],
			},
		]);
		expect(xlsxBytes[0]).toBe(0x50);
		expect(xlsxBytes[1]).toBe(0x4b);
		setupOpfsWithFiles({ "SALES.XLSX": xlsxBytes });

		render(<WebWorkspace />);
		await expandWorkFolder();

		const fileBtn = await screen.findByRole("button", { name: /SALES\.XLSX/ });
		fireEvent.click(fileBtn);

		const viewer = await screen.findByTestId("web-workspace-viewer");
		await waitFor(() => {
			expect(viewer.textContent).toContain("매출현황");
			expect(viewer.textContent).toContain("클라우드");
			expect(viewer.textContent).toContain("1200");
		});

		expect(
			screen.getByTestId("web-workspace-office-badge").textContent,
		).toContain("오피스 문서 미리보기");
		expect(viewer.textContent).not.toContain("[Content_Types].xml");
		expect(viewer.textContent).not.toContain("xl/workbook.xml");
		expect(viewer.textContent).not.toContain("\uFFFD");

		// Verify download button delivers original binary bytes
		let capturedBlob: Blob | null = null;
		const createObjectUrlSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockImplementation((blob: Blob | MediaSource) => {
				capturedBlob = blob as Blob;
				return "blob:office-download";
			});
		const revokeSpy = vi
			.spyOn(URL, "revokeObjectURL")
			.mockImplementation(() => {});
		const clickSpy = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(() => {});

		fireEvent.click(
			screen.getByRole("button", { name: t("webExplorer.download") }),
		);
		await waitFor(() => {
			expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
			expect(clickSpy).toHaveBeenCalledTimes(1);
		});
		expect(capturedBlob).not.toBeNull();
		const downloadedBytes = new Uint8Array(await capturedBlob!.arrayBuffer());
		expect(Array.from(downloadedBytes)).toEqual(Array.from(xlsxBytes));
		revokeSpy.mockRestore();
	});

	it("renders parsed readable preview for .hwpx without raw PK binary garbage", async () => {
		const { bytes: hwpxBytes } = createHwpxFromMarkdown(
			"# 분기 보고서\n\n오피스 미리보기 본문입니다.\n",
		);
		expect(hwpxBytes[0]).toBe(0x50);
		expect(hwpxBytes[1]).toBe(0x4b);
		setupOpfsWithFiles({ "report.hwpx": hwpxBytes });

		render(<WebWorkspace />);
		await expandWorkFolder();

		const fileBtn = await screen.findByRole("button", { name: /report\.hwpx/ });
		fireEvent.click(fileBtn);

		const viewer = await screen.findByTestId("web-workspace-viewer");
		await waitFor(() => {
			expect(viewer.textContent).toContain("분기 보고서");
			expect(viewer.textContent).toContain("오피스 미리보기 본문입니다.");
		});

		expect(
			screen.getByTestId("web-workspace-office-badge").textContent,
		).toContain("오피스 문서 미리보기");
		expect(viewer.textContent).not.toContain("[Content_Types].xml");
		expect(viewer.textContent).not.toContain("Contents/section0.xml");
		expect(viewer.textContent).not.toContain("\uFFFD");
	});

	it("renders parsed readable preview for .docx and .pptx without raw PK binary garbage", async () => {
		const docxBytes = buildMinimalDocxBytes(
			"계약서 요약",
			"납품 기한은 12월 15일입니다.",
		);
		const pptxBytes = buildPptxFromSlides([
			{
				title: "제품 로드맵",
				bullets: ["오피스 미리보기 지원"],
				notes: "발표 메모",
			},
		]);
		setupOpfsWithFiles({
			"contract.docx": docxBytes,
			"roadmap.pptx": pptxBytes,
		});

		render(<WebWorkspace />);
		await expandWorkFolder();

		fireEvent.click(
			await screen.findByRole("button", { name: /contract\.docx/ }),
		);
		const viewer = await screen.findByTestId("web-workspace-viewer");
		await waitFor(() => {
			expect(viewer.textContent).toContain("계약서 요약");
			expect(viewer.textContent).toContain("납품 기한은 12월 15일입니다.");
		});
		expect(viewer.textContent).not.toContain("[Content_Types].xml");
		expect(viewer.textContent).not.toContain("\uFFFD");

		// Narrow screens make the preview the active view. Return to the file list first.
		fireEvent.click(screen.getByTestId("web-workspace-tree-toggle"));
		await expandWorkFolder();
		fireEvent.click(
			await screen.findByRole("button", { name: /roadmap\.pptx/ }),
		);
		await waitFor(() => {
			expect(viewer.textContent).toContain("제품 로드맵");
			expect(viewer.textContent).toContain("오피스 미리보기 지원");
		});
		expect(viewer.textContent).not.toContain("[Content_Types].xml");
		expect(viewer.textContent).not.toContain("\uFFFD");
	});

	it("shows a clean localized fallback on corrupt binary office files instead of raw PK garbage", async () => {
		const corruptBytes = new Uint8Array([
			0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x01, 0x80, 0x90, 0xa0,
		]);
		setupOpfsWithFiles({ "broken.xlsx": corruptBytes });

		render(<WebWorkspace />);
		await expandWorkFolder();

		fireEvent.click(
			await screen.findByRole("button", { name: /broken\.xlsx/ }),
		);

		const errorEl = await screen.findByTestId("web-workspace-office-error");
		expect(errorEl.textContent).toContain(
			"미리보기를 표시할 수 없는 바이너리 파일입니다. 내려받기로 확인해 주세요.",
		);
		const viewer = screen.getByTestId("web-workspace-viewer");
		expect(viewer.textContent).not.toContain("PK");
		expect(viewer.textContent).not.toContain("\uFFFD");
	});
});
