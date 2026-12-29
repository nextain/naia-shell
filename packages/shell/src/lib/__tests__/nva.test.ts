import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	collectNvaManifestClipPaths,
	defaultClipOf,
	parseNvaManifest,
	resolveDefaultAnimation,
	resolveNvaAssetPath,
} from "../nva";

const V02 = {
	nva_version: "0.2",
	meta: { name: "Alpha Real Video" },
	canvas: { width: 720, height: 1280, fps: 24 },
	background: { type: "transparent" },
	poses: ["default"],
	animations: {
		idle: {
			clip: "clips/idle.webm",
			entry_pose: "default",
			exit_pose: "default",
			loop: true,
			can_talk: false,
		},
		talk: {
			clip: "clips/idle.webm",
			entry_pose: "default",
			exit_pose: "default",
			loop: true,
			can_talk: true,
			face_bbox: [0.4, 0.05, 0.2, 0.12],
		},
	},
	scenario: {
		nodes: {
			start: { type: "start" },
			idle_node: { type: "scene", animation: "idle" },
		},
		edges: [{ from: "start", to: "idle_node" }],
	},
};

// ★재정의 단일상태 번들(naia-video-avatar/examples/naia.nva) — scenario/poses/entry·exit 없음,
//   speak 에 head_image/head_chroma + face_bbox 정사각[x,y,l], expressions 맵.
const SINGLE_STATE = {
	nva_version: "0.2",
	meta: { name: "Naia (기본 캐릭터)", owner: "nextain" },
	canvas: { width: 406, height: 720, fps: 25 },
	background: { type: "transparent" },
	animations: {
		idle: {
			clip: "clips/sijak.webm",
			loop: true,
			can_talk: false,
			face_bbox: [0.34, 0.34, 0.3],
			label: "대기",
		},
		speak: {
			clip: "clips/speak_body.webm",
			loop: true,
			can_talk: true,
			face_bbox: [0.1, 0.1, 0.8, 0.4],
			head_image: "clips/speak_head.png",
			head_time: 1.27,
			head_chroma: "#00ff00",
			label: "말하기",
		},
		"gesture-1": {
			clip: "clips/water_drop.webm",
			loop: false,
			can_talk: false,
			label: "물방울",
		},
	},
	expressions: { neutral: "idle", speaking: "speak", playful: "gesture-1" },
};

