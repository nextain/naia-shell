// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setMusicHost } from "../../apps/music/music-host";
import { appRegistry } from "../../lib/app-registry";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { setLocale, t } from "../../lib/i18n";

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(() => Promise.resolve(() => {})),
}));

import { BgmPlayer } from "../BgmPlayer";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("sound-1219 music source switch (Y뮤직 / 내 음악)", () => {
	it("shows a discreet segmented source switch with selected state and no raw YouTube/BGM copy", async () => {
		await setLocale("ko");
		const { container } = render(<BgmPlayer />);
		// Panel starts collapsed (inert); open it via the music toggle like existing tests do.
		fireEvent.click(container.querySelector(".bgm-icon")!);
		const group = await screen.findByRole("group", { name: "음악 앱 열기/닫기" });
		expect(group).toHaveClass("bgm-source-switch");
		const online = await screen.findByRole("button", { name: "Y뮤직" });
		const local = await screen.findByRole("button", { name: "내 음악" });
		expect(online).toHaveAttribute("aria-pressed", "true");
		expect(local).toHaveAttribute("aria-pressed", "false");
		// First-party panel copy avoids raw YouTube Music / YT Music.
		expect(document.body.textContent ?? "").not.toMatch(/YouTube Music|YT Music/);
		expect(t("bgm.searchPlaceholder")).toBe("Y뮤직 검색…");
		expect(t("bgm.appToggleTitle")).toBe("음악 앱 열기/닫기");
	});

	it("groups playback modes with transport in the web app and keeps the same controls across sources", async () => {
		await setLocale("ko");
		const target = document.createElement("div");
		document.body.append(target);
		const previous = useAppStore.getState().activeApp;
		const lookup = appRegistry.get.bind(appRegistry);
		vi.spyOn(appRegistry, "get").mockImplementation((id) =>
			id === "music"
				? ({ id } as NonNullable<ReturnType<typeof lookup>>)
				: lookup(id),
		);
		setWebAssetsModeForTests(true);
		setMusicHost(target);
		try {
			useAppStore.setState({ activeApp: "music" });
			render(<BgmPlayer />);
			const group = await screen.findByRole("group", { name: t("bgm.playbackControls") });
			const buttons = Array.from(group.querySelectorAll("button"));
			expect(buttons.map((b) => b.dataset.trackId?.split(".").pop())).toEqual([
				"shuffle", "previous", "toggle-play", "next", "repeat",
			]);
			const [shuffle, , , , repeat] = buttons;
			const initial = shuffle.getAttribute("aria-pressed");
			fireEvent.click(shuffle);
			expect(shuffle).toHaveAttribute("aria-pressed", String(initial !== "true"));
			fireEvent.click(shuffle);
			const modes = new Set<string | null>();
			for (let i = 0; i < 3; i++) {
				modes.add(repeat.getAttribute("aria-label"));
				fireEvent.click(repeat);
			}
			expect(modes.size).toBe(3);
			const options = target.querySelectorAll('.bgm-yt-options input[data-ui-control="switch"]');
			expect(options).toHaveLength(2);
			for (const el of options) {
				expect(el.closest("label")).not.toBeNull();
			}
			for (const tab of target.querySelectorAll(".bgm-app-tab")) {
				fireEvent.click(tab);
				expect(tab).toHaveAttribute("aria-pressed", "true");
				expect(target.querySelector(".music-transport")).toBe(group);
				expect(target.querySelectorAll(".music-transport")).toHaveLength(1);
			}
		} finally {
			cleanup();
			setMusicHost(null);
			target.remove();
			setWebAssetsModeForTests(null);
			useAppStore.setState({ activeApp: previous });
		}
	});

	it("keeps Naia's playback messages and web overrides consistent in every locale", async () => {
		const sources = import.meta.glob<string>("../../lib/locales/*.ts", {
			query: "?raw",
			import: "default",
			eager: true,
		});
		expect(Object.keys(sources).length).toBeGreaterThanOrEqual(14);
		for (const [path, data] of Object.entries(sources)) {
			for (const [, key, value] of data.matchAll(
				/"((?:bgm\.|hardkoG1a\.(?:bgm\.|chat\.youtube)|settings\.radioDjSkill|skills\.gestureYoutube)[^"]*)":\s*"([^"]+)"/g,
			)) {
				expect(value, path + " " + key).not.toMatch(/YouTube|유튜브|YT Music/i);
			}
		}
		await setLocale("en");
		expect(t("bgm.webYoutubeNotPlaying")).not.toMatch(/YouTube/i);
		expect(t("bgm.mobileTapToPlay")).not.toMatch(/YouTube/i);
	});

	it("localizes the two sources across ko/en", async () => {
		await setLocale("ko");
		expect(t("bgm.tabOnline")).toBe("Y뮤직");
		expect(t("bgm.tabLocal")).toBe("내 음악");
		await setLocale("en");
		expect(t("bgm.tabOnline")).toBe("Y Music");
		expect(t("bgm.tabLocal")).toBe("My Music");
		expect(t("bgm.searchPlaceholder")).toBe("Search Y Music…");
		expect(t("bgm.appToggleTitle")).toBe("Open/Close Music app");
	});
});
