// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KIOSK_JINA_DEFAULT_BACKGROUND } from "../../character-theme";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { resetSpeechAssetPrewarmForTests } from "../nva-speech/speech-asset-prewarm";
import { PrebakedAvatarRenderer } from "../prebaked-renderer";
import type { NvaManifest } from "../../nva";

const mockInvoke = vi.hoisted(() => vi.fn());
const mockToLocalBlobUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => mockInvoke(...args),
}));
vi.mock("../../adk-store", () => ({
	getAdkPath: () => "D:\\alpha-adk",
	toLocalBlobUrl: (...args: unknown[]) => mockToLocalBlobUrl(...args),
	readLocalBlob: () => Promise.resolve(new Blob(["nva-bytes"])),
}));

function baseManifest(): NvaManifest {
	return {
		nva_version: "0.2",
		canvas: { width: 100, height: 100 },
		background: { type: "transparent", color: "#cad8cc" },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
			talking: { clip: "clips/speech-ko.mp4", loop: true, can_talk: true },
		},
		speech_clips: {
			greeting: {
				clip: "clips/greeting.webm",
				locale: "ko-KR",
				text: "안녕하세요",
			},
		},
	};
}

function setDocumentHidden(hidden: boolean) {
	Object.defineProperty(document, "hidden", {
		value: hidden,
		configurable: true,
	});
}

function makeWebVideo(): HTMLVideoElement {
	const video = document.createElement("video");
	vi.spyOn(video, "play").mockResolvedValue();
	vi.spyOn(video, "pause").mockImplementation(() => {});
	vi.spyOn(video, "load").mockImplementation(() => {});
	return video;
}

