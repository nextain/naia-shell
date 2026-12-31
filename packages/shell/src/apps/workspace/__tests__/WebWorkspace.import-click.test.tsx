// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../../lib/i18n";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../lib/kiosk-demo/flag", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../lib/kiosk-demo/flag")>();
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

interface MockDirNode {
	kind: "directory";
	name: string;
	children: Map<string, MockDirNode | MockFileNode>;
	values: () => AsyncIterableIterator<MockDirNode | MockFileNode>;
	entries: () => AsyncIterableIterator<[string, MockDirNode | MockFileNode]>;
	isSameEntry: (other: unknown) => Promise<boolean>;
	getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<MockDirNode>;
	getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<MockFileNode>;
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
			const chunks: Uint8Array[] = [];
			return {
				async write(data) {
					if (typeof data === "string") {
						chunks.push(new TextEncoder().encode(data));
					} else if (data instanceof Blob) {
						chunks.push(new Uint8Array(await data.arrayBuffer()));
					} else if (ArrayBuffer.isView(data)) {
						chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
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

describe("WebWorkspace import button click ('docs에 가져오기')", () => {
	const originalStorage = navigator.storage;

	beforeEach(() => {
		setLocale("ko");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(false);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		vi.restoreAllMocks();
	});

	it("clicking 'docs에 가져오기' synchronously opens the multiple file picker and writes files into work/docs", async () => {
		const opfsRoot = makeDirNode("");
		const naiaAdk = makeDirNode("naia-adk");
		const work = makeDirNode("work");
		const docs = makeDirNode("docs");
		work.children.set("docs", docs);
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
				request: vi.fn((_name: string, cb: () => unknown) => Promise.resolve(cb())),
			},
		});

		const { container } = render(<WebWorkspace />);

		// Expand work -> docs
		const workSummary = await screen.findByText("work", { selector: "summary" });
		fireEvent.click(workSummary);
		const workDetails = workSummary.closest("details")!;
		workDetails.open = true;
		fireEvent(workDetails, new Event("toggle"));

		const docsSummary = await screen.findByText("docs", { selector: "summary" });
		const docsDetails = docsSummary.closest("details")!;
		docsDetails.open = true;
		fireEvent(docsDetails, new Event("toggle"));

		const importBtn = await screen.findByText(
			t("webExplorer.importPickFolder", { folder: "docs" }),
		);
		const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
		expect(fileInput).toBeTruthy();
		expect(fileInput.multiple).toBe(true);

		const clickSpy = vi.spyOn(fileInput, "click");
		fireEvent.click(importBtn);
		expect(clickSpy).toHaveBeenCalledTimes(1);

		const f1 = new File(["# Note 1"], "note1.md", { type: "text/markdown" });
		const f2 = new File(["# Note 2"], "note2.md", { type: "text/markdown" });
		Object.defineProperty(fileInput, "files", {
			configurable: true,
			value: [f1, f2],
		});
		fireEvent.change(fileInput);

		await waitFor(() => {
			expect(docs.children.has("note1.md")).toBe(true);
			expect(docs.children.has("note2.md")).toBe(true);
		});
	});
});
