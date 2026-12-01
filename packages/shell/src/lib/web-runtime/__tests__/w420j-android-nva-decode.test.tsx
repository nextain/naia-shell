// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../web-assets";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(() => Promise.resolve("")),
}));

vi.mock("../../adk-store", () => ({
	getAdkPath: vi.fn().mockReturnValue(null),
	readLocalBlob: vi.fn().mockResolvedValue(new Uint8Array()),
	toLocalBlobUrl: vi.fn().mockResolvedValue("blob:mock"),
}));

vi.mock("../../broadcast-audio-bridge", () => ({
	isBroadcastActive: vi.fn().mockReturnValue(false),
	useBroadcastBridge: vi.fn().mockReturnValue({ state: "idle" }),
}));

import { VideoAvatarCanvas } from "../../../components/VideoAvatarCanvas";

describe("Wave 4.20j: Android Chrome NVA decode <video> visibility & mobile gesture-unlock", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		vi.stubEnv("MODE", "web");
		setWebAssetsModeForTests(true);
		globalThis.fetch = vi.fn(
			async () => new Response("not found", { status: 404 }),
		) as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		globalThis.fetch = originalFetch;
		setWebAssetsModeForTests(null);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("1. renders decode <video> with compositor-visible 16x16 / opacity 0.01 / zIndex -1 and autoPlay + muted + playsInline", () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		const video = container.querySelector("video") as HTMLVideoElement | null;
		expect(video).not.toBeNull();
		if (!video) return;

		expect(video.autoplay || video.hasAttribute("autoplay")).toBe(true);
		expect(video.muted).toBe(true);
		expect(video.playsInline || video.hasAttribute("playsinline")).toBe(true);
		expect(video.style.position).toBe("absolute");
		expect(video.style.width).toBe("16px");
		expect(video.style.height).toBe("16px");
		expect(video.style.opacity).toBe("0.01");
		expect(video.style.zIndex).toBe("-1");
		expect(video.style.pointerEvents).toBe("none");
	});

	it("2. registers passive pointerdown/touchstart listeners on document to retry video.play() when paused with src, and cleans up on unmount", async () => {
		const addSpy = vi.spyOn(document, "addEventListener");
		const removeSpy = vi.spyOn(document, "removeEventListener");

		const { container, unmount } = render(<VideoAvatarCanvas nvaModel="naia" />);
		const video = container.querySelector("video") as HTMLVideoElement | null;
		expect(video).not.toBeNull();
		if (!video) return;

		const pointerAdd = addSpy.mock.calls.find(([type]) => type === "pointerdown");
		const touchAdd = addSpy.mock.calls.find(([type]) => type === "touchstart");
		expect(pointerAdd).toBeDefined();
		expect(touchAdd).toBeDefined();
		expect(pointerAdd?.[2]).toEqual(expect.objectContaining({ passive: true }));
		expect(touchAdd?.[2]).toEqual(expect.objectContaining({ passive: true }));

		let paused = true;
		let src = "";
		Object.defineProperty(video, "paused", {
			configurable: true,
			get: () => paused,
		});
		Object.defineProperty(video, "src", {
			configurable: true,
			get: () => src,
			set: (value: string) => {
				src = value;
			},
		});
		const playMock = vi
			.fn()
			.mockRejectedValueOnce(new Error("NotAllowedError"))
			.mockResolvedValue(undefined);
		video.play = playMock as unknown as HTMLVideoElement["play"];

		// Empty src: should NOT attempt play()
		document.dispatchEvent(new Event("pointerdown"));
		document.dispatchEvent(new Event("touchstart"));
		expect(playMock).not.toHaveBeenCalled();

		// Paused + src set: pointerdown retries play() and catches rejection safely
		src = "blob:https://www.naia.land/nva-idle";
		document.dispatchEvent(new Event("pointerdown"));
		expect(playMock).toHaveBeenCalledTimes(1);

		// Paused + src set: touchstart also retries play()
		document.dispatchEvent(new Event("touchstart"));
		expect(playMock).toHaveBeenCalledTimes(2);

		// Already playing (paused = false): should NOT call play()
		paused = false;
		document.dispatchEvent(new Event("pointerdown"));
		document.dispatchEvent(new Event("touchstart"));
		expect(playMock).toHaveBeenCalledTimes(2);

		// Unmount: listeners must be removed
		paused = true;
		unmount();
		expect(
			removeSpy.mock.calls.some(([type]) => type === "pointerdown"),
		).toBe(true);
		expect(
			removeSpy.mock.calls.some(([type]) => type === "touchstart"),
		).toBe(true);

		document.dispatchEvent(new Event("pointerdown"));
		document.dispatchEvent(new Event("touchstart"));
		expect(playMock).toHaveBeenCalledTimes(2);
	});
});
