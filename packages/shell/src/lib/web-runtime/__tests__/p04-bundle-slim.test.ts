// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../app-registry";
import type { NvaManifest } from "../../nva";
import {
	CanonicalSpeechStage,
	type SpeechPlayerLike,
	canonicalSpeechAssetPaths,
} from "../../avatar/nva-speech/canonical-speech-stage";
import { setWebAssetsModeForTests } from "../web-assets";

const shellSrc = resolve(__dirname, "../../..");

function readShellFile(relPath: string): string {
	return readFileSync(resolve(shellSrc, relPath), "utf8");
}

function sampleSpeechManifest(): NvaManifest {
	return {
		version: "1",
		canvas: { width: 512, height: 512, fps: 25 },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true },
			talking: {
				clip: "clips/talking-ko.webm",
				loop: true,
				ditto_region: [100, 100, 128, 128],
			},
		},
		speech_motion: {
			version: "1",
			representation: "factorized-difference-layer",
			inventory_version: "1",
			inventory: ["SIL", "A"],
			neutral_head: "speech/neutral.png",
			atlas: "speech/atlas.bin",
			atlas_index: "speech/atlas-index.json",
			validation_report: "speech/validation.json",
			quality_report: "speech/quality.json",
			provenance: "speech/generation-result.json",
		},
	} as unknown as NvaManifest;
}

