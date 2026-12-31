// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as distributionModule from "../../../lib/distribution";
import { setLocale } from "../../../lib/i18n";
import { appRegistry } from "../../../lib/app-registry";
import * as appLoaderModule from "../../../lib/app-loader";
import {
	type PlatformAppStoreAdapter,
	setPlatformAppStoreAdapterForTests,
} from "../../../lib/app-store-adapter";
import { useAppStore } from "../../../stores/app";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../../lib/web-runtime/web-adk-status";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../../lib/web-runtime/web-auth";
import { clearAppStoreHelpCacheForTests } from "../app-store-help";
import Discover from "../Discover";

const MOCK_APPS = [
	{
		slug: "land.naia.llm-atlas",
		visibility: "public",
		version: "1.2.0",
		category: "edu",
		names: { ko: "LLM 아틀라스", en: "LLM Atlas" },
		descriptions: { ko: "LLM 구조 시각화 가이드" },
		naiaDoes: "나이아가 트랜스포머 구조를 단계별로 설명합니다.",
		tags: ["LLM", "트랜스포머"],
		thumbnailUrl: "/assets/apps/llm-atlas/thumb.webp",
		trailerUrl: "/api/apps/land.naia.llm-atlas/trailer?version=1.2.0",
		creditPrice: 0,
	},
	{
		slug: "land.naia.cloud-drive-sync",
		visibility: "public",
		version: "0.2.0",
		category: "tool",
		names: { ko: "클라우드 드라이브 동기화", en: "Cloud Drive Sync" },
		descriptions: { ko: "구글 드라이브·원드라이브 동기화" },
		tags: ["클라우드", "백업"],
		creditPrice: 1000,
	},
	{
		slug: "land.naia.cafelua-tarot",
		visibility: "public",
		version: "0.1.5",
		category: "ent",
		names: { ko: "카페루아 타로", en: "Cafe Lua Tarot" },
		descriptions: { ko: "타로 카드 리딩과 낭독" },
		tags: ["타로"],
		creditPrice: 2000,
	},
];

const MOCK_ATLAS_HELP = {
	appId: "land.naia.llm-atlas",
	category: "edu",
	naiaDoes: "나이아가 어텐션과 토큰 흐름을 시각적으로 안내합니다.",
	description: "LLM의 핵심 원리를 직접 만져보며 배우는 인터랙티브 가이드입니다.",
	tags: ["LLM", "트랜스포머", "교육"],
	features: ["실시간 어텐션 맵 시각화", "토큰화 비교 실험실"],
	usageSteps: ["앱을 열고 문장을 입력합니다.", "레이어별 어텐션 가중치를 확인합니다."],
	tips: ["입력한 문장은 브라우저 내에서만 처리됩니다."],
	manualUrl: "https://www.naia.land/ko/manual/llm-atlas",
	screenshots: [
		"/assets/apps/llm-atlas/shot-1.webp",
		"/assets/apps/llm-atlas/shot-2.webp",
	],
};

beforeEach(async () => {
	await setLocale("ko");
	vi.spyOn(distributionModule, "paymentLinksHiddenNow").mockReturnValue(false);
	clearAppStoreHelpCacheForTests();
	vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() =>
		Promise.resolve(),
	);
});

afterEach(async () => {
	cleanup();
	clearAppStoreHelpCacheForTests();
	appRegistry.unregister("land.naia.llm-atlas");
	appRegistry.unregister("land.naia.cloud-drive-sync");
	appRegistry.unregister("lab.ludex.yeoul-madi-studio");
	setPlatformAppStoreAdapterForTests(null);
	setWebAssetsModeForTests(null);
	useAppStore.getState().setActiveApp(null);
	localStorage.clear();
	resetWebAdkStatusForTests();
	await setLocale("ko");
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stubCatalogAndHelp(helpStatus = 200) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.startsWith("/api/apps?lang=")) {
			return new Response(JSON.stringify({ apps: MOCK_APPS }), {
				headers: { "content-type": "application/json" },
			});
		}
		if (url.includes("/api/apps/land.naia.llm-atlas/help?lang=")) {
			if (helpStatus !== 200) {
				return new Response("Not Found", { status: helpStatus });
			}
			return new Response(JSON.stringify(MOCK_ATLAS_HELP), {
				headers: { "content-type": "application/json" },
			});
		}
		return new Response("Not Found", { status: 404 });
	});
}

