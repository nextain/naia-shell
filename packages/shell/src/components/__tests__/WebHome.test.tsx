// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appLoader from "../../lib/app-loader";
import { CHARCARD_APP_ID } from "../../lib/charcard-chat-start";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { resetDistributionChannelForTests } from "../../lib/distribution";
import { appRegistry } from "../../lib/app-registry";
import { useAppStore } from "../../stores/app";
import {
	WEB_HOME_ACTION_MUSIC,
	WEB_HOME_ACTION_STORE,
	WEB_HOME_PINS_STORAGE_KEY,
} from "../../lib/web-home-pins";
import { getWebHomeTileArtUrl, openWebHomeHelp, WebHome, WebHomeAppsDialogHost } from "../WebHome";
import { WebHomeHelpHost } from "../WebWelcomeGuide";

const MUSIC_TILE = `web-home-tile-${WEB_HOME_ACTION_MUSIC}`;
const STORE_TILE = `web-home-tile-${WEB_HOME_ACTION_STORE}`;

function renderHomeWithHosts() {
	return render(
		<>
			<WebHome homeFocusSignal={0} />
			<WebHomeAppsDialogHost onOpenInstall={vi.fn()} />
			<WebHomeHelpHost webAuthenticated={false} onDismissGuide={vi.fn()} />
		</>,
	);
}

