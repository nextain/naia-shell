// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../lib/i18n";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../../../lib/web-runtime/web-fs";
import { subscribeAxWorkspaceChanges } from "../../ax-dashboard/ax-store";
import {
	NAIA_WORD_APP_ID,
	RHWP_APP_ID,
	RHWP_MAX_FILE_BYTES,
	RHWP_OPEN_FILE_EVENT,
	type PendingRhwpFilePayload,
} from "../../workspace/WebOfficePreview";
import { createGenericInstalledApp } from "../GenericInstalledApp";
import {
	installRhwpHostBridge,
	NAIA_WORD_OPEN_FILE_MESSAGE_TYPE,
	NAIA_WORD_OPEN_FILE_RESULT_MESSAGE_TYPE,
	NAIA_WORD_READY_MESSAGE_TYPE,
	NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
	NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
	RHWP_OPEN_FILE_MESSAGE_TYPE,
	RHWP_OPEN_FILE_RESULT_MESSAGE_TYPE,
	RHWP_READY_MESSAGE_TYPE,
	sanitizeWordSourcePath,
} from "../rhwp-host-bridge";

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

function makeFakeFrame() {
	const iframe = document.createElement("iframe");
	const postMessage = vi.fn();
	const fakeWindow = { postMessage } as unknown as Window;
	Object.defineProperty(iframe, "contentWindow", {
		value: fakeWindow,
		configurable: true,
	});
	return { iframe, fakeWindow, postMessage };
}

