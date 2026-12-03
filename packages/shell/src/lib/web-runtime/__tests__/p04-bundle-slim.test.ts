// @vitest-environment jsdom
import { createHash } from "node:crypto";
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
import {
	RangeSpeechPlayer,
	VerifiedRangeAtlasSource,
} from "../../avatar/nva-speech/range-speech-player";
import { SPEECH_UNITS } from "../../avatar/nva-speech/vendor/speech-plan.js";
import { SpeechPlayer } from "../../avatar/nva-speech/vendor/speech-player.js";
import { setWebAssetsModeForTests } from "../web-assets";

const shellSrc = resolve(__dirname, "../../..");

function readShellFile(relPath: string): string {
	return readFileSync(resolve(shellSrc, relPath), "utf8");
}

function sha256Hex(data: Uint8Array | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function makeSliceBytes(fill: number, length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	bytes.fill(fill);
	return bytes;
}

function buildValidSpeechBundle() {
	const slice1 = makeSliceBytes(0x11, 12); // sil>vowel-open [0..12)
	const slice2 = makeSliceBytes(0x22, 12); // vowel-open>sil [12..24)
	const slice3 = makeSliceBytes(0x33, 12); // closed>sil [24..36) (unscheduled)
	const atlasBytes = new Uint8Array(36);
	atlasBytes.set(slice1, 0);
	atlasBytes.set(slice2, 12);
	atlasBytes.set(slice3, 24);

	const atlasIndex = {
		version: "1",
		entries: {
			"sil>vowel-open": {
				offset: 0,
				length: 12,
				sha256: sha256Hex(slice1),
				frames: 5,
				fps: 25,
				codec: "vp09.00.10.08",
				lossless: true,
			},
			"vowel-open>sil": {
				offset: 12,
				length: 12,
				sha256: sha256Hex(slice2),
				frames: 5,
				fps: 25,
				codec: "vp09.00.10.08",
				lossless: true,
			},
			"closed>sil": {
				offset: 24,
				length: 12,
				sha256: sha256Hex(slice3),
				frames: 5,
				fps: 25,
				codec: "vp09.00.10.08",
				lossless: true,
			},
		},
	};

	const neutralBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
	const atlasIndexText = JSON.stringify(atlasIndex);
	const validationText = JSON.stringify({ status: "passed" });
	const qualityText = JSON.stringify({ sync: { status: "passed" } });
	const talkingClipBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01]);
	const idleClipBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x02]);

	const validationSha = sha256Hex(validationText);
	const qualitySha = sha256Hex(qualityText);

	const receipt = {
		version: "1",
		job_id: "job_test1234567890",
		assets: [
			{
				role: "neutral_head",
				path: "speech/neutral.png",
				sha256: sha256Hex(neutralBytes),
				bytes: neutralBytes.byteLength,
			},
			{
				role: "speech_atlas",
				path: "speech/atlas.bin",
				sha256: sha256Hex(atlasBytes),
				bytes: atlasBytes.byteLength,
			},
			{
				role: "speech_atlas_index",
				path: "speech/atlas-index.json",
				sha256: sha256Hex(atlasIndexText),
				bytes: Buffer.byteLength(atlasIndexText),
			},
			{
				role: "validation_report",
				path: "speech/validation.json",
				sha256: validationSha,
				bytes: Buffer.byteLength(validationText),
			},
			{
				role: "quality_report",
				path: "speech/quality.json",
				sha256: qualitySha,
				bytes: Buffer.byteLength(qualityText),
			},
		],
		provenance: {
			generator: { kind: "naia-test", version: "1.0.0" },
			input_sha256: "a".repeat(64),
			settings_sha256: "b".repeat(64),
			inventory_version: "1.0.0",
			inventory: [...SPEECH_UNITS],
			representation: "factorized-difference-layer",
			validation: {
				status: "passed",
				report_sha256: validationSha,
			},
		},
		quality: {
			report_sha256: qualitySha,
			sync: { status: "passed" },
			continuity: { status: "passed" },
			naturalness: { status: "passed" },
			performance: { status: "passed" },
			bundle: { status: "passed" },
		},
		source_deleted_at: "2026-12-03T00:00:00.000Z",
	};

	const receiptText = JSON.stringify(receipt);
	const manifest = {
		nva_version: "0.2",
		canvas: { width: 512, height: 512 },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
			talking: {
				clip: "clips/talking-ko.webm",
				loop: true,
				can_talk: true,
				ditto_region: [100, 100, 128, 128],
			},
		},
		speech_motion: {
			version: "1",
			representation: "factorized-difference-layer",
			inventory_version: "1.0.0",
			inventory: [...SPEECH_UNITS],
			neutral_head: "speech/neutral.png",
			atlas: "speech/atlas.bin",
			atlas_index: "speech/atlas-index.json",
			validation_report: "speech/validation.json",
			quality_report: "speech/quality.json",
			provenance: "speech/generation-result.json",
		},
	} as unknown as NvaManifest;

	const nonAtlasAssets = new Map<string, Blob>([
		["clips/idle.webm", new Blob([idleClipBytes])],
		["clips/talking-ko.webm", new Blob([talkingClipBytes])],
		["speech/neutral.png", new Blob([neutralBytes])],
		["speech/atlas-index.json", new Blob([atlasIndexText])],
		["speech/validation.json", new Blob([validationText])],
		["speech/quality.json", new Blob([qualityText])],
		["speech/generation-result.json", new Blob([receiptText])],
	]);

	const plan = {
		version: "1",
		text: "ah",
		quality_mode: "aligned",
		audio: {
			sha256: "c".repeat(64),
			duration_us: 360_000,
		},
		aligner: {
			provider: "test-aligner",
			version: "1.0.0",
			model_sha256: "d".repeat(64),
		},
		events: [
			{ unit: "sil", start_us: 0, end_us: 120_000 },
			{ unit: "vowel-open", start_us: 120_000, end_us: 240_000 },
			{ unit: "sil", start_us: 240_000, end_us: 360_000 },
		],
	};

	return { manifest, nonAtlasAssets, atlasBytes, atlasIndex, receipt, plan };
}

