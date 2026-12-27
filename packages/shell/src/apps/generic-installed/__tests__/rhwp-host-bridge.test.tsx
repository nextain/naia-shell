// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../lib/i18n";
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
	RHWP_OPEN_FILE_MESSAGE_TYPE,
	RHWP_OPEN_FILE_RESULT_MESSAGE_TYPE,
	RHWP_READY_MESSAGE_TYPE,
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
			expect(msg).not.toHaveProperty("name");
			expect(msg).not.toHaveProperty("mime");
			expect(window.__NAIA_PENDING_RHWP_FILE__).toBeUndefined();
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