describe("rhwp-host-bridge — postMessage handshake for land.naia.office-rhwp", () => {
	const samplePayload: PendingRhwpFilePayload = {
		path: "opfs://naia-adk/work/01-simple-official-memo.hwpx",
		name: "01-simple-official-memo.hwpx",
		mime: "application/vnd.hancom.hwpx",
		bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]),
	};

	beforeEach(async () => {
		await setLocale("ko");
		delete window.__NAIA_PENDING_RHWP_FILE__;
	});

	afterEach(() => {
		cleanup();
		delete window.__NAIA_PENDING_RHWP_FILE__;
		vi.clearAllMocks();
	});

	it("ignores messages from untrusted/wrong event.source frames", () => {
		const { iframe, postMessage } = makeFakeFrame();
		const otherWindow = { postMessage: vi.fn() } as unknown as Window;
		window.__NAIA_PENDING_RHWP_FILE__ = samplePayload;

		const dispose = installRhwpHostBridge(iframe, RHWP_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: otherWindow,
					origin: "https://www.naia.land",
					data: {
						type: RHWP_READY_MESSAGE_TYPE,
						version: 1,
						appId: RHWP_APP_ID,
					},
				}),
			);
			expect(postMessage).not.toHaveBeenCalled();
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBe(samplePayload);
		} finally {
			dispose();
		}
	});

	it("answers naia-rhwp:ready from exact iframe with exact event.origin and clears pending payload", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		window.__NAIA_PENDING_RHWP_FILE__ = samplePayload;

		const dispose = installRhwpHostBridge(iframe, RHWP_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://www.naia.land",
					data: {
						type: RHWP_READY_MESSAGE_TYPE,
						version: 1,
						appId: RHWP_APP_ID,
					},
				}),
			);
			expect(postMessage).toHaveBeenCalledTimes(1);
			expect(postMessage).toHaveBeenCalledWith(
				{
					type: RHWP_OPEN_FILE_MESSAGE_TYPE,
					name: samplePayload.name,
					mime: samplePayload.mime,
					bytes: samplePayload.bytes,
				},
				"https://www.naia.land",
			);
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
		} finally {
			dispose();
		}
	});

	it("uses targetOrigin '*' ONLY when event.origin === 'null' (opaque sandbox) AND event.source strictly matches", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		window.__NAIA_PENDING_RHWP_FILE__ = samplePayload;

		const dispose = installRhwpHostBridge(iframe, RHWP_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: RHWP_READY_MESSAGE_TYPE,
						version: 1,
						appId: RHWP_APP_ID,
					},
				}),
			);
			expect(postMessage).toHaveBeenCalledTimes(1);
			expect(postMessage).toHaveBeenCalledWith(
				{
					type: RHWP_OPEN_FILE_MESSAGE_TYPE,
					name: samplePayload.name,
					mime: samplePayload.mime,
					bytes: samplePayload.bytes,
				},
				"*",
			);
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
		} finally {
			dispose();
		}
	});

	it("dispatches subsequent naia:rhwp-open-file events immediately once ready", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, RHWP_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: RHWP_READY_MESSAGE_TYPE,
						version: 1,
						appId: RHWP_APP_ID,
					},
				}),
			);
			expect(postMessage).not.toHaveBeenCalled();

			window.__NAIA_PENDING_RHWP_FILE__ = samplePayload;
			window.dispatchEvent(
				new CustomEvent(RHWP_OPEN_FILE_EVENT, { detail: samplePayload }),
			);
			expect(postMessage).toHaveBeenCalledTimes(1);
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
		} finally {
			dispose();
		}
	});

	it("surfaces naia-rhwp:open-file-result ok:false in GenericInstalledApp without unmounting iframe", () => {
		const RhwpApp = createGenericInstalledApp(
			"https://www.naia.land/hosted-apps/land.naia.office-rhwp/index.html",
			[],
			RHWP_APP_ID,
			["locale"],
		);
		const mockNaia = {
			onToolCall: vi.fn(() => () => {}),
		} as unknown as Parameters<typeof RhwpApp>[0]["naia"];

		render(<RhwpApp naia={mockNaia} />);
		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		expect(iframe).not.toBeNull();
		iframe.setAttribute("data-marker", "keep-mounted");

		const fakeWin = iframe.contentWindow;
		expect(fakeWin).not.toBeNull();

		// Report failure from exact iframe
		fireEvent(
			window,
			new MessageEvent("message", {
				source: fakeWin,
				origin: "null",
				data: {
					type: RHWP_OPEN_FILE_RESULT_MESSAGE_TYPE,
					ok: false,
					name: "broken.hwpx",
					error: "손상된 한글 문서입니다.",
				},
			}),
		);

		const alert = screen.getByTestId("rhwp-bridge-error");
		expect(alert.textContent).toContain("손상된 한글 문서입니다.");
		// Iframe stayed mounted!
		const sameIframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		expect(sameIframe.getAttribute("data-marker")).toBe("keep-mounted");

		// Dismiss clears banner
		fireEvent.click(screen.getByTestId("rhwp-bridge-error-dismiss"));
		expect(screen.queryByTestId("rhwp-bridge-error")).toBeNull();
	});
});