function stubJsdomMediaEnvironment() {
	const fakeContext = {
		clearRect: vi.fn(),
		drawImage: vi.fn(),
		save: vi.fn(),
		restore: vi.fn(),
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
	};
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
		() => fakeContext as never,
	);
	vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (
		this: HTMLMediaElement,
	) {
		Object.defineProperty(this, "readyState", {
			value: 4,
			configurable: true,
		});
		queueMicrotask(() => {
			this.dispatchEvent(new Event("loadeddata"));
		});
	});
	vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
	vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
	let urlSeq = 0;
	const origCreate = URL.createObjectURL;
	const origRevoke = URL.revokeObjectURL;
	URL.createObjectURL = vi.fn(() => `blob:test-${++urlSeq}`);
	URL.revokeObjectURL = vi.fn();
	vi.stubGlobal(
		"createImageBitmap",
		vi.fn(async () => ({ width: 512, height: 512, close: vi.fn() })),
	);
	vi.stubGlobal(
		"requestAnimationFrame",
		vi.fn(() => 1),
	);
	vi.stubGlobal("cancelAnimationFrame", vi.fn());
	return () => {
		URL.createObjectURL = origCreate;
		URL.revokeObjectURL = origRevoke;
		vi.unstubAllGlobals();
	};
}

function makeRangeFetch(
	atlasBytes: Uint8Array,
	options?: { tamperRange?: string },
) {
	const requestedRanges: string[] = [];
	const mockFetch = vi.fn(
		async (_input: RequestInfo | URL, init?: RequestInit) => {
			const headers = init?.headers as Record<string, string> | undefined;
			const range = headers?.Range ?? "";
			requestedRanges.push(range);
			const match = /^bytes=(\d+)-(\d+)$/.exec(range);
			if (!match) {
				return {
					status: 400,
					headers: new Headers(),
					blob: async () => new Blob([]),
				} as unknown as Response;
			}
			const start = Number(match[1]);
			const end = Number(match[2]);
			const slice = new Uint8Array(atlasBytes.slice(start, end + 1));
			if (options?.tamperRange === range && slice.length > 0) {
				slice[0] ^= 0xff;
			}
			return {
				status: 206,
				headers: new Headers({
					"Content-Range": `bytes ${start}-${end}/${atlasBytes.byteLength}`,
				}),
				blob: async () => new Blob([slice]),
			} as unknown as Response;
		},
	);
	return { mockFetch, requestedRanges };
}

