// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../../lib/i18n";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";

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

const editorRenderSpy = vi.fn();
vi.mock("../Editor", () => ({
	Editor: (props: { filePath: string }) => {
		editorRenderSpy(props);
		return <div data-testid="mock-workspace-editor" />;
	},
}));

import WebWorkspace from "../WebWorkspace";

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
	removeEntry: (name: string) => Promise<void>;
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
			return {
				async write(data) {
					if (typeof data === "string") {
						node.content = new TextEncoder().encode(data);
					} else if (data instanceof Blob) {
						node.content = new Uint8Array(await data.arrayBuffer());
					} else if (ArrayBuffer.isView(data)) {
						node.content = new Uint8Array(
							data.buffer,
							data.byteOffset,
							data.byteLength,
						);
					} else {
						node.content = new Uint8Array(data);
					}
				},
				async close() {},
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
		async removeEntry(childName: string) {
			children.delete(childName);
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
	};
	return dir;
}

describe("WebWorkspace explorer icon bar + 새 파일 dialog", () => {
	const originalStorage = navigator.storage;

	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		editorRenderSpy.mockClear();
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

	function seedFs() {
		const opfsRoot = makeDirNode("");
		const naiaAdk = makeDirNode("naia-adk");
		const work = makeDirNode("work");
		work.children.set("note.md", makeFileNode("note.md", "# note\n"));
		naiaAdk.children.set("AGENTS.md", makeFileNode("AGENTS.md", "# a\n"));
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
		return { opfsRoot, work };
	}

	it("copies, refuses a collision, and cuts only after pasting to a different folder", async () => {
		const { work } = seedFs();
		const archive = makeDirNode("archive");
		work.children.set("archive", archive);
		render(<WebWorkspace />);
		const folder = await screen.findByText("work", { selector: "summary" });
		if (!folder.closest("details")?.open) fireEvent.click(folder);
		const select = async (action: string, title: string) => {
			const target = await screen.findByTitle(title, {}, { timeout: 4000 });
			fireEvent.contextMenu(target);
			const item = screen.getByTestId("web-workspace-context-" + action);
			expect(item).not.toBeDisabled();
			fireEvent.click(item);
		};
		await select("copy", "work/note.md");
		await select("paste", "work/archive");
		await waitFor(() => expect(archive.children.has("note.md")).toBe(true));
		expect(work.children.has("note.md")).toBe(true);
		const saved = archive.children.get("note.md");
		await select("cut", "work/note.md");
		await select("paste", "work/archive");
		expect((await screen.findByRole("alert")).textContent).toContain("같은 이름");
		expect(archive.children.get("note.md")).toBe(saved);
		expect(work.children.has("note.md")).toBe(true);
		archive.children.delete("note.md");
		await select("paste", "work/archive");
		await waitFor(() => expect(work.children.has("note.md")).toBe(false));
		expect(archive.children.has("note.md")).toBe(true);
	});

	it("icon bar exposes the 새 파일 button with svg, title, aria-label, and sr-only label", async () => {
		seedFs();
		render(<WebWorkspace />);
		const bar = await screen.findByTestId("web-workspace-import-actions");
		const newFileBtn = bar.querySelector(
			'[data-testid="web-workspace-new-file"]',
		) as HTMLButtonElement;
		expect(newFileBtn).toBeTruthy();
		expect(newFileBtn.getAttribute("title")).toBe("새 파일");
		expect(newFileBtn.getAttribute("aria-label")).toBe("새 파일");
		expect(newFileBtn.querySelector("svg")).toBeTruthy();
		expect(newFileBtn.querySelector("span.web-sr-only")?.textContent).toBe(
			"새 파일",
		);
		expect(t("webExplorer.importFile")).toBeTruthy();
	});

	it("opens a centered dialog, focuses the input, and creates the file on submit", async () => {
		const { work } = seedFs();
		render(<WebWorkspace />);
		fireEvent.click(await screen.findByTestId("web-workspace-new-file"));

		const dialog = await screen.findByTestId("web-workspace-new-file-dialog");
		expect(dialog.parentElement?.parentElement).toBe(document.body);
		expect(dialog.getAttribute("role")).toBe("dialog");
		expect(dialog.getAttribute("aria-modal")).toBe("true");

		const input = screen.getByTestId(
			"web-workspace-new-file-input",
		) as HTMLInputElement;
		expect(document.activeElement).toBe(input);

		fireEvent.change(input, { target: { value: "memo.md" } });
		fireEvent.click(screen.getByTestId("web-workspace-new-file-submit"));

		await waitFor(() => {
			expect(work.children.has("memo.md")).toBe(true);
		});
		await waitFor(() => {
			expect(editorRenderSpy).toHaveBeenCalled();
		});
		const lastCall =
			editorRenderSpy.mock.calls[editorRenderSpy.mock.calls.length - 1][0];
		expect(lastCall.filePath).toBe("opfs://naia-adk/work/memo.md");
		expect(screen.queryByTestId("web-workspace-new-file-dialog")).toBeNull();
	});

	it("rejects invalid file names and duplicate names with an alert inside the dialog", async () => {
		const { work } = seedFs();
		work.children.set("dup.md", makeFileNode("dup.md", "x"));
		render(<WebWorkspace />);
		fireEvent.click(await screen.findByTestId("web-workspace-new-file"));
		await screen.findByTestId("web-workspace-new-file-dialog");
		const input = screen.getByTestId("web-workspace-new-file-input");

		fireEvent.change(input, { target: { value: ".hidden" } });
		fireEvent.click(screen.getByTestId("web-workspace-new-file-submit"));
		expect(await screen.findByRole("alert")).toBeInTheDocument();

		fireEvent.change(input, { target: { value: "dup.md" } });
		fireEvent.click(screen.getByTestId("web-workspace-new-file-submit"));
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toMatch(/이미 있습니다/);
		});

		fireEvent.keyDown(input, { key: "Escape" });
		expect(screen.queryByTestId("web-workspace-new-file-dialog")).toBeNull();
	});

	it("opens rename/move/new-folder forms inside centered dialogs", async () => {
		seedFs();
		const { container } = render(<WebWorkspace />);

		// new folder dialog via icon bar
		fireEvent.click(await screen.findByTestId("web-workspace-new-folder"));
		const folderDialog = await screen.findByTestId(
			"web-workspace-new-folder-dialog",
		);
		expect(folderDialog.getAttribute("role")).toBe("dialog");
		expect(folderDialog.parentElement?.parentElement).toBe(document.body);
		expect(container.contains(folderDialog)).toBe(false);
		expect(
			folderDialog.querySelector(
				'[data-testid="web-workspace-new-folder-form"]',
			),
		).toBeTruthy();
		fireEvent.keyDown(screen.getByTestId("web-workspace-new-folder-input"), {
			key: "Escape",
		});
		expect(screen.queryByTestId("web-workspace-new-folder-dialog")).toBeNull();

		// move dialog via file context menu (expand work first)
		const workSummary = await screen.findByText("work", { selector: "summary" });
		fireEvent.click(workSummary);
		const noteBtn = await screen.findByRole("button", { name: /note\.md/ });
		fireEvent.contextMenu(noteBtn, { clientX: 100, clientY: 100 });
		fireEvent.click(await screen.findByRole("menuitem", { name: "이동" }));
		const moveDialog = await screen.findByTestId("web-workspace-move-dialog");
		expect(moveDialog.parentElement?.parentElement).toBe(document.body);
		expect(
			moveDialog.querySelector('[data-testid="web-workspace-move-form"]'),
		).toBeTruthy();
		expect(
			moveDialog.querySelector('[data-testid="web-workspace-move-dest-input"]'),
		).toBeTruthy();
		expect(
			moveDialog.querySelector('[data-testid="web-workspace-move-submit"]'),
		).toBeTruthy();
		fireEvent.keyDown(screen.getByTestId("web-workspace-move-dest-input"), {
			key: "Escape",
		});
		expect(screen.queryByTestId("web-workspace-move-dialog")).toBeNull();

		// rename dialog via viewer bar (non-protected file)
		fireEvent.click(noteBtn);
		fireEvent.click(await screen.findByTestId("web-workspace-viewer-rename"));
		const renameDialog = await screen.findByTestId(
			"web-workspace-rename-dialog",
		);
		expect(renameDialog.parentElement?.parentElement).toBe(document.body);
		expect(
			renameDialog.querySelector('[data-testid="web-workspace-rename-form"]'),
		).toBeTruthy();
		expect(
			renameDialog.querySelector('[data-testid="web-workspace-rename-input"]'),
		).toBeTruthy();
		expect(
			renameDialog.querySelector('[data-testid="web-workspace-rename-submit"]'),
		).toBeTruthy();
	});

	it("folder context menu exposes 새 파일 and 이 폴더 배포", async () => {
		seedFs();
		render(<WebWorkspace />);
		const workFolder = await screen.findByText("work", { selector: "summary" });
		fireEvent.contextMenu(workFolder, { clientX: 100, clientY: 100 });

		const newFileItem = await screen.findByTestId(
			"web-workspace-context-new-file",
		);
		expect(newFileItem.textContent).toBe("새 파일");
		const publishItem = screen.getByTestId(
			"web-workspace-context-publish-folder",
		);
		expect(publishItem.textContent).toBe("이 폴더 배포");

		fireEvent.click(newFileItem);
		await screen.findByTestId("web-workspace-new-file-dialog");

		fireEvent.keyDown(screen.getByTestId("web-workspace-new-file-input"), {
			key: "Escape",
		});
		fireEvent.contextMenu(workFolder, { clientX: 100, clientY: 100 });
		fireEvent.click(
			await screen.findByTestId("web-workspace-context-publish-folder"),
		);
		const folderOnly = await screen.findByTestId(
			"static-pages-scope-folder-only",
		);
		expect(folderOnly.textContent).toContain("work");
		expect(screen.queryByTestId("static-pages-scope-file")).toBeNull();
	});
});
