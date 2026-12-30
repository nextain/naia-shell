// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import {
	clearCameraActions,
	getCameraActions,
} from "../../lib/avatar/camera-actions";
import {
	getUiPreferencesSnapshot,
	resetUiPreferencesForTests,
	UI_PREFERENCE_KEYS,
} from "../../lib/ui-preferences";
import { VideoAvatarCanvas } from "../VideoAvatarCanvas";

const mockInvoke = vi.hoisted(() => vi.fn());
const mockToLocalBlobUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));
vi.mock("../../lib/adk-store", () => ({
	getAdkPath: () => "D:\\alpha-adk",
	toLocalBlobUrl: (...args: unknown[]) => mockToLocalBlobUrl(...args),
}));
const manifest = btoa(JSON.stringify({
	nva_version: "0.2",
	canvas: { width: 406, height: 720 },
	animations: { idle: { clip: "clips/body.webm", loop: true, can_talk: false } },
	vrm_slots: {
		profile: { generation_mode: "prebaked_webm_only", default_locale: "ko-KR" },
		visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
		speech: {},
	},
}));
const gestureManifest = btoa(JSON.stringify({
	nva_version: "0.2",
	canvas: { width: 406, height: 720 },
	animations: {
		idle: { clip: "clips/body.webm", loop: true, can_talk: false },
		wave: { clip: "clips/wave.webm", loop: false, can_talk: false, label: "Wave" },
	},
	vrm_slots: {
		profile: { generation_mode: "prebaked_webm_only", default_locale: "ko-KR" },
		visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
		speech: {},
	},
}));
let activeManifest = manifest;

