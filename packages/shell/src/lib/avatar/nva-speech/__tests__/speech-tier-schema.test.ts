import { describe, expect, it } from "vitest";
import {
	DEFAULT_MIN_OPENNESS_DELTA,
	type NvaLightSpeechManifest,
	assertLightMouthOpennessGate,
	getSpeechTierBadgeLabel,
	isNvaSpeechTier,
	isSafeLightAssetRelativePath,
	parseNvaLightSpeechManifest,
	resolveNvaSpeechTier,
	validateLightMouthOpennessGate,
} from "../speech-tier-schema";

function validLightManifest(
	overrides?: Partial<NvaLightSpeechManifest>,
): NvaLightSpeechManifest {
	return {
		version: 1,
		frames: {
			closed: "speech_light/closed.webp",
			a: "speech_light/a.webp",
			i: "speech_light/i.webp",
			u: "speech_light/u.webp",
			e: "speech_light/e.webp",
			o: "speech_light/o.webp",
		},
		openness_scores: {
			a: 0.24,
			i: 0.14,
			u: 0.12,
			e: 0.18,
			o: 0.21,
		},
		anchor_box: { x: 120, y: 180, w: 64, h: 48 },
		...overrides,
	};
}

describe("NvaSpeechTier resolution (D17-rev1)", () => {
	it("recognizes only 'full' and 'light' as valid tiers", () => {
		expect(isNvaSpeechTier("full")).toBe(true);
		expect(isNvaSpeechTier("light")).toBe(true);
		expect(isNvaSpeechTier("lite")).toBe(false);
		expect(isNvaSpeechTier("")).toBe(false);
		expect(isNvaSpeechTier(null)).toBe(false);
		expect(isNvaSpeechTier(undefined)).toBe(false);
	});

	it("defaults omitted speech_tier to 'full' for 100% legacy compatibility", () => {
		expect(resolveNvaSpeechTier(undefined)).toBe("full");
		expect(resolveNvaSpeechTier(null)).toBe("full");
		expect(resolveNvaSpeechTier({})).toBe("full");
		expect(resolveNvaSpeechTier({ speech_tier: undefined })).toBe("full");
	});

	it("returns explicit 'full' or 'light' without implicit fallback", () => {
		expect(resolveNvaSpeechTier({ speech_tier: "full" })).toBe("full");
		expect(resolveNvaSpeechTier({ speech_tier: "light" })).toBe("light");
	});

	it("rejects invalid speech_tier values instead of falling back to light or full", () => {
		for (const bad of ["auto", "lite", "FULL", "LIGHT", "", null, 1, {}]) {
			expect(() => resolveNvaSpeechTier({ speech_tier: bad })).toThrow(
				/Invalid NVA speech_tier/,
			);
		}
	});
});

describe("NvaLightSpeechManifest parser & safe relative paths", () => {
	it("accepts safe relative paths and rejects traversal, absolute paths, and protocols", () => {
		expect(isSafeLightAssetRelativePath("speech_light/a.webp")).toBe(true);
		expect(isSafeLightAssetRelativePath("assets/v1/mouth_o.png")).toBe(true);

		const unsafePaths = [
			"",
			"   ",
			" speech_light/a.webp",
			"../speech_light/a.webp",
			"speech_light/../secret.webp",
			"speech_light/./a.webp",
			"/etc/passwd",
			"//cdn.example.com/a.webp",
			"https://example.com/a.webp",
			"http://example.com/a.webp",
			"file:///tmp/a.webp",
			"data:image/webp;base64,AAAA",
			"C:/Windows/a.webp",
			"speech_light\\a.webp",
			"speech_light/%2e%2e/a.webp",
			"speech_light/a%2fb.webp",
			"speech_light/a.webp\0.png",
		];
		for (const bad of unsafePaths) {
			expect(isSafeLightAssetRelativePath(bad), bad).toBe(false);
		}
	});

	it("parses a valid NvaLightSpeechManifest", () => {
		const input = validLightManifest();
		const parsed = parseNvaLightSpeechManifest(input);
		expect(parsed).toEqual(input);
		expect(parsed).not.toBe(input);
	});

	it("rejects malformed version, frames, openness_scores, or anchor_box", () => {
		expect(() => parseNvaLightSpeechManifest(null)).toThrow();
		expect(() => parseNvaLightSpeechManifest([])).toThrow();
		expect(() =>
			parseNvaLightSpeechManifest({ ...validLightManifest(), version: 2 }),
		).toThrow(/version/i);
		expect(() =>
			parseNvaLightSpeechManifest({
				...validLightManifest(),
				frames: { ...validLightManifest().frames, a: "../evil.webp" },
			}),
		).toThrow(/frames\.a/);
		expect(() =>
			parseNvaLightSpeechManifest({
				...validLightManifest(),
				openness_scores: {
					...validLightManifest().openness_scores,
					u: Number.NaN,
				},
			}),
		).toThrow(/openness_scores\.u/);
		expect(() =>
			parseNvaLightSpeechManifest({
				...validLightManifest(),
				openness_scores: {
					...validLightManifest().openness_scores,
					e: -0.01,
				},
			}),
		).toThrow(/openness_scores\.e/);
		expect(() =>
			parseNvaLightSpeechManifest({
				...validLightManifest(),
				anchor_box: { x: 10, y: 10, w: 0, h: 20 },
			}),
		).toThrow(/anchor_box/);
	});
});

