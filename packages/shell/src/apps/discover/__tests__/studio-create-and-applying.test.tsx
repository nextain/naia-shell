// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue([]),
	convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
	save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn(),
	openUrl: vi.fn().mockResolvedValue(undefined),
}));
import * as adkStoreModule from "../../../lib/adk-store";
import { setLocale } from "../../../lib/i18n";
import * as studioEmbedModule from "../../../lib/studio-embedded-apply";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../../lib/web-runtime/web-adk-status";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../../lib/web-runtime/web-auth";
import * as webLoginPromptModule from "../../../lib/web-runtime/web-login-prompt";
import * as settingsAssetsModule from "../../../lib/web-runtime/web-settings-assets";
import * as handoffModule from "../../../lib/web-runtime/web-studio-handoff";
import { SettingsTab } from "../../../components/SettingsTab";
import { AppStoreGallery } from "../AppStoreGallery";
import {
	openStudioCreatorInNewWindow,
	setCreationRequested,
	studioCreatorWebUrl,
} from "../creation";
import Discover from "../Discover";
import { MotionPreview } from "../MotionPreview";

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

beforeEach(async () => {
	await setLocale("ko");
	setCreationRequested(false);
});

afterEach(async () => {
	cleanup();
	localStorage.clear();
	setCreationRequested(false);
	setWebAssetsModeForTests(null);
	resetWebAdkStatusForTests();
	await setLocale("ko");
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("studioCreatorWebUrl & Discover Create button", () => {
	it("builds fail-closed /{lang}/studio URLs for dev, prod, and untrusted origins", () => {
		expect(studioCreatorWebUrl("ko", "https://dev.naia.land")).toBe(
			"https://dev.naia.land/ko/studio",
		);
		expect(studioCreatorWebUrl("en-US", "https://www.naia.land")).toBe(
			"https://www.naia.land/en/studio",
		);
		expect(
			studioCreatorWebUrl("ko-KR", "http://localhost:1234/?token=secret"),
		).toBe("https://www.naia.land/ko/studio");
		expect(studioCreatorWebUrl("???", "https://www.naia.land")).toBe(
			"https://www.naia.land/en/studio",
		);
	});

	it("openStudioCreatorInNewWindow calls window.open with noopener,noreferrer", () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		expect(openStudioCreatorInNewWindow("ko", "https://dev.naia.land")).toBe(
			true,
		);
		expect(openSpy).toHaveBeenCalledWith(
			"https://dev.naia.land/ko/studio",
			"_blank",
			"noopener,noreferrer",
		);
	});

	it("authenticated Discover Create button opens new window synchronously and does not mount .discover-creator inline", async () => {
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ items: [] }), {
					headers: { "content-type": "application/json" },
				}),
			),
		);

		const { container } = render(
			<Discover>
				<div data-testid="inline-creator-child">inline</div>
			</Discover>,
		);

		const createBtn = await screen.findByRole("button", { name: "만들기" });
		expect(createBtn).toHaveAttribute("data-track-id", "web.discover.create");
		fireEvent.click(createBtn);

		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(openSpy).toHaveBeenCalledWith(
			"https://www.naia.land/ko/studio",
			"_blank",
			"noopener,noreferrer",
		);
		expect(container.querySelector(".discover-creator")).toBeNull();
		expect(screen.queryByTestId("inline-creator-child")).toBeNull();
	});

	it("renders Create button even when Discover has no children and guards unauthenticated click with login prompt", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		const loginPromptSpy = vi
			.spyOn(webLoginPromptModule, "openWebLoginPrompt")
			.mockImplementation(() => {});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ items: [] }), {
					headers: { "content-type": "application/json" },
				}),
			),
		);

		render(<Discover />);
		const createBtn = await screen.findByRole("button", { name: "만들기" });
		fireEvent.click(createBtn);

		expect(loginPromptSpy).toHaveBeenCalledWith("studio");
		expect(openSpy).not.toHaveBeenCalled();
	});
});

