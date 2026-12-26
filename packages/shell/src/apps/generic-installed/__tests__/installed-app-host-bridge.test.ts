// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { installInstalledAppHostBridge } from "../installed-app-host-bridge";

describe("installed-app-host-bridge naia-app:ready handshake", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("immediately posts naia-app:locale when matching naia-app:ready arrives from opaque sandbox", () => {
		const frame = document.createElement("iframe");
		frame.setAttribute(
			"sandbox",
			"allow-scripts allow-forms allow-downloads allow-popups",
		);
		const fakeWindow = { postMessage: vi.fn() } as unknown as Window;
		Object.defineProperty(frame, "contentWindow", { value: fakeWindow });

		const dispose = installInstalledAppHostBridge(
			frame,
			"https://dev.naia.land/app/paid-app-frame.html",
			"land.naia.llm-atlas",
			["locale", "model.ask"],
		);
		try {
			// Initial postLocale on install
			expect(fakeWindow.postMessage).toHaveBeenCalledTimes(1);
			vi.mocked(fakeWindow.postMessage).mockClear();

			// Wrong origin ignored
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "https://evil.example",
					data: { type: "naia-app:ready", appId: "land.naia.llm-atlas" },
				}),
			);
			expect(fakeWindow.postMessage).not.toHaveBeenCalled();

			// Wrong appId ignored
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: { type: "naia-app:ready", appId: "land.naia.other" },
				}),
			);
			expect(fakeWindow.postMessage).not.toHaveBeenCalled();

			// Matching source + opaque "null" origin + appId triggers immediate naia-app:locale
			window.dispatchEvent(
				new MessageEvent("message", {
					source: fakeWindow,
					origin: "null",
					data: { type: "naia-app:ready", appId: "land.naia.llm-atlas" },
				}),
			);
			expect(fakeWindow.postMessage).toHaveBeenCalledTimes(1);
			expect(fakeWindow.postMessage).toHaveBeenCalledWith(
				expect.objectContaining({ type: "naia-app:locale" }),
				"*",
			);
		} finally {
			dispose();
		}
	});
});
