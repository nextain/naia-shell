// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaticPagesPublishModal } from "../../../apps/workspace/StaticPagesPublishModal";
import WebWorkspace, {
	WEB_WORKSPACE_LAST_FILE_KEY,
} from "../../../apps/workspace/WebWorkspace";
import { buildEnvironmentSegments } from "../../../components/chat-runtime-utils";
import { setLocale } from "../../i18n";
import { WEB_ADK_PATH } from "../web-adk-path";

vi.mock("../../../apps/workspace/Editor", () => ({
	Editor: ({ filePath }: { filePath: string }) => (
		<div data-testid="mock-workspace-editor" data-file-path={filePath}>
			{filePath}
		</div>
	),
}));

vi.mock("../../../apps/workspace/WebVivariTerminalPanel", () => ({
	WebVivariTerminalPanel: () => null,
}));

vi.mock("../../../lib/kiosk-demo/flag", () => ({
	isKioskDemo: () => false,
}));

interface MockFileNode {
	kind: "file";
	name: string;
	content: Uint8Array;
}

interface MockDirNode {
	kind: "directory";
	name: string;
	children: Map<string, MockFileNode | MockDirNode>;
}

function makeFileNode(name: string, content: string): MockFileNode {
	return { kind: "file", name, content: new TextEncoder().encode(content) };
}

function makeDirNode(
	name: string,
	entries: Array<MockFileNode | MockDirNode> = [],
): MockDirNode {
	const children = new Map<string, MockFileNode | MockDirNode>();
	for (const e of entries) children.set(e.name, e);
	return { kind: "directory", name, children };
}

function toFileHandle(node: MockFileNode): FileSystemFileHandle {
	return {
		kind: "file",
		name: node.name,
		getFile: async () =>
			new File([node.content as BlobPart], node.name, { type: "text/plain" }),
		createWritable: async () => ({
			write: async (data: string | ArrayBuffer | Uint8Array | Blob) => {
				if (typeof data === "string") {
					node.content = new TextEncoder().encode(data);
				} else if (data instanceof Uint8Array) {
					node.content = new Uint8Array(data);
				} else if (data instanceof ArrayBuffer) {
					node.content = new Uint8Array(data);
				} else if (data instanceof Blob) {
					node.content = new Uint8Array(await data.arrayBuffer());
				}
			},
			close: async () => {},
		}),
	} as unknown as FileSystemFileHandle;
}

function toDirHandle(node: MockDirNode): FileSystemDirectoryHandle {
	return {
		kind: "directory",
		name: node.name,
		async getDirectoryHandle(
			name: string,
			opts?: { create?: boolean },
		): Promise<FileSystemDirectoryHandle> {
			const existing = node.children.get(name);
			if (existing) {
				if (existing.kind !== "directory") {
					throw new DOMException("Not a directory", "TypeMismatchError");
				}
				return toDirHandle(existing);
			}
			if (!opts?.create) {
				throw new DOMException("Not found", "NotFoundError");
			}
			const created = makeDirNode(name);
			node.children.set(name, created);
			return toDirHandle(created);
		},
		async getFileHandle(
			name: string,
			opts?: { create?: boolean },
		): Promise<FileSystemFileHandle> {
			const existing = node.children.get(name);
			if (existing) {
				if (existing.kind !== "file") {
					throw new DOMException("Not a file", "TypeMismatchError");
				}
				return toFileHandle(existing);
			}
			if (!opts?.create) {
				throw new DOMException("Not found", "NotFoundError");
			}
			const created = makeFileNode(name, "");
			node.children.set(name, created);
			return toFileHandle(created);
		},
		async removeEntry(name: string): Promise<void> {
			if (!node.children.has(name)) {
				throw new DOMException("Not found", "NotFoundError");
			}
			node.children.delete(name);
		},
		async *values() {
			for (const child of node.children.values()) {
				yield child.kind === "directory"
					? toDirHandle(child)
					: toFileHandle(child);
			}
		},
	} as unknown as FileSystemDirectoryHandle;
}

