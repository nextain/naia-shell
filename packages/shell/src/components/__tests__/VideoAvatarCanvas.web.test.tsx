/**
 * 합병 전 VideoAvatarCanvas 웹 스위트(로컬 `/nva/` 매니페스트 직접 재생·프리웜,
 * OPFS 발견) 보존본. 데스크톱 폴백 스위트(`VideoAvatarCanvas.test.tsx`)와 함께 돈다.
 */
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { getLocale, setLocale, t } from "../../lib/i18n";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import {
	clearCameraActions,
	getCameraActions,
} from "../../lib/avatar/camera-actions";
import {
	getUiPreferencesSnapshot,
	patchUiPreferences,
	resetUiPreferencesForTests,
	UI_PREFERENCE_KEYS,
} from "../../lib/ui-preferences";
import {
	getDefaultNvaPan,
	getDefaultNvaZoom,
	VideoAvatarCanvas,
} from "../VideoAvatarCanvas";

const mockInvoke = vi.hoisted(() => vi.fn());
const mockGetAdkPath = vi.hoisted(() => vi.fn(() => "D:\\alpha-adk"));
const mockToLocalBlobUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, ...args: unknown[]) =>
		command === "frontend_log" ? Promise.resolve() : mockInvoke(command, ...args),
}));
vi.mock("../../lib/adk-store", () => ({
	getAdkPath: () => mockGetAdkPath(),
	toLocalBlobUrl: (...args: unknown[]) => mockToLocalBlobUrl(...args),
}));
const manifest = btoa(
	JSON.stringify({
		nva_version: "0.2",
		canvas: { width: 406, height: 720 },
		animations: {
			idle: { clip: "clips/body.webm", loop: true, can_talk: false },
 speak: { clip: "clips/speak.webm", loop: true, can_talk: true, face_bbox: [0.25,0.08,0.5,0.34] },
		},
		vrm_slots: {
			profile: {
				generation_mode: "prebaked_webm_only",
				default_locale: "ko-KR",
			},
			visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
			speech: {},
		},
	}),
);
const gestureManifest = btoa(
	JSON.stringify({
		nva_version: "0.2",
		canvas: { width: 406, height: 720 },
		animations: {
			idle: { clip: "clips/body.webm", loop: true, can_talk: false },
			wave: {
				clip: "clips/wave.webm",
				loop: false,
				can_talk: false,
				label: "Wave",
			},
		},
		vrm_slots: {
			profile: {
				generation_mode: "prebaked_webm_only",
				default_locale: "ko-KR",
			},
			visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
			speech: {},
		},
	}),
);
let activeManifest = manifest;

const webManifestJson = JSON.stringify({
	nva_version: "0.2",
	canvas: { width: 720, height: 1280 },
	animations: {
		idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
		talking: { clip: "clips/talking-ko.webm", loop: true, can_talk: true },
	},
	stacked_alpha: {
		layout: "color-top-alpha-bottom",
		clips: {
			"clips/idle.webm": "clips/idle.stacked.mp4",
			"clips/talking-ko.webm": "clips/talking-ko.stacked.mp4",
		},
	},
});

function mockWebAvatarAssets(manifestJson = webManifestJson) {
	return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
		String(url).endsWith("/manifest.json")
			? new Response(manifestJson)
			: new Response("clip bytes"),
	);
}