describe("Immediate '적용 중…' feedback across Discover, MotionPreview, and SettingsTab", () => {
	it("shows aria-busy and '적용 중…' immediately on applyAvatar, then resolves to applied status", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		const pendingApply = deferred<{
			ok: true;
			runtime: "web";
			opfsPath: string;
			modelName: string;
			byteLength: number;
		}>();
		vi.spyOn(studioEmbedModule, "dispatchStudioEmbeddedApply").mockReturnValue(
			pendingApply.promise,
		);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						items: [
							{
								kind: "avatar",
								id: "av_slow_1",
								avatarId: "av_slow_1",
								title: "느린 아바타",
								downloadUrl: "/api/showcase/av_slow_1/avatar/download",
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(<Discover />);
		fireEvent.click(await screen.findByRole("button", { name: /느린 아바타/ }));

		const applyBtn = screen.getByTestId("discover-apply-avatar");
		fireEvent.click(applyBtn);

		expect(applyBtn).toHaveAttribute("aria-busy", "true");
		expect(applyBtn).toBeDisabled();
		expect(applyBtn).toHaveTextContent("적용 중…");
		expect(screen.getByTestId("discover-applying-status")).toHaveTextContent(
			"적용 중…",
		);

		pendingApply.resolve({
			ok: true,
			runtime: "web",
			opfsPath: "opfs://naia-adk/avatars/av_slow_1.nva",
			modelName: "av_slow_1",
			byteLength: 2048,
		});

		await waitFor(() =>
			expect(screen.queryByTestId("discover-applying-status")).toBeNull(),
		);
		expect(applyBtn).not.toHaveAttribute("aria-busy");
		expect(screen.getByRole("status")).toHaveTextContent("느린 아바타");
	});

	it("shows aria-busy and '적용 중…' immediately on applyTheme, then resolves to applied status", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		const pendingTheme = deferred<{
			cardId: string;
			name: string;
			greeting: string;
		}>();
		vi.spyOn(
			handoffModule,
			"applyNormalizedCharacterCardToWebShell",
		).mockReturnValue(pendingTheme.promise);

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/showcase?limit=50")) {
					return new Response(
						JSON.stringify({
							items: [
								{
									kind: "theme",
									id: "thm_slow",
									title: "느린 테마",
									visibility: "public",
								},
							],
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/api/showcase/thm_slow/handoff")) {
					return new Response(
						JSON.stringify({
							spec: "chara_card_v3",
							spec_version: "3.0",
							data: { name: "느린 테마", description: "desc", first_mes: "hi" },
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				return new Response("not found", { status: 404 });
			}),
		);

		render(<Discover />);
		fireEvent.click(await screen.findByRole("button", { name: /느린 테마/ }));

		const applyBtn = screen.getByTestId("discover-apply-theme");
		fireEvent.click(applyBtn);

		expect(applyBtn).toHaveAttribute("aria-busy", "true");
		expect(applyBtn).toHaveTextContent("적용 중…");
		expect(screen.getByTestId("discover-applying-status")).toHaveTextContent(
			"적용 중…",
		);

		pendingTheme.resolve({
			cardId: "card_thm_slow",
			name: "느린 테마",
			greeting: "hi",
		});

		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				"“느린 테마” 테마를 적용했습니다.",
			),
		);
		expect(applyBtn).not.toHaveAttribute("aria-busy");
	});

	it("shows aria-busy and '적용 중…' immediately on applyBackdrop, then resolves to applied status", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });

		const pngBytes = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		]);
		const pendingImport = deferred<string>();
		vi.spyOn(settingsAssetsModule, "importWebSettingsAsset").mockReturnValue(
			pendingImport.promise,
		);
		vi.spyOn(adkStoreModule, "toLocalBlobUrl").mockResolvedValue(
			"blob:slow-backdrop",
		);

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/showcase?limit=50")) {
					return new Response(
						JSON.stringify({
							items: [
								{
									kind: "backdrop",
									id: "bg_slow",
									title: "느린 배경",
									visibility: "public",
								},
							],
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				if (url.endsWith("/api/showcase/bg_slow/backdrop/media")) {
					return new Response(pngBytes, {
						headers: { "content-type": "image/png" },
					});
				}
				return new Response("not found", { status: 404 });
			}),
		);

		render(<Discover />);
		fireEvent.click(await screen.findByRole("button", { name: /느린 배경/ }));

		const applyBtn = screen.getByTestId("discover-apply-backdrop");
		fireEvent.click(applyBtn);

		expect(applyBtn).toHaveAttribute("aria-busy", "true");
		expect(applyBtn).toHaveTextContent("적용 중…");
		expect(screen.getByTestId("discover-applying-status")).toHaveTextContent(
			"적용 중…",
		);

		pendingImport.resolve("opfs://naia-adk/naia-settings/background/bg_slow.png");

		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				"“느린 배경” 배경을 설정했습니다.",
			),
		);
		expect(applyBtn).not.toHaveAttribute("aria-busy");
	});

	it("shows aria-busy and motion-applying-status in MotionPreview while saving", async () => {
		vi.stubGlobal("isSecureContext", true);
		const pendingBundled = deferred<void>();
		const onReturn = vi.fn();

		render(
			<MotionPreview
				item={{
					kind: "backdrop",
					id: "official-autumn-office-backdrop",
					title: "가을 사무실",
					description: "",
					motion: "/backgrounds/naia-autumn-office-live.mp4",
					localFile: "naia-autumn-office-live.mp4",
				}}
				intent={{
					kind: "backdrop",
					onBundled: () => pendingBundled.promise,
				}}
				onReturn={onReturn}
			/>,
		);

		const video = screen.getByTestId("motion-preview");
		fireEvent.loadedData(video);

		const applyBtn = screen.getByTestId("motion-apply");
		fireEvent.click(applyBtn);

		expect(applyBtn).toHaveAttribute("aria-busy", "true");
		expect(applyBtn).toHaveTextContent("적용 중…");
		expect(screen.getByTestId("motion-applying-status")).toHaveTextContent(
			"적용 중…",
		);

		pendingBundled.resolve();
		await waitFor(() => expect(onReturn).toHaveBeenCalledOnce());
		expect(screen.queryByTestId("motion-applying-status")).toBeNull();
	});

	it("shows settings-bg-applying and disables settings-bg-select while background selection is pending", async () => {
		setWebAssetsModeForTests(true);
		const pendingBlob = deferred<string>();
		vi.spyOn(adkStoreModule, "listNaiaAssets").mockResolvedValue([
			"/backgrounds/naia-autumn-office-live.mp4",
		]);
		vi.spyOn(adkStoreModule, "toLocalBlobUrl").mockReturnValue(
			pendingBlob.promise,
		);
		vi.spyOn(adkStoreModule, "writeNaiaUiConfig").mockResolvedValue(true);

		render(<SettingsTab />);
		const displayTabBtn = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="display"]',
		);
		expect(displayTabBtn).not.toBeNull();
		fireEvent.click(displayTabBtn as HTMLButtonElement);

		const select = (await screen.findByTestId(
			"settings-bg-select",
		)) as HTMLSelectElement;
		await waitFor(() =>
			expect(
				select.querySelector(
					'option[value="/backgrounds/naia-autumn-office-live.mp4"]',
				),
			).not.toBeNull(),
		);

		fireEvent.change(select, {
			target: { value: "/backgrounds/naia-autumn-office-live.mp4" },
		});

		expect(select).toBeDisabled();
		expect(select).toHaveAttribute("aria-busy", "true");
		expect(screen.getByTestId("settings-bg-applying")).toHaveTextContent(
			"적용 중…",
		);

		pendingBlob.resolve("blob:bg-ready");
		await waitFor(() =>
			expect(screen.queryByTestId("settings-bg-applying")).toBeNull(),
		);
		expect(select).not.toBeDisabled();
	});

	it("shows settings-avatar-applying while NVA avatar selection is pending", async () => {
		setWebAssetsModeForTests(true);
		const pendingWrite = deferred<boolean>();
		vi.spyOn(adkStoreModule, "getAdkPath").mockReturnValue("opfs://naia-adk");
		vi.spyOn(adkStoreModule, "listNaiaAssets").mockResolvedValue([
			"naia-v2-512-4096-16f",
			"naia-hana-v2",
		]);
		vi.spyOn(adkStoreModule, "writeNaiaUiConfig").mockReturnValue(
			pendingWrite.promise,
		);

		render(<SettingsTab />);
		const avatarTabBtn = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="avatar"]',
		);
		expect(avatarTabBtn).not.toBeNull();
		fireEvent.click(avatarTabBtn as HTMLButtonElement);
		const typeRow = document.querySelector<HTMLElement>(
			'[data-avatar-page="type"]',
		);
		if (typeRow) fireEvent.click(typeRow);

		const provider = document.querySelector<HTMLSelectElement>("#avatar-provider");
		expect(provider).not.toBeNull();
		fireEvent.change(provider as HTMLSelectElement, {
			target: { value: "naia-video-avatar" },
		});

		expect(screen.getByTestId("settings-avatar-applying")).toHaveTextContent(
			"적용 중…",
		);

		pendingWrite.resolve(true);
		await waitFor(() =>
			expect(screen.queryByTestId("settings-avatar-applying")).toBeNull(),
		);
	});
});

