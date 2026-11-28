// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildPreviewUrl,
	deletePreviewDoc,
	putPreviewDoc,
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
});
