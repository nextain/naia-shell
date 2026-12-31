// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
	getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<MockDirNode>;
	getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<MockFileNode>;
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
						node.content = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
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

describe("WebWorkspace explorer top action icon bar", () => {
	const originalStorage = navigator.storage;

	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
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

	it("renders upload, new folder, and publish buttons inside a single icon bar with svg, title, aria-label, and sr-only labels", async () => {
		const opfsRoot = makeDirNode("");
		const naiaAdk = makeDirNode("naia-adk");
		const work = makeDirNode("work");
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

		render(<WebWorkspace />);

		const bar = await screen.findByTestId("web-workspace-import-actions");
		expect(bar).toHaveClass("web-workspace-import-actions");

		const uploadBtn = within(bar).getByTestId("web-workspace-import-file");
		const newFolderBtn = within(bar).getByTestId("web-workspace-new-folder");
		expect(within(bar).queryByTestId("web-workspace-publish-page")).toBeNull();
		expect(screen.getByTestId("web-workspace-my-pages")).toHaveTextContent("내 페이지");

		const expected = [
			{ btn: uploadBtn, srText: t("webExplorer.importFile") },
			{ btn: newFolderBtn, srText: t("shellUi.newFolder") },
		];

		for (const { btn, srText } of expected) {
			const svg = btn.querySelector("svg");
			expect(svg).toBeTruthy();
			expect(svg?.getAttribute("aria-hidden")).toBe("true");
			expect(svg?.getAttribute("width")).toBe("16");
			expect(svg?.getAttribute("height")).toBe("16");

			expect(btn.getAttribute("title")?.trim().length).toBeGreaterThan(0);
			expect(btn.getAttribute("aria-label")?.trim().length).toBeGreaterThan(0);

			const srSpan = btn.querySelector("span.web-sr-only");
			expect(srSpan).toBeTruthy();
			expect(srSpan?.textContent).toBe(srText);
		}

		// Verify existing handler still works via icon button
		fireEvent.click(newFolderBtn);
		expect(await screen.findByTestId("web-workspace-new-folder-form")).toBeInTheDocument();
	});

	it("defines single-row flex layout, compact icon button dimensions, and web-sr-only utility in web-mode.css", () => {
		const cssPath = resolve(__dirname, "../../../styles/web-mode.css");
		const css = readFileSync(cssPath, "utf8");

		expect(css).toMatch(/\.web-workspace-import-actions\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap;/s);
		expect(css).toMatch(/\.web-workspace-import-actions\s+button\s*\{[^}]*width:\s*32px;[^}]*height:\s*28px;[^}]*padding:\s*0;/s);
		expect(css).toMatch(/\.web-sr-only\s*\{[^}]*position:\s*absolute;[^}]*width:\s*1px;[^}]*height:\s*1px;/s);
	});
});
