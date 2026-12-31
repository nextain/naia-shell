// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActiveAppBridge, type NaiaTool } from "../../../lib/app-registry";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { NAIA_WORD_APP_ID } from "../../workspace/WebOfficePreview";
import { createGenericInstalledApp } from "../GenericInstalledApp";

vi.mock("@tauri-apps/api/core", () => ({
	convertFileSrc: (p: string) => `http://asset.localhost/${p}`,
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../lib/slides-host-bridge", () => ({
	installSlidesHostBridge: vi.fn(() => vi.fn()),
}));
vi.mock("../../../lib/slides-files-bridge", () => ({
	installSlidesFilesBridge: vi.fn(() => vi.fn()),
}));
vi.mock("../installed-app-context-bridge", () => ({
	installInstalledAppContextBridge: vi.fn(() => vi.fn()),
}));
vi.mock("../installed-app-host-bridge", () => ({
	installInstalledAppHostBridge: vi.fn(() => vi.fn()),
}));
vi.mock("../rhwp-host-bridge", () => ({
	installRhwpHostBridge: vi.fn(() => vi.fn()),
}));

const WORD_TOOLS: NaiaTool[] = [
	{ name: "skill_word_get_outline", description: "Get document outline" },
	{ name: "skill_word_replace_text", description: "Replace text" },
	{ name: "skill_word_update_cell", description: "Update table cell" },
	{ name: "skill_word_save_to_docs", description: "Save document to docs/" },
];