describe("validateLightMouthOpennessGate & assertLightMouthOpennessGate (D23 regression guard)", () => {
	it("passes when all 5 vowels meet or exceed minOpennessDelta and paths are safe", () => {
		const manifest = validLightManifest({
			openness_scores: {
				a: DEFAULT_MIN_OPENNESS_DELTA,
				i: 0.1,
				u: 0.09,
				e: 0.15,
				o: 0.2,
			},
		});
		const result = validateLightMouthOpennessGate(manifest);
		expect(result.ok).toBe(true);
		expect(result.failedVowels).toEqual([]);
		expect(result.violations).toEqual([]);
		expect(() => assertLightMouthOpennessGate(manifest)).not.toThrow();
	});

	it("blocks closed-mouth regression when any vowel openness_score is below threshold", () => {
		const manifest = validLightManifest({
			openness_scores: {
				a: 0.2,
				i: 0.03,
				u: 0.12,
				e: 0.15,
				o: 0.01,
			},
		});
		const result = validateLightMouthOpennessGate(manifest, 0.08);
		expect(result.ok).toBe(false);
		expect(result.failedVowels).toEqual(["i", "o"]);
		expect(
			result.violations.every((v) => v.code === "closed_mouth_below_threshold"),
		).toBe(true);
		expect(() => assertLightMouthOpennessGate(manifest, 0.08)).toThrow(
			/i.*o|closed_mouth_below_threshold/,
		);
	});

	it("blocks path traversal, absolute paths, and protocol URLs in frames", () => {
		const manifest = validLightManifest({
			frames: {
				closed: "/abs/closed.webp",
				a: "../escape/a.webp",
				i: "https://cdn.evil/i.webp",
				u: "speech_light/u.webp",
				e: "speech_light/e.webp",
				o: "speech_light/o.webp",
			},
		});
		const result = validateLightMouthOpennessGate(manifest, 0.08);
		expect(result.ok).toBe(false);
		expect(result.violations.map((v) => v.field)).toEqual([
			"frames.closed",
			"frames.a",
			"frames.i",
		]);
		expect(
			result.violations.every((v) => v.code === "invalid_frame_path"),
		).toBe(true);
		expect(() => assertLightMouthOpennessGate(manifest, 0.08)).toThrow();
	});

	it("rejects non-positive or non-finite minOpennessDelta thresholds", () => {
		const manifest = validLightManifest();
		for (const badThreshold of [
			0,
			-0.1,
			Number.NaN,
			Number.POSITIVE_INFINITY,
		]) {
			const result = validateLightMouthOpennessGate(manifest, badThreshold);
			expect(result.ok).toBe(false);
			expect(result.violations[0]?.code).toBe("invalid_threshold");
		}
	});
});

describe("getSpeechTierBadgeLabel", () => {
	it("returns null for 'full' tier across locales", () => {
		expect(getSpeechTierBadgeLabel("full")).toBeNull();
		expect(getSpeechTierBadgeLabel("full", "ko-KR")).toBeNull();
		expect(getSpeechTierBadgeLabel("full", "en-US")).toBeNull();
	});

	it("returns explicit localized badge label for 'light' tier", () => {
		expect(getSpeechTierBadgeLabel("light")).toBe("축약 발화 (Light)");
		expect(getSpeechTierBadgeLabel("light", "ko")).toBe("축약 발화 (Light)");
		expect(getSpeechTierBadgeLabel("light", "ko-KR")).toBe("축약 발화 (Light)");
		expect(getSpeechTierBadgeLabel("light", "en")).toBe("Light Speech");
		expect(getSpeechTierBadgeLabel("light", "en-US")).toBe("Light Speech");
		expect(getSpeechTierBadgeLabel("light", "ja-JP")).toBe("Light Speech");
	});

	it("throws on invalid tier at runtime", () => {
		expect(() =>
			getSpeechTierBadgeLabel("invalid" as unknown as "full"),
		).toThrow(/Invalid NVA speech_tier/);
	});
});
