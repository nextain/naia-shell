// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../lib/i18n";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { WEB_ADK_PATH } from "../../../lib/web-runtime/web-adk-path";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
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

vi.mock("../Editor", () => ({
	Editor: (props: {
		filePath: string;
		readOnly?: boolean;
		workspaceRoot?: string;
	}) => (
		<div
			data-testid="mock-workspace-editor"
			data-file-path={props.filePath}
			data-readonly={String(Boolean(props.readOnly))}
		/>
	),
}));

import WebWorkspace, { isVisibleWebWorkspaceEntry } from "../WebWorkspace";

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
	getFileHandle: (
		name: string,
		opts?: { create?: boolean },
	) => Promise<MockFileNode>;
	removeEntry: (name: string, opts?: { recursive?: boolean }) => Promise<void>;
}

interface MockFileNode {
	kind: "file";
	name: string;
	content: Uint8Array;
	getFile: () => Promise<File>;
	createWritable: () => Promise<{
		write: (data: BufferSource | Blob | string) => Promise<void>;
		close: () => Promise<void>;
	}>;
}

function makeFileNode(name: string, text = ""): MockFileNode {
	const node: MockFileNode = {
		kind: "file",
		name,
		content: new TextEncoder().encode(text),
		async getFile() {
			return new File([node.content.slice()], name);
		},
		async createWritable() {
			const chunks: Uint8Array[] = [];
			return {
				async write(data) {
					if (typeof data === "string") {
						chunks.push(new TextEncoder().encode(data));
					} else if (data instanceof Blob) {
						chunks.push(new Uint8Array(await data.arrayBuffer()));
					} else if (ArrayBuffer.isView(data)) {
						chunks.push(
							new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
						);
					} else {
						chunks.push(new Uint8Array(data));
					}
				},
				async close() {
					const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
					const merged = new Uint8Array(total);
					let offset = 0;
					for (const c of chunks) {
						merged.set(c, offset);
						offset += c.byteLength;
					}
					node.content = merged;
				},
			};
		},
	};
	return node;
}

