// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
} from "../../../apps/ax-dashboard/ax-tool-specs";
import { executeAxTool } from "../../../apps/ax-dashboard/ax-tools";
import { subscribeAxWorkspaceChanges } from "../../../apps/ax-dashboard/ax-store";
import { resolveWebThemeBackground } from "../../character-theme";
import { MODEL_FACING_TOOL_KEEP_LIST } from "../../model-facing-tools";
import { createAgentBridge, type WorkerLike } from "../agent-bridge";
import {
	getVivariSessionSnapshot,
	resetVivariSessionMonitorForTests,
} from "../vivari-session-monitor";
import { WEB_BACKGROUND_ASSETS, setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs } from "../web-fs";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../kiosk-demo/flag", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../kiosk-demo/flag")>();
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

vi.mock("../../../apps/workspace/WebVivariTerminalPanel", () => ({
	WebVivariTerminalPanel: () => null,
}));

vi.mock("../../../apps/workspace/Editor", () => ({
	Editor: (props: { filePath: string }) => (
		<div data-testid="mock-workspace-editor" data-file-path={props.filePath} />
	),
}));

import WebWorkspace from "../../../apps/workspace/WebWorkspace";

function makeFakeWorker() {
	let port: MessagePort | null = null;
	const worker: WorkerLike = {
		postMessage(message: unknown, transfer?: Transferable[]) {
			const msg = message as { kind?: string };
			if (msg?.kind === "naia-agent-connect" && transfer?.[0]) {
				port = transfer[0] as MessagePort;
				port.start?.();
			}
		},
		addEventListener() {},
	};
	return {
		worker,
		emitFromWorker(chunk: Record<string, unknown>) {
			if (!port) throw new Error("worker port not ready");
			port.postMessage(JSON.stringify(chunk));
		},
	};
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

function makeFileNode(name: string, data: string | Uint8Array = ""): MockFileNode {
	const node: MockFileNode = {
		kind: "file",
		name,
		content: typeof data === "string" ? new TextEncoder().encode(data) : data.slice(),
		async getFile() {
			const bytes = node.content.slice();
			const file = new File([bytes], name);
			Object.defineProperty(file, "arrayBuffer", {
				value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
			});
			return file;
		},
		async createWritable() {
			const chunks: Uint8Array[] = [];
			return {
				async write(chunk) {
					if (typeof chunk === "string") {
						chunks.push(new TextEncoder().encode(chunk));
					} else if (chunk instanceof Blob) {
						chunks.push(new Uint8Array(await chunk.arrayBuffer()));
					} else if (ArrayBuffer.isView(chunk)) {
						chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
					} else {
						chunks.push(new Uint8Array(chunk));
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

describe("Wave 4.20f: Rich direct-engine trace, binary-safe rename, Explorer rename, Sky Garden MP4 & Settings prefetch", () => {
	const originalStorage = navigator.storage;
	const originalLocks = navigator.locks;

	beforeEach(() => {
		resetVivariSessionMonitorForTests();
		window.localStorage.clear();
	});

	afterEach(() => {
		cleanup();
		resetVivariSessionMonitorForTests();
		vi.restoreAllMocks();
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: originalLocks,
		});
	});

	it("1. agent-bridge buffers thinking deltas into concise reasoning events and includes tool_call args + tool_result previews with secret masking", async () => {
		const fake = makeFakeWorker();
		const bridge = createAgentBridge({
			createWorker: () => fake.worker,
			emit: () => {},
			getFs: () => createMemoryWebFs(),
		});
		bridge.start({ model: null });

		bridge.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-w420f-trace",
				messages: [{ role: "user", content: "Rename report.hwpx" }],
			}),
		);

		// Emit fragmented thinking tokens (should NOT emit one event per token)
		fake.emitFromWorker({ type: "thinking", requestId: "req-w420f-trace", text: "파일 " });
		fake.emitFromWorker({ type: "thinking", requestId: "req-w420f-trace", text: "목록을 확인하고 " });
		fake.emitFromWorker({ type: "thinking", requestId: "req-w420f-trace", text: "이름을 바꿉니다.\n" });
		fake.emitFromWorker({ type: "reasoning", requestId: "req-w420f-trace", text: "남은 추론" });

		// Tool call should flush pending reasoning buffer AND include key args
		fake.emitFromWorker({
			type: "tool_call",
			requestId: "req-w420f-trace",
			toolName: "skill_ax_doc_rename",
			args: {
				fromPath: "work/report.hwpx",
				toPath: "work/final-report.hwpx",
			},
		});

		// Tool result should include concise preview & mask secrets
		fake.emitFromWorker({
			type: "tool_result",
			requestId: "req-w420f-trace",
			toolName: "skill_ax_doc_rename",
			result: "Renamed OK using Bearer secret_tok_999 and " + "x".repeat(200),
		});

		// Error tool_result
		fake.emitFromWorker({
			type: "tool_result",
			requestId: "req-w420f-trace",
			toolName: "skill_ax_doc_write",
			isError: true,
			error: "Target conflict with sk-live-secret123",
		});

		fake.emitFromWorker({ type: "finish", requestId: "req-w420f-trace" });

		await vi.waitFor(() => {
			expect(getVivariSessionSnapshot().status).toBe("idle");
		});

		const events = getVivariSessionSnapshot().events;
		const reasoningEvents = events.filter((e) => e.kind === "reasoning");
		expect(reasoningEvents.length).toBe(2);
		expect(reasoningEvents[0].summary).toContain("파일 목록을 확인하고 이름을 바꿉니다.");
		expect(reasoningEvents[1].summary).toContain("남은 추론");

		const toolCallEvt = events.find((e) => e.kind === "tool_call");
		expect(toolCallEvt?.summary).toContain("skill_ax_doc_rename");
		expect(toolCallEvt?.summary).toContain("work/report.hwpx");
		expect(toolCallEvt?.summary).toContain("work/final-report.hwpx");

		const toolResults = events.filter((e) => e.kind === "tool_result");
		expect(toolResults).toHaveLength(2);
		expect(toolResults[0].summary).toContain("Renamed OK");
		expect(toolResults[0].summary).not.toContain("secret_tok_999");
		expect(toolResults[0].summary.length).toBeLessThanOrEqual(210);
		expect(toolResults[1].summary).toContain("Target conflict");
		expect(toolResults[1].summary).not.toContain("sk-live-secret123");
	});

	it("2. skill_ax_doc_rename is registered and performs binary-safe OPFS rename with traversal/collision guards and workspace notification", async () => {
		expect(AX_TOOL_NAMES).toContain("skill_ax_doc_rename");
		expect(AX_DASHBOARD_TOOLS.some((t) => t.name === "skill_ax_doc_rename")).toBe(true);
		expect(MODEL_FACING_TOOL_KEEP_LIST).toContain("skill_ax_doc_rename");

		const fs = createMemoryWebFs();
		const hwpxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80, 0x7f, 0x42]);
		await fs.writeBytes("naia-adk/work/original.hwpx", hwpxBytes);
		await fs.writeBytes("naia-adk/work/existing.hwpx", new Uint8Array([1, 2, 3]));

		const received: Array<{ path: string; action: string }> = [];
		const unsub = subscribeAxWorkspaceChanges((ev) => {
			received.push({ path: ev.path, action: ev.action });
		});

		try {
			// Path traversal rejected
			const traversal = await executeAxTool(
				"skill_ax_doc_rename",
				{ fromPath: "work/original.hwpx", toPath: "work/../escape.hwpx" },
				{ fs },
			);
			expect(traversal.isError).toBe(true);

			// Collision rejected by default
			const collision = await executeAxTool(
				"skill_ax_doc_rename",
				{ fromPath: "work/original.hwpx", toPath: "work/existing.hwpx" },
				{ fs },
			);
			expect(collision.isError).toBe(true);

			// Valid binary rename
			const renamed = await executeAxTool(
				"skill_ax_doc_rename",
				{ fromPath: "work/original.hwpx", toPath: "work/renamed.hwpx" },
				{ fs },
			);
			expect(renamed.isError).toBeFalsy();
			expect(await fs.exists("naia-adk/work/original.hwpx")).toBe(false);
			const copied = await fs.readBytes?.("naia-adk/work/renamed.hwpx");
			expect(copied).toEqual(hwpxBytes);
			await vi.waitFor(() => {
				expect(received.some((e) => e.path === "work/renamed.hwpx")).toBe(true);
			});
		} finally {
			unsub();
		}
	});

	it("3. Explorer (WebWorkspace) supports renaming binary files & folders with validation and updates open file path", async () => {
		const opfsRoot = makeDirNode("");
		const adkDir = makeDirNode("naia-adk");
		const workDir = makeDirNode("work");
		const subDir = makeDirNode("drafts");
		const hwpxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xde, 0xad, 0xbe, 0xef]);

		workDir.children.set("index.md", makeFileNode("index.md", "# Index"));
		workDir.children.set("report.hwpx", makeFileNode("report.hwpx", hwpxBytes));
		subDir.children.set("nested.md", makeFileNode("nested.md", "# Nested"));
		workDir.children.set("drafts", subDir);
		adkDir.children.set("work", workDir);
		opfsRoot.children.set("naia-adk", adkDir);

		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: async () => opfsRoot },
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: async (_name: string, cb: () => Promise<unknown>) => cb(),
			},
		});

		render(<WebWorkspace />);

		// Wait for work folder and index.md to appear
		const indexBtn = await screen.findByRole("button", { name: /index\.md/ });
		expect(indexBtn).toBeInTheDocument();

		// Open context menu on index.md and click 이름 변경
		fireEvent.contextMenu(indexBtn);
		const renameMenuItem = await screen.findByRole("menuitem", { name: "이름 변경" });
		fireEvent.click(renameMenuItem);

		const renameInput = await screen.findByTestId("web-workspace-rename-input");
		// Invalid name containing '/' should be rejected
		fireEvent.change(renameInput, { target: { value: "bad/name.md" } });
		fireEvent.submit(screen.getByTestId("web-workspace-rename-form"));
		expect(await screen.findByRole("alert")).toBeInTheDocument();

		// Valid rename of currently open index.md -> home.md
		fireEvent.change(renameInput, { target: { value: "home.md" } });
		fireEvent.submit(screen.getByTestId("web-workspace-rename-form"));

		await waitFor(() => {
			expect(workDir.children.has("home.md")).toBe(true);
			expect(workDir.children.has("index.md")).toBe(false);
		});
		// Open file editor path updated to home.md
		await waitFor(() => {
			expect(screen.getByTestId("mock-workspace-editor")).toHaveAttribute(
				"data-file-path",
				"opfs://naia-adk/work/home.md",
			);
		});

		// Rename folder drafts -> archive recursively
		const draftsSummary = await screen.findByText(/📁 drafts/);
		fireEvent.contextMenu(draftsSummary);
		fireEvent.click(await screen.findByRole("menuitem", { name: "이름 변경" }));
		const folderRenameInput = await screen.findByTestId("web-workspace-rename-input");
		fireEvent.change(folderRenameInput, { target: { value: "archive" } });
		fireEvent.submit(screen.getByTestId("web-workspace-rename-form"));

		await waitFor(() => {
			expect(workDir.children.has("archive")).toBe(true);
			expect(workDir.children.has("drafts")).toBe(false);
		});
		const archiveNode = workDir.children.get("archive") as MockDirNode;
		expect(archiveNode.children.has("nested.md")).toBe(true);
	});

	it("4. naia-sky-garden-live.mp4 exists in public/backgrounds and is wired into web-assets & character-theme while preserving webp fallback", () => {
		const publicBgPath = resolve(
			__dirname,
			"../../../../public/backgrounds/naia-sky-garden-live.mp4",
		);
		expect(existsSync(publicBgPath)).toBe(true);

		const liveAsset = WEB_BACKGROUND_ASSETS.find(
			(a) => a.filename === "naia-sky-garden-live.mp4",
		);
		expect(liveAsset).toMatchObject({
			filename: "naia-sky-garden-live.mp4",
			url: "/backgrounds/naia-sky-garden-live.mp4",
			kind: "video",
		});

		const posterAsset = WEB_BACKGROUND_ASSETS.find(
			(a) => a.filename === "naia-sky-garden.webp",
		);
		expect(posterAsset).toMatchObject({
			filename: "naia-sky-garden.webp",
			kind: "image",
		});

		const resolved = resolveWebThemeBackground("naia-sky-garden-live.mp4");
		expect(resolved).toEqual({
			filename: "naia-sky-garden-live.mp4",
			url: "/backgrounds/naia-sky-garden-live.mp4",
			fallbackUsed: false,
		});
	});

	it("5. SettingsTab idle prefetch runs on native narrow portrait via requestIdleCallback or 2s setTimeout fallback and skips wide desktop (P0-4)", async () => {
		const settingsMod = (await import("../../../apps/settings/index")) as {
			scheduleSettingsTabPreload?: (loadFn?: () => Promise<unknown>) => void;
		};
		expect(typeof settingsMod.scheduleSettingsTabPreload).toBe("function");

		try {
			// Wide desktop viewport skips preload under P0-4 cold-boot budget
			setWebAssetsModeForTests(false);
			document.documentElement.removeAttribute("data-naia-mobile");
			Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
			Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
			const desktopMock = vi.fn().mockResolvedValue({});
			settingsMod.scheduleSettingsTabPreload!(desktopMock);
			expect(desktopMock).not.toHaveBeenCalled();

			// Native narrow portrait runs requestIdleCallback or 2s setTimeout fallback
			document.documentElement.setAttribute("data-naia-mobile", "true");
			const loadMock = vi.fn().mockResolvedValue({});
			const idleMock = vi.fn((cb: () => void) => {
				cb();
				return 1;
			});
			(window as Window & { requestIdleCallback?: unknown }).requestIdleCallback = idleMock;

			settingsMod.scheduleSettingsTabPreload!(loadMock);
			expect(idleMock).toHaveBeenCalledTimes(1);
			expect(loadMock).toHaveBeenCalledTimes(1);

			// Fallback to setTimeout (~2000ms) when requestIdleCallback is unavailable
			(window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback = undefined;
			vi.useFakeTimers();
			try {
				const loadFallbackMock = vi.fn().mockResolvedValue({});
				settingsMod.scheduleSettingsTabPreload!(loadFallbackMock);
				expect(loadFallbackMock).not.toHaveBeenCalled();
				vi.advanceTimersByTime(2000);
				expect(loadFallbackMock).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		} finally {
			setWebAssetsModeForTests(null);
			document.documentElement.removeAttribute("data-naia-mobile");
		}
	});
});