describe("VideoAvatarCanvas pre-baked contract", () => {
	beforeEach(() => {
		activeManifest = manifest;
		mockInvoke.mockImplementation((command: string) =>
			command === "read_local_binary" ? Promise.resolve(activeManifest) : Promise.reject(new Error(command)),
		);
		mockToLocalBlobUrl.mockResolvedValue("blob:nva-asset");
		vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
		vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
		Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
	});
	afterEach(() => {
		cleanup();
		clearCameraActions();
		resetUiPreferencesForTests();
		vi.restoreAllMocks();
		useCascadeAvatarStore.getState().setRenderer(null);
	});

	it("loads WebM slots without probing or starting cascade", async () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() => expect(container.querySelector("[data-video-avatar]")).toHaveAttribute("data-video-avatar-mode", "prebaked"));
		expect(container.querySelector("[data-video-avatar-prebaked]")).toBeTruthy();
		expect(mockInvoke).not.toHaveBeenCalledWith("start_voxcpm2", expect.anything());
		expect(useCascadeAvatarStore.getState().renderer).toBeTruthy();
	});

	it("works without a detected GPU because no GPU probe is made", async () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() => expect(container.querySelector("[data-video-avatar]")).toHaveAttribute("data-video-avatar-loaded", "true"));
		expect(new Set(mockInvoke.mock.calls.map(([command]) => command))).toEqual(new Set(["read_local_binary"]));
	});

	it("clamps, saves, and resets zoom together with pan", async () => {
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() => expect(container.querySelector("[data-video-avatar]")).toHaveAttribute("data-video-avatar-loaded", "true"));
		const canvas = container.querySelector("[data-video-avatar-prebaked]") as HTMLCanvasElement;
		expect(canvas.style.transform).toContain("scale(1)");

		act(() => {
			getCameraActions().zoom(9);
			getCameraActions().pan(12, -8);
			getCameraActions().save();
		});
		expect(canvas.style.transform).toContain("translate(");
		expect(canvas.style.transform).toContain("12px");
		expect(canvas.style.transform).toContain("-8px");
		expect(canvas.style.transform).toContain("scale(3)");
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom]).toBe(3);
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan]).toEqual({ x: 12, y: -8 });

		act(() => getCameraActions().zoom(-20));
		expect(canvas.style.transform).toContain("scale(0.5)");
		act(() => getCameraActions().reset());
		expect(canvas.style.transform).toContain("scale(1)");
		expect(canvas.style.transform).toContain("0px");
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaZoom]).toBeUndefined();
		expect(getUiPreferencesSnapshot()[UI_PREFERENCE_KEYS.nvaPan]).toBeUndefined();
	});

	it("uses a non-passive wheel handler and exposes only manifest gestures", async () => {
		activeManifest = gestureManifest;
		const addListener = vi.spyOn(HTMLElement.prototype, "addEventListener");
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() => expect(container.querySelector("[data-video-avatar]")).toHaveAttribute("data-video-avatar-loaded", "true"));
		expect(addListener.mock.calls.some(([type, , options]) =>
			type === "wheel" && typeof options === "object" && options?.passive === false,
		)).toBe(true);
		const area = container.querySelector("[data-video-avatar]") as HTMLElement;
		act(() => fireEvent.wheel(area, { deltaY: -120, cancelable: true }));
		expect(container.querySelector("[data-video-avatar-prebaked]")?.getAttribute("style"))
			.toContain("scale(1.1)");
		expect(getCameraActions().getGestureActions()).toEqual([{ key: "wave", label: "Wave" }]);
		await expect(getCameraActions().playAction("missing")).resolves.toBe(false);
		await expect(getCameraActions().playAction("wave")).resolves.toBe(true);
	});

	it("uses WebM clips on non-Apple desktop and transitions to error mode when playback fails", async () => {
		activeManifest = btoa(
			JSON.stringify({
				nva_version: "0.2",
				canvas: { width: 720, height: 1280 },
				animations: {
					idle: { clip: "clips/body.webm", loop: true, can_talk: false },
				},
				vrm_slots: {
					profile: {
						generation_mode: "prebaked_webm_only",
						default_locale: "ko-KR",
					},
					visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
					speech: {},
				},
				stacked_alpha: {
					layout: "color-top-alpha-bottom",
					clips: {
						"clips/body.webm": "clips/body.stacked.mp4",
					},
				},
			}),
		);
		const { container, unmount } = render(<VideoAvatarCanvas nvaModel="jina" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		expect(mockToLocalBlobUrl).toHaveBeenCalledWith(
			"D:\\alpha-adk\\naia-settings\\nva-files\\jina\\clips\\body.webm",
		);
		const videoEl = container.querySelector("video") as HTMLVideoElement;
		expect(videoEl.dataset.naiaStackedAlpha).not.toBe("true");
		unmount();

		vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(
			new DOMException("Unsupported codec", "NotSupportedError"),
		);
		const { container: failedContainer } = render(
			<VideoAvatarCanvas nvaModel="jina" />,
		);
		await vi.waitFor(() =>
			expect(
				failedContainer.querySelector("[data-video-avatar]"),
			).toHaveAttribute("data-video-avatar-mode", "error"),
		);
		expect(useCascadeAvatarStore.getState().nvaLoadError).toBe(
			"NVA playback rejected",
		);
	});

	it("uses manifest stacked_alpha clips on macOS Apple WebKit", async () => {
		const uaSpy = vi
			.spyOn(navigator, "userAgent", "get")
			.mockReturnValue(
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
			);
		try {
			activeManifest = btoa(
				JSON.stringify({
					nva_version: "0.2",
					canvas: { width: 720, height: 1280 },
					animations: {
						idle: { clip: "clips/body.webm", loop: true, can_talk: false },
					},
					vrm_slots: {
						profile: {
							generation_mode: "prebaked_webm_only",
							default_locale: "ko-KR",
						},
						visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
						speech: {},
					},
					stacked_alpha: {
						layout: "color-top-alpha-bottom",
						clips: {
							"clips/body.webm": "clips/body.stacked.mp4",
						},
					},
				}),
			);
			const { container } = render(<VideoAvatarCanvas nvaModel="jina" />);
			await vi.waitFor(() =>
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
					"data-video-avatar-loaded",
					"true",
				),
			);
			expect(mockInvoke).toHaveBeenCalledWith("read_local_binary", {
				path: "D:\\alpha-adk\\naia-settings\\nva-files\\jina\\clips\\body.stacked.mp4",
				allowedBase: "D:\\alpha-adk",
			});
			const videoEl = container.querySelector("video") as HTMLVideoElement;
			expect(videoEl.dataset.naiaStackedAlpha).toBe("true");
		} finally {
			uaSpy.mockRestore();
		}
	});

	it("shows the Light speech tier badge for speech_tier='light' bundles and hides it for Full bundles", async () => {
		const { container: fullContainer, unmount: unmountFull } = render(
			<VideoAvatarCanvas nvaModel="naia" />,
		);
		await vi.waitFor(() =>
			expect(
				fullContainer.querySelector("[data-video-avatar]"),
			).toHaveAttribute("data-video-avatar-loaded", "true"),
		);
		expect(
			fullContainer.querySelector("[data-video-avatar]"),
		).toHaveAttribute("data-video-avatar-speech-tier", "full");
		expect(
			fullContainer.querySelector("[data-video-avatar-speech-tier-badge]"),
		).toBeNull();
		unmountFull();

		activeManifest = btoa(
			JSON.stringify({
				nva_version: "0.2",
				canvas: { width: 406, height: 720 },
				animations: {
					idle: { clip: "clips/body.webm", loop: true, can_talk: false },
				},
				vrm_slots: {
					profile: {
						generation_mode: "prebaked_webm_only",
						default_locale: "ko-KR",
					},
					speech: {},
				},
				speech_tier: "light",
				speech_light: {
					version: 1,
					frames: {
						closed: "speech_light/closed.png",
						a: "speech_light/a.png",
						i: "speech_light/i.png",
						u: "speech_light/u.png",
						e: "speech_light/e.png",
						o: "speech_light/o.png",
					},
					openness_scores: {
						a: 0.22,
						i: 0.14,
						u: 0.13,
						e: 0.18,
						o: 0.2,
					},
					anchor_box: { x: 120, y: 200, w: 96, h: 64 },
				},
			}),
		);
		const { container: lightContainer } = render(
			<VideoAvatarCanvas nvaModel="naia-light" />,
		);
		await vi.waitFor(() =>
			expect(
				lightContainer.querySelector("[data-video-avatar]"),
			).toHaveAttribute("data-video-avatar-loaded", "true"),
		);
		expect(
			lightContainer.querySelector("[data-video-avatar]"),
		).toHaveAttribute("data-video-avatar-speech-tier", "light");
		const badge = lightContainer.querySelector(
			'[data-video-avatar-speech-tier-badge="light"]',
		);
		expect(badge).toBeTruthy();
		expect(badge?.textContent).toMatch(/축약 발화 \(Light\)|Light Speech/);
	});

	it("renders dismissible Chrome guidance on macOS Apple WebKit desktop for WebM-only manifests without stacked_alpha", async () => {
		const uaSpy = vi
			.spyOn(navigator, "userAgent", "get")
			.mockReturnValue(
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
			);
		try {
			activeManifest = manifest;
			const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
			await vi.waitFor(() =>
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
					"data-video-avatar-loaded",
					"true",
				),
			);
			const avatarRoot = container.querySelector("[data-video-avatar]");
			const notice = document.body.querySelector(
				'[data-testid="mac-desktop-webm-chrome-notice"]',
			) as HTMLElement | null;
			expect(notice).toBeTruthy();
			expect(avatarRoot?.contains(notice)).toBe(false);
			expect(
				container.querySelector(
					'[data-testid="mac-desktop-webm-chrome-notice"]',
				),
			).toBeNull();
			expect(notice?.getAttribute("role")).toBe("status");
			expect(notice?.style.position).toBe("fixed");
			expect(Number(notice?.style.zIndex)).toBeGreaterThanOrEqual(100);
			const link = notice?.querySelector(
				'[data-testid="mac-desktop-webm-open-chrome"]',
			);
			expect(link).toHaveAttribute("href", "https://www.naia.land/app");

			const dismissBtn = notice?.querySelector(
				'[data-testid="mac-desktop-webm-chrome-dismiss"]',
			) as HTMLButtonElement;
			expect(dismissBtn).toBeTruthy();
			fireEvent.click(dismissBtn);
			expect(
				document.body.querySelector(
					'[data-testid="mac-desktop-webm-chrome-notice"]',
				),
			).toBeNull();
		} finally {
			uaSpy.mockRestore();
		}
	});

	it("does not render Chrome guidance on macOS Apple WebKit desktop when manifest includes stacked_alpha", async () => {
		const uaSpy = vi
			.spyOn(navigator, "userAgent", "get")
			.mockReturnValue(
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
			);
		try {
			activeManifest = btoa(
				JSON.stringify({
					nva_version: "0.2",
					canvas: { width: 720, height: 1280 },
					animations: {
						idle: { clip: "clips/body.webm", loop: true, can_talk: false },
					},
					vrm_slots: {
						profile: {
							generation_mode: "prebaked_webm_only",
							default_locale: "ko-KR",
						},
						visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
						speech: {},
					},
					stacked_alpha: {
						layout: "color-top-alpha-bottom",
						clips: {
							"clips/body.webm": "clips/body.stacked.mp4",
						},
					},
				}),
			);
			const { container } = render(<VideoAvatarCanvas nvaModel="jina" />);
			await vi.waitFor(() =>
				expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
					"data-video-avatar-loaded",
					"true",
				),
			);
			expect(
				document.body.querySelector(
					'[data-testid="mac-desktop-webm-chrome-notice"]',
				),
			).toBeNull();
		} finally {
			uaSpy.mockRestore();
		}
	});

	it("does not render Chrome guidance on non-Apple desktop for WebM-only manifests", async () => {
		activeManifest = manifest;
		const { container } = render(<VideoAvatarCanvas nvaModel="naia" />);
		await vi.waitFor(() =>
			expect(container.querySelector("[data-video-avatar]")).toHaveAttribute(
				"data-video-avatar-loaded",
				"true",
			),
		);
		expect(
			document.body.querySelector(
				'[data-testid="mac-desktop-webm-chrome-notice"]',
			),
		).toBeNull();
	});
});
