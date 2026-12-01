// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { NAIA_WEB_BASE_URL, saveConfig, type AppConfig } from "../../config";
import { CHARCARD_APP_ID } from "../../charcard-chat-start";
import { appRegistry } from "../../app-registry";
import {
	setPlatformAppStoreAdapterForTests,
	type PlatformAppStoreAdapter,
} from "../../app-store-adapter";
import { searchWebYoutubeCatalog } from "../../bgm-skill";
import { setWebAssetsModeForTests } from "../web-assets";
import { useAppStore } from "../../../stores/app";

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("../../adk-store", () => ({
	getAdkPath: vi.fn().mockReturnValue(null),
	writeNaiaUiConfig: vi.fn().mockResolvedValue(true),
	listNaiaAssets: vi.fn().mockResolvedValue([]),
	toLocalBlobUrl: vi.fn().mockResolvedValue("blob:mock"),
}));
vi.mock("../../bgm-sidecar-url", () => ({
	ensureBgmSidecar: vi.fn().mockResolvedValue("http://localhost:18791"),
	bgmSidecarBaseUrl: () => "http://localhost:18791",
	BGM_SIDECAR_BASE_URL: "http://localhost:18791",
}));

import { BgmPlayer } from "../../../components/BgmPlayer";
import { toggleWebCharacterCard } from "../../../components/WebRuntimeHarnessBar";

function openYoutubeSearchForm(container: HTMLElement) {
	const hiddenApp = document.querySelector(".bgm-yt-app--hidden");
	if (hiddenApp) {
		fireEvent.click(container.querySelector(".bgm-icon")!);
	}
	const searchTab = document.querySelector(
		'[data-usage-event="bgm-player.set-yt-view-17.click"]',
	) as HTMLButtonElement;
	expect(searchTab).not.toBeNull();
	fireEvent.click(searchTab);
	const input = document.querySelector(
		".bgm-yt-search-input",
	) as HTMLInputElement;
	const form = document.querySelector(".bgm-yt-search-row") as HTMLFormElement;
	expect(input).not.toBeNull();
	expect(form).not.toBeNull();
	return { input, form };
}

