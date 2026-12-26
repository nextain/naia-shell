// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke, mockOpenUrl, mockOpenWebLoginPrompt } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
	mockOpenUrl: vi.fn().mockResolvedValue(undefined),
	mockOpenWebLoginPrompt: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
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
	openUrl: mockOpenUrl,
}));

vi.mock("../../lib/web-runtime/web-login-prompt", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../lib/web-runtime/web-login-prompt")
		>();
	return {
		...actual,
		openWebLoginPrompt: mockOpenWebLoginPrompt,
	};
});

import { NAIA_WEB_BASE_URL } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { naiaWebUrl } from "../../lib/naia-instance-urls";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { creationRequested, setCreationRequested } from "../../apps/discover/creation";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../lib/web-runtime/web-auth";
import { SettingsTab } from "../SettingsTab";

const EXPECTED_STUDIO_URL = naiaWebUrl("ko/studio/nva/create", NAIA_WEB_BASE_URL);

function gotoAvatarTab() {
	const btn = document.querySelector<HTMLButtonElement>(
		'[data-settings-tab="avatar"]',
	);
	expect(btn).not.toBeNull();
	fireEvent.click(btn as HTMLButtonElement);
	const types = document.querySelector('[data-avatar-page="type"]');
	if (types) fireEvent.click(types);
	const provider = document.querySelector("#avatar-provider") as HTMLSelectElement;
	if (provider.value !== "naia-video-avatar") {
		fireEvent.change(provider, { target: { value: "naia-video-avatar" } });
	}
}

describe("SettingsTab NVA creator open_url regression", () => {
	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
		mockOpenUrl.mockReset();
		mockOpenUrl.mockResolvedValue(undefined);
		mockOpenWebLoginPrompt.mockReset();
		setWebAssetsModeForTests(false);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		localStorage.clear();
		vi.restoreAllMocks();
	});

	it("opens Avatars & Themes creator synchronously inside the shell in authenticated Web mode", async () => {
		setWebAssetsModeForTests(true);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

		render(<SettingsTab />);
		gotoAvatarTab();

		const createBtn = await screen.findByRole("button", { name: "NVA 아바타 만들기" });
		fireEvent.click(createBtn);

		expect(openSpy).not.toHaveBeenCalled();
		expect(useAppStore.getState().activeApp).toBe("land.naia.studio");
		expect(creationRequested()).toBe(true);
		setCreationRequested(false);
		expect(mockOpenUrl).not.toHaveBeenCalled();
		expect(mockOpenWebLoginPrompt).not.toHaveBeenCalled();
	});

	it("keeps web login prompt guard when unauthenticated in Web mode", async () => {
		setWebAssetsModeForTests(true);
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

		render(<SettingsTab />);
		gotoAvatarTab();

		const createBtn = await screen.findByRole("button", { name: "NVA 아바타 만들기" });
		fireEvent.click(createBtn);

		expect(mockOpenWebLoginPrompt).toHaveBeenCalledTimes(1);
		expect(mockOpenWebLoginPrompt).toHaveBeenCalledWith("studio");
		expect(openSpy).not.toHaveBeenCalled();
		expect(mockOpenUrl).not.toHaveBeenCalled();
	});

	it("uses Tauri openUrl in desktop mode", async () => {
		setWebAssetsModeForTests(false);
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

		render(<SettingsTab />);
		gotoAvatarTab();

		const createBtn = await screen.findByRole("button", { name: "NVA 아바타 만들기" });
		fireEvent.click(createBtn);

		expect(mockOpenUrl).toHaveBeenCalledTimes(1);
		expect(mockOpenUrl).toHaveBeenCalledWith(EXPECTED_STUDIO_URL);
		expect(openSpy).not.toHaveBeenCalled();
	});
});