describe("WebHome SP-H", () => {
	beforeEach(async () => {
		vi.stubEnv("MODE", "web");
		setWebAssetsModeForTests(true);
		localStorage.clear();
		useAppStore.setState(useAppStore.getInitialState());
		await setLocale("ko");
	});

	afterEach(async () => {
		cleanup();
		localStorage.clear();
		vi.unstubAllEnvs();
		setWebAssetsModeForTests(null);
		resetDistributionChannelForTests();
		useAppStore.setState(useAppStore.getInitialState());
		await setLocale("ko");
	});

	it("기본 고정을 실측 아트워크와 보이는 라벨로 둔다", async () => {
		renderHomeWithHosts();
		expect(screen.queryByTestId(`web-home-tile-${CHARCARD_APP_ID}`)).toBeNull();
		for (const id of ["workspace", "settings"]) {
			expect(screen.getByTestId(`web-home-tile-${id}`)).toBeTruthy();
		}
		expect(await screen.findByTestId(STORE_TILE)).toBeTruthy();
		expect(screen.getByTestId(MUSIC_TILE)).toBeTruthy();
		// 음악은 툴팁이 아니라 보이는 라벨이다.
		expect(screen.getByTestId(MUSIC_TILE).textContent).toContain("음악");
		// 기본 타일의 그림은 이모지가 아니라 실측 아트워크다.
		for (const testid of [
			"web-home-tile-workspace",
			"web-home-tile-settings",
			STORE_TILE,
			MUSIC_TILE,
		]) {
			const tile = testid === STORE_TILE
				? await screen.findByTestId(testid)
				: screen.getByTestId(testid);
			const img = tile.querySelector(".web-home-tile-icon img");
			expect(img?.getAttribute("src") ?? "").toMatch(/brand\/home\/app-/);
		}
		// 홈 타일에는 상시 고정 별을 두지 않는다.
		expect(screen.queryByTestId("web-home-pin-workspace")).toBeNull();
		expect(screen.queryByTestId("web-home-pin-settings")).toBeNull();
	});

	it("홈과 서랍은 같은 앱 그림을 쓰고 낯선 앱은 미리 등록한 아이콘을 유지한다", () => {
		const ids = [
			"workspace", CHARCARD_APP_ID, "settings", WEB_HOME_ACTION_STORE, WEB_HOME_ACTION_MUSIC,
			"land.naia.studio", "terminal", "sessions", "projects", "land.naia.slides", "land.naia.cafelua-tarot",
		];
		const images = ids.map(getWebHomeTileArtUrl);
		expect(new Set(images).size).toBe(ids.length);
		for (const image of images) expect(image).toMatch(/brand\/home\/app-[a-z-]+\.(webp|svg)$/);
		expect(getWebHomeTileArtUrl("third-party")).toBeNull();
		expect(getWebHomeTileArtUrl("constructor")).toBeNull();
	});

	it("타일을 한 번 누르면 실제 앱이 열린다", () => {
		renderHomeWithHosts();
		fireEvent.click(screen.getByTestId("web-home-tile-workspace"));
		expect(useAppStore.getState().activeApp).toBe("workspace");
		expect(screen.getByTestId("web-home-tile-workspace").getAttribute("aria-current")).toBe("true");
	});

	it("음악 타일은 보이는 라벨로 BGM 토글 사건 하나만 보낸다", () => {
		const seen: string[] = [];
		const onToggle = () => seen.push("bgm-toggle");
		window.addEventListener("naia:bgm-toggle", onToggle);
		try {
			renderHomeWithHosts();
			fireEvent.click(screen.getByTestId(MUSIC_TILE));
			expect(seen).toEqual(["bgm-toggle"]);
		} finally {
			window.removeEventListener("naia:bgm-toggle", onToggle);
		}
	});

	it("편집 모드에서 빼고 완료하면 저장되고 취소하면 돌아온다", () => {
		renderHomeWithHosts();
		fireEvent.click(screen.getByTestId("web-home-edit-btn"));
		expect(screen.getByTestId("web-home-edit-hint")).toBeTruthy();
		// 상시 화살표 버튼이나 하단 홈에서 빼기 바는 노출하지 않는다.
		expect(screen.queryByTestId("web-home-tile-move-left-workspace")).toBeNull();
		expect(screen.queryByTestId("web-home-tile-move-right-workspace")).toBeNull();
		expect(screen.queryByTestId("web-home-tile-remove-workspace")).toBeNull();

		fireEvent.click(screen.getByTestId("web-home-unpin-workspace"));
		expect(screen.queryByTestId("web-home-tile-workspace")).toBeNull();
		fireEvent.click(screen.getByTestId("web-home-edit-done"));
		expect(screen.queryByTestId("web-home-edit-hint")).toBeNull();
		expect(
			JSON.parse(localStorage.getItem(WEB_HOME_PINS_STORAGE_KEY) ?? "[]"),
		).not.toContain("workspace");

		fireEvent.click(screen.getByTestId("web-home-edit-btn"));
		fireEvent.click(screen.getByTestId("web-home-unpin-settings"));
		expect(screen.queryByTestId("web-home-tile-settings")).toBeNull();
		fireEvent.click(screen.getByTestId("web-home-edit-cancel"));
		expect(screen.getByTestId("web-home-tile-settings")).toBeTruthy();
	});

	it("모든 앱 서랍은 검색·고정·바깥 누름·ESC로 닫고 호출 자리로 돌아온다", async () => {
		renderHomeWithHosts();
		const allApps = screen.getByTestId("web-home-all-apps-btn");
		fireEvent.click(allApps);
		expect(screen.getByTestId("web-home-apps-dialog")).toBeTruthy();
		expect(screen.queryByTestId("web-home-dialog-new-chat")).toBeNull();
		expect(screen.queryByTestId("web-home-dialog-help")).toBeNull();
		expect(screen.queryByTestId("web-home-install-more")).toBeNull();

		const search = screen.getByTestId("web-home-dialog-search") as HTMLInputElement;
		fireEvent.change(search, { target: { value: "파일 탐색기" } });
		expect(screen.getByTestId("web-home-dialog-open-workspace")).toBeTruthy();
		expect(screen.queryByTestId("web-home-dialog-open-settings")).toBeNull();
		fireEvent.change(search, { target: { value: "없는앱이름" } });
		expect(screen.getByTestId("web-home-dialog-empty")).toBeTruthy();
		fireEvent.change(search, { target: { value: "파일" } });

		// 고정 순서가 바뀌어도 검색 및 초점을 유지한다.
		const pinBtn = screen.getByTestId("web-home-dialog-pin-workspace");
		expect(pinBtn.hidden).toBe(true);
		const edit = screen.getByTestId("web-home-drawer-edit");
		fireEvent.click(edit);
		expect(pinBtn.hidden).toBe(false);
		expect(pinBtn.getAttribute("aria-pressed")).toBe("true");
		pinBtn.focus();
		fireEvent.click(pinBtn);
		expect(pinBtn.getAttribute("aria-pressed")).toBe("false");
		expect(search.value).toBe("파일");
		expect(document.activeElement).toBe(pinBtn);
		expect(screen.getByTestId("web-home-apps-dialog-close")).toBeTruthy();
		fireEvent.keyDown(pinBtn, { key: "Tab" });
		expect(document.activeElement).toBe(edit);
		fireEvent.keyDown(edit, { key: "Tab", shiftKey: true });
		expect(document.activeElement).toBe(pinBtn);

		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-apps-dialog")).toBeNull(),
		);
		expect(document.activeElement).toBe(allApps);

		fireEvent.click(allApps);
		expect(screen.getByTestId("web-home-apps-dialog")).toBeTruthy();
		fireEvent.click(screen.getByTestId("web-home-apps-dialog-overlay"));
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-apps-dialog")).toBeNull(),
		);
	});

	it("빈 홈에서 다시 고정하면 즉시 나타나고 홈에서 뺀 결과도 서랍에 반영한다", () => {
		localStorage.setItem(WEB_HOME_PINS_STORAGE_KEY, "[]");
		renderHomeWithHosts();
		expect(screen.getByTestId("web-home-empty")).toBeTruthy();
		const all = screen.getByTestId("web-home-all-apps-btn");
		fireEvent.click(all);
		fireEvent.click(screen.getByTestId("web-home-drawer-edit"));
		fireEvent.click(screen.getByTestId("web-home-dialog-pin-settings"));
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.getByTestId("web-home-tile-settings")).toBeTruthy();
		fireEvent.click(screen.getByTestId("web-home-edit-btn"));
		expect(all.hasAttribute("disabled")).toBe(true);
		fireEvent.click(screen.getByTestId("web-home-unpin-settings"));
		fireEvent.click(screen.getByTestId("web-home-edit-done"));
		fireEvent.click(all);
		expect(screen.getByTestId("web-home-dialog-pin-settings")
			.getAttribute("aria-pressed")).toBe("false");
	});

	it("서랍에서 열면 실제 앱으로 가고 대화상자가 닫힌다", async () => {
		renderHomeWithHosts();
		fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
		fireEvent.click(screen.getByTestId("web-home-dialog-open-workspace"));
		expect(useAppStore.getState().activeApp).toBe("workspace");
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-apps-dialog")).toBeNull(),
		);
	});

	it("홈에 시작 안내 단추는 두지 않고 openWebHomeHelp 이벤트로만 열린다", async () => {
		renderHomeWithHosts();
		expect(screen.queryByTestId("web-home-help-btn")).toBeNull();
		expect(screen.queryByTestId("web-home-help-dialog")).toBeNull();
		const allAppsBtn = screen.getByTestId("web-home-all-apps-btn");
		allAppsBtn.focus();
		act(() => openWebHomeHelp(allAppsBtn));
		expect(screen.getByTestId("web-home-help-dialog")).toBeTruthy();
		expect(screen.getByTestId("web-welcome-guide")).toBeTruthy();
		expect(screen.getByTestId("web-starter-quick")).toBeTruthy();
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() =>
			expect(screen.queryByTestId("web-home-help-dialog")).toBeNull(),
		);
		expect(document.activeElement).toBe(allAppsBtn);
	});

	it("서랍은 고정을 먼저 두고 제외 앱은 숨긴다", () => {
		appRegistry.register({
			id: "zz-probe-pin-order",
			name: "ZZ Probe",
			center: () => <div />,
		});
		const hadBlackjack = appRegistry.get("land.naia.blackjack");
		if (!hadBlackjack) {
			appRegistry.register({
				id: "land.naia.blackjack",
				name: "Blackjack",
				center: () => <div />,
			});
		}
		try {
			// 고정을 전부 비우면 기존 순서대로 보인다.
			localStorage.setItem(WEB_HOME_PINS_STORAGE_KEY, "[]");
			renderHomeWithHosts();
			fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
			const rows = screen
				.getAllByTestId(/^web-home-dialog-open-/)
				.map((row) => row.getAttribute("data-testid") ?? "");
			// 출시 예정은 새 목록에 올리지 않는다.
			expect(rows).not.toContain("web-home-dialog-open-land.naia.blackjack");
			expect(rows[0]).toBe("web-home-dialog-open-workspace");
			expect(rows).toContain("web-home-dialog-open-zz-probe-pin-order");
			// 고정하면 하나뿐인 고정으로서 맨 앞으로 간다.
			fireEvent.click(screen.getByTestId("web-home-drawer-edit"));
			fireEvent.click(
				screen.getByTestId("web-home-dialog-pin-zz-probe-pin-order"),
			);
			const repinned = screen
				.getAllByTestId(/^web-home-dialog-open-/)
				.map((row) => row.getAttribute("data-testid") ?? "");
			expect(repinned[0]).toBe("web-home-dialog-open-zz-probe-pin-order");
		} finally {
			appRegistry.unregister("zz-probe-pin-order");
			if (!hadBlackjack) appRegistry.unregister("land.naia.blackjack");
		}
	});

	it("고정된 제외 앱은 서랍에서 관리할 수 있다", () => {
		const hadBlackjack = appRegistry.get("land.naia.blackjack");
		if (!hadBlackjack) {
			appRegistry.register({
				id: "land.naia.blackjack",
				name: "Blackjack",
				center: () => <div />,
			});
		}
		try {
			// 기존에 고정한 경로는 서랍에 남아 해제할 수 있다.
			localStorage.setItem(
				WEB_HOME_PINS_STORAGE_KEY,
				JSON.stringify(["land.naia.blackjack"]),
			);
			renderHomeWithHosts();
			expect(screen.getByTestId("web-home-tile-land.naia.blackjack")).toBeTruthy();
			fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
			expect(
				screen.getByTestId("web-home-dialog-open-land.naia.blackjack"),
			).toBeTruthy();
			fireEvent.click(screen.getByTestId("web-home-drawer-edit"));
			fireEvent.click(
				screen.getByTestId("web-home-dialog-pin-land.naia.blackjack"),
			);
			expect(
				screen.queryByTestId("web-home-dialog-open-land.naia.blackjack"),
			).toBeNull();
		} finally {
			if (!hadBlackjack) appRegistry.unregister("land.naia.blackjack");
		}
	});

	it("저장소가 깨져도 기본 고정을 보여준다", () => {
		localStorage.setItem(WEB_HOME_PINS_STORAGE_KEY, "{broken");
		renderHomeWithHosts();
		expect(screen.getByTestId("web-home-tile-workspace")).toBeTruthy();
		expect(screen.getByTestId(MUSIC_TILE)).toBeTruthy();
	});

	it("영어 로케일에서도 음악 라벨이 보인다", async () => {
		await setLocale("en");
		renderHomeWithHosts();
		expect(screen.getByTestId(MUSIC_TILE).textContent).toContain("Music");
	});

	it("편집 모드에서 키보드 화살표 및 드래그로 순서를 바꾸고 완료 시 저장·취소 시 복구한다", () => {
		localStorage.setItem(
			WEB_HOME_PINS_STORAGE_KEY,
			JSON.stringify(["workspace", "settings", WEB_HOME_ACTION_MUSIC]),
		);
		renderHomeWithHosts();
		fireEvent.click(screen.getByTestId("web-home-edit-btn"));

		// 상시 화살표 버튼은 없다.
		expect(screen.queryByTestId("web-home-tile-move-left-workspace")).toBeNull();
		expect(screen.queryByTestId(`web-home-tile-move-right-${WEB_HOME_ACTION_MUSIC}`)).toBeNull();

		// 포커스된 타일에서 ArrowRight 키보드로 순서 이동
		fireEvent.keyDown(screen.getByTestId("web-home-tile-workspace"), { key: "ArrowRight" });
		const afterArrow = screen
			.getAllByTestId(/^web-home-tile-/)
			.map((el) => el.getAttribute("data-testid"));
		expect(afterArrow).toEqual([
			"web-home-tile-settings",
			"web-home-tile-workspace",
			`web-home-tile-${WEB_HOME_ACTION_MUSIC}`,
		]);

		// 드래그 앤 드롭으로 마지막 항목을 맨 앞으로 이동
		const musicTile = screen.getByTestId(`web-home-tile-${WEB_HOME_ACTION_MUSIC}`);
		const settingsTile = screen.getByTestId("web-home-tile-settings");
		fireEvent.dragStart(musicTile);
		fireEvent.dragOver(settingsTile);
		fireEvent.drop(settingsTile);

		fireEvent.click(screen.getByTestId("web-home-edit-done"));
		expect(JSON.parse(localStorage.getItem(WEB_HOME_PINS_STORAGE_KEY) ?? "[]")).toEqual([
			WEB_HOME_ACTION_MUSIC,
			"settings",
			"workspace",
		]);

		// 취소 시 이전 순서로 복구
		fireEvent.click(screen.getByTestId("web-home-edit-btn"));
		fireEvent.keyDown(screen.getByTestId("web-home-tile-settings"), { key: "ArrowRight" });
		fireEvent.click(screen.getByTestId("web-home-edit-cancel"));
		const afterCancel = screen
			.getAllByTestId(/^web-home-tile-/)
			.map((el) => el.getAttribute("data-testid"));
		expect(afterCancel).toEqual([
			`web-home-tile-${WEB_HOME_ACTION_MUSIC}`,
			"web-home-tile-settings",
			"web-home-tile-workspace",
		]);
	});

	it("모든 앱 서랍은 기본 상태에서 삭제 배지를 숨기고, 앱 삭제 토글 시 설치 앱에만 × 배지를 노출한다", async () => {
		const installedId = "com.example.removable-test";
		appRegistry.register({
			id: installedId,
			name: "Removable Test App",
			builtIn: false,
			center: () => <div />,
		});
		const removeSpy = vi
			.spyOn(appLoader, "removeInstalledApp")
			.mockImplementation(async (appId: string) => {
				appRegistry.unregister(appId);
				useAppStore.getState().bumpAppListVersion();
			});
		const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);

		try {
			localStorage.setItem(
				WEB_HOME_PINS_STORAGE_KEY,
				JSON.stringify(["workspace", "settings", installedId, WEB_HOME_ACTION_MUSIC]),
			);
			renderHomeWithHosts();

			// 홈 편집 모드: × 언핀 배지만 노출하고, 제거 버튼은 노출하지 않는다.
			fireEvent.click(screen.getByTestId("web-home-edit-btn"));
			expect(screen.getByTestId("web-home-unpin-workspace")).toBeTruthy();
			expect(screen.getByTestId(`web-home-unpin-${installedId}`)).toBeTruthy();
			expect(screen.queryByTestId(`web-home-tile-uninstall-${installedId}`)).toBeNull();

			// 모든 앱 서랍: 기본 상태에서 삭제 배지 숨김
			fireEvent.click(screen.getByTestId("web-home-edit-cancel"));
			fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
			expect(screen.queryByTestId(`web-home-dialog-uninstall-${installedId}`)).toBeNull();

			// 앱 삭제 토글 시 '완료'로 바뀌고 설치 앱에만 × 배지 노출
			const deleteToggle = screen.getByTestId("web-home-drawer-delete");
			expect(deleteToggle.textContent).toContain("앱 삭제");
			fireEvent.click(deleteToggle);
			expect(deleteToggle.textContent).toContain("완료");
			expect(screen.queryByTestId("web-home-dialog-uninstall-workspace")).toBeNull();
			expect(screen.queryByTestId("web-home-dialog-uninstall-settings")).toBeNull();
			const dialogUninstall = screen.getByTestId(`web-home-dialog-uninstall-${installedId}`);
			fireEvent.click(dialogUninstall);

			expect(confirmSpy).toHaveBeenCalledTimes(1);
			await waitFor(() => expect(removeSpy).toHaveBeenCalledWith(installedId));
			await waitFor(() =>
				expect(screen.queryByTestId(`web-home-dialog-open-${installedId}`)).toBeNull(),
			);

			// 서랍을 닫았다 다시 열면 앱 삭제 모드가 초기화된다.
			fireEvent.click(screen.getByTestId("web-home-apps-dialog-close"));
			fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
			expect(screen.getByTestId("web-home-drawer-delete").textContent).toContain("앱 삭제");
		} finally {
			confirmSpy.mockRestore();
			removeSpy.mockRestore();
			appRegistry.unregister(installedId);
		}
	});

	it("실제 스토어 설치 앱(source: installed, builtIn 미지정)은 서랍 삭제 모드에서 제거 가능하고 번들 앱은 제거 불가다", async () => {
		const storeInstalledId = "com.example.store-installed";
		const bundledId = "com.example.bundled-non-native";
		appRegistry.register({
			id: storeInstalledId,
			name: "Store Installed App",
			source: "installed",
			center: () => <div />,
		});
		appRegistry.register({
			id: bundledId,
			name: "Bundled App",
			center: () => <div />,
		});
		const removeSpy = vi
			.spyOn(appLoader, "removeInstalledApp")
			.mockImplementation(async (appId: string) => {
				appRegistry.unregister(appId);
				useAppStore.getState().bumpAppListVersion();
			});
		const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);

		try {
			localStorage.setItem(
				WEB_HOME_PINS_STORAGE_KEY,
				JSON.stringify(["workspace", storeInstalledId, bundledId]),
			);
			renderHomeWithHosts();

			fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
			fireEvent.click(screen.getByTestId("web-home-drawer-delete"));
			expect(screen.queryByTestId(`web-home-dialog-uninstall-${bundledId}`)).toBeNull();
			fireEvent.click(screen.getByTestId(`web-home-dialog-uninstall-${storeInstalledId}`));

			await waitFor(() => expect(removeSpy).toHaveBeenCalledWith(storeInstalledId));
			await waitFor(() =>
				expect(screen.queryByTestId(`web-home-dialog-open-${storeInstalledId}`)).toBeNull(),
			);
		} finally {
			confirmSpy.mockRestore();
			removeSpy.mockRestore();
			appRegistry.unregister(storeInstalledId);
			appRegistry.unregister(bundledId);
		}
	});

	it("removeInstalledApp 실패 시 unhandled rejection 없이 고정 목록을 유지한다", async () => {
		const storeInstalledId = "com.example.fail-uninstall";
		appRegistry.register({
			id: storeInstalledId,
			name: "Fail Uninstall App",
			source: "installed",
			center: () => <div />,
		});
		const removeSpy = vi
			.spyOn(appLoader, "removeInstalledApp")
			.mockRejectedValue(new Error("disk error"));
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);

		try {
			localStorage.setItem(
				WEB_HOME_PINS_STORAGE_KEY,
				JSON.stringify(["workspace", storeInstalledId]),
			);
			renderHomeWithHosts();

			fireEvent.click(screen.getByTestId("web-home-all-apps-btn"));
			fireEvent.click(screen.getByTestId("web-home-drawer-delete"));
			fireEvent.click(screen.getByTestId(`web-home-dialog-uninstall-${storeInstalledId}`));

			await waitFor(() => expect(removeSpy).toHaveBeenCalledWith(storeInstalledId));
			await waitFor(() =>
				expect(
					(screen.getByTestId(`web-home-dialog-uninstall-${storeInstalledId}`) as HTMLButtonElement)
						.disabled,
				).toBe(false),
			);
			expect(screen.getByTestId(`web-home-dialog-open-${storeInstalledId}`)).toBeTruthy();
			expect(JSON.parse(localStorage.getItem(WEB_HOME_PINS_STORAGE_KEY) ?? "[]")).toContain(
				storeInstalledId,
			);
		} finally {
			confirmSpy.mockRestore();
			errorSpy.mockRestore();
			removeSpy.mockRestore();
			appRegistry.unregister(storeInstalledId);
		}
	});
});