describe("rhwp-host-bridge — postMessage handshake for land.naia.word (naia-word:*)", () => {
	const docxPayload: PendingRhwpFilePayload = {
		path: "opfs://naia-adk/work/proposal.docx",
		name: "proposal.docx",
		mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]),
		targetAppId: NAIA_WORD_APP_ID,
	};

	beforeEach(async () => {
		await setLocale("ko");
		delete window.__NAIA_PENDING_RHWP_FILE__;
	});

	afterEach(() => {
		cleanup();
		delete window.__NAIA_PENDING_RHWP_FILE__;
		vi.clearAllMocks();
	});

	it("answers naia-word:ready (without version field) with naia-word:open-file { requestId, fileName, mimeType, bytes }", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		window.__NAIA_PENDING_RHWP_FILE__ = docxPayload;

		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://www.naia.land",
					data: {
						type: NAIA_WORD_READY_MESSAGE_TYPE,
						appId: NAIA_WORD_APP_ID,
						acceptedExtensions: [".docx", ".hwpx", ".hwp"],
						maxBytes: RHWP_MAX_FILE_BYTES,
					},
				}),
			);
			expect(postMessage).toHaveBeenCalledTimes(1);
			const [msg, targetOrigin] = postMessage.mock.calls[0] as [
				Record<string, unknown>,
				string,
			];
			expect(targetOrigin).toBe("https://www.naia.land");
			expect(msg.type).toBe(NAIA_WORD_OPEN_FILE_MESSAGE_TYPE);
			expect(typeof msg.requestId).toBe("string");
			expect((msg.requestId as string).length).toBeGreaterThan(0);
			expect(msg.fileName).toBe("proposal.docx");
			expect(msg.mimeType).toBe(docxPayload.mime);
			expect(msg.bytes).toBe(docxPayload.bytes);
			expect(msg.sourcePath).toBe("opfs://naia-adk/work/proposal.docx");
			expect(msg).not.toHaveProperty("name");
			expect(msg).not.toHaveProperty("mime");
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
		} finally {
			dispose();
		}
	});

	it("sanitizes sourcePath in naia-word:open-file (strips NUL/control chars, bounds to 512 chars)", () => {
		expect(sanitizeWordSourcePath("opfs://naia-adk/docs/a\u0000b\u001fc.docx")).toBe(
			"opfs://naia-adk/docs/abc.docx",
		);
		expect(sanitizeWordSourcePath("\u0000\u0007\n")).toBeUndefined();
		const longPath = `opfs://naia-adk/docs/${"a".repeat(600)}.docx`;
		expect(sanitizeWordSourcePath(longPath)?.length).toBe(512);

		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dirtyPathPayload: PendingRhwpFilePayload = {
			...docxPayload,
			path: `opfs://naia-adk/docs/\u0000notice\u0007.docx`,
		};
		window.__NAIA_PENDING_RHWP_FILE__ = dirtyPathPayload;

		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_READY_MESSAGE_TYPE,
						appId: NAIA_WORD_APP_ID,
					},
				}),
			);
			expect(postMessage).toHaveBeenCalledTimes(1);
			const [msg] = postMessage.mock.calls[0] as [Record<string, unknown>, string];
			expect(msg.sourcePath).toBe("opfs://naia-adk/docs/notice.docx");
		} finally {
			dispose();
		}
	});

	it("allows opaque 'null' origin ONLY when event.source strictly matches frame.contentWindow", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const otherWindow = { postMessage: vi.fn() } as unknown as Window;
		window.__NAIA_PENDING_RHWP_FILE__ = docxPayload;

		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			// Spoofed source with opaque origin -> rejected
			window.dispatchEvent(
				new MessageEvent("message", {
					source: otherWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_READY_MESSAGE_TYPE,
						appId: NAIA_WORD_APP_ID,
					},
				}),
			);
			expect(postMessage).not.toHaveBeenCalled();
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBe(docxPayload);

			// Exact frame source with opaque origin -> allowed with targetOrigin "*"
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_READY_MESSAGE_TYPE,
						appId: NAIA_WORD_APP_ID,
					},
				}),
			);
			expect(postMessage).toHaveBeenCalledTimes(1);
			expect(postMessage.mock.calls[0]?.[1]).toBe("*");
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
		} finally {
			dispose();
		}
	});

	it("rejects malformed or disallowed origins for naia-word:ready", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		window.__NAIA_PENDING_RHWP_FILE__ = docxPayload;

		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			for (const badOrigin of ["", "*", "javascript:alert(1)", "not-a-url"]) {
				window.dispatchEvent(
					new MessageEvent("message", {
						source: fakeWindow,
						origin: badOrigin,
						data: {
							type: NAIA_WORD_READY_MESSAGE_TYPE,
							appId: NAIA_WORD_APP_ID,
						},
					}),
				);
			}
			expect(postMessage).not.toHaveBeenCalled();
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBe(docxPayload);
		} finally {
			dispose();
		}
	});

	it("rejects empty (0 bytes) and oversized (> 25 MiB) payloads before postMessage", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const onError = vi.fn();

		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID, {
			onError,
		});
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://www.naia.land",
					data: {
						type: NAIA_WORD_READY_MESSAGE_TYPE,
						appId: NAIA_WORD_APP_ID,
					},
				}),
			);

			const emptyPayload: PendingRhwpFilePayload = {
				...docxPayload,
				bytes: new Uint8Array(0),
			};
			window.__NAIA_PENDING_RHWP_FILE__ = emptyPayload;
			window.dispatchEvent(
				new CustomEvent(RHWP_OPEN_FILE_EVENT, { detail: emptyPayload }),
			);
			expect(postMessage).not.toHaveBeenCalled();
			expect(onError).toHaveBeenLastCalledWith(
				expect.stringContaining("빈 파일"),
			);
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();

			const bigPayload: PendingRhwpFilePayload = {
				...docxPayload,
				bytes: new Uint8Array(RHWP_MAX_FILE_BYTES + 1),
			};
			window.__NAIA_PENDING_RHWP_FILE__ = bigPayload;
			window.dispatchEvent(
				new CustomEvent(RHWP_OPEN_FILE_EVENT, { detail: bigPayload }),
			);
			expect(postMessage).not.toHaveBeenCalled();
			expect(onError).toHaveBeenLastCalledWith(
				expect.stringContaining("25MB"),
			);
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
		} finally {
			dispose();
		}
	});

	it("handles naia-word:open-file-result ok:false and clears error on ok:true", () => {
		const WordApp = createGenericInstalledApp(
			"https://www.naia.land/hosted-apps/land.naia.word/index.html",
			[],
			NAIA_WORD_APP_ID,
			["locale"],
		);
		const mockNaia = {
			onToolCall: vi.fn(() => () => {}),
		} as unknown as Parameters<typeof WordApp>[0]["naia"];

		render(<WordApp naia={mockNaia} />);
		const iframe = document.querySelector(
			"iframe.generic-installed-app__iframe",
		) as HTMLIFrameElement;
		expect(iframe).not.toBeNull();
		const fakeWin = iframe.contentWindow;
		expect(fakeWin).not.toBeNull();

		fireEvent(
			window,
			new MessageEvent("message", {
				source: fakeWin,
				origin: "null",
				data: {
					type: NAIA_WORD_OPEN_FILE_RESULT_MESSAGE_TYPE,
					requestId: "req-1",
					ok: false,
					fileName: "broken.docx",
					error: "Invalid magic bytes for .docx file.",
				},
			}),
		);
		expect(screen.getByTestId("rhwp-bridge-error").textContent).toContain(
			"Invalid magic bytes for .docx file.",
		);

		fireEvent(
			window,
			new MessageEvent("message", {
				source: fakeWin,
				origin: "null",
				data: {
					type: NAIA_WORD_OPEN_FILE_RESULT_MESSAGE_TYPE,
					requestId: "req-2",
					ok: true,
					fileName: "proposal.docx",
					format: "docx",
					bytesLength: 8,
				},
			}),
		);
		expect(screen.queryByTestId("rhwp-bridge-error")).toBeNull();
	});

	it("keeps naia-word:* and naia-rhwp:* protocols strictly isolated by appId", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		window.__NAIA_PENDING_RHWP_FILE__ = docxPayload;

		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			// Legacy naia-rhwp:ready must NOT trigger naia-word bridge
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://www.naia.land",
					data: {
						type: RHWP_READY_MESSAGE_TYPE,
						version: 1,
						appId: RHWP_APP_ID,
					},
				}),
			);
			expect(postMessage).not.toHaveBeenCalled();
		} finally {
			dispose();
		}
	});
});

