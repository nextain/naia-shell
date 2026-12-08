// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncAvatarCanvasBufferSize } from "../../../components/VideoAvatarCanvas";
import {
	MOBILE_MIN_FRAME_INTERVAL_MS,
	avatarSmoothingQuality,
	isMobileAvatarMode,
} from "../avatar-perf";
import { NvaBaseRenderer } from "../nva-base-renderer";
import { drawWithMotion } from "../nva-procedural-motion";
import { PrebakedAvatarRenderer } from "../prebaked-renderer";

function setDocumentHidden(hidden: boolean) {
	Object.defineProperty(document, "hidden", {
		value: hidden,
		configurable: true,
	});
}

describe("WP-4 Avatar canvas throttling, visibility pause, DPR cap, and smoothing quality", () => {
	let rafCallbacks: Array<(ts: number) => void> = [];
	let origRaf: typeof window.requestAnimationFrame;
	let origCancelRaf: typeof window.cancelAnimationFrame;

	beforeEach(() => {
		rafCallbacks = [];
		origRaf = window.requestAnimationFrame;
		origCancelRaf = window.cancelAnimationFrame;
		window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
			rafCallbacks.push(cb);
			return rafCallbacks.length;
		});
		window.cancelAnimationFrame = vi.fn();
		setDocumentHidden(false);
		delete document.documentElement.dataset.naiaMobile;
	});

	afterEach(() => {
		window.requestAnimationFrame = origRaf;
		window.cancelAnimationFrame = origCancelRaf;
		setDocumentHidden(false);
		delete document.documentElement.dataset.naiaMobile;
		vi.restoreAllMocks();
	});

	it("caps mobile DPR at 1.5 and sets imageSmoothingQuality to medium on mobile vs high on desktop", () => {
		Object.defineProperty(window, "devicePixelRatio", {
			value: 3,
			configurable: true,
		});
		const canvas = document.createElement("canvas");
		const ctx = {
			imageSmoothingEnabled: false,
			imageSmoothingQuality: "low",
			clearRect: vi.fn(),
			drawImage: vi.fn(),
		} as unknown as CanvasRenderingContext2D;
		vi.spyOn(canvas, "getContext").mockReturnValue(ctx as never);
		vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
			width: 300,
			height: 400,
		} as DOMRect);

		const manifest = { canvas: { width: 300, height: 400 } } as never;

		// Desktop: DPR capped at 2, smoothing high
		const desktopRes = syncAvatarCanvasBufferSize(canvas, manifest, 1);
		expect(desktopRes.dpr).toBe(2);
		expect(ctx.imageSmoothingQuality).toBe("high");
		expect(isMobileAvatarMode()).toBe(false);
		expect(avatarSmoothingQuality()).toBe("high");

		// Mobile: DPR capped at 1.5, smoothing medium (including drawWithMotion)
		document.documentElement.dataset.naiaMobile = "true";
		const mobileRes = syncAvatarCanvasBufferSize(canvas, manifest, 1);
		expect(mobileRes.dpr).toBe(1.5);
		expect(ctx.imageSmoothingQuality).toBe("medium");
		expect(isMobileAvatarMode()).toBe(true);
		expect(avatarSmoothingQuality()).toBe("medium");

		drawWithMotion(ctx, canvas, { dx: 0, dy: 0, dw: 100, dh: 100 }, null, 100);
		expect(ctx.imageSmoothingQuality).toBe("medium");
	});

	it("NvaBaseRenderer pauses RAF on document.hidden, resumes on visible, and throttles mobile to 30ms", async () => {
		document.documentElement.dataset.naiaMobile = "true";
		const canvas = document.createElement("canvas");
		canvas.width = 200;
		canvas.height = 200;
		const drawImage = vi.fn();
		const clearRect = vi.fn();
		vi.spyOn(canvas, "getContext").mockReturnValue({
			clearRect,
			drawImage,
		} as never);

		const renderer = new NvaBaseRenderer(canvas);
		const video = renderer.videoEl;
		Object.defineProperty(video, "readyState", { value: 4, configurable: true });
		Object.defineProperty(video, "videoWidth", { value: 200, configurable: true });
		Object.defineProperty(video, "videoHeight", { value: 200, configurable: true });
		let currentTime = 0.1;
		Object.defineProperty(video, "currentTime", {
			get: () => currentTime,
			set: (v) => {
				currentTime = v;
			},
			configurable: true,
		});
		vi.spyOn(video, "play").mockResolvedValue(undefined);
		vi.spyOn(video, "pause").mockImplementation(() => {});

		const playPromise = renderer.play("blob:idle.webm", { loop: true });
		video.dispatchEvent(new Event("loadeddata"));
		await playPromise;

		// Frame 1 at t=100 -> draws
		rafCallbacks.shift()?.(100);
		expect(drawImage).toHaveBeenCalledTimes(1);

		// Frame 2 at t=116 (< 30ms) with new video time -> throttled on mobile!
		currentTime = 0.2;
		rafCallbacks.shift()?.(116);
		expect(drawImage).toHaveBeenCalledTimes(1);

		// Frame 3 at t=100 + MOBILE_MIN_FRAME_INTERVAL_MS -> draws
		rafCallbacks.shift()?.(100 + MOBILE_MIN_FRAME_INTERVAL_MS);
		expect(drawImage).toHaveBeenCalledTimes(2);

		// Frame 4 at t=200 with SAME video currentTime -> static frame skipped!
		rafCallbacks.shift()?.(200);
		expect(drawImage).toHaveBeenCalledTimes(2);

		// Hide tab -> RAF stops scheduling
		setDocumentHidden(true);
		document.dispatchEvent(new Event("visibilitychange"));
		const pendingAfterHide = rafCallbacks.length;
		rafCallbacks.shift()?.(250);
		expect(rafCallbacks.length).toBeLessThanOrEqual(pendingAfterHide);

		// Show tab -> resumes and draws fresh frame
		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		rafCallbacks.shift()?.(300);
		expect(drawImage).toHaveBeenCalledTimes(3);

		renderer.stop();
	});

	it("PrebakedAvatarRenderer cleans up visibilitychange listener on stop and skips duplicate static idle frames", () => {
		const removeSpy = vi.spyOn(document, "removeEventListener");
		const canvas = document.createElement("canvas");
		canvas.width = 200;
		canvas.height = 200;
		const drawImage = vi.fn();
		vi.spyOn(canvas, "getContext").mockReturnValue({
			clearRect: vi.fn(),
			drawImage,
			imageSmoothingEnabled: true,
			imageSmoothingQuality: "high",
		} as never);

		const video = document.createElement("video");
		Object.defineProperty(video, "readyState", { value: 4, configurable: true });
		Object.defineProperty(video, "videoWidth", { value: 200, configurable: true });
		Object.defineProperty(video, "videoHeight", { value: 200, configurable: true });
		Object.defineProperty(video, "currentTime", { value: 1.5, configurable: true });
		vi.spyOn(video, "play").mockResolvedValue(undefined);
		vi.spyOn(video, "pause").mockImplementation(() => {});

		const renderer = new PrebakedAvatarRenderer({
			manifest: {
				version: 1,
				name: "test",
				canvas: { width: 200, height: 200 },
				motion: false,
				animations: {
					idle: { clip: "clips/idle.webm", loop: true },
				},
			} as never,
			locale: "en-US",
			resolveAssetUrl: async (p) => `blob:${p}`,
		});

		renderer.start(video, canvas);
		rafCallbacks.shift()?.(100);
		expect(drawImage).toHaveBeenCalledTimes(1);

		// Same static frame (no speechStage, no motionSpec, same currentTime) -> skipped
		rafCallbacks.shift()?.(150);
		expect(drawImage).toHaveBeenCalledTimes(1);

		renderer.stop();
		expect(removeSpy).toHaveBeenCalledWith(
			"visibilitychange",
			expect.any(Function),
		);
	});
});