function sampleSpeechManifest(): NvaManifest {
	return buildValidSpeechBundle().manifest;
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
			// Also preserves main's workspace/vibe & docs alias normalization in workspace-open-event.ts
			mod.openWebWorkspaceFile("/workspace/vibe/demo.html");
			expect(mod.consumePendingWebWorkspaceOpenFile()).toBe(
				"opfs://naia-adk/work/vibe/demo.html",
			);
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

	it("1-2: AppMainContent VideoAvatarCanvas Suspense fallback does not mount AvatarCanvas while preserving charcardStageAvatar", () => {
		const mainContent = readShellFile("components/AppMainContent.tsx");
		expect(mainContent).not.toMatch(/<Suspense\s+fallback=\{\s*<AvatarCanvas\s*\/>\s*\}>/);
		expect(mainContent).toMatch(
			/<Suspense\s+fallback=\{null\}>\s*<VideoAvatarCanvas\b/,
		);
		expect(mainContent).toMatch(/charcardStageAvatar\s*\?/);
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

	it("1-2: settings app skips SettingsTab preload on mobile web and wide desktop, but keeps native mobile preload", async () => {
		const setTimeoutSpy = vi.spyOn(window, "setTimeout");
		const settingsMod = (await import("../../../apps/settings/index")) as {
			scheduleSettingsTabPreload?: () => void;
		};
		expect(typeof settingsMod.scheduleSettingsTabPreload).toBe("function");

		// 1) Mobile web browser (isWebMode() && isNarrowPortraitScreen()): MUST skip preload
		setWebAssetsModeForTests(true);
		document.documentElement.setAttribute("data-naia-mobile", "true");
		setTimeoutSpy.mockClear();
		settingsMod.scheduleSettingsTabPreload?.();
		expect(setTimeoutSpy).not.toHaveBeenCalled();

		// 2) Wide/desktop screen (!isNarrowPortraitScreen()): MUST NOT regress into preloading SettingsTab
		setWebAssetsModeForTests(false);
		document.documentElement.removeAttribute("data-naia-mobile");
		Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
		Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
		setTimeoutSpy.mockClear();
		settingsMod.scheduleSettingsTabPreload?.();
		expect(setTimeoutSpy).not.toHaveBeenCalled();

		// 3) Native mobile app (!isWebMode() && isNarrowPortraitScreen()): preserves base idle preload
		setWebAssetsModeForTests(false);
		document.documentElement.setAttribute("data-naia-mobile", "true");
		setTimeoutSpy.mockClear();
		settingsMod.scheduleSettingsTabPreload?.();
		expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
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

	it("1-3: RangeSpeechPlayer subclasses vendored SpeechPlayer (no 664-line fork)", () => {
		expect(Object.getPrototypeOf(RangeSpeechPlayer.prototype)).toBe(
			SpeechPlayer.prototype,
		);
	});

	it("1-3: CanonicalSpeechStage in web mode (without createPlayer) constructs RangeSpeechPlayer and fetches only scheduled 206 Range slices", async () => {
		const cleanup = stubJsdomMediaEnvironment();
		try {
			setWebAssetsModeForTests(true);
			const { manifest, nonAtlasAssets, atlasBytes, plan } =
				buildValidSpeechBundle();
			const { mockFetch, requestedRanges } = makeRangeFetch(atlasBytes);
			vi.stubGlobal("fetch", mockFetch);

			const loadedPaths: string[] = [];
			const resolvedUrls: string[] = [];
			const host = document.createElement("video");
			const parent = document.createElement("div");
			parent.appendChild(host);

			const stage = new CanonicalSpeechStage({
				manifest,
				host,
				loadAsset: async (path) => {
					loadedPaths.push(path);
					const blob = nonAtlasAssets.get(path);
					if (!blob) throw new Error(`unexpected loadAsset: ${path}`);
					return blob;
				},
				resolveAssetUrl: async (path) => {
					resolvedUrls.push(path);
					return `https://example.test/nva/naia/${path}`;
				},
			});

			const prepared = await stage.prepare(plan as never);
			expect(prepared).not.toBeNull();
			expect(loadedPaths).not.toContain("speech/atlas.bin");
			expect(resolvedUrls).toEqual(["speech/atlas.bin"]);
			// Only the two scheduled transitions ([0..11], [12..23]) are fetched; unscheduled [24..35] is NOT fetched.
			expect(requestedRanges).toEqual(["bytes=0-11", "bytes=12-23"]);

			const started = await prepared!.play(() => 0.12);
			expect(started).toBe(true);
			expect(stage.speaking).toBe(true);

			stage.stop();
			expect(stage.speaking).toBe(false);
			stage.dispose();
		} finally {
			cleanup();
		}
	});

	it("1-3: RangeSpeechPlayer enforces vendored receipt-binding, non-atlas hashes, and mandatory per-slice SHA-256", async () => {
		const cleanup = stubJsdomMediaEnvironment();
		try {
			const makePlayer = (fetchImpl: typeof globalThis.fetch) => {
				const canvas = document.createElement("canvas");
				const audio = document.createElement("audio");
				const bodyVideo = document.createElement("video");
				const speechVideos: [HTMLVideoElement, HTMLVideoElement] = [
					document.createElement("video"),
					document.createElement("video"),
				];
				return new RangeSpeechPlayer({
					audio,
					canvas,
					bodyVideo,
					speechVideos,
					resolveAtlasUrl: async () => "https://example.test/nva/naia/speech/atlas.bin",
					fetchImplementation: fetchImpl,
				});
			};

			// 1) Invalid receipt (fails vendored validateGenerationResult) MUST be rejected
			{
				const { manifest, nonAtlasAssets, atlasBytes, plan } =
					buildValidSpeechBundle();
				const badAssets = new Map(nonAtlasAssets);
				badAssets.set(
					"speech/generation-result.json",
					new Blob([
						JSON.stringify({
							assets: [{ path: "speech/atlas.bin", bytes: 100, sha256: "x" }],
						}),
					]),
				);
				const { mockFetch } = makeRangeFetch(atlasBytes);
				const player = makePlayer(mockFetch as unknown as typeof globalThis.fetch);
				await expect(
					player.loadAudioClock({ manifest, assets: badAssets, plan: plan as never }),
				).rejects.toThrow(/invalid GenerationResult/i);
				player.dispose();
			}

			// 2) Receipt-unbound speech_motion field MUST be rejected
			{
				const { manifest, nonAtlasAssets, atlasBytes, plan } =
					buildValidSpeechBundle();
				const tamperedManifest = structuredClone(manifest) as unknown as {
					speech_motion: { neutral_head: string };
				};
				tamperedManifest.speech_motion.neutral_head = "speech/other-neutral.png";
				const extraAssets = new Map(nonAtlasAssets);
				extraAssets.set(
					"speech/other-neutral.png",
					nonAtlasAssets.get("speech/neutral.png")!,
				);
				const { mockFetch } = makeRangeFetch(atlasBytes);
				const player = makePlayer(mockFetch as unknown as typeof globalThis.fetch);
				await expect(
					player.loadAudioClock({
						manifest: tamperedManifest,
						assets: extraAssets,
						plan: plan as never,
					}),
				).rejects.toThrow(/not receipt-bound/i);
				player.dispose();
			}

			// 3) Tampered non-atlas asset bytes MUST be rejected
			{
				const { manifest, nonAtlasAssets, atlasBytes, plan } =
					buildValidSpeechBundle();
				const tamperedAssets = new Map(nonAtlasAssets);
				tamperedAssets.set(
					"speech/neutral.png",
					new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00, 0x00])]),
				);
				const { mockFetch } = makeRangeFetch(atlasBytes);
				const player = makePlayer(mockFetch as unknown as typeof globalThis.fetch);
				await expect(
					player.loadAudioClock({
						manifest,
						assets: tamperedAssets,
						plan: plan as never,
					}),
				).rejects.toThrow(/generated asset hash mismatch/i);
				player.dispose();
			}

			// 4) Tampered 206 Range slice bytes MUST be rejected
			{
				const { manifest, nonAtlasAssets, atlasBytes, plan } =
					buildValidSpeechBundle();
				const { mockFetch } = makeRangeFetch(atlasBytes, {
					tamperRange: "bytes=0-11",
				});
				const player = makePlayer(mockFetch as unknown as typeof globalThis.fetch);
				await expect(
					player.loadAudioClock({
						manifest,
						assets: nonAtlasAssets,
						plan: plan as never,
					}),
				).rejects.toThrow(/speech atlas slice hash mismatch/i);
				player.dispose();
			}

			// 5) Missing/empty entry.sha256 in VerifiedRangeAtlasSource MUST throw (fail-closed)
			{
				const { atlasBytes, atlasIndex } = buildValidSpeechBundle();
				const { mockFetch } = makeRangeFetch(atlasBytes);
				const badIndex = structuredClone(atlasIndex);
				badIndex.entries["sil>vowel-open"].sha256 = "";
				expect(
					() =>
						new VerifiedRangeAtlasSource(
							"https://example.test/nva/naia/speech/atlas.bin",
							badIndex as never,
							mockFetch as unknown as typeof globalThis.fetch,
						),
				).toThrow(/sha256/i);
			}
		} finally {
			cleanup();
		}
	});
});