describe("AppStoreGallery preload='auto' and stable autoplay", () => {
	it("renders trailer video with preload='auto' and does not re-call play() on screenshot hydration", () => {
		const playSpy = vi
			.spyOn(HTMLMediaElement.prototype, "play")
			.mockResolvedValue(undefined);

		const { rerender } = render(
			<AppStoreGallery
				appId="land.naia.slides"
				title="슬라이드"
				trailerUrl="/api/apps/slides/trailer.mp4"
				poster="/api/apps/slides/poster.webp"
				screenshots={[]}
			/>,
		);

		const video = screen.getByTestId("app-store-trailer-video");
		expect(video).toHaveAttribute("preload", "auto");
		expect(playSpy).toHaveBeenCalledTimes(1);

		rerender(
			<AppStoreGallery
				appId="land.naia.slides"
				title="슬라이드"
				trailerUrl="/api/apps/slides/trailer.mp4"
				poster="/api/apps/slides/poster.webp"
				screenshots={["/api/apps/slides/shot1.webp", "/api/apps/slides/shot2.webp"]}
			/>,
		);

		expect(playSpy).toHaveBeenCalledTimes(1);
	});
});

describe("#9 regression: Remote bridge local-first NVA apply & accurate error reporting", () => {
	it("shows studioNvaApply.applyFailed (never characterTheme.applyFailed) when applyAvatar fails", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		vi.spyOn(studioEmbedModule, "dispatchStudioEmbeddedApply").mockResolvedValue({
			ok: false,
			runtime: "web",
			error: "download_http_502",
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						items: [
							{
								kind: "avatar",
								id: "av_fail_1",
								avatarId: "av_fail_1",
								title: "실패 아바타",
								downloadUrl: "/api/showcase/av_fail_1/avatar/download",
								visibility: "public",
							},
						],
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

		render(<Discover />);
		fireEvent.click(await screen.findByRole("button", { name: /실패 아바타/ }));
		fireEvent.click(screen.getByTestId("discover-apply-avatar"));

		const statusEl = await screen.findByRole("status");
		expect(statusEl).toHaveTextContent("아바타 적용에 실패했습니다: download_http_502");
		expect(statusEl.textContent).not.toContain("테마 영상 재생");
		expect(statusEl.textContent).not.toContain("라이브러리 용량");
	});

	it("writes downloaded showcase NVA directly to local OPFS without pushing binary bytes over active LocalBridgeWebFs", async () => {
		const webFsModule = await import("../../../lib/web-runtime/web-fs");
		const { createMemoryWebFs, setLocalBridgeWebFs, setWebFsForTests } =
			webFsModule;
		const bridgeFs = createMemoryWebFs();
		const bridgeWriteSpy = vi.spyOn(bridgeFs, "writeBytes");
		const opfsMemFs = createMemoryWebFs();
		const opfsWriteSpy = vi.spyOn(opfsMemFs, "writeBytes");

		// Ensure testFs is null so getWebFs() resolves to active bridgeFs (no shadowing!).
		setWebFsForTests(null);
		setLocalBridgeWebFs(bridgeFs);
		const getOpfsSpy = vi
			.spyOn(webFsModule, "getOpfsWebFs")
			.mockReturnValue(opfsMemFs);

		expect(webFsModule.getWebFs()).toBe(bridgeFs);

		const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
		const res = await studioEmbedModule.dispatchStudioEmbeddedApply(
			{
				type: studioEmbedModule.STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "showcase-shw_bridge_local",
				requestId: "req-bridge-1",
				environment: "development",
				downloadUrl:
					"https://dev.naia.land/api/showcase/shw_bridge_local/avatar/download",
			},
			{
				isWeb: true,
				fetchImpl: vi.fn(async () => new Response(zipBytes, { status: 200 })),
			},
		);

		try {
			expect(res.ok).toBe(true);
			expect(getOpfsSpy).toHaveBeenCalled();
			expect(opfsWriteSpy).toHaveBeenCalledTimes(1);
			expect(bridgeWriteSpy).not.toHaveBeenCalled();
		} finally {
			getOpfsSpy.mockRestore();
			setLocalBridgeWebFs(null);
			setWebFsForTests(null);
		}
	});
});