describe("mobile avatar foreground recovery (RED)", () => {
	const idleUrl = "/app/nva/naia/clips/idle.webm";
	let renderer: PrebakedAvatarRenderer;
	let video: HTMLVideoElement;
	let onPlaybackFailure: (reason: string) => void;

	beforeEach(() => {
		mockInvoke.mockResolvedValue("");
		setWebAssetsModeForTests(true);
		setDocumentHidden(false);
		vi.useFakeTimers();
		vi.stubGlobal(
			"URL",
			class extends URL {
				static createObjectURL = vi.fn(() => "blob:recovery-idle");
				static revokeObjectURL = vi.fn();
			},
		);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("idle clip"));
		video = makeWebVideo();
		onPlaybackFailure = vi.fn();
		renderer = new PrebakedAvatarRenderer({
			manifest: baseManifest(),
			locale: "ko-KR",
			resolveAssetUrl: async (path) => `/app/nva/naia/${path}`,
			onPlaybackFailure,
		});
	});

	afterEach(() => {
		renderer.stop();
		resetSpeechAssetPrewarmForTests();
		setWebAssetsModeForTests(null);
		setDocumentHidden(false);
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("(a) resumes a paused video when returning to the foreground", async () => {
		renderer.start(video, document.createElement("canvas"));
		await vi.advanceTimersByTimeAsync(0);
		expect(video.play).toHaveBeenCalledTimes(1);
		expect(onPlaybackFailure).not.toHaveBeenCalled();

		// Mobile browser paused the <video> while hidden; resume must swallow errors.
		vi.mocked(video.play).mockRejectedValueOnce(new Error("interrupted"));
		vi.mocked(video.play).mockClear();
		Object.defineProperty(video, "readyState", { value: 4, configurable: true });
		setDocumentHidden(true);
		document.dispatchEvent(new Event("visibilitychange"));
		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(0);

		expect(video.play).toHaveBeenCalledTimes(1);
		expect(onPlaybackFailure).not.toHaveBeenCalled();
	});

	it("(b) defers background decoder errors instead of failing permanently", async () => {
		renderer.start(video, document.createElement("canvas"));
		await vi.advanceTimersByTimeAsync(0);
		expect(video.play).toHaveBeenCalledTimes(1);

		// Hardware decoder released while the tab is hidden: error must be held.
		setDocumentHidden(true);
		vi.mocked(video.play).mockRejectedValueOnce(new Error("decoder released"));
		vi.mocked(video.play).mockRejectedValueOnce(new Error("decoder released"));
		video.dispatchEvent(new Event("error"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(onPlaybackFailure).not.toHaveBeenCalled();

		// Foreground return restarts the idle clip instead of staying dead.
		vi.mocked(video.play).mockResolvedValue();
		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(video.play.mock.calls.length).toBeGreaterThan(2);
		expect(onPlaybackFailure).not.toHaveBeenCalled();
	});

	it("(c) stop() removes visibilitychange and pageshow listeners", () => {
		const docRemove = vi.spyOn(document, "removeEventListener");
		const winRemove = vi.spyOn(window, "removeEventListener");
		renderer.start(video, document.createElement("canvas"));
		renderer.stop();
		expect(docRemove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
		expect(winRemove).toHaveBeenCalledWith("pageshow", expect.any(Function));
	});
});

describe("VideoAvatarCanvas error auto-recovery (RED)", () => {
	const desktopManifest = btoa(
		JSON.stringify({
			nva_version: "0.2",
			canvas: { width: 406, height: 720 },
			animations: { idle: { clip: "clips/body.webm", loop: true, can_talk: false } },
			vrm_slots: {
				profile: { generation_mode: "prebaked_webm_only", default_locale: "ko-KR" },
				visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
				speech: {},
			},
		}),
	);

	beforeEach(async () => {
		setDocumentHidden(false);
		mockInvoke.mockImplementation((command: string) =>
			command === "read_local_binary"
				? Promise.resolve(desktopManifest)
				: Promise.reject(new Error(command)),
		);
		mockToLocalBlobUrl.mockResolvedValue("blob:nva-asset");
		vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(
			new Error("decoder failed"),
		);
		vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
		Object.defineProperty(URL, "revokeObjectURL", {
			configurable: true,
			value: vi.fn(),
		});
	});

	afterEach(() => {
		cleanup();
		setDocumentHidden(false);
		vi.restoreAllMocks();
	});

	it("(d) retries the renderer at most twice on foreground return or touch", async () => {
		const { VideoAvatarCanvas } = await import("../../../components/VideoAvatarCanvas");
		const startSpy = vi.spyOn(PrebakedAvatarRenderer.prototype, "start");
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"error",
			),
		);
		expect(startSpy).toHaveBeenCalledTimes(1);

		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.waitFor(() => expect(startSpy).toHaveBeenCalledTimes(2));

		document.dispatchEvent(new Event("touchstart"));
		await vi.waitFor(() => expect(startSpy).toHaveBeenCalledTimes(3));

		window.dispatchEvent(new Event("pageshow"));
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(startSpy).toHaveBeenCalledTimes(3);
		startSpy.mockRestore();
	});
});

describe("deleted OPFS theme background fallback (RED)", () => {
	function stubOpfsMissingFile() {
		const bg = {
			kind: "directory",
			name: "background",
			getFileHandle: async () => {
				throw new DOMException("missing", "NotFoundError");
			},
		};
		const settings = {
			kind: "directory",
			name: "naia-settings",
			getDirectoryHandle: async (part: string) => {
				if (part !== "background") throw new DOMException("missing", "NotFoundError");
				return bg;
			},
		};
		const root = {
			kind: "directory",
			name: "",
			getDirectoryHandle: async (part: string) => {
				if (part === "naia-adk") {
					return {
						kind: "directory",
						name: "naia-adk",
						getDirectoryHandle: async (sub: string) => {
							if (sub !== "naia-settings") throw new DOMException("missing", "NotFoundError");
							return settings;
						},
					};
				}
				throw new DOMException("missing", "NotFoundError");
			},
		};
		vi.stubGlobal("navigator", { storage: { getDirectory: async () => root } });
	}

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("(e) falls back to the default background when the OPFS file is gone", async () => {
		const mod = (await import("../../character-theme")) as Record<string, unknown>;
		const load = mod.loadWebThemeBackgroundUrl as (
			requested: string | undefined,
			extra: readonly string[],
		) => Promise<string>;
		stubOpfsMissingFile();
		const user = "opfs://naia-adk/naia-settings/background/mine.png";
		await expect(load(user, [user])).resolves.toBe(
			`/backgrounds/${KIOSK_JINA_DEFAULT_BACKGROUND}`,
		);
		await expect(load(user, [])).resolves.toBe(
			`/backgrounds/${KIOSK_JINA_DEFAULT_BACKGROUND}`,
		);
	});
});