function makeDirNode(name: string): MockDirNode {
	const children = new Map<string, MockDirNode | MockFileNode>();
	const dir: MockDirNode = {
		kind: "directory",
		name,
		children,
		async *values() {
			for (const entry of children.values()) yield entry;
		},
		async *entries() {
			for (const entry of children.entries()) yield entry;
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
		async getFileHandle(childName: string, opts?: { create?: boolean }) {
			const hit = children.get(childName);
			if (hit && hit.kind === "file") return hit;
			if (opts?.create) {
				const created = makeFileNode(childName);
				children.set(childName, created);
				return created;
			}
			throw new DOMException("Not found", "NotFoundError");
		},
		async removeEntry(childName: string) {
			children.delete(childName);
		},
	};
	return dir;
}

const LAST_FILE_KEY = "naia-web-workspace-last-file";

describe("Wave 4.19: WebWorkspace default open, HTML viewer, folder create & move, ax/ hiding", () => {
	const originalStorage = navigator.storage;
	const originalLocks = navigator.locks;

	function setupOpfs() {
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		const workDir = makeDirNode("work");
		const docsDir = makeDirNode("docs");
		const axDir = makeDirNode("ax");
		const hiddenAxDir = makeDirNode(".ax");

		workDir.children.set("index.md", makeFileNode("index.md", "# Work Index\n"));
		docsDir.children.set("notes.md", makeFileNode("notes.md", "# Notes\n"));
		docsDir.children.set(
			"demo.html",
			makeFileNode("demo.html", "<!doctype html><html><body><h1>Demo</h1></body></html>"),
		);
		workDir.children.set("docs", docsDir);
		adkDir.children.set("work", workDir);
		adkDir.children.set("ax", axDir);
		adkDir.children.set(".ax", hiddenAxDir);
		adkDir.children.set("AGENTS.md", makeFileNode("AGENTS.md", "# Agents\n"));
		adkDir.children.set("adk.json", makeFileNode("adk.json", "{}\n"));
		opfsRoot.children.set("naia-adk", adkDir);

		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: vi.fn((_name: string, cb: () => unknown) => Promise.resolve(cb())),
			},
		});
		return { opfsRoot, adkDir, workDir, docsDir };
	}

	beforeEach(async () => {
		window.localStorage.removeItem(LAST_FILE_KEY);
		await setLocale("ko");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		cleanup();
		window.localStorage.removeItem(LAST_FILE_KEY);
		setWebAssetsModeForTests(null);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: originalLocks,
		});
		vi.restoreAllMocks();
	});

	it("hides top-level ax and .ax folders from normal-mode explorer tree", () => {
		expect(isVisibleWebWorkspaceEntry("ax", WEB_ADK_PATH, false)).toBe(false);
		expect(isVisibleWebWorkspaceEntry(".ax", WEB_ADK_PATH, false)).toBe(false);
		expect(isVisibleWebWorkspaceEntry("work", WEB_ADK_PATH, false)).toBe(true);
	});

	it("auto-opens work/index.md when no last file is stored, and restores last file when valid", async () => {
		setupOpfs();
		render(<WebWorkspace />);

		const editor = await screen.findByTestId("mock-workspace-editor");
		await waitFor(() => {
			expect(editor.getAttribute("data-file-path")).toBe(
				`${WEB_ADK_PATH}/work/index.md`,
			);
		});

		// Re-mount with a stored last file -> restores work/docs/notes.md
		cleanup();
		window.localStorage.setItem(LAST_FILE_KEY, "work/docs/notes.md");
		render(<WebWorkspace />);

		const restoredEditor = await screen.findByTestId("mock-workspace-editor");
		await waitFor(() => {
			expect(restoredEditor.getAttribute("data-file-path")).toBe(
				`${WEB_ADK_PATH}/work/docs/notes.md`,
			);
		});

		// Re-mount with a deleted last file -> falls back to work/index.md
		cleanup();
		window.localStorage.setItem(LAST_FILE_KEY, "work/docs/deleted.md");
		render(<WebWorkspace />);

		const fallbackEditor = await screen.findByTestId("mock-workspace-editor");
		await waitFor(() => {
			expect(fallbackEditor.getAttribute("data-file-path")).toBe(
				`${WEB_ADK_PATH}/work/index.md`,
			);
		});
	});

	it("renders AxVibePreviewPanel with lesson sandbox (no allow-same-origin) when selecting an .html file", async () => {
		setupOpfs();
		window.localStorage.setItem(LAST_FILE_KEY, "work/docs/demo.html");
		render(<WebWorkspace />);

		const iframe = await screen.findByTestId("ax-vibe-iframe");
		expect(iframe).toBeInTheDocument();
		expect(iframe.getAttribute("sandbox")).toBe(
			"allow-scripts allow-forms allow-popups",
		);
		expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
		expect(iframe.getAttribute("referrerpolicy")).toBe("origin");
		expect(screen.queryByTestId("mock-workspace-editor")).toBeNull();
	});

	it("creates a new folder via '+ 새 폴더' and updates the OPFS tree", async () => {
		const { workDir } = setupOpfs();
		render(<WebWorkspace />);

		const newFolderBtn = await screen.findByTestId("web-workspace-new-folder");
		fireEvent.click(newFolderBtn);

		const input = await screen.findByTestId("web-workspace-new-folder-input");
		fireEvent.change(input, { target: { value: "reports" } });
		fireEvent.click(screen.getByTestId("web-workspace-new-folder-submit"));

		await waitFor(() => {
			expect(workDir.children.has("reports")).toBe(true);
			expect(workDir.children.get("reports")?.kind).toBe("directory");
		});
	});

	it("moves a file via context menu '이동', blocks protected root files and self-descendant folder move", async () => {
		const { adkDir, workDir, docsDir } = setupOpfs();
		const archiveDir = makeDirNode("archive");
		workDir.children.set("archive", archiveDir);

		render(<WebWorkspace />);

		// Protected root file AGENTS.md must NOT show 이동
		const agentsBtn = await screen.findByRole("button", { name: /AGENTS\.md/ });
		fireEvent.contextMenu(agentsBtn, { clientX: 50, clientY: 50 });
		await screen.findByTestId("web-workspace-context-menu");
		expect(screen.queryByRole("menuitem", { name: "이동" })).toBeNull();

		// Move work/index.md -> work/archive/index.md
		const indexBtn = await screen.findByRole("button", { name: /index\.md/ });
		fireEvent.contextMenu(indexBtn, { clientX: 60, clientY: 60 });
		const moveItem = await screen.findByRole("menuitem", { name: "이동" });
		fireEvent.click(moveItem);

		const destInput = await screen.findByTestId("web-workspace-move-dest-input");
		fireEvent.change(destInput, { target: { value: "work/archive" } });
		fireEvent.click(screen.getByTestId("web-workspace-move-submit"));

		await waitFor(() => {
			expect(archiveDir.children.has("index.md")).toBe(true);
			expect(workDir.children.has("index.md")).toBe(false);
		});

		// Attempt self-descendant folder move: work -> work/archive must be blocked
		const workSummary = await screen.findByText("work", { selector: "summary" });
		fireEvent.contextMenu(workSummary, { clientX: 60, clientY: 80 });
		const moveFolderItem = await screen.findByRole("menuitem", { name: "이동" });
		fireEvent.click(moveFolderItem);

		const folderDestInput = await screen.findByTestId("web-workspace-move-dest-input");
		fireEvent.change(folderDestInput, { target: { value: "work/archive" } });
		fireEvent.click(screen.getByTestId("web-workspace-move-submit"));

		await waitFor(() => {
			expect(screen.getByRole("alert")).toBeInTheDocument();
		});
		expect(adkDir.children.has("work")).toBe(true);
		expect(docsDir.children.has("notes.md")).toBe(true);
	});
});