describe("Discover App Store storefront parity", () => {
	it("renders category filters with counts, filters by #tag, and resets via Show all", async () => {
		vi.stubGlobal("fetch", stubCatalogAndHelp());

		render(<Discover store />);

		const filters = await screen.findByTestId("app-store-filters");
		expect(within(filters).getByRole("button", { name: "전체 (3)" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(within(filters).getByRole("button", { name: "교육 (1)" })).toBeInTheDocument();
		expect(within(filters).getByRole("button", { name: "도구 (1)" })).toBeInTheDocument();
		expect(within(filters).getByRole("button", { name: "엔터테인먼트 (1)" })).toBeInTheDocument();

		// Filter by category
		fireEvent.click(within(filters).getByRole("button", { name: "도구 (1)" }));
		expect(screen.getByRole("button", { name: /클라우드 드라이브 동기화/ })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /LLM 아틀라스/ })).toBeNull();

		// Reset to All then filter by #tag
		fireEvent.click(within(filters).getByRole("button", { name: "전체 (3)" }));
		const search = screen.getByRole("searchbox");
		fireEvent.change(search, { target: { value: "#타로" } });
		expect(screen.getByRole("button", { name: /카페루아 타로/ })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /LLM 아틀라스/ })).toBeNull();

		// Empty state + Show all reset button
		fireEvent.change(search, { target: { value: "#없는태그" } });
		const resetBtn = screen.getByTestId("app-store-reset");
		expect(resetBtn).toHaveTextContent("모두 보기");
		fireEvent.click(resetBtn);
		expect(screen.getByRole("button", { name: /LLM 아틀라스/ })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /카페루아 타로/ })).toBeInTheDocument();
	});

	it("hydrates rich /help metadata, autoplays muted trailer, switches gallery slides, and handles video retry", async () => {
		vi.stubGlobal("fetch", stubCatalogAndHelp());

		render(<Discover store />);
		fireEvent.click(await screen.findByRole("button", { name: /LLM 아틀라스/ }));

		const video = (await screen.findByTestId(
			"app-store-trailer-video",
		)) as HTMLVideoElement;
		expect(video.autoplay).toBe(true);
		expect(video.muted).toBe(true);
		expect(video.loop).toBe(true);
		expect(video.playsInline).toBe(true);
		expect(video.controls).toBe(true);
		expect(video.getAttribute("src")).toBe(
			"/api/apps/land.naia.llm-atlas/trailer?version=1.2.0",
		);

		// Hydrated help content appears
		await waitFor(() =>
			expect(
				screen.getByText(/어텐션과 토큰 흐름을 시각적으로 안내합니다/),
			).toBeInTheDocument(),
		);
		expect(screen.getByText("실시간 어텐션 맵 시각화")).toBeInTheDocument();
		expect(screen.getByText("앱을 열고 문장을 입력합니다.")).toBeInTheDocument();
		expect(
			screen.getByText("입력한 문장은 브라우저 내에서만 처리됩니다."),
		).toBeInTheDocument();
		const manualLink = screen.getByTestId("discover-manual-link");
		expect(manualLink).toHaveAttribute(
			"href",
			"https://www.naia.land/ko/manual/llm-atlas",
		);

		// Thumbnail strip switches to screenshot slide and back to video
		const strip = screen.getByTestId("app-store-gallery-strip");
		const thumbButtons = within(strip).getAllByRole("button");
		expect(thumbButtons.length).toBeGreaterThanOrEqual(3);
		fireEvent.click(thumbButtons[1]);
		expect(screen.queryByTestId("app-store-trailer-video")).toBeNull();
		expect(thumbButtons[1]).toHaveAttribute("aria-pressed", "true");

		fireEvent.click(thumbButtons[0]);
		const videoAgain = screen.getByTestId("app-store-trailer-video");
		// Video error fallback + retry
		fireEvent.error(videoAgain);
		expect(screen.getByText("영상을 재생할 수 없습니다.")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("app-store-video-retry"));
		expect(screen.getByTestId("app-store-trailer-video")).toBeInTheDocument();
	});

	it("returns to browse list filtered by #tag when a detail tag chip is clicked", async () => {
		vi.stubGlobal("fetch", stubCatalogAndHelp());

		render(<Discover store />);
		fireEvent.click(await screen.findByRole("button", { name: /LLM 아틀라스/ }));

		const tagBtn = await screen.findByRole("button", { name: "#트랜스포머" });
		fireEvent.click(tagBtn);

		expect(screen.queryByTestId("discover-detail")).toBeNull();
		expect(screen.getByRole("searchbox")).toHaveValue("#트랜스포머");
		expect(screen.getByRole("button", { name: /LLM 아틀라스/ })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /카페루아 타로/ })).toBeNull();
	});

	it("falls back gracefully when /api/apps/<slug>/help returns 404", async () => {
		vi.stubGlobal("fetch", stubCatalogAndHelp(404));

		render(<Discover store />);
		fireEvent.click(await screen.findByRole("button", { name: /LLM 아틀라스/ }));

		expect(await screen.findByTestId("discover-detail")).toBeInTheDocument();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByText("LLM 구조 시각화 가이드")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "설치하고 열기" }),
		).toBeInTheDocument();
		expect(screen.getByTestId("discover-share")).toBeInTheDocument();
	});

	it("shows update badge and Update CTA when installed version is older than catalog version", async () => {
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "ready" });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");
		appRegistry.register({
			id: "land.naia.llm-atlas",
			name: "LLM 아틀라스",
			version: "1.0.0",
			source: "installed",
			center: () => null,
		});
		vi.stubGlobal("fetch", stubCatalogAndHelp());

		render(<Discover store />);
		const tile = await screen.findByRole("button", { name: /LLM 아틀라스/ });
		expect(tile).toHaveTextContent("업데이트 가능");

		fireEvent.click(tile);
		const updateBadge = await screen.findByTestId("discover-update-badge");
		expect(updateBadge).toHaveTextContent("v1.0.0 → v1.2.0");
		expect(screen.getByTestId("discover-update-app")).toHaveTextContent(
			"업데이트",
		);
		expect(screen.getByRole("button", { name: "열기" })).toBeInTheDocument();
		expect(screen.getByTestId("discover-remove-app")).toHaveTextContent(
			"앱 제거",
		);
	});

	it("opens InstallConfirmation with allowFreeClaim for a signed-in user even while workspace.phase is installing and installs cleanly", async () => {
		const appId = "lab.ludex.yeoul-madi-studio";
		setWebAssetsModeForTests(true);
		vi.stubGlobal("isSecureContext", true);
		setWebAdkStatus({ phase: "installing", done: 44, total: 82 });
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");

		const installApp = vi.fn(async () => {});
		const adapter: PlatformAppStoreAdapter = {
			kind: "web-http",
			listCatalog: vi.fn(async () => [
				{
					appId,
					version: "0.1.0",
					priceCredits: 0,
					manifest: { id: appId, name: "여울 마디 3D 스튜디오", version: "0.1.0" },
				},
			]),
			listEntitlements: vi.fn(async () => []),
			listInstalledManifests: vi.fn(async () => []),
			checkEntitlement: vi.fn(async () => true),
			verifyAppTrust: vi.fn(async () => true),
			purchaseApp: vi.fn(async () => {}),
			installApp,
			uninstallApp: vi.fn(async () => {}),
			openStoreSurface: vi.fn(async () => {}),
			resolveFrameSrc: (url) => url,
		};
		setPlatformAppStoreAdapterForTests(adapter);
		vi.spyOn(appLoaderModule, "loadInstalledApps").mockImplementation(async () => {
			appRegistry.register({
				id: appId,
				name: "여울 마디 3D 스튜디오",
				version: "0.1.0",
				source: "installed",
				center: () => null,
			});
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.startsWith("/api/apps?lang=")) {
					return new Response(
						JSON.stringify({
							apps: [
								{
									slug: appId,
									visibility: "public",
									version: "0.1.0",
									category: "ent",
									names: { ko: "여울 마디 3D 스튜디오" },
									descriptions: { ko: "3D 스튜디오" },
									thumbnailUrl:
										"https://dev.naia.land/app/hosted-apps/lab.ludex.yeoul-madi-studio/preview.png",
									creditPrice: 0,
								},
							],
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				return new Response("Not Found", { status: 404 });
			}),
		);

		render(<Discover store />);
		const tile = await screen.findByRole("button", { name: /여울 마디 3D 스튜디오/ });
		fireEvent.click(tile);

		const installBtn = await screen.findByRole("button", { name: "설치하고 열기" });
		fireEvent.click(installBtn);

		const confirmDialog = await screen.findByTestId("web-app-install-confirm");
		const acceptBtn = await within(confirmDialog).findByTestId(
			"web-app-install-accept",
		);
		fireEvent.click(acceptBtn);

		await waitFor(() => expect(useAppStore.getState().activeApp).toBe(appId));
		expect(installApp).toHaveBeenCalledExactlyOnceWith(appId, {
			purchaseIfNeeded: false,
			allowFreeClaim: true,
		});
		expect(screen.queryByTestId("web-app-install-confirm")).toBeNull();
	});
});
