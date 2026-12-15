// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";
import * as previewCspModule from "../preview-csp";
import * as previewSwModule from "../preview-sw";

function extractShimScript(html: string): string | null {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const script = doc.head.querySelector("script[data-naia-preview-storage-shim]");
	return script?.textContent ?? null;
}

function renderPanel(content: string) {
	return render(
		<AxVibePreviewPanel
			files={[
				{
					path: "work/vibe/fieldtrip-dashboard.html",
					name: "fieldtrip-dashboard.html",
					scope: "vibe",
					size: content.length,
					preview: "",
				},
			]}
			selectedPath="work/vibe/fieldtrip-dashboard.html"
			content={content}
			dirty={false}
			onSelectFile={() => {}}
			onContentChange={() => {}}
			onSave={async () => {}}
			onCreateHtml={async () => {}}
			onUploadFile={async () => {}}
			onDownloadFile={async () => {}}
			onDeleteFile={async () => {}}
			onRequestEditWithNaia={() => {}}
		/>,
	);
}

describe("AxVibePreviewPanel safe in-memory localStorage/sessionStorage shim", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("keeps lesson sandbox without allow-same-origin and injects storage shim in desktop srcdoc preview", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		const html =
			'<!DOCTYPE html><html><head><title>체험학습</title></head><body><script>localStorage.setItem("k","v")</script></body></html>';
		renderPanel(html);

		const iframe = screen.getByTestId("ax-vibe-iframe");
		const sandbox = iframe.getAttribute("sandbox") ?? "";
		expect(sandbox).toBe("allow-scripts allow-forms allow-popups");
		expect(sandbox).not.toContain("allow-same-origin");
		expect(iframe.getAttribute("referrerpolicy")).toBe("origin");

		const srcdoc = iframe.getAttribute("srcdoc") ?? "";
		const shimCode = extractShimScript(srcdoc);
		expect(shimCode).toBeTruthy();

		const doc = new DOMParser().parseFromString(srcdoc, "text/html");
		const cspMeta = doc.head.querySelector(
			'meta[http-equiv="Content-Security-Policy"]',
		);
		expect(cspMeta?.getAttribute("content")).toBe(previewCspModule.PREVIEW_CSP);
		expect(doc.head.firstElementChild).toBe(cspMeta);
	});

	it("keeps lesson sandbox without allow-same-origin and injects storage shim in dev blob preview", async () => {
		const capturedBlobs: Blob[] = [];
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
			if (blob instanceof Blob) capturedBlobs.push(blob);
			return "blob:ax-shim-test";
		});
		URL.revokeObjectURL = vi.fn();
		try {
			renderPanel("<h1>현장학습</h1><script>localStorage.getItem('a')</script>");
			const iframe = screen.getByTestId("ax-vibe-iframe");
			const sandbox = iframe.getAttribute("sandbox") ?? "";
			expect(sandbox).toBe("allow-scripts allow-forms allow-popups");
			expect(sandbox).not.toContain("allow-same-origin");
			expect(iframe.getAttribute("referrerpolicy")).toBe("origin");

			expect(capturedBlobs).toHaveLength(1);
			const blobHtml = await capturedBlobs[0].text();
			expect(extractShimScript(blobHtml)).toBeTruthy();
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}
	});

	it("injects storage shim into HTML handed off to the SW __ax_preview/ route", async () => {
		vi.spyOn(previewSwModule, "shouldUseServiceWorkerPreview").mockReturnValue(
			true,
		);
		vi.spyOn(previewSwModule, "isWebPreviewMode").mockReturnValue(true);
		vi.spyOn(previewSwModule, "onPreviewWorkerChange").mockReturnValue(
			() => {},
		);
		vi.spyOn(previewSwModule, "deletePreviewDoc").mockResolvedValue(undefined);
		const putSpy = vi
			.spyOn(previewSwModule, "putPreviewDocResult")
			.mockResolvedValue({ ok: true });

		renderPanel(
			"<!DOCTYPE html><html><head><title>독서축제</title></head><body><div id='app'></div></body></html>",
		);

		await waitFor(() => {
			expect(putSpy).toHaveBeenCalledTimes(1);
		});
		const handedHtml = putSpy.mock.calls[0]?.[1] ?? "";
		expect(extractShimScript(handedHtml)).toBeTruthy();
	});

	it("provides working in-memory localStorage and sessionStorage when getters throw SecurityError", () => {
		const injectStorageShim = (
			previewCspModule as unknown as {
				injectPreviewStorageShim?: (html: string) => string;
			}
		).injectPreviewStorageShim;
		expect(injectStorageShim).toBeTypeOf("function");

		const out = injectStorageShim!(
			"<!DOCTYPE html><html><head><title>test</title></head><body></body></html>",
		);
		const shimCode = extractShimScript(out);
		expect(shimCode).toBeTruthy();

		// Simulate an opaque sandbox="allow-scripts" iframe window where
		// accessing window.localStorage / window.sessionStorage throws SecurityError.
		const fakeWindow: Record<string, unknown> = {};
		for (const prop of ["localStorage", "sessionStorage"]) {
			Object.defineProperty(fakeWindow, prop, {
				configurable: true,
				get() {
					const err = new Error(
						`Failed to read the '${prop}' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag.`,
					);
					err.name = "SecurityError";
					throw err;
				},
			});
		}

		// Execute the injected shim against the simulated sandboxed window.
		new Function("window", shimCode!)(fakeWindow);

		for (const prop of ["localStorage", "sessionStorage"] as const) {
			const store = fakeWindow[prop] as Storage;
			expect(store).toBeDefined();
			expect(store.length).toBe(0);
			expect(store.getItem("k")).toBeNull();
			expect(store.key(0)).toBeNull();

			store.setItem("k", "v");
			expect(store.getItem("k")).toBe("v");
			expect(store.length).toBe(1);
			expect(store.key(0)).toBe("k");
			expect(store.key(1)).toBeNull();

			store.setItem("num", 42 as unknown as string);
			expect(store.getItem("num")).toBe("42");
			expect(store.length).toBe(2);

			store.removeItem("k");
			expect(store.getItem("k")).toBeNull();
			expect(store.length).toBe(1);

			store.clear();
			expect(store.length).toBe(0);
			expect(store.getItem("num")).toBeNull();
		}
	});

	it("does not overwrite working localStorage/sessionStorage in non-sandboxed windows", () => {
		const injectStorageShim = (
			previewCspModule as unknown as {
				injectPreviewStorageShim?: (html: string) => string;
			}
		).injectPreviewStorageShim;
		expect(injectStorageShim).toBeTypeOf("function");

		const out = injectStorageShim!("<html><head></head><body></body></html>");
		const shimCode = extractShimScript(out);
		expect(shimCode).toBeTruthy();

		const realLocal = {
			length: 1,
			getItem: vi.fn(() => "real"),
			setItem: vi.fn(),
			removeItem: vi.fn(),
			clear: vi.fn(),
			key: vi.fn(() => "x"),
		};
		const realSession = {
			length: 0,
			getItem: vi.fn(() => null),
			setItem: vi.fn(),
			removeItem: vi.fn(),
			clear: vi.fn(),
			key: vi.fn(() => null),
		};
		const fakeWindow: Record<string, unknown> = {
			localStorage: realLocal,
			sessionStorage: realSession,
		};

		new Function("window", shimCode!)(fakeWindow);
		expect(fakeWindow.localStorage).toBe(realLocal);
		expect(fakeWindow.sessionStorage).toBe(realSession);
	});

	it("injects cleanly into HTML with <head>, headless fragments, and <!DOCTYPE html> documents (with and without DOMParser)", () => {
		const preparePreviewHtml = (
			previewCspModule as unknown as {
				preparePreviewHtml?: (html: string) => string;
			}
		).preparePreviewHtml;
		expect(preparePreviewHtml).toBeTypeOf("function");

		const cases = [
			{
				name: "with <head>",
				html: '<html><head><title>상담일정</title><script>localStorage.setItem("a","1")</script></head><body><p>ok</p></body></html>',
			},
			{
				name: "headless fragment",
				html: '<div id="root">fragment</div><script>localStorage.getItem("x")</script>',
			},
			{
				name: "<!DOCTYPE html> document",
				html: '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>독서축제</title></head><body><main>hi</main></body></html>',
			},
		];

		for (const { html } of cases) {
			const out = preparePreviewHtml!(html);
			const doc = new DOMParser().parseFromString(out, "text/html");
			const csp = doc.head.querySelector(
				'meta[http-equiv="Content-Security-Policy"]',
			);
			const shim = doc.head.querySelector(
				"script[data-naia-preview-storage-shim]",
			);
			expect(csp?.getAttribute("content")).toBe(previewCspModule.PREVIEW_CSP);
			expect(shim).not.toBeNull();
			expect(doc.head.firstElementChild).toBe(csp);
			// Shim must appear before any author <script> in the document
			const scripts = Array.from(doc.querySelectorAll("script"));
			expect(scripts[0]).toBe(shim);
		}

		// Also verify fallback scanner when DOMParser is unavailable
		const RealDOMParser = globalThis.DOMParser;
		vi.stubGlobal("DOMParser", undefined);
		try {
			for (const { html } of cases) {
				const out = preparePreviewHtml!(html);
				const doc = new RealDOMParser().parseFromString(out, "text/html");
				const shim = doc.head.querySelector(
					"script[data-naia-preview-storage-shim]",
				);
				expect(shim).not.toBeNull();
				const scripts = Array.from(doc.querySelectorAll("script"));
				expect(scripts[0]).toBe(shim);
			}
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
