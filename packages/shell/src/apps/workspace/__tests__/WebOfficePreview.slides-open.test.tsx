// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../../lib/app-registry";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import * as webWorkspaceFiles from "../../../lib/web-runtime/web-workspace-files";
import { useAppStore } from "../../../stores/app";
import { SlidesCenterArea } from "../../slides/SlidesCenterArea";
import {
	SLIDES_OPEN_PPTX_EVENT,
	WorkspaceOfficePreview,
} from "../WebOfficePreview";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));

describe("WorkspaceOfficePreview — [슬라이드 앱으로 열기] web auto-registration", () => {
	const pptxPath = "opfs://naia-adk/work/docs/yangpyeong-naia-presentation.pptx";
	const pptxBytes = new Uint8Array([80, 75, 3, 4, 20, 0, 6, 0]);

	beforeEach(() => {
		for (const app of appRegistry.list()) {
			appRegistry.unregister(app.id);
		}
		useAppStore.getState().setActiveApp("workspace");
		delete window.__NAIA_PENDING_SLIDES_PPTX__;
		vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValue(
			new File([pptxBytes], "yangpyeong-naia-presentation.pptx", {
				type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
			}),
		);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		setWebAssetsModeForTests(null);
		delete window.__NAIA_PENDING_SLIDES_PPTX__;
		for (const app of appRegistry.list()) {
			appRegistry.unregister(app.id);
		}
	});

	it("auto-registers built-in land.naia.slides (SlidesCenterArea) in normal web mode when appRegistry is empty", async () => {
		setWebAssetsModeForTests(true);
		const versionBefore = useAppStore.getState().appListVersion;
		const receivedEvents: Array<{ path: string; bytes: Uint8Array }> = [];
		const onOpen = (ev: Event) => {
			receivedEvents.push(
				(ev as CustomEvent<{ path: string; bytes: Uint8Array }>).detail,
			);
		};
		window.addEventListener(SLIDES_OPEN_PPTX_EVENT, onOpen);
		try {
			render(<WorkspaceOfficePreview path={pptxPath} />);
			const btn = await screen.findByTestId("web-office-open-in-slides");
			fireEvent.click(btn);

			await waitFor(() => {
				expect(useAppStore.getState().activeApp).toBe("land.naia.slides");
			});

			const registered = appRegistry.get("land.naia.slides");
			expect(registered).toBeDefined();
			expect(registered?.center).toBe(SlidesCenterArea);
			expect(registered?.htmlEntry).toBeUndefined();
			expect(useAppStore.getState().appListVersion).toBeGreaterThan(
				versionBefore,
			);
			expect(screen.queryByTestId("web-office-slides-missing")).toBeNull();
			expect(window.__NAIA_PENDING_SLIDES_PPTX__?.path).toBe(pptxPath);
			expect(
				Array.from(window.__NAIA_PENDING_SLIDES_PPTX__?.bytes ?? []),
			).toEqual(Array.from(pptxBytes));
			expect(receivedEvents).toHaveLength(1);
			expect(receivedEvents[0]?.path).toBe(pptxPath);
		} finally {
			window.removeEventListener(SLIDES_OPEN_PPTX_EVENT, onOpen);
		}
	});

	it("replaces an iframe-only hosted land.naia.slides descriptor with built-in SlidesCenterArea in web mode", async () => {
		setWebAssetsModeForTests(true);
		const IframeStub = () => null;
		appRegistry.register({
			id: "land.naia.slides",
			name: "슬라이드",
			source: "installed",
			htmlEntry: "https://www.naia.land/hosted-apps/naia-slides/index.html",
			center: IframeStub,
		});
		const versionBefore = useAppStore.getState().appListVersion;
		const receivedEvents: Array<{ path: string; bytes: Uint8Array }> = [];
		const onOpen = (ev: Event) => {
			receivedEvents.push(
				(ev as CustomEvent<{ path: string; bytes: Uint8Array }>).detail,
			);
		};
		window.addEventListener(SLIDES_OPEN_PPTX_EVENT, onOpen);
		try {
			render(<WorkspaceOfficePreview path={pptxPath} />);
			const btn = await screen.findByTestId("web-office-open-in-slides");
			fireEvent.click(btn);

			await waitFor(() => {
				expect(useAppStore.getState().activeApp).toBe("land.naia.slides");
			});

			const registered = appRegistry.get("land.naia.slides");
			expect(registered?.center).toBe(SlidesCenterArea);
			expect(registered?.htmlEntry).toBeUndefined();
			expect(useAppStore.getState().appListVersion).toBeGreaterThan(
				versionBefore,
			);
			expect(window.__NAIA_PENDING_SLIDES_PPTX__?.path).toBe(pptxPath);
			expect(receivedEvents).toHaveLength(1);
		} finally {
			window.removeEventListener(SLIDES_OPEN_PPTX_EVENT, onOpen);
		}
	});

	it("replaces an htmlEntry stub without center component with built-in SlidesCenterArea in web mode", async () => {
		setWebAssetsModeForTests(true);
		appRegistry.register({
			id: "land.naia.slides",
			name: "슬라이드",
			source: "installed",
			htmlEntry: "https://www.naia.land/hosted-apps/naia-slides/index.html",
			center: undefined as unknown as typeof SlidesCenterArea,
		});

		render(<WorkspaceOfficePreview path={pptxPath} />);
		fireEvent.click(await screen.findByTestId("web-office-open-in-slides"));

		await waitFor(() => {
			expect(useAppStore.getState().activeApp).toBe("land.naia.slides");
		});
		const registered = appRegistry.get("land.naia.slides");
		expect(registered?.center).toBe(SlidesCenterArea);
		expect(registered?.htmlEntry).toBeUndefined();
	});

	it("shows web-office-slides-missing safely in non-web mode when no slides app is installed", async () => {
		setWebAssetsModeForTests(false);
		render(<WorkspaceOfficePreview path={pptxPath} />);
		fireEvent.click(await screen.findByTestId("web-office-open-in-slides"));

		const missing = await screen.findByTestId("web-office-slides-missing");
		expect(missing.textContent).toContain(
			"슬라이드 앱을 앱스토어에서 먼저 설치해 주세요.",
		);
		expect(appRegistry.get("land.naia.slides")).toBeUndefined();
		expect(useAppStore.getState().activeApp).toBe("workspace");
		expect(window.__NAIA_PENDING_SLIDES_PPTX__).toBeUndefined();
	});
});