describe("GenericInstalledApp tool-call bridge (15s timeout audit & sequential contract)", () => {
	beforeEach(() => {
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
		setWebAssetsModeForTests(null);
		vi.clearAllMocks();
	});

	it("handles sequential Naia Word tool calls cleanly without dropping listeners", async () => {
		const bridge = new ActiveAppBridge(NAIA_WORD_APP_ID);
		const WordApp = createGenericInstalledApp(
			"http://localhost:3000/hosted-apps/land.naia.word/index.html",
			WORD_TOOLS,
			NAIA_WORD_APP_ID,
			["locale"],
		);
		render(<WordApp naia={bridge} />);

		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		expect(iframe).not.toBeNull();
		const contentWindow = iframe.contentWindow as Window;
		expect(contentWindow).not.toBeNull();

		const receivedCalls: Array<{
			id: string;
			tool: string;
			args: Record<string, unknown>;
			targetOrigin: string;
		}> = [];

		vi.spyOn(contentWindow, "postMessage").mockImplementation(
			(msg: unknown, targetOriginOrOpts?: string | WindowPostMessageOptions) => {
				const targetOrigin =
					typeof targetOriginOrOpts === "string"
						? targetOriginOrOpts
						: (targetOriginOrOpts?.targetOrigin ?? "");
				const data = msg as {
					type: string;
					id: string;
					tool: string;
					args: Record<string, unknown>;
				};
				if (data?.type !== "naia-tool-call") return;
				receivedCalls.push({
					id: data.id,
					tool: data.tool,
					args: data.args,
					targetOrigin,
				});
				queueMicrotask(() => {
					// Distractor: wrong origin must be ignored in opaque sandbox
					window.dispatchEvent(
						new MessageEvent("message", {
							source: contentWindow,
							origin: "https://evil.example",
							data: {
								type: "naia-tool-result",
								id: data.id,
								result: "SPOOFED",
							},
						}),
					);
					// Valid opaque-sandbox reply
					window.dispatchEvent(
						new MessageEvent("message", {
							source: contentWindow,
							origin: "null",
							data: {
								type: "naia-tool-result",
								id: data.id,
								result: { ok: true, tool: data.tool },
							},
						}),
					);
				});
			},
		);

		const r1 = await bridge.callTool("skill_word_get_outline", {});
		const r2 = await bridge.callTool("skill_word_replace_text", {
			find: "겨울 코딩",
			replace: "여름 코딩",
		});
		const r3 = await bridge.callTool("skill_word_update_cell", {
			tableIndex: 0,
			row: 1,
			col: 1,
			text: "참가비 만원",
		});
		const r4 = await bridge.callTool("skill_word_get_outline", {});
		const r5 = await bridge.callTool("skill_word_save_to_docs", {
			fileName: "notice.docx",
		});

		expect(JSON.parse(r1)).toEqual({ ok: true, tool: "skill_word_get_outline" });
		expect(JSON.parse(r2)).toEqual({
			ok: true,
			tool: "skill_word_replace_text",
		});
		expect(JSON.parse(r3)).toEqual({ ok: true, tool: "skill_word_update_cell" });
		expect(JSON.parse(r4)).toEqual({ ok: true, tool: "skill_word_get_outline" });
		expect(JSON.parse(r5)).toEqual({
			ok: true,
			tool: "skill_word_save_to_docs",
		});

		expect(receivedCalls).toHaveLength(5);
		expect(new Set(receivedCalls.map((c) => c.id)).size).toBe(5);
		expect(receivedCalls.every((c) => c.targetOrigin === "*")).toBe(true);
	});

	it("preserves an in-flight tool call across rerender and effect re-registration", async () => {
		const bridge1 = new ActiveAppBridge(NAIA_WORD_APP_ID);
		const bridge2 = new ActiveAppBridge(NAIA_WORD_APP_ID);
		const WordApp = createGenericInstalledApp(
			"http://localhost:3000/hosted-apps/land.naia.word/index.html",
			WORD_TOOLS,
			NAIA_WORD_APP_ID,
			["locale"],
		);
		const { rerender } = render(<WordApp naia={bridge1} />);

		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		const contentWindow = iframe.contentWindow as Window;

		let capturedId = "";
		vi.spyOn(contentWindow, "postMessage").mockImplementation((msg: unknown) => {
			const data = msg as { type?: string; id?: string };
			if (data?.type === "naia-tool-call" && data.id) {
				capturedId = data.id;
			}
		});

		const inFlight = bridge1.callTool("skill_word_get_outline", {});
		await vi.waitFor(() => expect(capturedId).not.toBe(""));

		// Rerender with a new bridge prop -> triggers tool-registration useEffect cleanup & re-run
		rerender(<WordApp naia={bridge2} />);

		// Reply arrives after rerender -> in-flight promise must still resolve!
		window.dispatchEvent(
			new MessageEvent("message", {
				source: contentWindow,
				origin: "null",
				data: {
					type: "naia-tool-result",
					id: capturedId,
					result: { ok: true, fileName: "notice.docx" },
				},
			}),
		);

		const res = await inFlight;
		expect(JSON.parse(res)).toEqual({ ok: true, fileName: "notice.docx" });
	});

	it("returns diagnostic timeout string with tool name and 15000ms duration and cleans up listener", async () => {
		vi.useFakeTimers();
		const bridge = new ActiveAppBridge(NAIA_WORD_APP_ID);
		const WordApp = createGenericInstalledApp(
			"http://localhost:3000/hosted-apps/land.naia.word/index.html",
			WORD_TOOLS,
			NAIA_WORD_APP_ID,
			["locale"],
		);
		render(<WordApp naia={bridge} />);

		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		const contentWindow = iframe.contentWindow as Window;
		vi.spyOn(contentWindow, "postMessage").mockImplementation(() => {});

		const removeSpy = vi.spyOn(window, "removeEventListener");
		const callPromise = bridge.callTool("skill_word_get_outline", {});

		await vi.advanceTimersByTimeAsync(15_000);
		const result = await callPromise;
		expect(result).toBe(
			"(app tool timeout after 15000ms: skill_word_get_outline)",
		);
		expect(
			removeSpy.mock.calls.some(([eventName]) => eventName === "message"),
		).toBe(true);
	});

	it("cleans up pending listener and settles cleanly if component unmounts during in-flight call", async () => {
		const bridge = new ActiveAppBridge(NAIA_WORD_APP_ID);
		const WordApp = createGenericInstalledApp(
			"http://localhost:3000/hosted-apps/land.naia.word/index.html",
			WORD_TOOLS,
			NAIA_WORD_APP_ID,
			["locale"],
		);
		const { unmount } = render(<WordApp naia={bridge} />);

		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		const contentWindow = iframe.contentWindow as Window;
		const postMessageSpy = vi
			.spyOn(contentWindow, "postMessage")
			.mockImplementation(() => {});

		const removeSpy = vi.spyOn(window, "removeEventListener");
		const callPromise = bridge.callTool("skill_word_get_outline", {});
		await vi.waitFor(() => expect(postMessageSpy).toHaveBeenCalledTimes(1));

		unmount();
		const result = await callPromise;
		expect(result).toContain("unmounted");
		expect(result).toContain("skill_word_get_outline");
		expect(
			removeSpy.mock.calls.some(([eventName]) => eventName === "message"),
		).toBe(true);
	});

	it("cleans up listener immediately if postMessage throws synchronously", async () => {
		const bridge = new ActiveAppBridge(NAIA_WORD_APP_ID);
		const WordApp = createGenericInstalledApp(
			"http://localhost:3000/hosted-apps/land.naia.word/index.html",
			WORD_TOOLS,
			NAIA_WORD_APP_ID,
			["locale"],
		);
		render(<WordApp naia={bridge} />);

		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		const contentWindow = iframe.contentWindow as Window;
		vi.spyOn(contentWindow, "postMessage").mockImplementation(() => {
			throw new Error("DataCloneError");
		});

		const removeSpy = vi.spyOn(window, "removeEventListener");
		await expect(
			bridge.callTool("skill_word_get_outline", {}),
		).rejects.toThrow("DataCloneError");
		expect(
			removeSpy.mock.calls.some(([eventName]) => eventName === "message"),
		).toBe(true);
	});
});