describe("rhwp-host-bridge — naia-word:save-to-docs host handler", () => {
	const zipDocxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
	const updatedZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 8, 7, 6]);

	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		setWebFsForTests(createMemoryWebFs());
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		vi.clearAllMocks();
	});

	it("saves valid .docx and .hwpx files into OPFS work/docs/ (and optional subDir), notifies workspace, and replies with resolved origin", async () => {
		const memFs = createMemoryWebFs();
		setWebFsForTests(memFs);
		const workspaceEvents: Array<{ scope: string; path: string; action: string }> = [];
		const unsubWorkspace = subscribeAxWorkspaceChanges((ev) => {
			workspaceEvents.push({ scope: ev.scope, path: ev.path, action: ev.action });
		});

		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "save-1",
						fileName: "notice.docx",
						overwrite: false,
						mimeType:
							"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						bytes: zipDocxBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "save-1",
					ok: true,
					path: "opfs://naia-adk/work/docs/notice.docx",
					fileName: "notice.docx",
					bytesLength: zipDocxBytes.byteLength,
					overwritten: false,
				},
				"*",
			);
			const saved = await memFs.readBytes?.("naia-adk/work/docs/notice.docx");
			expect(saved).toEqual(zipDocxBytes);
			expect(workspaceEvents).toContainEqual({
				scope: "docs",
				path: "opfs://naia-adk/work/docs/notice.docx",
				action: "write",
			});

			// Nested subDir + .hwpx + exact origin
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://dev.naia.land",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "save-2",
						fileName: "camp.hwpx",
						subDir: "2026/summer",
						overwrite: false,
						mimeType: "application/vnd.hancom.hwpx",
						bytes: zipDocxBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "save-2",
					ok: true,
					path: "opfs://naia-adk/work/docs/2026/summer/camp.hwpx",
					fileName: "camp.hwpx",
					bytesLength: zipDocxBytes.byteLength,
					overwritten: false,
				},
				"https://dev.naia.land",
			);
			expect(
				await memFs.exists("naia-adk/work/docs/2026/summer/camp.hwpx"),
			).toBe(true);
		} finally {
			dispose();
			unsubWorkspace();
		}
	});

	it("returns FILE_EXISTS without prompting when overwrite is false, and replaces when overwrite is true and host confirms", async () => {
		const memFs = createMemoryWebFs();
		await memFs.writeBytes("naia-adk/work/docs/notice.docx", zipDocxBytes);
		setWebFsForTests(memFs);

		const confirmOverwrite = vi.fn().mockResolvedValue(true);
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID, {
			confirmOverwrite,
		});
		try {
			// Default overwrite (omitted -> false)
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "exists-1",
						fileName: "notice.docx",
						mimeType:
							"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
			expect(postMessage).toHaveBeenLastCalledWith(
				expect.objectContaining({
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "exists-1",
					ok: false,
					errorCode: "FILE_EXISTS",
					path: "opfs://naia-adk/work/docs/notice.docx",
				}),
				"*",
			);
			expect(confirmOverwrite).not.toHaveBeenCalled();
			// Original bytes untouched
			expect(await memFs.readBytes?.("naia-adk/work/docs/notice.docx")).toEqual(
				zipDocxBytes,
			);

			// Explicit overwrite: true with host confirmation -> ok: true, overwritten: true
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "overwrite-1",
						fileName: "notice.docx",
						overwrite: true,
						mimeType:
							"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
			expect(confirmOverwrite).toHaveBeenCalledTimes(1);
			expect(confirmOverwrite).toHaveBeenCalledWith(
				"opfs://naia-adk/work/docs/notice.docx",
				"notice.docx",
			);
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "overwrite-1",
					ok: true,
					path: "opfs://naia-adk/work/docs/notice.docx",
					fileName: "notice.docx",
					bytesLength: updatedZipBytes.byteLength,
					overwritten: true,
				},
				"*",
			);
			expect(await memFs.readBytes?.("naia-adk/work/docs/notice.docx")).toEqual(
				updatedZipBytes,
			);

			// Non-existent file with overwrite: true does NOT prompt and returns overwritten: false
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "new-file-1",
						fileName: "brand-new.docx",
						overwrite: true,
						mimeType:
							"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
			expect(confirmOverwrite).toHaveBeenCalledTimes(1);
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "new-file-1",
					ok: true,
					path: "opfs://naia-adk/work/docs/brand-new.docx",
					fileName: "brand-new.docx",
					bytesLength: updatedZipBytes.byteLength,
					overwritten: false,
				},
				"*",
			);
		} finally {
			dispose();
		}
	});

	it("returns OVERWRITE_DECLINED and preserves original bytes when confirmOverwrite returns false or throws", async () => {
		const memFs = createMemoryWebFs();
		await memFs.writeBytes("naia-adk/work/docs/notice.docx", zipDocxBytes);
		setWebFsForTests(memFs);

		const confirmOverwrite = vi
			.fn()
			.mockResolvedValueOnce(false)
			.mockRejectedValueOnce(new Error("dialog failed"));
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID, {
			confirmOverwrite,
		});
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "decline-1",
						fileName: "notice.docx",
						overwrite: true,
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "decline-1",
					ok: false,
					errorCode: "OVERWRITE_DECLINED",
					path: "opfs://naia-adk/work/docs/notice.docx",
					error: "User declined overwriting the existing file.",
				},
				"*",
			);
			expect(await memFs.readBytes?.("naia-adk/work/docs/notice.docx")).toEqual(
				zipDocxBytes,
			);

			// Throwing confirmOverwrite also fails closed
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "decline-throw",
						fileName: "notice.docx",
						overwrite: true,
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "decline-throw",
					ok: false,
					errorCode: "OVERWRITE_DECLINED",
					path: "opfs://naia-adk/work/docs/notice.docx",
					error: "User declined overwriting the existing file.",
				},
				"*",
			);
			expect(await memFs.readBytes?.("naia-adk/work/docs/notice.docx")).toEqual(
				zipDocxBytes,
			);
		} finally {
			dispose();
		}
	});

	it("fails closed with OVERWRITE_DECLINED when confirmOverwrite is omitted and window.confirm returns false or is unavailable", async () => {
		const memFs = createMemoryWebFs();
		await memFs.writeBytes("naia-adk/work/docs/notice.docx", zipDocxBytes);
		setWebFsForTests(memFs);

		const originalConfirm = window.confirm;
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			// Case 1: window.confirm returns false
			const confirmSpy = vi.fn().mockReturnValue(false);
			window.confirm = confirmSpy;
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "win-confirm-false",
						fileName: "notice.docx",
						overwrite: true,
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
			expect(confirmSpy).toHaveBeenCalledWith(
				'기존 파일("notice.docx")을 덮어쓰시겠습니까?',
			);
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "win-confirm-false",
					ok: false,
					errorCode: "OVERWRITE_DECLINED",
					path: "opfs://naia-adk/work/docs/notice.docx",
					error: "User declined overwriting the existing file.",
				},
				"*",
			);
			expect(await memFs.readBytes?.("naia-adk/work/docs/notice.docx")).toEqual(
				zipDocxBytes,
			);

			// Case 2: window.confirm is unavailable
			(window as unknown as { confirm?: unknown }).confirm = undefined;
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "win-confirm-unavailable",
						fileName: "notice.docx",
						overwrite: true,
						bytes: updatedZipBytes,
					},
				}),
			);

			await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
			expect(postMessage).toHaveBeenLastCalledWith(
				{
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "win-confirm-unavailable",
					ok: false,
					errorCode: "OVERWRITE_DECLINED",
					path: "opfs://naia-adk/work/docs/notice.docx",
					error: "User declined overwriting the existing file.",
				},
				"*",
			);
			expect(await memFs.readBytes?.("naia-adk/work/docs/notice.docx")).toEqual(
				zipDocxBytes,
			);
		} finally {
			window.confirm = originalConfirm;
			dispose();
		}
	});

	it("rejects invalid fileName, path traversal subDir, bad magic bytes, and oversized files", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			const badNames = [
				"",
				"../escape.docx",
				"sub/notice.docx",
				"sub\\notice.docx",
				"C:notice.docx",
				"notice..docx",
				"notice\u0000.docx",
				"notice.txt",
				"notice.hwp",
				".docx",
				`${"a".repeat(160)}.docx`,
			];
			for (const [idx, badName] of badNames.entries()) {
				window.dispatchEvent(
					new MessageEvent("message", {
						source: fakeWindow,
						origin: "null",
						data: {
							type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
							requestId: `bad-name-${idx}`,
							fileName: badName,
							bytes: zipDocxBytes,
						},
					}),
				);
				expect(postMessage).toHaveBeenLastCalledWith(
					expect.objectContaining({
						type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
						requestId: `bad-name-${idx}`,
						ok: false,
						errorCode: "INVALID_NAME",
					}),
					"*",
				);
			}

			const badSubDirs = [
				"../escape",
				"a/../b",
				"/leading",
				"trailing/",
				"a//b",
				".",
				"a\\b",
				"C:drive",
				"a\u0000b",
				"a".repeat(161),
			];
			for (const [idx, badSubDir] of badSubDirs.entries()) {
				window.dispatchEvent(
					new MessageEvent("message", {
						source: fakeWindow,
						origin: "null",
						data: {
							type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
							requestId: `bad-subdir-${idx}`,
							fileName: "notice.docx",
							subDir: badSubDir,
							bytes: zipDocxBytes,
						},
					}),
				);
				expect(postMessage).toHaveBeenLastCalledWith(
					expect.objectContaining({
						type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
						requestId: `bad-subdir-${idx}`,
						ok: false,
						errorCode: "INVALID_SUBDIR",
					}),
					"*",
				);
			}

			// Invalid magic bytes
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "bad-magic",
						fileName: "notice.docx",
						bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
					},
				}),
			);
			expect(postMessage).toHaveBeenLastCalledWith(
				expect.objectContaining({
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "bad-magic",
					ok: false,
					errorCode: "INVALID_FORMAT",
				}),
				"*",
			);

			// Oversized payload (> 25 MiB)
			const oversized = new Uint8Array(RHWP_MAX_FILE_BYTES + 1);
			oversized.set([0x50, 0x4b, 0x03, 0x04], 0);
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "too-large",
						fileName: "notice.docx",
						bytes: oversized,
					},
				}),
			);
			expect(postMessage).toHaveBeenLastCalledWith(
				expect.objectContaining({
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "too-large",
					ok: false,
					errorCode: "FILE_TOO_LARGE",
				}),
				"*",
			);
		} finally {
			dispose();
		}
	});

	it("returns UNSUPPORTED_HOST on desktop mode without a sanctioned binary write bridge", () => {
		setWebAssetsModeForTests(false);
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const dispose = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		try {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://dev.naia.land",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "desktop-1",
						fileName: "notice.docx",
						bytes: zipDocxBytes,
					},
				}),
			);
			expect(postMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					type: NAIA_WORD_SAVE_TO_DOCS_RESULT_MESSAGE_TYPE,
					requestId: "desktop-1",
					ok: false,
					errorCode: "UNSUPPORTED_HOST",
				}),
				"https://dev.naia.land",
			);
		} finally {
			dispose();
		}
	});

	it("ignores save-to-docs from wrong source, missing requestId, or non-word appId", () => {
		const { iframe, fakeWindow, postMessage } = makeFakeFrame();
		const otherWindow = { postMessage: vi.fn() } as unknown as Window;
		const disposeWord = installRhwpHostBridge(iframe, NAIA_WORD_APP_ID);
		const disposeRhwp = installRhwpHostBridge(iframe, RHWP_APP_ID);
		try {
			// Spoofed source
			window.dispatchEvent(
				new MessageEvent("message", {
					source: otherWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "spoof-1",
						fileName: "notice.docx",
						bytes: zipDocxBytes,
					},
				}),
			);
			// Missing requestId
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: {
						type: NAIA_WORD_SAVE_TO_DOCS_MESSAGE_TYPE,
						requestId: "",
						fileName: "notice.docx",
						bytes: zipDocxBytes,
					},
				}),
			);
			expect(postMessage).not.toHaveBeenCalled();
		} finally {
			disposeWord();
			disposeRhwp();
		}
	});
});