function setupOpfs() {
	const demoHtml = makeFileNode("demo.html", "<h1>Hello Vibe</h1>");
	const docsDir = makeDirNode("docs", [demoHtml]);
	const archiveDir = makeDirNode("archive");
	const workDir = makeDirNode("work", [
		makeFileNode("index.md", "# Home"),
		docsDir,
		archiveDir,
	]);
	const adkDir = makeDirNode("naia-adk", [
		makeFileNode("AGENTS.md", "# Agents"),
		workDir,
	]);
	const opfsRoot = makeDirNode("", [adkDir]);

	Object.defineProperty(navigator, "storage", {
		configurable: true,
		value: {
			getDirectory: vi.fn(async () => toDirHandle(opfsRoot)),
		},
	});
	Object.defineProperty(navigator, "locks", {
		configurable: true,
		value: {
			request: vi.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
		},
	});
	return { adkDir, workDir, docsDir, archiveDir };
}

function stubPagesFetch() {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					pages: [],
					used_bytes: 0,
					quota_bytes: 5 * 1024 * 1024,
					page_count: 0,
					max_pages: 20,
					base_url: "https://p.naia.land",
					user_slug: "tester",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		),
	);
}

describe("Wave 4.20g: HTML preview publish, private default, direct clock, explorer DnD & auto-expand", () => {
	beforeEach(async () => {
		await setLocale("ko");
		window.localStorage.clear();
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1280,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});
		stubPagesFetch();
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("1) offers one HTML publish and download action and opens the private dialog for the selected file", async () => {
		setupOpfs();
		window.localStorage.setItem(WEB_WORKSPACE_LAST_FILE_KEY, "work/docs/demo.html");

		render(<WebWorkspace />);

		// Explorer is open on desktop (showExplorer === true)
		expect(await screen.findByTestId("web-workspace-tree")).toBeInTheDocument();

		const vibePublishBtn = await screen.findByTestId("ax-vibe-publish-page");
		expect(screen.queryByTestId("web-workspace-publish-page")).toBeNull();
		expect(screen.queryByTestId("web-workspace-viewer-publish-page")).toBeNull();
		expect(screen.getAllByRole("button", { name: "내려받기" })).toHaveLength(1);
		expect(vibePublishBtn).toBeInTheDocument();
		expect(vibePublishBtn.getAttribute("aria-label")).toContain("페이지 배포");

		expect(screen.getAllByRole("button", { name: "페이지 배포" })).toHaveLength(1);
		fireEvent.click(vibePublishBtn);
		expect(await screen.findByRole("dialog", { name: /페이지 배포/ })).toBeInTheDocument();

		// Opens StaticPagesPublishModal with work/docs/demo.html pre-selected and private default
		expect(
			await screen.findByTestId("static-pages-modal-card"),
		).toBeInTheDocument();
		expect(screen.queryByTestId("static-pages-source-path")).toBeNull();
		expect(screen.queryByTestId("static-pages-scope-folder")).toBeNull();
		const privateRadio = screen.getByTestId(
			"static-pages-visibility-private",
		) as HTMLInputElement;
		expect(privateRadio.checked).toBe(true);
	});

	it("2) resets StaticPagesPublishModal visibility back to 'private' when reopened", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					pages: [],
					used_bytes: 0,
					quota_bytes: 5 * 1024 * 1024,
					page_count: 0,
					max_pages: 20,
					base_url: "https://p.naia.land",
					user_slug: "tester",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const { rerender } = render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="work/docs/demo.html"
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token"
				fetchImpl={fetchImpl}
			/>,
		);

		const privateRadio = (await screen.findByTestId(
			"static-pages-visibility-private",
		)) as HTMLInputElement;
		const publicRadio = screen.getByTestId(
			"static-pages-visibility-public",
		) as HTMLInputElement;
		expect(privateRadio.checked).toBe(true);

		fireEvent.click(publicRadio);
		expect(publicRadio.checked).toBe(true);

		// Close and reopen modal -> must reset to private
		rerender(
			<StaticPagesPublishModal
				open={false}
				onClose={vi.fn()}
				initialSourcePath="work/docs/demo.html"
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token"
				fetchImpl={fetchImpl}
			/>,
		);
		rerender(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="work/docs/other.html"
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token"
				fetchImpl={fetchImpl}
			/>,
		);

		const reopenedPrivate = (await screen.findByTestId(
			"static-pages-visibility-private",
		)) as HTMLInputElement;
		expect(reopenedPrivate.checked).toBe(true);
	});

	it("3) injects cache-stable local date segment (without minute HH:MM) into buildEnvironmentSegments on every direct turn", () => {
		const segments = buildEnvironmentSegments({
			appContexts: [{ type: "demo-app", data: { active: true } }],
		});

		// First app segment must preserve caller appContexts for backward compatibility
		const firstApp = segments.find((s) => s.kind === "app");
		expect(firstApp?.kind).toBe("app");
		if (firstApp?.kind === "app") {
			expect(firstApp.entries.some((e) => e.type === "demo-app")).toBe(true);
		}

		// Day-stable local date entry must be present with YYYY-MM-DD + UTC offset + get_time hint (no HH:MM)
		const allAppEntries = segments.flatMap((s) =>
			s.kind === "app" ? s.entries : [],
		);
		const dateEntry = allAppEntries.find((e) => e.type === "Current local date");
		expect(dateEntry).toBeDefined();
		const serialized = JSON.stringify(dateEntry?.data ?? "");
		expect(serialized).toMatch(
			/Current local date: \d{4}-\d{2}-\d{2} \(.*UTC[+-]\d{2}:\d{2}\)/,
		);
		expect(serialized).not.toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
		expect(serialized).toContain("get_time");
	});

	it("4) moves files via internal drag-and-drop onto Folder summary, blocks protected/self drops, and auto-expands parent on '+ 새 폴더'", async () => {
		const { workDir, archiveDir } = setupOpfs();

		render(<WebWorkspace />);

		// Wait for work/index.md to open and archive folder summary to appear
		const editor = await screen.findByTestId("mock-workspace-editor");
		await waitFor(() => {
			expect(editor.getAttribute("data-file-path")).toBe(
				`${WEB_ADK_PATH}/work/index.md`,
			);
		});

		const archiveSummary = await screen.findByTitle("work/archive");

		// Drag work/index.md onto archive folder
		const makeDragData = (relPath: string) => ({
			types: ["application/x-naia-path", "text/plain"],
			dropEffect: "none",
			getData: (mime: string) =>
				mime === "application/x-naia-path" ? relPath : `@${relPath}`,
		});

		fireEvent.dragOver(archiveSummary, {
			dataTransfer: makeDragData("work/index.md"),
		});
		fireEvent.drop(archiveSummary, {
			dataTransfer: makeDragData("work/index.md"),
		});

		await waitFor(() => {
			expect(archiveDir.children.has("index.md")).toBe(true);
			expect(workDir.children.has("index.md")).toBe(false);
		});

		expect(screen.queryByTestId("web-workspace-viewer-publish-page")).toBeNull();
		// Active file path should update to moved destination
		await waitFor(() => {
			expect(
				screen.getByTestId("mock-workspace-editor").getAttribute("data-file-path"),
			).toBe(`${WEB_ADK_PATH}/work/archive/index.md`);
		});

		// Protected root file AGENTS.md drop onto archive must be blocked
		fireEvent.drop(archiveSummary, {
			dataTransfer: makeDragData("AGENTS.md"),
		});
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toContain("보호된 파일");
		});
		expect(archiveDir.children.has("AGENTS.md")).toBe(false);

		// Self/descendant drop (work onto work/archive) must be blocked
		fireEvent.drop(archiveSummary, {
			dataTransfer: makeDragData("work"),
		});
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toContain("하위 폴더");
		});

		// Collapse work folder, then create '+ 새 폴더' -> work must auto-expand
		const workSummary = await screen.findByTitle("work");
		const workDetails = workSummary.closest("details") as HTMLDetailsElement;
		expect(workDetails).not.toBeNull();
		workDetails.open = false;
		fireEvent(workDetails, new Event("toggle"));
		await waitFor(() => {
			expect(workDetails.open).toBe(false);
		});

		fireEvent.click(screen.getByTestId("web-workspace-new-folder"));
		const folderInput = await screen.findByTestId("web-workspace-new-folder-input");
		fireEvent.change(folderInput, { target: { value: "reports" } });
		fireEvent.click(screen.getByTestId("web-workspace-new-folder-submit"));

		await waitFor(() => {
			expect(workDir.children.has("reports")).toBe(true);
			expect(workDetails.open).toBe(true);
		});
	});
});