describe("VideoAvatarCanvas pre-baked contract", () => {
	beforeEach(() => {
		activeManifest = manifest;
		mockInvoke.mockReset();
		mockGetAdkPath.mockReset();
		mockGetAdkPath.mockReturnValue("D:\\alpha-adk");
		mockInvoke.mockImplementation((command: string) =>
			command === "read_local_binary"
				? Promise.resolve(activeManifest)
				: Promise.reject(new Error(command)),
		);
		mockToLocalBlobUrl.mockResolvedValue("blob:nva-asset");
		vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
		vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
		vi.stubGlobal("URL", class extends URL {
			static createObjectURL = vi.fn(() => "blob:web-nva-asset");
			static revokeObjectURL = vi.fn();
		});
	});
	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		clearCameraActions();
		resetUiPreferencesForTests();
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		useCascadeAvatarStore.getState().setRenderer(null);
	});

	it("stays transparent after decoder rejection without retrying", async () => {
		vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValue(
			new Error("appsink not found"),
		);
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(
				container.querySelector('[data-video-avatar-mode="error"]'),
			).toBeTruthy(),
		);
		expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
			"data-video-avatar-mode",
			"error",
		);
		expect(
			(
				container.querySelector(
					"[data-video-avatar-prebaked]",
				) as HTMLCanvasElement | null
			)?.style.visibility,
		).toBe("hidden");
		expect(useCascadeAvatarStore.getState().renderer).toBeNull();
		expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
	});

	it("falls back when decoder never starts", async () => {
		vi.useFakeTimers();
		vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(
			() => new Promise(() => {}),
		);
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await act(async () => {});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		expect(
			container.querySelector('[data-video-avatar-mode="error"]'),
		).toBeTruthy();
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("canvas")).toHaveStyle({ visibility: "hidden" });
		cleanup();
		vi.useRealTimers();
	});

	it("loads WebM slots without probing or starting cascade", async () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"prebaked",
			),
		);
		expect(
			container.querySelector("[data-video-avatar-prebaked]"),
		).toBeTruthy();
		expect(
			(
				container.querySelector(
					"[data-video-avatar-prebaked]",
				) as HTMLCanvasElement | null
			)?.style.visibility,
		).toBe("visible");
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"start_voxcpm2",
			expect.anything(),
		);
		expect(useCascadeAvatarStore.getState().renderer).toBeTruthy();
	});

	it("works without a detected GPU because no GPU probe is made", async () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		expect(new Set(mockInvoke.mock.calls.map(([command]) => command))).toEqual(
			new Set(["read_local_binary"]),
		);
	});

	it("clamps, saves, and resets zoom together with pan via canvas buffer sizing instead of CSS scale", async () => {
		setWebAssetsModeForTests(true);
		mockWebAvatarAssets(atob(manifest));
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		const canvas = container.querySelector(
			"[data-video-avatar-prebaked]",
		) as HTMLCanvasElement;
		expect(canvas.style.transform).not.toContain("scale(");
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "0.78");
		expect(canvas.style.transform).toContain("-8px");
		expect(canvas.width).toBe(Math.round(406 * 0.78));

		act(() => {
			getCameraActions().zoom(9);
			getCameraActions().pan(12, -8);
			getCameraActions().save();
		});
		expect(canvas.style.transform).toContain("translate(");
		expect(canvas.style.transform).toContain("12px");
		expect(canvas.style.transform).toContain("-16px");
		expect(canvas.style.transform).not.toContain("scale(");
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "3");
		expect(canvas.width).toBe(406 * 3);
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom]).toBe(3);
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan]).toEqual({
			x: 12,
			y: -16,
		});

		act(() => getCameraActions().zoom(-20));
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "0.5");
		expect(canvas.width).toBe(Math.round(406 * 0.5));
		act(() => getCameraActions().reset());
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "0.78");
		expect(canvas.width).toBe(Math.round(406 * 0.78));
		expect(canvas.style.transform).toContain("-8px");
		expect(
			getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom],
		).toBeUndefined();
		expect(
			getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan],
		).toBeUndefined();
	});

	it("sizes canvas buffer to displayWidth * zoom * dpr (at dpr=2 zoom=1.5 and zoom=2) with imageSmoothingQuality='high'", async () => {
		setWebAssetsModeForTests(true);
		const origDpr = window.devicePixelRatio;
		Object.defineProperty(window, "devicePixelRatio", {
			configurable: true,
			value: 2,
		});
		mockWebAvatarAssets();
		const rectSpy = vi
			.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect")
			.mockReturnValue({
				width: 405,
				height: 720,
				top: 0,
				left: 0,
				right: 405,
				bottom: 720,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			} as DOMRect);

		const { container } = render(<VideoAvatarCanvas nvaModel="jina" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		const canvas = container.querySelector(
			"[data-video-avatar-prebaked]",
		) as HTMLCanvasElement;

		// At dpr=2, web default zoom=0.78: buffer is displaySize * 0.78 * 2
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "0.78");
		expect(canvas.width).toBe(Math.round(405 * 0.78 * 2));
		expect(canvas.height).toBe(Math.round(720 * 0.78 * 2));

		// At dpr=2, zoom=1.5: buffer is zoomedDisplaySize * 2 (405 * 1.5 * 2 = 1215), >= 720
		act(() => {
			getCameraActions().zoom(0.72);
		});
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "1.5");
		expect(canvas.width).toBe(Math.round(405 * 1.5 * 2));
		expect(canvas.height).toBe(Math.round(720 * 1.5 * 2));
		expect(canvas.width).toBeGreaterThanOrEqual(720);

		// At zoom=2: canvas.width is displayWidth * 2 * dpr
		act(() => {
			getCameraActions().zoom(0.5);
		});
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "2");
		expect(canvas.width).toBe(405 * 2 * 2);
		expect(canvas.height).toBe(720 * 2 * 2);
		expect(canvas.style.transform).not.toContain("scale(");

		rectSpy.mockRestore();
		Object.defineProperty(window, "devicePixelRatio", {
			configurable: true,
			value: origDpr,
		});
	});

	it("uses a non-passive wheel handler and exposes only manifest gestures", async () => {
		activeManifest = gestureManifest;
		const addListener = vi.spyOn(HTMLElement.prototype, "addEventListener");
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		expect(
			addListener.mock.calls.some(
				([type, , options]) =>
					type === "wheel" &&
					typeof options === "object" &&
					options?.passive === false,
			),
		).toBe(true);
		const area = container.querySelector("[data-video-avatar]") as HTMLElement;
		act(() => fireEvent.wheel(area, { deltaY: -120, cancelable: true }));
		const canvas = container.querySelector(
			"[data-video-avatar-prebaked]",
		) as HTMLCanvasElement;
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "1.1");
		expect(canvas.width).toBe(Math.round(406 * 1.1));
		expect(getCameraActions().getGestureActions()).toEqual([
			{ key: "wave", label: "Wave" },
		]);
		await expect(getCameraActions().playAction("missing")).resolves.toBe(false);
		await expect(getCameraActions().playAction("wave")).resolves.toBe(true);
	});

	it("fetches /nva/<bundle>/manifest.json without invoke or getAdkPath in web mode and prefers .stacked.mp4 over .webm on Chrome UA", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
		);
		const fetchSpy = mockWebAvatarAssets();

		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"prebaked",
			),
		);
		await vi.waitFor(() => {
			const video = container.querySelector("video");
			expect(video?.dataset.naiaClipUrl).toBe(
				"/nva/naia/clips/idle.stacked.mp4",
			);
		});
		expect(fetchSpy).toHaveBeenCalledWith("/nva/naia/manifest.json");
		expect(mockInvoke).not.toHaveBeenCalled();
		expect(mockGetAdkPath).not.toHaveBeenCalled();
	});

	it("keeps an unbaked clip on the WebM runtime path when no stacked mapping exists", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
		);
		const fetchSpy = mockWebAvatarAssets(
			JSON.stringify({ ...JSON.parse(webManifestJson), stacked_alpha: undefined }),
		);

		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"prebaked",
			),
		);
		await vi.waitFor(() => {
			const video = container.querySelector("video");
			expect(video?.dataset.naiaClipUrl).toBe("/nva/naia/clips/idle.webm");
		});
		expect(fetchSpy).toHaveBeenCalledWith("/nva/naia/manifest.json");
		expect(mockInvoke).not.toHaveBeenCalled();
		expect(mockGetAdkPath).not.toHaveBeenCalled();
	});

	it("resolves .stacked.mp4 clip URL on WebKit/Safari UA in web mode without calling invoke", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
		);
		const fetchSpy = mockWebAvatarAssets();

		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"prebaked",
			),
		);
		await vi.waitFor(() => {
			const video = container.querySelector("video");
			expect(video?.dataset.naiaClipUrl).toBe(
				"/nva/naia/clips/idle.stacked.mp4",
			);
		});
		expect(fetchSpy).toHaveBeenCalledWith("/nva/naia/manifest.json");
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	describe.each([
		[1280, 720],
		[390, 844],
	])("R17 uploaded OPFS .nva archive (%i×%i)", (width, height) => {
		it("plays an OPFS-imported .nva archive without HTTP fetch or Tauri invoke and reports corrupt archives", async () => {
			const { strToU8, zipSync } = await import("fflate");
			const prevViewport: [number, number] = [
				window.innerWidth,
				window.innerHeight,
			];
			[window.innerWidth, window.innerHeight] = [width, height];
			setWebAssetsModeForTests(true);
			mockGetAdkPath.mockReturnValue(null as unknown as string);
			const fetchSpy = vi
				.spyOn(globalThis, "fetch")
				.mockRejectedValue(new Error("unexpected_http_fetch"));

			const validZip = zipSync({
				"manifest.json": strToU8(webManifestJson),
				"clips/idle.webm": strToU8("idle-webm"),
				"clips/idle.stacked.mp4": strToU8("idle-stacked-mp4"),
				"clips/talking-ko.webm": strToU8("talk-webm"),
				"clips/talking-ko.stacked.mp4": strToU8("talk-stacked-mp4"),
			});
			const validFile = new File([validZip as BlobPart], "내 아바타.nva", {
				type: "application/zip",
			});
			const brokenFile = new File([strToU8("broken")], "깨진.nva", {
				type: "application/zip",
			});
			const origStorage = window.navigator.storage;
			Object.defineProperty(window.navigator, "storage", {
				configurable: true,
				value: {
					getDirectory: async () => ({
						getDirectoryHandle: async (name: string) => {
							if (name !== "naia-adk")
								throw new DOMException("Missing", "NotFoundError");
							return {
								getDirectoryHandle: async (sub: string) => {
									if (sub !== "naia-settings")
										throw new DOMException("Missing", "NotFoundError");
									return {
										getDirectoryHandle: async (leaf: string) => {
											if (leaf !== "nva-files")
												throw new DOMException("Missing", "NotFoundError");
											return {
												getFileHandle: async (fname: string) => {
													if (fname === "내 아바타.nva")
														return { getFile: async () => validFile };
													if (fname === "깨진.nva")
														return { getFile: async () => brokenFile };
													throw new DOMException("Missing", "NotFoundError");
												},
											};
										},
									};
								},
							};
						},
					}),
				},
			});

			try {
				const { container, rerender } = render(
					<VideoAvatarCanvas nvaModel="내 아바타.nva" />,
				);
				await vi.waitFor(() =>
					expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
						"data-video-avatar-mode",
						"prebaked",
					),
				);
				await vi.waitFor(() => {
					const video = container.querySelector("video");
					expect(video?.dataset.naiaClipUrl).toBe(
						"opfs://naia-adk/naia-settings/nva-files/내 아바타.nva/clips/idle.stacked.mp4",
					);
				});
				expect(fetchSpy).not.toHaveBeenCalled();
				expect(mockInvoke).not.toHaveBeenCalled();

				rerender(<VideoAvatarCanvas nvaModel="깨진.nva" />);
				await vi.waitFor(() =>
					expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
						"data-video-avatar-mode",
						"error",
					),
				);
				expect(useCascadeAvatarStore.getState().nvaLoadError).toContain(
					"nva_invalid_zip",
				);
			} finally {
				Object.defineProperty(window.navigator, "storage", {
					configurable: true,
					value: origStorage,
				});
				[window.innerWidth, window.innerHeight] = prevViewport;
			}
		});
	});

	describe.each([[1280, 720], [390, 844]])("R48 web viewport %i×%i", (width, height) => {
		const idleUrl = "/app/nva/naia/clips/idle.webm";
		const manifestUrl = "/app/nva/naia/manifest.json";
		const atlasUrl = "/app/nva/naia/speech/atlas.bin";
		const speechManifest = JSON.stringify({
			...JSON.parse(webManifestJson),
			stacked_alpha: undefined,
			speech_motion: { atlas: "speech/atlas.bin" },
		});
		let viewport: [number, number];
		let locale: ReturnType<typeof getLocale>;

		beforeEach(async () => {
			locale = getLocale();
			await setLocale("ko");
			viewport = [window.innerWidth, window.innerHeight];
			[window.innerWidth, window.innerHeight] = [width, height];
			vi.stubEnv("BASE_URL", "/app/");
			vi.stubGlobal("createImageBitmap", vi.fn());
			vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
				clearRect: vi.fn(),
			} as unknown as ReturnType<HTMLCanvasElement["getContext"]>);
			setWebAssetsModeForTests(true);
		});

		afterEach(async () => {
			[window.innerWidth, window.innerHeight] = viewport;
			await setLocale(locale);
		});

		it("loads the first idle clip once and plays it before the speech atlas completes", async () => {
			let finishAtlas!: (response: Response) => void;
			const atlas = new Promise<Response>((resolve) => { finishAtlas = resolve; });
			const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
				if (url === manifestUrl) return new Response(speechManifest);
				if (url === atlasUrl) return atlas;
				return new Response("clip bytes");
			});
			let warmAssets: Promise<void> | undefined;
			const unsubscribe = useCascadeAvatarStore.subscribe(({ renderer }) => {
				if (width > 600) warmAssets ??= renderer?.warmSpeechAssets?.();
			});
			try {
				const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
				await vi.waitFor(() => {
					const video = container.querySelector(`video[data-naia-clip-url="${idleUrl}"]`);
					expect(video).toHaveAttribute("src", "blob:web-nva-asset");
					expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
				});
				expect(fetchSpy.mock.calls[1]?.[0]).toBe(idleUrl);
				if (width > 600) expect(fetchSpy).toHaveBeenCalledWith(atlasUrl);
				else expect(fetchSpy).not.toHaveBeenCalledWith(atlasUrl);
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute("data-video-avatar-mode", "prebaked");
				finishAtlas(new Response("atlas bytes"));
				await warmAssets;
				expect(fetchSpy.mock.calls.filter(([url]) => url === idleUrl)).toHaveLength(1);
				expect(mockInvoke).not.toHaveBeenCalled();
			} finally {
				unsubscribe();
				finishAtlas(new Response("atlas bytes"));
			}
		});

		it("shows the existing failure notice after two 403 responses", async () => {
			vi.useFakeTimers();
			const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
				url === manifestUrl ? new Response(speechManifest) : new Response(null, { status: 403 }),
			);
			const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
			await act(async () => { await vi.advanceTimersByTimeAsync(0); });
			expect(fetchSpy.mock.calls.filter(([url]) => url === idleUrl)).toHaveLength(1);
			expect(container.querySelector("output[data-video-avatar-status='error']")).toBeNull();
			await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
			const status = container.querySelector("output[data-video-avatar-status='error']");
			expect(status).toHaveAttribute("aria-live", "polite");
			expect(status).toHaveTextContent(width === 390
				? "아바타 영상을 불러오지 못했습니다. 배경 화면으로 대화를 계속할 수 있습니다."
				: t("avatar.videoFailed"));
			expect(container.querySelector("canvas[data-video-avatar-prebaked]")).toHaveStyle({ visibility: "hidden" });
			expect(useCascadeAvatarStore.getState().renderer).toBeNull();
			expect(fetchSpy.mock.calls.filter(([url]) => url === idleUrl)).toHaveLength(2);
			expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
		});
	});

	it("rejects invalid bundle names in web mode without calling fetch or invoke", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(new Response(webManifestJson, { status: 200 }));

		for (const badModel of ["", "Naia", "../etc", "naia/Bad_Name", "naia$"]) {
			cleanup();
			useCascadeAvatarStore.getState().setRenderer(null);
			useCascadeAvatarStore.getState().setNvaLoadError(null);
			const { container } = render(<VideoAvatarCanvas nvaModel={badModel} />);
			await vi.waitFor(() =>
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
					"data-video-avatar-mode",
					"error",
				),
			);
			expect(
				container.querySelector("output[data-video-avatar-status='error']"),
			).toBeTruthy();
			expect(
				container.querySelector("video")?.dataset.naiaClipUrl,
			).toBeUndefined();
			expect(useCascadeAvatarStore.getState().renderer).toBeNull();
			expect(useCascadeAvatarStore.getState().nvaLoadError).toBe(
				badModel === "" ? "missing-nva-model" : "invalid-nva-model",
			);
		}
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("enters error state in web mode when manifest fetch returns 404 without calling invoke or passing clips to renderer", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(new Response("Not Found", { status: 404 }));

		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"error",
			),
		);
		expect(fetchSpy).toHaveBeenCalledWith("/nva/naia/manifest.json");
		expect(mockInvoke).not.toHaveBeenCalled();
		expect(
			container.querySelector("output[data-video-avatar-status='error']"),
		).toBeTruthy();
		expect(
			container.querySelector("video")?.dataset.naiaClipUrl,
		).toBeUndefined();
		expect(useCascadeAvatarStore.getState().renderer).toBeNull();
		expect(useCascadeAvatarStore.getState().nvaLoadError).toContain("HTTP 404");
	});

	it("enters error state in web mode when manifest JSON is malformed or missing required fields without calling invoke", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		const invalidPayloads = [
			"{not-valid-json",
			JSON.stringify({ nva_version: "0.2" }),
			JSON.stringify({ ...JSON.parse(webManifestJson), animations: {} }),
		];

		for (const payload of invalidPayloads) {
			cleanup();
			useCascadeAvatarStore.getState().setRenderer(null);
			useCascadeAvatarStore.getState().setNvaLoadError(null);
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
				new Response(payload, { status: 200 }),
			);

			const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
			await vi.waitFor(() =>
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
					"data-video-avatar-mode",
					"error",
				),
			);
			expect(
				container.querySelector("output[data-video-avatar-status='error']"),
			).toBeTruthy();
			expect(
				container.querySelector("video")?.dataset.naiaClipUrl,
			).toBeUndefined();
			expect(useCascadeAvatarStore.getState().renderer).toBeNull();
			expect(useCascadeAvatarStore.getState().nvaLoadError).toBeTruthy();
		}
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("rejects manifest clip relative paths containing '..' in web mode without calling invoke or passing clips to renderer", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		const traversalManifest = JSON.stringify({
			nva_version: "0.2",
			canvas: { width: 720, height: 1280 },
			animations: {
				idle: {
					clip: "clips/../../secret.webm",
					loop: true,
					can_talk: false,
				},
			},
		});
		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			new Response(traversalManifest, { status: 200 }),
		);

		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-mode",
				"error",
			),
		);
		expect(mockInvoke).not.toHaveBeenCalled();
		expect(
			container.querySelector("output[data-video-avatar-status='error']"),
		).toBeTruthy();
		expect(
			container.querySelector("video")?.dataset.naiaClipUrl,
		).toBeUndefined();
		expect(useCascadeAvatarStore.getState().renderer).toBeNull();
		expect(useCascadeAvatarStore.getState().nvaLoadError).toContain(
			"Invalid NVA asset path",
		);
	});

	it("rejects manifest speech clip paths containing '..' across speech_clips, prebaked_speech, and vrm_slots.speech (default and by_locale) in web mode without calling invoke or registering renderer", async () => {
		setWebAssetsModeForTests(true);
		mockGetAdkPath.mockReturnValue(null as unknown as string);
		const speechTraversalManifests = [
			{
				speech_clips: {
					"speech-ko": { clip: "clips/../../escape-speech-clips.webm", text: "안녕" },
				},
			},
			{
				speech_clips: {
					"speech-ko": {
						clip: "clips/talking-ko.webm",
						by_locale: { "en-US": { clip: "../escape-speech-clips-locale.webm" } },
					},
				},
			},
			{
				prebaked_speech: {
					utterances: {
						hello: { clip: "clips/../escape-prebaked.webm", text: "안녕" },
					},
				},
			},
			{
				prebaked_speech: {
					utterances: {
						hello: {
							clip: "clips/talking-ko.webm",
							by_locale: { "ko-KR": { clip: "clips/../../escape-prebaked-locale.webm" } },
						},
					},
				},
			},
			{
				vrm_slots: {
					speech: {
						hello: { clip: "../escape-vrm-speech.webm", text: "안녕" },
					},
				},
			},
			{
				vrm_slots: {
					speech: {
						hello: {
							clip: "clips/talking-ko.webm",
							by_locale: { "ko-KR": { clip: "clips/../../escape-vrm-speech-locale.webm" } },
						},
					},
				},
			},
		];

		for (const extra of speechTraversalManifests) {
			cleanup();
			useCascadeAvatarStore.getState().setRenderer(null);
			useCascadeAvatarStore.getState().setNvaLoadError(null);
			const payload = JSON.stringify({
				nva_version: "0.2",
				canvas: { width: 720, height: 1280 },
				animations: {
					idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
				},
				...extra,
			});
			vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
				new Response(payload, { status: 200 }),
			);

			const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
			await vi.waitFor(() =>
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
					"data-video-avatar-mode",
					"error",
				),
			);
			expect(
				container.querySelector("output[data-video-avatar-status='error']"),
			).toBeTruthy();
			expect(
				container.querySelector("video")?.dataset.naiaClipUrl,
			).toBeUndefined();
			expect(useCascadeAvatarStore.getState().renderer).toBeNull();
			expect(useCascadeAvatarStore.getState().nvaLoadError).toContain(
				"Invalid NVA asset path",
			);
		}
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("keeps the default full-body canvas transform during Slides presentation", async () => {
		setWebAssetsModeForTests(true);
		mockWebAvatarAssets();
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar-loaded='true']")).toBeTruthy(),
		);
		const canvas = container.querySelector("canvas[data-video-avatar-prebaked]") as HTMLCanvasElement;
		expect(canvas.getAttribute("data-presentation-crop")).toBeNull();
		expect(canvas.style.transform).toContain("--naia-width, 320px");
		expect(canvas.style.transform).not.toContain("scale(");
		expect(canvas).toHaveAttribute("data-video-avatar-zoom", "0.78");
		expect(canvas.style.transform).toContain("-8px");
		expect(canvas.style.transformOrigin).toBe("");
		expect(canvas.style.maxWidth).toBe("min(100%, calc(var(--naia-vh, 1vh) * 56))");
		expect(canvas.style.maxHeight).toBe("92%");
	});

	it("returns web default zoom 0.78 and pan {x:0,y:-8} while keeping desktop defaults 1 and {x:0,y:0}", () => {
		expect(getDefaultNvaZoom(true)).toBe(0.78);
		expect(getDefaultNvaPan(true)).toEqual({ x: 0, y: -8 });
		expect(getDefaultNvaZoom(false)).toBe(1);
		expect(getDefaultNvaPan(false)).toEqual({ x: 0, y: 0 });
	});

	it("uses web default zoom 0.78 and pan -8px when no saved preference exists, and honors saved custom zoom and pan", async () => {
		setWebAssetsModeForTests(true);
		mockWebAvatarAssets();
		const { container, unmount } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		const defaultCanvas = container.querySelector(
			"[data-video-avatar-prebaked]",
		) as HTMLCanvasElement;
		expect(defaultCanvas).toHaveAttribute("data-video-avatar-zoom", "0.78");
		expect(defaultCanvas.style.transform).toContain("-8px");
		unmount();

		await patchUiPreferences({
			[UI_PREFERENCE_KEYS.nvaZoom]: 1.25,
			[UI_PREFERENCE_KEYS.nvaPan]: { x: 18, y: -12 },
		});
		const { container: customContainer } = render(
			<VideoAvatarCanvas nvaModel="naia" />,
		);
		await vi.waitFor(() =>
			expect(
				customContainer.querySelector("[data-video-avatar]"),
			).toHaveAttribute("data-video-avatar-loaded", "true"),
		);
		const customCanvas = customContainer.querySelector(
			"[data-video-avatar-prebaked]",
		) as HTMLCanvasElement;
		expect(customCanvas).toHaveAttribute("data-video-avatar-zoom", "1.25");
		expect(customCanvas.style.transform).toContain("18px");
		expect(customCanvas.style.transform).toContain("-12px");
	});

	it("a legacy bundle's visemes.aiueo slot is never played, even while speaking (SoT 8)", async () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() => expect(container.querySelector("[data-video-avatar]")).toHaveAttribute("data-video-avatar-loaded", "true"));
		useCascadeAvatarStore.getState().renderer?.setSpeakingVisual(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		const requested = mockToLocalBlobUrl.mock.calls.map(([path]) => String(path));
		expect(requested.some((path) => path.includes("viseme-aiueo"))).toBe(false);
		useCascadeAvatarStore.getState().renderer?.setSpeakingVisual(false);
	});

	it("supports primary-pointer grab-and-drag panning, updates cursor/data attributes, and persists nvaPan", async () => {
		setWebAssetsModeForTests(true);
		mockWebAvatarAssets();
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		const area = container.querySelector("[data-video-avatar]") as HTMLElement;
		const canvas = container.querySelector(
			"[data-video-avatar-prebaked]",
		) as HTMLCanvasElement;

		expect(area).toHaveAttribute("data-video-avatar-dragging", "false");
		expect(area).toHaveAttribute("data-video-avatar-pan", "0,-8");
		expect(area.style.cursor).toBe("grab");
		expect(area.style.userSelect).toBe("none");
		expect(area.style.touchAction).toBe("none");

		act(() => {
			fireEvent.pointerDown(area, {
				button: 0,
				clientX: 100,
				clientY: 200,
				pointerId: 1,
				pointerType: "mouse",
			});
		});
		expect(area).toHaveAttribute("data-video-avatar-dragging", "true");
		expect(area.style.cursor).toBe("grabbing");

		act(() => {
			fireEvent.pointerMove(area, {
				clientX: 135,
				clientY: 220,
				pointerId: 1,
				pointerType: "mouse",
			});
		});
		expect(area).toHaveAttribute("data-video-avatar-pan", "35,12");
		expect(canvas.style.transform).toContain("35px");
		expect(canvas.style.transform).toContain("12px");

		act(() => {
			fireEvent.pointerUp(area, {
				button: 0,
				clientX: 135,
				clientY: 220,
				pointerId: 1,
				pointerType: "mouse",
			});
		});
		expect(area).toHaveAttribute("data-video-avatar-dragging", "false");
		expect(area.style.cursor).toBe("grab");
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan]).toEqual({
			x: 35,
			y: 12,
		});
	});

	it("ignores right-click (button: 2) and does not start dragging or pan", async () => {
		setWebAssetsModeForTests(true);
		mockWebAvatarAssets();
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		const area = container.querySelector("[data-video-avatar]") as HTMLElement;

		act(() => {
			fireEvent.pointerDown(area, {
				button: 2,
				clientX: 100,
				clientY: 200,
				pointerId: 2,
				pointerType: "mouse",
			});
			fireEvent.pointerMove(area, {
				clientX: 160,
				clientY: 260,
				pointerId: 2,
				pointerType: "mouse",
			});
			fireEvent.pointerUp(area, {
				button: 2,
				clientX: 160,
				clientY: 260,
				pointerId: 2,
				pointerType: "mouse",
			});
		});

		expect(area).toHaveAttribute("data-video-avatar-dragging", "false");
		expect(area).toHaveAttribute("data-video-avatar-pan", "0,-8");
		expect(area.style.cursor).toBe("grab");
		expect(
			getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan],
		).toBeUndefined();
	});

	it("stops dragging cleanly on pointercancel and ignores subsequent moves", async () => {
		setWebAssetsModeForTests(true);
		mockWebAvatarAssets();
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		const area = container.querySelector("[data-video-avatar]") as HTMLElement;

		act(() => {
			fireEvent.pointerDown(area, {
				button: 0,
				clientX: 50,
				clientY: 50,
				pointerId: 3,
				pointerType: "mouse",
			});
			fireEvent.pointerMove(area, {
				clientX: 70,
				clientY: 65,
				pointerId: 3,
				pointerType: "mouse",
			});
		});
		expect(area).toHaveAttribute("data-video-avatar-dragging", "true");
		expect(area).toHaveAttribute("data-video-avatar-pan", "20,7");

		act(() => {
			fireEvent.pointerCancel(area, {
				pointerId: 3,
				pointerType: "mouse",
			});
		});
		expect(area).toHaveAttribute("data-video-avatar-dragging", "false");
		expect(area.style.cursor).toBe("grab");
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan]).toEqual({
			x: 20,
			y: 7,
		});

		// Subsequent pointermove after cancel should not move pan
		act(() => {
			fireEvent.pointerMove(area, {
				clientX: 200,
				clientY: 200,
				pointerId: 3,
				pointerType: "mouse",
			});
		});
		expect(area).toHaveAttribute("data-video-avatar-pan", "20,7");
	});
});