describe("Wave 4.20i: Web YouTube live search (/api/yt/search) & Character Card deep link", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		localStorage.clear();
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		setWebAssetsModeForTests(true);
		useAppStore.setState({ activeApp: null });
	});

	afterEach(async () => {
		cleanup();
		localStorage.clear();
		globalThis.fetch = originalFetch;
		setWebAssetsModeForTests(null);
		setPlatformAppStoreAdapterForTests(null);
		await setLocale("ko");
		vi.useRealTimers();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("1a. BgmPlayer web mode calls /api/yt/search?q=<query>&max=12 and renders live YouTube results", async () => {
		const liveResults = [
			{
				id: "liveVid001",
				title: "IU - Love wins all (Live Official)",
				thumbnail: "https://i.ytimg.com/vi/liveVid001/hqdefault.jpg",
				duration: "4:32",
				channel: "이지금 [IU Official]",
			},
			{
				id: "liveVid002",
				title: "IU - Blueming Live Clip",
				thumbnail: "https://i.ytimg.com/vi/liveVid002/hqdefault.jpg",
				duration: "3:41",
				channel: "IU Channel",
			},
		];
		const fetchMock = vi.fn(async () =>
			new Response(JSON.stringify({ results: liveResults, cached: false }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const { container } = render(<BgmPlayer />);
		const { input, form } = openYoutubeSearchForm(container);

		fireEvent.change(input, { target: { value: "아이유 신곡" } });
		fireEvent.submit(form);

		await waitFor(() => {
			expect(document.body.textContent).toContain(
				"IU - Love wins all (Live Official)",
			);
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [calledUrl, calledInit] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit | undefined,
		];
		expect(calledUrl).toBe(
			`/api/yt/search?q=${encodeURIComponent("아이유 신곡")}&max=12`,
		);
		expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
		expect(document.body.textContent).toContain("이지금 [IU Official]");
		expect(document.body.textContent).toContain("IU - Blueming Live Clip");
	});

	it("1b. BgmPlayer web mode falls back to searchWebYoutubeCatalog on non-200, empty results, or network error", async () => {
		const expectedFallbackTitle = searchWebYoutubeCatalog("lofi")[0].title;

		// Case 1: non-200 HTTP response
		const fetchNon200 = vi.fn(
			async () => new Response("upstream error", { status: 502 }),
		);
		globalThis.fetch = fetchNon200 as typeof fetch;

		const { container, unmount } = render(<BgmPlayer />);
		const { input, form } = openYoutubeSearchForm(container);
		fireEvent.change(input, { target: { value: "lofi" } });
		fireEvent.submit(form);

		await waitFor(() => {
			expect(fetchNon200).toHaveBeenCalledTimes(1);
			expect(document.body.textContent).toContain(expectedFallbackTitle);
		});
		expect(document.querySelector(".bgm-yt-status--error")).toBeNull();
		unmount();

		// Case 2: 200 OK with empty results
		const fetchEmpty = vi.fn(async () =>
			new Response(JSON.stringify({ results: [], cached: true }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		globalThis.fetch = fetchEmpty as typeof fetch;

		const view2 = render(<BgmPlayer />);
		const form2 = openYoutubeSearchForm(view2.container);
		fireEvent.change(form2.input, { target: { value: "lofi" } });
		fireEvent.submit(form2.form);

		await waitFor(() => {
			expect(fetchEmpty).toHaveBeenCalledTimes(1);
			expect(document.body.textContent).toContain(expectedFallbackTitle);
		});
		view2.unmount();

		// Case 3: network rejection
		const fetchReject = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		});
		globalThis.fetch = fetchReject as typeof fetch;

		const view3 = render(<BgmPlayer />);
		const form3 = openYoutubeSearchForm(view3.container);
		fireEvent.change(form3.input, { target: { value: "lofi" } });
		fireEvent.submit(form3.form);

		await waitFor(() => {
			expect(fetchReject).toHaveBeenCalledTimes(1);
			expect(document.body.textContent).toContain(expectedFallbackTitle);
		});
		expect(document.querySelector(".bgm-yt-status--error")).toBeNull();
	});

	it("1c. BgmPlayer web mode aborts /api/yt/search after 8s timeout and falls back to catalog", async () => {
		vi.useFakeTimers();
		const expectedFallbackTitle = searchWebYoutubeCatalog("jazz")[0].title;
		let aborted = false;

		const fetchHanging = vi.fn(
			(_url: RequestInfo | URL, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						aborted = true;
						reject(new DOMException("Aborted", "AbortError"));
					});
				}),
		);
		globalThis.fetch = fetchHanging as typeof fetch;

		const { container } = render(<BgmPlayer />);
		const { input, form } = openYoutubeSearchForm(container);
		fireEvent.change(input, { target: { value: "jazz" } });
		fireEvent.submit(form);

		expect(fetchHanging).toHaveBeenCalledTimes(1);
		expect(aborted).toBe(false);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(8000);
		});

		expect(aborted).toBe(true);
		expect(document.body.textContent).toContain(expectedFallbackTitle);
		expect(document.querySelector(".bgm-yt-status--error")).toBeNull();
	});

	it("2. toggleWebCharacterCard opens /{lang}/apps/land.naia.charcard when uninstalled", async () => {
		const openStoreSpy = vi.fn(async () => {});
		const stubAdapter = {
			kind: "web-http" as const,
			openStoreSurface: openStoreSpy,
		} as unknown as PlatformAppStoreAdapter;
		setPlatformAppStoreAdapterForTests(stubAdapter);

		// Ensure charcard is not registered and explicitly uninstalled in config
		appRegistry.unregister(CHARCARD_APP_ID);
		saveConfig({
			provider: "nextain",
			model: "naia-pro",
			installedWebApps: [],
		} as unknown as AppConfig);

		const base = NAIA_WEB_BASE_URL.replace(/\/$/u, "");

		await setLocale("ko");
		await toggleWebCharacterCard();
		expect(openStoreSpy).toHaveBeenNthCalledWith(
			1,
			`${base}/ko/apps/${CHARCARD_APP_ID}`,
		);

		await setLocale("en");
		await toggleWebCharacterCard();
		expect(openStoreSpy).toHaveBeenNthCalledWith(
			2,
			`${base}/en/apps/${CHARCARD_APP_ID}`,
		);
	});
});
