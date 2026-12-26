// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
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
	openUrl: vi.fn(),
}));

import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { createMemoryWebFs, setWebFsForTests } from "../../lib/web-runtime/web-fs";
import { clearWebUploadedNvaManifestMetaCache } from "../../lib/web-runtime/web-nva-archive";
import { SettingsTab } from "../SettingsTab";

const CEO_UPLOADED_NVAS = [
	"naia-org.nva",
	"showcase-shw_984cd62f092a.nva",
	"shw-theme-official--0f6bce791e9f470e.nva",
	"shw-theme-official--31c68dc4cc85d8bd.nva",
	"shw-theme-official--4aa75f78e9235fc6___v205caad479b24680237444dcd919623a.nva",
	"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
	"shw-theme-official--4b35192d3fc78df5.nva",
	"shw-theme-official--791b5f9b36c7fdb1.nva",
] as const;

function gotoVideoAvatarPicker() {
	const tabBtn = document.querySelector<HTMLButtonElement>(
		'[data-settings-tab="avatar"]',
	);
	expect(tabBtn).not.toBeNull();
	fireEvent.click(tabBtn!);
	const typeSubTab = document.querySelector<HTMLButtonElement>(
		'[data-avatar-page="type"]',
	);
	if (typeSubTab) fireEvent.click(typeSubTab);
	const provider = document.querySelector<HTMLSelectElement>("#avatar-provider");
	if (provider && provider.value !== "naia-video-avatar") {
		fireEvent.change(provider, { target: { value: "naia-video-avatar" } });
	}
}

describe("SettingsTab NVA display labels & deduplication", () => {
	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue([]);
		setWebAssetsModeForTests(true);
		clearWebUploadedNvaManifestMetaCache();
	});

	afterEach(async () => {
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		clearWebUploadedNvaManifestMetaCache();
		cleanup();
		localStorage.clear();
		vi.restoreAllMocks();
		await setLocale("ko");
	});

	it("renders clean human-readable labels, dedupes versioned duplicates, and preserves stored IDs on click", async () => {
		const memFs = createMemoryWebFs();
		setWebFsForTests(memFs);

		const makeZip = (name?: string) =>
			zipSync({
				"manifest.json": strToU8(
					JSON.stringify({
						nva_version: "0.2",
						...(name ? { meta: { name } } : {}),
					}),
				),
			});

		for (const filename of CEO_UPLOADED_NVAS) {
			const bytes =
				filename === "showcase-shw_984cd62f092a.nva"
					? makeZip("별빛 쇼케이스")
					: new Uint8Array([0]);
			await memFs.writeBytes!(
				`naia-adk/naia-settings/nva-files/${filename}`,
				bytes,
			);
		}

		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				avatarProvider: "naia-video-avatar",
				nvaModel: "naia",
				uiPreferences: {
					b2cNvaThemes: [
						{
							version: 1,
							id: "theme-winter",
							name: "겨울 오피스 지나",
							nvaModel:
								"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
							ttsProvider: "nextain",
							ttsVoice: "naia-voice:tpl-jina",
						},
					],
				},
			}),
		);

		render(<SettingsTab />);
		gotoVideoAvatarPicker();

		const list = await screen.findByTestId("settings-nva-list");
		await waitFor(() => {
			expect(within(list).getAllByRole("button")).toHaveLength(12);
			expect(within(list).getByRole("button", { name: "별빛 쇼케이스" })).toBeTruthy();
		});

		const buttons = within(list).getAllByRole("button");
		const labels = buttons.map((b) => b.textContent?.trim() ?? "");

		expect(labels).toEqual([
			"나이아",
			"지나",
			"지나 (애니)",
			"민호",
			"민호 (애니)",
			"Naia Org",
			"별빛 쇼케이스",
			"공식 테마 아바타 (0f6b)",
			"공식 테마 아바타 (31c6)",
			"공식 테마 아바타 (4aa7)",
			"겨울 오피스 지나",
			"공식 테마 아바타 (791b)",
		]);

		for (const label of labels) {
			expect(label).not.toMatch(/\.nva/i);
			expect(label).not.toMatch(/___v[0-9a-f]+/i);
			expect(label).not.toMatch(/[0-9a-f]{16,}/i);
		}

		// Clicking the deduped official theme button persists its exact real stored ID
		fireEvent.click(within(list).getByRole("button", { name: "겨울 오피스 지나" }));
		await waitFor(() => {
			const saved = JSON.parse(localStorage.getItem("naia-config") ?? "{}");
			expect(saved.nvaModel).toBe(
				"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva",
			);
		});
	});
});
