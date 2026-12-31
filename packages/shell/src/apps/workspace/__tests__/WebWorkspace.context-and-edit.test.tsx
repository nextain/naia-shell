// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../lib/i18n";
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
	Editor: (props: {
		filePath: string;
		readOnly?: boolean;
		workspaceRoot?: string;
	}) => {
		editorRenderSpy(props);
		return (
			<div
				data-testid="mock-workspace-editor"
				data-file-path={props.filePath}
				data-readonly={String(Boolean(props.readOnly))}
			/>
		);
	},
}));

import WebWorkspace from "../WebWorkspace";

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
			return {
				async write() {},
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

describe("WebWorkspace context menu portal & normal-mode editing", () => {
	const originalStorage = navigator.storage;
	const originalInnerWidth = window.innerWidth;
	const originalInnerHeight = window.innerHeight;

	beforeEach(async () => {
		editorRenderSpy.mockClear();
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		adkDir.children.set(
			"AGENTS.md",
			makeFileNode("AGENTS.md", "# Agent instructions\n"),
		);
		opfsRoot.children.set("naia-adk", adkDir);

		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: vi.fn().mockResolvedValue(opfsRoot),
			},
		});
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1024,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 768,
		});
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: originalInnerWidth,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: originalInnerHeight,
		});
	});

	it("renders context menu via document.body portal and clamps coordinates within viewport", async () => {
		const { container } = render(<WebWorkspace />);

		const agentsBtn = await screen.findByRole("button", { name: /AGENTS\.md/ }, { timeout: 5000 });
		fireEvent.contextMenu(agentsBtn, { clientX: 1010, clientY: 755 });

		const menu = await screen.findByTestId("web-workspace-context-menu");
		// Must be portaled directly into document.body (outside .web-workspace-shell)
		expect(menu.parentElement).toBe(document.body);
		expect(container.contains(menu)).toBe(false);

		// Must be clamped inside the 1024x768 viewport
		const left = Number.parseFloat(menu.style.left);
		const top = Number.parseFloat(menu.style.top);
		expect(left).toBeLessThan(1010);
		expect(top).toBeLessThan(755);
		expect(left).toBeGreaterThanOrEqual(8);
		expect(top).toBeGreaterThanOrEqual(8);
	});

	it("opens AGENTS.md with readOnly={false} in normal (non-kiosk) mode without kiosk revert button", async () => {
		render(<WebWorkspace />);

		const agentsBtn = await screen.findByRole("button", { name: /AGENTS\.md/ });
		fireEvent.click(agentsBtn);

		const editor = await screen.findByTestId("mock-workspace-editor");
		await waitFor(() => {
			expect(editor.getAttribute("data-file-path")).toBe(
				"opfs://naia-adk/AGENTS.md",
			);
			expect(editor.getAttribute("data-readonly")).toBe("false");
		});
		expect(screen.queryByTestId("web-workspace-revert")).toBeNull();
	});

	it("shows delete action for non-protected files in normal mode, deletes on confirm, and protects AGENTS.md/adk.json", async () => {
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		adkDir.children.set("AGENTS.md", makeFileNode("AGENTS.md", "# Agent\n"));
		adkDir.children.set("adk.json", makeFileNode("adk.json", "{}\n"));
		adkDir.children.set("draft.md", makeFileNode("draft.md", "hello\n"));
		opfsRoot.children.set("naia-adk", adkDir);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
		});
		const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

		render(<WebWorkspace />);

		// Protected root files must NOT expose delete
		const agentsBtn = await screen.findByRole("button", { name: /AGENTS\.md/ });
		fireEvent.contextMenu(agentsBtn, { clientX: 100, clientY: 100 });
		await screen.findByTestId("web-workspace-context-menu");
		expect(screen.queryByRole("menuitem", { name: "삭제" })).toBeNull();

		const adkBtn = await screen.findByRole("button", { name: /adk\.json/ });
		fireEvent.contextMenu(adkBtn, { clientX: 100, clientY: 120 });
		await screen.findByTestId("web-workspace-context-menu");
		expect(screen.queryByRole("menuitem", { name: "삭제" })).toBeNull();

		// Regular file exposes delete and removes entry from OPFS on confirm
		const draftBtn = await screen.findByRole("button", { name: /draft\.md/ });
		fireEvent.contextMenu(draftBtn, { clientX: 100, clientY: 140 });
		const deleteBtn = await screen.findByRole("menuitem", { name: "삭제" });
		fireEvent.click(deleteBtn);

		await waitFor(() => {
			expect(confirmSpy).toHaveBeenCalledTimes(1);
			expect(adkDir.children.has("draft.md")).toBe(false);
		});
		confirmSpy.mockRestore();
	});

	it("supports HTML5 drag-and-drop file upload onto the explorer area", async () => {
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		const workDir = makeDirNode("work");
		adkDir.children.set("AGENTS.md", makeFileNode("AGENTS.md", "# Agent\n"));
		adkDir.children.set("work", workDir);
		opfsRoot.children.set("naia-adk", adkDir);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: (_name: string, fn: () => Promise<unknown>) => fn(),
			},
		});

		render(<WebWorkspace />);
		const tree = await screen.findByTestId("web-workspace-tree");
		await screen.findByTestId("web-workspace-import-destination");

		const dropped = new File(["hello drag"], "dropped-note.txt", {
			type: "text/plain",
		});
		fireEvent.dragOver(tree, {
			dataTransfer: { types: ["Files"], dropEffect: "none" },
		});
		expect(tree.getAttribute("data-drag-over")).toBe("true");

		fireEvent.drop(tree, {
			dataTransfer: { types: ["Files"], files: [dropped] },
		});

		await waitFor(() => {
			expect(workDir.children.has("dropped-note.txt")).toBe(true);
		});
		expect(tree.getAttribute("data-drag-over")).toBe("false");
	});

	it("renders full relative path hover tooltips on explorer folders and files", async () => {
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		const workDir = makeDirNode("work");
		const longName = "2026_매우긴_공무원_업무추진계획_최종보고서_v3.pptx";
		workDir.children.set(longName, makeFileNode(longName, "binary"));
		adkDir.children.set("work", workDir);
		adkDir.children.set("AGENTS.md", makeFileNode("AGENTS.md", "# Agent\n"));
		opfsRoot.children.set("naia-adk", adkDir);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
		});

		render(<WebWorkspace />);

		const workFolderSummary = await screen.findByText("work", { selector: "summary" });
		expect(workFolderSummary.getAttribute("title")).toBe("work");

		const agentsBtn = await screen.findByRole("button", { name: /AGENTS\.md/ });
		expect(agentsBtn.getAttribute("title")).toBe("AGENTS.md");

		// Expand work folder and check nested file tooltip
		fireEvent.click(workFolderSummary);
		const longFileBtn = await screen.findByRole("button", {
			name: new RegExp(longName.replace(".", "\\.")),
		});
		expect(longFileBtn.getAttribute("title")).toBe(`work/${longName}`);
	});
});