describe("NVA manifest contract (v0.2)", () => {
	it("parses a v0.2 video avatar bundle manifest", () => {
		const manifest = parseNvaManifest(JSON.stringify(V02));
		expect(manifest.nva_version).toBe("0.2");
		expect(Object.keys(manifest.animations)).toEqual(["idle", "talk"]);
		expect(manifest.animations.talk.face_bbox).toEqual([0.4, 0.05, 0.2, 0.12]);
	});

	it("resolves the default clip via scenario start", () => {
		const manifest = parseNvaManifest(JSON.stringify(V02));
		// scenario start → idle_node → idle 애니.
		expect(resolveDefaultAnimation(manifest)?.clip).toBe("clips/idle.webm");
		expect(defaultClipOf(manifest)).toEqual({ video: "clips/idle.webm" });
	});

	it("falls back to first idle loop when scenario has no start edge", () => {
		const m = JSON.parse(JSON.stringify(V02));
		m.scenario = { nodes: {}, edges: [] };
		expect(
			resolveDefaultAnimation(parseNvaManifest(JSON.stringify(m)))?.clip,
		).toBe("clips/idle.webm");
	});

	it("scenario start wins over dict-first idle (priority actually exercised)", () => {
		// idle(첫 dict) 과 idle2(둘째, 다른 클립) 둘 다 유효 idle. start→idle2.
		// scenario-start 우선 로직이 없으면 dict-first idle 이 뽑혀 실패.
		const m = JSON.parse(JSON.stringify(V02));
		m.animations.idle2 = {
			clip: "clips/idle2.webm",
			entry_pose: "default",
			exit_pose: "default",
			loop: true,
			can_talk: false,
		};
		m.scenario.nodes.idle_node.animation = "idle2";
		expect(
			resolveDefaultAnimation(parseNvaManifest(JSON.stringify(m)))?.clip,
		).toBe("clips/idle2.webm");
	});

	it("ignores scenario start pointing at a can_talk anim (parity with cascade loader)", () => {
		// start→talk(can_talk) 면 idle base 가 아니므로 default 로 쓰면 안 됨 → 첫 idle 로 폴백.
		const m = JSON.parse(JSON.stringify(V02));
		m.scenario.nodes.idle_node.animation = "talk";
		expect(
			resolveDefaultAnimation(parseNvaManifest(JSON.stringify(m)))?.clip,
		).toBe("clips/idle.webm");
	});

	it("rejects a non-v0.2 (v1) manifest", () => {
		expect(() =>
			parseNvaManifest(
				JSON.stringify({
					schemaVersion: "naia-video-avatar/v1",
					defaultClip: "idle",
					clips: {},
				}),
			),
		).toThrow(/0\.2/);
	});

	it("rejects a v0.2 manifest with no playable animation", () => {
		expect(() =>
			parseNvaManifest(
				JSON.stringify({
					nva_version: "0.2",
					canvas: { width: 720, height: 1280 },
					animations: {},
					scenario: { nodes: {}, edges: [] },
				}),
			),
		).toThrow();
	});

	it("resolves clip paths inside the extracted bundle directory", () => {
		expect(
			resolveNvaAssetPath(
				"D:\\alpha\\naia-settings\\nva-files\\alpha",
				"clips/idle.webm",
			),
		).toBe("D:\\alpha\\naia-settings\\nva-files\\alpha\\clips\\idle.webm");
	});

	it("blocks path traversal in clip paths", () => {
		expect(() =>
			resolveNvaAssetPath("/adk/nva/alpha", "../secret.mp4"),
		).toThrow(/Invalid NVA asset path/);
	});

	// ── 재정의 단일상태(scenario/pose 없음) — cascade nva_loader.py 와 parity ──
	it("parses a redefined single-state bundle (no scenario/poses)", () => {
		const manifest = parseNvaManifest(JSON.stringify(SINGLE_STATE));
		expect(manifest.nva_version).toBe("0.2");
		expect(manifest.scenario).toBeUndefined();
		expect(Object.keys(manifest.animations)).toEqual([
			"idle",
			"speak",
			"gesture-1",
		]);
	});

	it("resolves idle default in single-state (no scenario, no entry/exit pose)", () => {
		const manifest = parseNvaManifest(JSON.stringify(SINGLE_STATE));
		// loop && !can_talk && 전환아님 → idle. scenario 부재라 dict-first idle.
		expect(resolveDefaultAnimation(manifest)?.clip).toBe("clips/sijak.webm");
		expect(defaultClipOf(manifest)).toEqual({ video: "clips/sijak.webm" });
	});

	it("preserves head_image/head_chroma + square face_bbox on the speak animation", () => {
		const manifest = parseNvaManifest(JSON.stringify(SINGLE_STATE));
		expect(manifest.animations.idle.face_bbox).toEqual([0.34, 0.34, 0.3]); // 3-tuple 정사각
		expect(manifest.animations.speak.head_image).toBe("clips/speak_head.png");
		expect(manifest.animations.speak.head_chroma).toBe("#00ff00");
		expect(manifest.expressions?.speaking).toBe("speak");
	});

	it("rejects a manifest missing animations even without scenario", () => {
		expect(() =>
			parseNvaManifest(
				JSON.stringify({
					nva_version: "0.2",
					canvas: { width: 406, height: 720 },
				}),
			),
		).toThrow(/Invalid NVA manifest/);
	});

	it("resolves to undefined (not first anim) when no idle base exists — parity with cascade idle=None", () => {
		// 클립은 있지만 idle(loop&&!can_talk) 이 없는 번들 → Python idle_key=None 과 동일하게 undefined.
		// 제스처(비루프)를 idle 로 오선택하지 않는다.
		const noIdle = {
			nva_version: "0.2",
			canvas: { width: 406, height: 720 },
			animations: {
				"gesture-1": { clip: "clips/wave.webm", loop: false, can_talk: false },
			},
		};
		expect(resolveDefaultAnimation(noIdle as never)).toBeUndefined();
		// 셸 검증 게이트(parseNvaManifest)는 idle 베이스를 요구 → 거부.
		expect(() => parseNvaManifest(JSON.stringify(noIdle))).toThrow(
			/no playable default clip/,
		);
	});

	it("collects all renderer-accessible clip paths including animations, vrm_slots, prebaked_speech, speech_clips, by_locale, and stacked_alpha", () => {
		const paths = collectNvaManifestClipPaths({
			nva_version: "0.2",
			canvas: { width: 720, height: 1280 },
			animations: {
				idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
				talking: { clip: "clips/talking.webm", loop: true, can_talk: true },
			},
			vrm_slots: {
				visemes: { aiueo: { clip: "clips/viseme-aiueo.webm" } },
				motions: { wave: { clip: "clips/motion-wave.webm" } },
				speech: {
					greet: {
						clip: "clips/vrm-speech-default.webm",
						by_locale: {
							"ko-KR": { clip: "clips/vrm-speech-ko.webm" },
							"en-US": { clip: "clips/vrm-speech-en.webm" },
						},
					},
				},
			},
			prebaked_speech: {
				utterances: {
					hello: {
						clip: "clips/prebaked-default.webm",
						by_locale: {
							"ja-JP": { clip: "clips/prebaked-ja.webm" },
						},
					},
				},
			},
			speech_clips: {
				"speech-ko": {
					clip: "clips/speech-clip-ko.webm",
					by_locale: {
						"en-US": { clip: "clips/speech-clip-en.webm" },
					},
				},
			},
			stacked_alpha: {
				layout: "color-top-alpha-bottom",
				clips: {
					"clips/idle.webm": "clips/idle.stacked.mp4",
				},
			},
		});

		expect(paths).toEqual([
			"clips/idle.webm",
			"clips/talking.webm",
			"clips/viseme-aiueo.webm",
			"clips/motion-wave.webm",
			"clips/vrm-speech-default.webm",
			"clips/vrm-speech-ko.webm",
			"clips/vrm-speech-en.webm",
			"clips/prebaked-default.webm",
			"clips/prebaked-ja.webm",
			"clips/speech-clip-ko.webm",
			"clips/speech-clip-en.webm",
			"clips/idle.webm",
			"clips/idle.stacked.mp4",
		]);
	});

	it("validates public/nva/{naia,jina,jina-anime,minho} canonical studio bundles, multi-motion clips, and speech atlas assets", () => {
		const publicNvaRoot = path.resolve(__dirname, "../../../public/nva");
		expect(existsSync(path.join(publicNvaRoot, "naia-anime"))).toBe(false);

		const expectedBundles: Array<{
			dirName: string;
			metaName: string;
			styleLabel: string;
			animations: string[];
			clips: string[];
			stackedClips?: string[];
			removedFiles: string[];
		}> = [
			{
				dirName: "naia",
				metaName: "나이아",
				styleLabel: "chibi",
				animations: [
					"greeting",
					"custom-10a3fd71",
					"custom-400d7a9d",
					"custom-49c3865b",
				],
				clips: [
					"idle",
					"talking",
					"greeting",
					"custom-10a3fd71",
					"custom-400d7a9d",
					"custom-49c3865b",
				],
				removedFiles: ["keyboard-idle.webm", "singing-keyboard.webm"],
			},
			{
				dirName: "jina",
				metaName: "Jina",
				styleLabel: "기본 화풍",
				animations: ["greeting", "idea"],
				clips: ["idle", "talking-ko", "greeting", "idea"],
				removedFiles: ["motion.webm"],
			},
			{
				dirName: "jina-anime",
				metaName: "지나",
				styleLabel: "애니 화풍",
				animations: ["greeting", "custom-0ea4b907", "custom-c50bed32"],
				clips: [
					"idle",
					"talking",
					"greeting",
					"custom-0ea4b907",
					"custom-c50bed32",
				],
				stackedClips: [
					"idle.stacked.mp4",
					"talking.stacked.mp4",
					"greeting.stacked.mp4",
					"custom-0ea4b907.stacked.mp4",
					"custom-c50bed32.stacked.mp4",
				],
				removedFiles: [
					"guidance.webm",
					"idea.webm",
					"talking-ko.webm",
					"motion.webm",
				],
			},
			{
				dirName: "minho",
				metaName: "민호",
				styleLabel: "실사",
				animations: ["greeting", "custom-c6d1e4cd", "custom-3fdc03a6"],
				clips: [
					"idle",
					"talking",
					"greeting",
					"custom-c6d1e4cd",
					"custom-3fdc03a6",
				],
				removedFiles: [],
			},
		];

		for (const bundle of expectedBundles) {
			const bundleDir = path.join(publicNvaRoot, bundle.dirName);
			const raw = readFileSync(path.join(bundleDir, "manifest.json"), "utf8");
			const parsed = JSON.parse(raw) as {
				speech_motion?: {
					version?: string;
					representation?: string;
					atlas?: string;
					atlas_index?: string;
					neutral_head?: string;
				};
			};
			const manifest = parseNvaManifest(raw);
			expect(manifest.meta?.name).toBe(bundle.metaName);
			expect(manifest.meta?.style_label).toBe(bundle.styleLabel);
			expect(Object.keys(manifest.animations)).toEqual([
				"idle",
				"talking",
				...bundle.animations,
			]);
			expect(parsed.speech_motion?.version).toBe("1");
			expect(parsed.speech_motion?.representation).toBe("whole-head-layer");
			expect(parsed.speech_motion?.atlas).toBe("speech/atlas.bin");
			expect(parsed.speech_motion?.atlas_index).toBe("speech/atlas-index.json");
			expect(parsed.speech_motion?.neutral_head).toBe(
				"speech/neutral-head.png",
			);

			for (const clip of bundle.clips) {
				expect(
					existsSync(path.join(bundleDir, "clips", `${clip}.webm`)),
				).toBe(true);
			}
			for (const removed of bundle.removedFiles) {
				expect(existsSync(path.join(bundleDir, "clips", removed))).toBe(false);
			}
			for (const stackedFile of bundle.stackedClips ?? []) {
				expect(
					existsSync(path.join(bundleDir, "clips", stackedFile)),
				).toBe(true);
			}
			for (const stacked of Object.values(manifest.stacked_alpha?.clips ?? {})) {
				expect(existsSync(path.join(bundleDir, stacked))).toBe(true);
			}
			expect(existsSync(path.join(bundleDir, "speech", "atlas.bin"))).toBe(
				true,
			);
			expect(
				existsSync(path.join(bundleDir, "speech", "atlas-index.json")),
			).toBe(true);
			expect(
				existsSync(path.join(bundleDir, "speech", "neutral-head.png")),
			).toBe(true);
		}
	});

	it("rejects missing, non-numeric, non-integer, non-positive, and overflowing canvas dimensions", () => {
		const base = {
			nva_version: "0.2",
			animations: {
				idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
			},
		};
		const invalidCanvases: unknown[] = [
			undefined,
			null,
			{},
			{ height: 192, fps: 24 },
			{ width: "144", height: 192, fps: 24 },
			{ width: 144, fps: 24 },
			{ width: 144, height: "192", fps: 24 },
			{ width: 0, height: 192 },
			{ width: 144, height: 0 },
			{ width: -144, height: 192 },
			{ width: 144.5, height: 192 },
			{ width: 144, height: 192.5 },
			{ width: 144, height: Number.MAX_SAFE_INTEGER },
		];
		for (const canvas of invalidCanvases) {
			expect(() =>
				parseNvaManifest(JSON.stringify({ ...base, canvas })),
			).toThrow(/Invalid NVA manifest/);
		}
	});

	it("normalizes stacked_alpha keys once and rejects conflicting normalized aliases", () => {
		const base = {
			nva_version: "0.2",
			canvas: { width: 144, height: 192, fps: 24 },
			animations: {
				idle: { clip: "./clips/idle.mp4", loop: true, can_talk: false },
			},
		};
		const normalized = parseNvaManifest(
			JSON.stringify({
				...base,
				stacked_alpha: {
					layout: "color-top-alpha-bottom",
					clips: {
						"/clips/idle.mp4": "./clips/idle.stacked.mp4",
						"clips\\idle.mp4": "clips/idle.stacked.mp4",
					},
				},
			}),
		);
		expect(normalized.stacked_alpha?.clips).toEqual({
			"clips/idle.mp4": "clips/idle.stacked.mp4",
		});

		expect(() =>
			parseNvaManifest(
				JSON.stringify({
					...base,
					stacked_alpha: {
						layout: "color-top-alpha-bottom",
						clips: {
							"/clips/idle.mp4": "clips/missing.stacked.mp4",
							"./clips/idle.mp4": "clips/idle.stacked.mp4",
						},
					},
				}),
			),
		).toThrow("Invalid NVA manifest: conflicting stacked_alpha key clips/idle.mp4");

		expect(() =>
			parseNvaManifest(
				JSON.stringify({
					...base,
					stacked_alpha: {
						layout: "color-top-alpha-bottom",
						clips: { "../escape.mp4": "clips/idle.stacked.mp4" },
					},
				}),
			),
		).toThrow("Invalid NVA asset path");

		expect(() =>
			parseNvaManifest(
				JSON.stringify({
					...base,
					stacked_alpha: {
						layout: "color-top-alpha-bottom",
						clips: { "clips/idle.mp4": 123 },
					},
				}),
			),
		).toThrow(/must be a string/);
	});
});
