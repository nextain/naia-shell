// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildPreviewUrl,
	deletePreviewDoc,
	isTauriPreviewHost,
	onPreviewWorkerChange,
	putPreviewDoc,
	putPreviewDocResult,
} from "../preview-sw";

describe("preview-sw (lesson handoff to the service worker)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("returns false when no service worker controls the page", async () => {
		vi.stubGlobal("navigator", {});
		await expect(putPreviewDoc("t1", "<h1>x</h1>", "web")).resolves.toBe(
			false,
		);
		await expect(deletePreviewDoc("t1", "web")).resolves.toBeUndefined();
		await expect(putPreviewDoc("t1", "<h1>x</h1>", "development")).resolves.toBe(
			false,
		);
	});

	it("puts the document and resolves true on ack", async () => {
		const posted: unknown[] = [];
		const controller = {
			postMessage: (msg: unknown, transfer: unknown[]) => {
				posted.push(msg);
				const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
				port.postMessage({ ok: true });
			},
		};
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve(),
				controller,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
			await expect(putPreviewDoc("tok-1", "<h1>lesson</h1>", "web")).resolves.toBe(
			true,
		);
		expect(posted).toHaveLength(1);
		expect(posted[0]).toMatchObject({
			type: "AX_PREVIEW_PUT",
			token: "tok-1",
		});
	});

	it("builds same-base preview URLs", () => {
		expect(buildPreviewUrl("/app/", "tok-1")).toBe(
			"/app/__ax_preview/tok-1",
		);
	});

	it("does not hang when service worker registration never settles", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDoc("tok-hang", "<h1>lesson</h1>", "web", {
				readyTimeoutMs: 20,
				roundtripMs: 20,
			}),
		).resolves.toBe(false);
	});

	it("reports a bounded status instead of hanging on registration failure", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-hang", "<h1>lesson</h1>", "web", {
				readyTimeoutMs: 20,
				roundtripMs: 20,
			}),
		).resolves.toMatchObject({ ok: false, reason: "register-timeout" });
	});

	it("reports ack failures instead of resolving true", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve(),
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-nocontroller", "<h1>lesson</h1>", "web", {
				readyTimeoutMs: 20,
				roundtripMs: 20,
			}),
		).resolves.toMatchObject({ ok: false });
	});

	it("notifies worker replacement listeners and unsubscribes", async () => {
		const seen: unknown[] = [];
		const listeners = new Map<string, (event: unknown) => void>();
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve(),
				controller: {},
				addEventListener: (type: string, fn: (event: unknown) => void) => {
					listeners.set(type, fn);
				},
				removeEventListener: (type: string) => {
					listeners.delete(type);
				},
			},
		});
		const stop = onPreviewWorkerChange(() => seen.push("changed"));
		listeners.get("controllerchange")?.({});
		expect(seen).toEqual(["changed"]);
		stop();
		listeners.get("controllerchange")?.({});
		expect(seen).toHaveLength(1);
	});

	it("detects the Tauri desktop host", () => {
		expect(isTauriPreviewHost()).toBe(false);
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => {} });
		expect(isTauriPreviewHost()).toBe(true);
	});
});
