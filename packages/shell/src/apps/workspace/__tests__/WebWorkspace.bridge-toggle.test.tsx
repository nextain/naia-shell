// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { setLocalBridgeWebFs } from "../../../lib/web-runtime/web-fs";
import { createLocalBridgeWebFs } from "../../../lib/web-runtime/local-bridge-fs";
import { WEB_WORKSPACE_LAST_FILE_KEY } from "../WebWorkspace";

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
	Editor: (props: { filePath: string; readOnly?: boolean }) => {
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
}

function makeFileNode(name: string, text = ""): MockFileNode {
	const node: MockFileNode = {
		kind: "file",
		name,
		content: new TextEncoder().encode(text),
		async getFile() {
			return new File([node.content.slice()], name);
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

function makeBridgeFs() {
	return createLocalBridgeWebFs({
		baseUrl: () => "http://bridge",
		getToken: () => "token",
		fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			if (url.pathname === "/v1/fs/list") {
				return new Response(
					JSON.stringify({
						entries: ["README.md"],
						items: [{ name: "README.md", kind: "file" }],
					}),
					{ status: 200 },
				);
			}
			if (url.pathname === "/v1/fs/exists") {
				const rel = url.searchParams.get("path") ?? "";
				return new Response(
					JSON.stringify({ exists: rel === "README.md" }),
					{ status: 200 },
				);
			}
			if (url.pathname === "/v1/fs/read") {
				const rel = url.searchParams.get("path") ?? "";
				if (rel === "README.md") {
					return new Response(
						JSON.stringify({
							found: true,
							dataBase64: btoa("# PC readme"),
						}),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify({ found: false }), { status: 200 });
			}
			if (url.pathname === "/v1/fs/write") {
				void init;
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response(JSON.stringify({ found: false }), { status: 200 });
		}) as typeof fetch,
	});
}

describe("WebWorkspace local bridge reactive switching", () => {
	const originalStorage = navigator.storage;

	beforeEach(() => {
		editorRenderSpy.mockClear();
		setWebAssetsModeForTests(true);
		window.localStorage.clear();
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		adkDir.children.set("AGENTS.md", makeFileNode("AGENTS.md", "# Agent\n"));
		opfsRoot.children.set("naia-adk", adkDir);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
		});
	});

	afterEach(() => {
		cleanup();
		setLocalBridgeWebFs(null);
		setWebAssetsModeForTests(null);
		window.localStorage.clear();
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
	});

	it("auto-opens a stored PC root file without forcing a work/ prefix", async () => {
		window.localStorage.setItem(WEB_WORKSPACE_LAST_FILE_KEY, "README.md");
		setLocalBridgeWebFs(makeBridgeFs());
		render(<WebWorkspace />);
		const editor = await screen.findByTestId("mock-workspace-editor");
		expect(editor.getAttribute("data-file-path")).toBe(
			"opfs://naia-adk/README.md",
		);
	});

	it("switches back to the OPFS explorer on bridge disconnect", async () => {
		setLocalBridgeWebFs(makeBridgeFs());
		render(<WebWorkspace />);
		await screen.findByRole("button", { name: /README\.md/ });
		act(() => {
			setLocalBridgeWebFs(null);
		});
		await screen.findByRole("button", { name: /AGENTS\.md/ });
		expect(screen.queryByRole("button", { name: /^README\.md$/ })).toBeNull();
	});
});