describe("P0-4: bundle slim, Three.js misload guard, and atlas.bin Range mode", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
		document.documentElement.removeAttribute("data-naia-mobile");
		document.documentElement.removeAttribute("data-layout-orientation");
		vi.restoreAllMocks();
	});

	it("1-1: WebRuntimeHarnessBar imports openWebWorkspaceFile from workspace-open-event (not WebWorkspace)", async () => {
		const harnessSource = readShellFile("components/WebRuntimeHarnessBar.tsx");
		expect(harnessSource).not.toMatch(/from\s+["']\.\.\/apps\/workspace\/WebWorkspace["']/);
		expect(harnessSource).toMatch(/from\s+["']\.\.\/apps\/workspace\/workspace-open-event["']/);

		// Verify the lightweight workspace-open-event module dispatches the event and normalizes paths.
		const eventModPath = "../../../apps/workspace/workspace-open-event";
		const mod = (await import(/* @vite-ignore */ eventModPath)) as {
			WEB_WORKSPACE_OPEN_FILE_EVENT: string;
			openWebWorkspaceFile: (path: string) => void;
			consumePendingWebWorkspaceOpenFile: () => string | null;
		};
		const received: string[] = [];
		const onOpen = (event: Event) => {
			const detail = (event as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) received.push(detail.path);
		};
		window.addEventListener(mod.WEB_WORKSPACE_OPEN_FILE_EVENT, onOpen);
		try {
			mod.openWebWorkspaceFile("AGENTS.md");
			expect(received).toEqual(["opfs://naia-adk/AGENTS.md"]);
			expect(mod.consumePendingWebWorkspaceOpenFile()).toBe(
				"opfs://naia-adk/AGENTS.md",
			);
			expect(mod.consumePendingWebWorkspaceOpenFile()).toBeNull();
		} finally {
			window.removeEventListener(mod.WEB_WORKSPACE_OPEN_FILE_EVENT, onOpen);
		}
	});

	it("1-1: SlidesCenterArea is lazy-loaded in apps/slides/index.tsx", () => {
		const slidesIndex = readShellFile("apps/slides/index.tsx");
		expect(slidesIndex).not.toMatch(/import\s+\{[^}]*SlidesCenterArea[^}]*\}\s+from\s+["']\.\/SlidesCenterArea["']/);
		expect(slidesIndex).toMatch(/lazy\s*\(\s*\(\)\s*=>\s*import\s*\(\s*["']\.\/SlidesCenterArea["']\s*\)/);
	});

	it("1-1: workspace app descriptor sets deferMountUntilActive: true", async () => {
		await import("../../../apps/workspace/index");
		const descriptor = appRegistry.get("workspace");
		expect(descriptor).toBeDefined();
		expect(descriptor?.keepAlive).toBe(true);
		expect(descriptor?.deferMountUntilActive).toBe(true);
	});

	it("1-2: AppMainContent VideoAvatarCanvas Suspense fallback does not mount AvatarCanvas", () => {
		const mainContent = readShellFile("components/AppMainContent.tsx");
		expect(mainContent).not.toMatch(/<Suspense\s+fallback=\{\s*<AvatarCanvas\s*\/>\s*\}>/);
		expect(mainContent).toMatch(
			/<Suspense\s+fallback=\{null\}>\s*<VideoAvatarCanvas\b/,
		);
	});

	it("1-2: SettingsTab imports clearSavedCamera from camera-actions (not AvatarCanvas)", () => {
		const settingsTab = readShellFile("components/SettingsTab.tsx");
		expect(settingsTab).not.toMatch(
			/import\s+\{[^}]*clearSavedCamera[^}]*\}\s+from\s+["']\.\/AvatarCanvas["']/,
		);
		expect(settingsTab).toMatch(
			/import\s+\{[^}]*clearSavedCamera[^}]*\}\s+from\s+["']\.\.\/lib\/avatar\/camera-actions["']/,
		);
	});

	it("1-2: settings app skips SettingsTab preload on mobile browsers", async () => {
		document.documentElement.setAttribute("data-naia-mobile", "true");
		const setTimeoutSpy = vi.spyOn(window, "setTimeout");
		const settingsMod = (await import("../../../apps/settings/index")) as {
			scheduleSettingsTabPreload?: () => void;
		};
		expect(typeof settingsMod.scheduleSettingsTabPreload).toBe("function");
		setTimeoutSpy.mockClear();
		settingsMod.scheduleSettingsTabPreload?.();
		expect(setTimeoutSpy).not.toHaveBeenCalled();
	});

	it("1-3: CanonicalSpeechStage in web mode skips full atlas.bin Blob download and uses URL Range path", async () => {
		setWebAssetsModeForTests(true);
		const manifest = sampleSpeechManifest();
		const loadedPaths: string[] = [];
		const resolvedUrls: string[] = [];
		let receivedAssets: Map<string, Blob> | null = null;
		const fakePlayer: SpeechPlayerLike = {
			state: "ready",
			loadAudioClock: vi.fn(async ({ assets }) => {
				receivedAssets = assets;
				return { quality_mode: "aligned", transitions: 0 };
			}),
			loadExternal: vi.fn(async ({ assets }) => {
				receivedAssets = assets;
				return { quality_mode: "browser-timed", transitions: 0 };
			}),
			updateExternalPlan: vi.fn(),
			playAudioClock: vi.fn(async () => {}),
			playExternal: vi.fn(async () => {}),
			stop: vi.fn(),
			dispose: vi.fn(),
		};

		const host = document.createElement("video");
		const parent = document.createElement("div");
		parent.appendChild(host);

		const stage = new CanonicalSpeechStage({
			manifest,
			host,
			loadAsset: async (path) => {
				loadedPaths.push(path);
				return new Blob([path]);
			},
			resolveAssetUrl: async (path) => {
				resolvedUrls.push(path);
				return `https://example.test/nva/naia/${path}`;
			},
			createPlayer: () => fakePlayer,
		});

		const prepared = await stage.prepare({
			version: "1",
			quality_mode: "aligned",
			duration_us: 500_000,
			units: [],
		} as never);
		expect(prepared).not.toBeNull();
		// Full 144MB atlas.bin MUST NOT be fetched as a Blob in web mode.
		expect(loadedPaths).not.toContain("speech/atlas.bin");
		expect(loadedPaths).toContain("speech/atlas-index.json");
		expect(receivedAssets).not.toBeNull();
		expect(receivedAssets!.has("speech/atlas.bin")).toBe(false);

		// Desktop mode (!isWebMode()) MUST continue loading atlas.bin as a Blob (no desktop regression).
		setWebAssetsModeForTests(false);
		const desktopPaths: string[] = [];
		const desktopStage = new CanonicalSpeechStage({
			manifest,
			host,
			loadAsset: async (path) => {
				desktopPaths.push(path);
				return new Blob([path]);
			},
			resolveAssetUrl: async (path) => `https://example.test/nva/naia/${path}`,
			createPlayer: () => fakePlayer,
		});
		await desktopStage.prepare({
			version: "1",
			quality_mode: "aligned",
			duration_us: 500_000,
			units: [],
		} as never);
		expect(desktopPaths).toEqual(canonicalSpeechAssetPaths(manifest));

		stage.dispose();
		desktopStage.dispose();
	});

	it("1-3: RangeSpeechPlayer & SpeechAtlasSource read atlas.bin slices via HTTP 206 Range without full-file Blob download", async () => {
		const { RangeSpeechPlayer } = await import(
			"../../avatar/nva-speech/range-speech-player"
		);
		const { SpeechAtlasSource } = await import(
			"../../avatar/nva-speech/vendor/speech-atlas-source.js"
		);
		expect(typeof RangeSpeechPlayer).toBe("function");

		const rangeHeaders: string[] = [];
		const sliceBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const headers = init?.headers as Record<string, string> | undefined;
			const range = headers?.Range ?? "";
			rangeHeaders.push(range);
			return {
				status: 206,
				headers: new Headers({ "Content-Range": "bytes 0-9/144328142" }),
				blob: async () => new Blob([sliceBytes]),
			} as unknown as Response;
		});

		const source = new SpeechAtlasSource(
			"https://example.test/nva/naia/speech/atlas.bin",
			mockFetch as unknown as typeof globalThis.fetch,
		);
		const chunk = await source.read(0, 10);
		expect(rangeHeaders).toEqual(["bytes=0-9"]);
		expect(chunk.size).toBe(10);
		expect(source.rangeSupported).toBe(true);
	});
});
