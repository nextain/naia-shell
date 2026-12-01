// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureAxSeedData,
	readAxDoc,
} from "../../../apps/ax-dashboard/ax-store";
import { WebVivariTerminalPanel } from "../../../apps/workspace/WebVivariTerminalPanel";
import { useAppStore } from "../../../stores/app";
import { useChatStore } from "../../../stores/chat";
import { saveConfig } from "../../config";
import { setLocale } from "../../i18n";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../web-assets", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
	};
});
vi.mock("../../kiosk-demo/flag", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../kiosk-demo/flag")>();
	return {
		...actual,
		isKioskDemo: () => false,
	};
});

const READY_ADK_STATUS = { phase: "ready" as const, message: "" };
vi.mock("../web-adk-status", () => ({
	getWebAdkStatus: () => READY_ADK_STATUS,
	subscribeWebAdkStatus: () => () => {},
}));

vi.mock("../../../apps/workspace/Editor", () => ({
	Editor: (props: { filePath: string }) => (
		<div data-testid="mock-workspace-editor" data-file-path={props.filePath} />
	),
}));

import { ChatArea } from "../../../components/ChatArea";
import WebWorkspace from "../../../apps/workspace/WebWorkspace";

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

function makeMockFile(name: string, text: string): MockFileNode {
	const node: MockFileNode = {
		kind: "file",
		name,
		content: new TextEncoder().encode(text),
		async getFile() {
			return new File([node.content as BlobPart], node.name);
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

function makeMockDir(name: string): MockDirNode {
	const children = new Map<string, MockDirNode | MockFileNode>();
	const dir: MockDirNode = {
		kind: "directory",
		name,
		children,
		async *values() {
			for (const entry of children.values()) yield entry;
		},
		async *entries() {
			for (const pair of children.entries()) yield pair;
		},
		async isSameEntry(other) {
			return other === dir;
		},
		async getDirectoryHandle(childName, opts) {
			const existing = children.get(childName);
			if (existing && existing.kind === "directory") return existing;
			if (opts?.create) {
				const created = makeMockDir(childName);
				children.set(childName, created);
				return created;
			}
			throw new DOMException(`Not found: ${childName}`, "NotFoundError");
		},
		async getFileHandle(childName, opts) {
			const existing = children.get(childName);
			if (existing && existing.kind === "file") return existing;
			if (opts?.create) {
				const created = makeMockFile(childName, "");
				children.set(childName, created);
				return created;
			}
			throw new DOMException(`Not found: ${childName}`, "NotFoundError");
		},
		async removeEntry(childName) {
			children.delete(childName);
		},
	};
	return dir;
}

describe("Wave 4.20b: working badge -> terminal, static pages publish modal, welcome.md seed removal", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		setLocale("ko");
		saveConfig({ provider: "openai", model: "gpt-4o", apiKey: "", locale: "ko" });
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		useAppStore.setState({ activeApp: "ax-dashboard" });
		useChatStore.setState({
			messages: [],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
		});
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("1) clicking [작업 중] badge switches to workspace, dispatches naia:open-vivari-terminal, and expands WebVivariTerminalPanel", async () => {
		const openTerminalSpy = vi.fn();
		window.addEventListener("naia:open-vivari-terminal", openTerminalSpy);

		try {
			render(
				<>
					<ChatArea />
					<WebVivariTerminalPanel fs={fs} guest={null} defaultExpanded={false} />
				</>,
			);

			// Initially collapsed
			const toggleBtn = screen.getByTestId("web-vivari-panel-toggle");
			expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

			await act(async () => {
				useChatStore.setState({
					isStreaming: true,
					streamingContent: "",
					streamingThinking: "",
					streamingToolCalls: [],
				});
			});

			const badge = screen.getByTestId("chat-live-progress");
			expect(badge.tagName).toBe("BUTTON");
			expect(badge.textContent).toContain("[작업 중]");

			fireEvent.click(badge);

			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(openTerminalSpy).toHaveBeenCalledTimes(1);
			await waitFor(() => {
				expect(screen.getByTestId("web-vivari-panel-toggle")).toHaveAttribute(
					"aria-expanded",
					"true",
				);
			});
		} finally {
			window.removeEventListener("naia:open-vivari-terminal", openTerminalSpy);
		}
	});

	it("2) clicking [페이지 게시] in WebWorkspace opens StaticPagesPublishModal", async () => {
		const storageRoot = makeMockDir("");
		const naiaAdk = await storageRoot.getDirectoryHandle("naia-adk", {
			create: true,
		});
		const workDir = await naiaAdk.getDirectoryHandle("work", { create: true });
		workDir.children.set(
			"index.md",
			makeMockFile("index.md", "# Hello Workspace"),
		);
		workDir.children.set(
			"demo.html",
			makeMockFile("demo.html", "<!doctype html><html><body>Demo</body></html>"),
		);

		vi.stubGlobal("navigator", {
			...window.navigator,
			storage: {
				getDirectory: vi.fn().mockResolvedValue(storageRoot),
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({
					pages: [],
					used_bytes: 0,
					quota_bytes: 5 * 1024 * 1024,
					page_count: 0,
					max_pages: 20,
					base_url: "https://p.naia.land",
					user_slug: "tester",
				}),
			}),
		);

		render(<WebWorkspace />);

		const publishBtn = await waitFor(() => {
			const btn = screen.getByTestId("web-workspace-publish-page");
			expect(btn).not.toBeDisabled();
			return btn;
		});
		expect(publishBtn.textContent).toContain("페이지 게시");

		fireEvent.click(publishBtn);

		await waitFor(() => {
			expect(
				screen.getByTestId("static-pages-modal-card"),
			).toBeInTheDocument();
		});
	});

	it("3) ensureAxSeedData creates work/index.md and does NOT create work/docs/welcome.md", async () => {
		await ensureAxSeedData(fs);

		const indexDoc = await readAxDoc("work/index.md", fs);
		expect(indexDoc).not.toBeNull();
		expect(indexDoc).toContain("#");

		const welcomeDoc = await readAxDoc("work/docs/welcome.md", fs);
		expect(welcomeDoc).toBeNull();
	});
});
