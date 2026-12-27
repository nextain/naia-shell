// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAvatarThumbnailCache } from "../../lib/avatar-thumbnails";
import { setLocale } from "../../lib/i18n";
import {
	WEB_NVA_ASSETS,
	WEB_VRM_ASSETS,
	setWebAssetsModeForTests,
} from "../../lib/web-runtime/web-assets";
import {
	WEB_NVA_FILES_DIR,
	WEB_SETTINGS_ASSETS_CHANGED_EVENT,
} from "../../lib/web-runtime/web-nva-archive";
import { WEB_SETTINGS_VRM_DIR } from "../../lib/web-runtime/web-settings-assets";
import { useAppStore } from "../../stores/app";

const hoisted = vi.hoisted(() => ({
	uploadedVrms: [] as string[],
	uploadedNvas: [] as string[],
	vrmBlobs: new Map<string, Blob>(),
	nvaBlobs: new Map<string, Blob>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
	convertFileSrc: vi.fn((path: string) => `file://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn().mockResolvedValue(undefined),
	openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn().mockResolvedValue({
		get: vi.fn().mockResolvedValue(null),
		set: vi.fn().mockResolvedValue(undefined),
		delete: vi.fn().mockResolvedValue(undefined),
	}),
}));

vi.mock("../../lib/voice/host-profile", () => ({
	voiceHostProfile: () =>
		Promise.resolve({
			profile: "web",
			gpus: [],
			gpuChoiceIsMeaningful: false,
			defaultGpuIndex: 0,
		}),
	resetVoiceHostProfileCache: () => {},
}));

vi.mock("../../lib/adk-store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/adk-store")>();
	return {
		...actual,
		listNaiaAssets: vi.fn(async (subdir: string) => {
			if (subdir === "vrm-files") {
				return [
					...WEB_VRM_ASSETS.map((a) => a.url),
					...hoisted.uploadedVrms,
				];
			}
			if (subdir === "nva-files") {
				return [...WEB_NVA_ASSETS, ...hoisted.uploadedNvas];
			}
			return [];
		}),
		writeNaiaUiConfig: vi.fn().mockResolvedValue(true),
	};
});

vi.mock("../../lib/web-runtime/web-nva-archive", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../lib/web-runtime/web-nva-archive")
		>();
	return {
		...actual,
		listWebUploadedNvaModels: vi.fn(async () => [...hoisted.uploadedNvas]),
		readWebUploadedNvaManifestMeta: vi.fn(async () => null),
	};
});

vi.mock("../../lib/web-runtime/web-settings-assets", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../lib/web-runtime/web-settings-assets")
		>();
	return {
		...actual,
		listWebVrmPaths: vi.fn(async () => [...hoisted.uploadedVrms]),
		importWebSettingsAsset: vi.fn(async (kind: string, file: File) => {
			if (kind === "vrm-files") {
				const stored = `${WEB_SETTINGS_VRM_DIR}/${file.name}`;
				if (!hoisted.uploadedVrms.includes(stored)) {
					hoisted.uploadedVrms.push(stored);
				}
				hoisted.vrmBlobs.set(stored, file);
				window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
				return stored;
			}
			if (kind === "nva-files") {
				const stored = `${WEB_NVA_FILES_DIR}/${file.name}`;
				if (!hoisted.uploadedNvas.includes(file.name)) {
					hoisted.uploadedNvas.push(file.name);
				}
				hoisted.nvaBlobs.set(stored, file);
				window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
				return stored;
			}
			throw new Error(`Unexpected kind: ${kind}`);
		}),
		removeWebSettingsAsset: vi.fn(async (path: string) => {
			hoisted.uploadedVrms = hoisted.uploadedVrms.filter((p) => p !== path);
			const leaf = path.split("/").pop() ?? "";
			hoisted.uploadedNvas = hoisted.uploadedNvas.filter((n) => n !== leaf);
			hoisted.vrmBlobs.delete(path);
			hoisted.nvaBlobs.delete(path);
			window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
		}),
		readWebSettingsAssetBlob: vi.fn(async (path: string) => {
			const blob = hoisted.vrmBlobs.get(path) ?? hoisted.nvaBlobs.get(path);
			if (!blob) throw new Error("NotFoundError");
			return blob;
		}),
	};
});

import { SettingsTab } from "../SettingsTab";

function makePngBytes(): Uint8Array<ArrayBuffer> {
	return new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
		0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50,
		0x0f, 0x00, 0x04, 0x85, 0x01, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0x00, 0x00,
		0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	]);
}

function makeSyntheticVrmGlbWithPng(): Uint8Array<ArrayBuffer> {
	const png = makePngBytes();
	const jsonObj = {
		asset: { version: "2.0" },
		extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
		images: [{ bufferView: 0, mimeType: "image/png" }],
		bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: png.byteLength }],
	};
	const rawJson = new TextEncoder().encode(JSON.stringify(jsonObj));
	const padJson = (4 - (rawJson.byteLength % 4)) % 4;
	const jsonBytes = new Uint8Array(rawJson.byteLength + padJson);
	jsonBytes.set(rawJson, 0);
	jsonBytes.fill(0x20, rawJson.byteLength);

	const padBin = (4 - (png.byteLength % 4)) % 4;
	const binBytes = new Uint8Array(png.byteLength + padBin);
	binBytes.set(png, 0);

	const total = 12 + 8 + jsonBytes.byteLength + 8 + binBytes.byteLength;
	const out = new Uint8Array(total);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, total, true);
	view.setUint32(12, jsonBytes.byteLength, true);
	view.setUint32(16, 0x4e4f534a, true);
	out.set(jsonBytes, 20);
	const binOff = 20 + jsonBytes.byteLength;
	view.setUint32(binOff, binBytes.byteLength, true);
	view.setUint32(binOff + 4, 0x004e4942, true);
	out.set(binBytes, binOff + 8);
	return out;
}

function makeSyntheticNvaZipWithPng(): Uint8Array<ArrayBuffer> {
	const manifest = {
		nva_version: "0.2",
		meta: { thumbnail: "thumbnail.png" },
		canvas: { width: 720, height: 1280 },
		animations: { idle: { clip: "clips/idle.webm", loop: true } },
	};
	return new Uint8Array(
		zipSync({
			"manifest.json": strToU8(JSON.stringify(manifest)),
			"thumbnail.png": makePngBytes(),
			"clips/idle.webm": new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
		}),
	);
}

let blobSeq = 0;

beforeEach(async () => {
	blobSeq = 0;
	hoisted.uploadedVrms = [];
	hoisted.uploadedNvas = [];
	hoisted.vrmBlobs.clear();
	hoisted.nvaBlobs.clear();
	clearAvatarThumbnailCache();
	localStorage.clear();
	await setLocale("ko");
	setWebAssetsModeForTests(true);
	vi.spyOn(URL, "createObjectURL").mockImplementation(
		() => `blob:test-thumb-${++blobSeq}`,
	);
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	vi.spyOn(globalThis, "confirm").mockReturnValue(true);
	useAppStore.setState({ settingsTab: "avatar" } as never);
});

afterEach(() => {
	cleanup();
	clearAvatarThumbnailCache();
	setWebAssetsModeForTests(null);
	vi.restoreAllMocks();
});

describe("SettingsTab web avatar thumbnails & VRM import/delete", () => {
	it("renders image thumbnails for all 5 bundled NVAs and shows preview + list thumb on NVA upload", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				avatarProvider: "naia-video-avatar",
				nvaModel: "naia",
			}),
		);
		render(<SettingsTab />);

		const avatarTabBtn = document.querySelector<HTMLButtonElement>(
			'button[data-settings-tab="avatar"]',
		);
		expect(avatarTabBtn).not.toBeNull();
		fireEvent.click(avatarTabBtn!);
		const typePageBtn = document.querySelector<HTMLButtonElement>(
			'button[data-avatar-page="type"]',
		);
		if (typePageBtn) fireEvent.click(typePageBtn);

		const nvaList = await screen.findByTestId("settings-nva-list");
		await waitFor(() => {
			const thumbs = nvaList.querySelectorAll(
				'img[data-testid="settings-nva-thumb"]',
			);
			expect(thumbs.length).toBe(5);
		});

		const nvaInput = screen.getByTestId(
			"settings-nva-web-file-input",
		) as HTMLInputElement;
		const nvaFile = new File([makeSyntheticNvaZipWithPng()], "custom-hero.nva", {
			type: "application/zip",
		});
		fireEvent.change(nvaInput, { target: { files: [nvaFile] } });

		await waitFor(() => {
			const preview = screen.getByTestId("settings-avatar-import-preview");
			const previewImg = preview.querySelector(
				'img[data-testid="settings-avatar-import-preview-img"]',
			);
			expect(previewImg?.getAttribute("src")).toMatch(/^blob:test-thumb-/);
		});

		await waitFor(() => {
			const uploadedBtn = nvaList.querySelector(
				'button[data-nva-id="custom-hero.nva"]',
			);
			expect(uploadedBtn).not.toBeNull();
			const img = uploadedBtn?.querySelector(
				'img[data-testid="settings-nva-thumb"]',
			);
			expect(img?.getAttribute("src")).toMatch(/^blob:test-thumb-/);
		});
	});

	it("shows web VRM upload button, extracts thumbnail on VRM import, and guards bundled VRM deletion", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				avatarProvider: "vrm",
				vrmModel: WEB_VRM_ASSETS[0].url,
			}),
		);
		render(<SettingsTab />);

		const avatarTabBtn = document.querySelector<HTMLButtonElement>(
			'button[data-settings-tab="avatar"]',
		);
		expect(avatarTabBtn).not.toBeNull();
		fireEvent.click(avatarTabBtn!);
		const typePageBtn = document.querySelector<HTMLButtonElement>(
			'button[data-avatar-page="type"]',
		);
		if (typePageBtn) fireEvent.click(typePageBtn);

		await screen.findByTestId("settings-vrm-list");
		expect(screen.getByTestId("settings-vrm-web-upload")).toBeTruthy();
		// Bundled VRM must NEVER show delete button
		expect(screen.queryByTestId("settings-vrm-web-delete")).toBeNull();

		const vrmInput = screen.getByTestId(
			"settings-vrm-web-file-input",
		) as HTMLInputElement;
		const vrmFile = new File([makeSyntheticVrmGlbWithPng()], "my-avatar.vrm", {
			type: "model/gltf-binary",
		});
		fireEvent.change(vrmInput, { target: { files: [vrmFile] } });

		await waitFor(() => {
			const previewImg = screen.getByTestId(
				"settings-avatar-import-preview-img",
			);
			expect(previewImg.getAttribute("src")).toMatch(/^blob:test-thumb-/);
		});

		await waitFor(() => {
			const vrmList = screen.getByTestId("settings-vrm-list");
			const buttons = Array.from(vrmList.querySelectorAll("button"));
			const uploadedBtn = buttons.find((b) =>
				b.textContent?.includes("my-avatar"),
			);
			expect(uploadedBtn).toBeTruthy();
			expect(uploadedBtn?.className).toContain("vrm-list-item--active");
			const thumb = uploadedBtn?.querySelector(
				'img[data-testid="settings-vrm-thumb"]',
			);
			expect(thumb?.getAttribute("src")).toMatch(/^blob:test-thumb-/);
		});

		// Delete button appears for uploaded VRM and removes it cleanly
		const deleteBtn = await screen.findByTestId("settings-vrm-web-delete");
		fireEvent.click(deleteBtn);

		await waitFor(() => {
			expect(screen.queryByTestId("settings-vrm-web-delete")).toBeNull();
			const vrmList = screen.getByTestId("settings-vrm-list");
			expect(vrmList.textContent).not.toContain("my-avatar");
		});
	});
});
