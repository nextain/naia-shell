/**
 * D17-rev1 경량 발화(Light) 티어 스키마 및 닫힌 입(D23) 방지 검증 게이트.
 *
 * - Full 정본 번들(speech_tier 미지정 또는 "full")은 절대 Light 경로로 묵시적 폴백하지 않는다.
 * - Light 번들(speech_tier === "light")은 5개 모음(a, i, u, e, o)의 입 열림 점수가
 *   임계값(minOpennessDelta) 이상이고 모든 자산 경로가 안전한 상대 경로여야 통과한다.
 */

export type NvaSpeechTier = "full" | "light" | "expressive_sprites";

export const NVA_SPEECH_TIERS = ["full", "light", "expressive_sprites"] as const;

export const LIGHT_SPEECH_VOWEL_KEYS = ["a", "i", "u", "e", "o"] as const;
export type LightSpeechVowelKey = (typeof LIGHT_SPEECH_VOWEL_KEYS)[number];

export const LIGHT_SPEECH_FRAME_KEYS = [
	"closed",
	"a",
	"i",
	"u",
	"e",
	"o",
] as const;
export type LightSpeechFrameKey = (typeof LIGHT_SPEECH_FRAME_KEYS)[number];

export interface LightSpeechAnchorBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface NvaLightSpeechManifest {
	version: 1;
	frames: Record<LightSpeechFrameKey, string>;
	openness_scores: Record<LightSpeechVowelKey, number>;
	anchor_box: LightSpeechAnchorBox;
}

export const DEFAULT_MIN_OPENNESS_DELTA = 0.08;

export type LightMouthOpennessViolationCode =
	| "invalid_threshold"
	| "invalid_version"
	| "invalid_frame_path"
	| "invalid_openness_score"
	| "closed_mouth_below_threshold"
	| "invalid_anchor_box";

export interface LightMouthOpennessViolation {
	code: LightMouthOpennessViolationCode;
	field: string;
	message: string;
}

export interface LightMouthOpennessGateResult {
	ok: boolean;
	minOpennessDelta: number;
	failedVowels: LightSpeechVowelKey[];
	violations: LightMouthOpennessViolation[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function isNvaSpeechTier(value: unknown): value is NvaSpeechTier {
	return value === "full" || value === "light" || value === "expressive_sprites";
}

/**
 * `.nva` 매니페스트에서 발화 티어를 해석한다.
 * - `speech_tier` 미지정(레거시 정본 번들) 시 `"full"` 반환(하위 호환 100%).
 * - 잘못된 값은 예외를 발생시켜 Full -> Light 묵시적 폴백을 원천 차단한다.
 */
export function resolveNvaSpeechTier(
	manifest: { speech_tier?: unknown } | null | undefined,
): NvaSpeechTier {
	if (manifest == null || manifest.speech_tier === undefined) {
		return "full";
	}
	if ((manifest.speech_tier === "expressive_sprites" || manifest.speech_tier === "light") && "speech_motion" in manifest && manifest.speech_motion != null) return "full";
	if (isNvaSpeechTier(manifest.speech_tier)) {
		return manifest.speech_tier;
	}
	throw new Error(
		`Invalid NVA speech_tier: ${String(manifest.speech_tier)}. Expected "full", "light" or "expressive_sprites".`,
	);
}

const PROTOCOL_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;

/**
 * 경량 발화 자산 상대 경로의 안전성을 검증한다.
 * 경로 탈출(`..`, `.`), 절대 경로(`/`, `~`), 프로토콜(`https:`, `file:`, `data:` 등),
 * 백슬래시(`\`), URL 인코딩 탈출(`%2e`, `%2f`, `%5c`), 제어 문자를 거부한다.
 */
export function isSafeLightAssetRelativePath(path: unknown): path is string {
	if (typeof path !== "string") return false;
	if (path.length === 0 || path.trim() !== path) return false;
	for (let i = 0; i < path.length; i++) {
		const code = path.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return false;
	}
	if (path.includes("\\")) return false;
	if (path.startsWith("/") || path.startsWith("~")) return false;
	if (PROTOCOL_PREFIX_RE.test(path)) return false;
	if (path.includes("//")) return false;
	if (ENCODED_TRAVERSAL_RE.test(path)) return false;

	const segments = path.split("/");
	for (const segment of segments) {
		if (segment.length === 0 || segment === "." || segment === "..") {
			return false;
		}
	}
	return true;
}

function isValidAnchorBox(value: unknown): value is LightSpeechAnchorBox {
	if (!isPlainRecord(value)) return false;
	return (
		isFiniteNonNegative(value.x) &&
		isFiniteNonNegative(value.y) &&
		isFinitePositive(value.w) &&
		isFinitePositive(value.h)
	);
}

/**
 * `speech_light/mouth_map.json` 원시 객체를 `NvaLightSpeechManifest`로 엄격 파싱한다.
 */
export function parseNvaLightSpeechManifest(
	raw: unknown,
): NvaLightSpeechManifest {
	if (!isPlainRecord(raw)) {
		throw new Error("Invalid NvaLightSpeechManifest: expected an object.");
	}
	if (raw.version !== 1) {
		throw new Error(
			`Invalid NvaLightSpeechManifest version: ${String(raw.version)}. Expected 1.`,
		);
	}
	if (!isPlainRecord(raw.frames)) {
		throw new Error(
			"Invalid NvaLightSpeechManifest: frames must be an object.",
		);
	}
	const frames = {} as Record<LightSpeechFrameKey, string>;
	for (const key of LIGHT_SPEECH_FRAME_KEYS) {
		const value = raw.frames[key];
		if (!isSafeLightAssetRelativePath(value)) {
			throw new Error(
				`Invalid NvaLightSpeechManifest frames.${key}: unsafe or missing relative path.`,
			);
		}
		frames[key] = value;
	}

	if (!isPlainRecord(raw.openness_scores)) {
		throw new Error(
			"Invalid NvaLightSpeechManifest: openness_scores must be an object.",
		);
	}
	const opennessScores = {} as Record<LightSpeechVowelKey, number>;
	for (const vowel of LIGHT_SPEECH_VOWEL_KEYS) {
		const score = raw.openness_scores[vowel];
		if (!isFiniteNonNegative(score)) {
			throw new Error(
				`Invalid NvaLightSpeechManifest openness_scores.${vowel}: expected a finite non-negative number.`,
			);
		}
		opennessScores[vowel] = score;
	}

	if (!isValidAnchorBox(raw.anchor_box)) {
		throw new Error(
			"Invalid NvaLightSpeechManifest anchor_box: expected finite x>=0, y>=0, w>0, h>0.",
		);
	}

	return {
		version: 1,
		frames,
		openness_scores: opennessScores,
		anchor_box: {
			x: raw.anchor_box.x,
			y: raw.anchor_box.y,
			w: raw.anchor_box.w,
			h: raw.anchor_box.h,
		},
	};
}

/**
 * D23 닫힌 입 회귀 방지 게이트:
 * - 5개 모음(a, i, u, e, o)의 `openness_scores`가 모두 `minOpennessDelta` 이상인지 검증한다.
 * - 6개 프레임 경로가 경로 탈출/절대경로/프로토콜 없는 안전한 상대 경로인지 검증한다.
 */
export function validateLightMouthOpennessGate(
	manifest: NvaLightSpeechManifest,
	minOpennessDelta = DEFAULT_MIN_OPENNESS_DELTA,
): LightMouthOpennessGateResult {
	const violations: LightMouthOpennessViolation[] = [];
	const failedVowels: LightSpeechVowelKey[] = [];

	if (!isFinitePositive(minOpennessDelta)) {
		violations.push({
			code: "invalid_threshold",
			field: "minOpennessDelta",
			message: `minOpennessDelta must be a finite number > 0 (got ${String(minOpennessDelta)}).`,
		});
	}

	if (manifest.version !== 1) {
		violations.push({
			code: "invalid_version",
			field: "version",
			message: `Manifest version must be 1 (got ${String(manifest.version)}).`,
		});
	}

	for (const key of LIGHT_SPEECH_FRAME_KEYS) {
		const framePath = manifest.frames?.[key];
		if (!isSafeLightAssetRelativePath(framePath)) {
			violations.push({
				code: "invalid_frame_path",
				field: `frames.${key}`,
				message: `Frame path for "${key}" is unsafe or invalid.`,
			});
		}
	}

	for (const vowel of LIGHT_SPEECH_VOWEL_KEYS) {
		const score = manifest.openness_scores?.[vowel];
		if (!isFiniteNonNegative(score)) {
			failedVowels.push(vowel);
			violations.push({
				code: "invalid_openness_score",
				field: `openness_scores.${vowel}`,
				message: `Openness score for vowel "${vowel}" must be a finite non-negative number.`,
			});
			continue;
		}
		if (isFinitePositive(minOpennessDelta) && score < minOpennessDelta) {
			failedVowels.push(vowel);
			violations.push({
				code: "closed_mouth_below_threshold",
				field: `openness_scores.${vowel}`,
				message: `Vowel "${vowel}" openness score ${score} is below minOpennessDelta ${minOpennessDelta}.`,
			});
		}
	}

	if (!isValidAnchorBox(manifest.anchor_box)) {
		violations.push({
			code: "invalid_anchor_box",
			field: "anchor_box",
			message: "anchor_box must have finite x>=0, y>=0, w>0, h>0.",
		});
	}

	return {
		ok: violations.length === 0,
		minOpennessDelta,
		failedVowels,
		violations,
	};
}

/**
 * `validateLightMouthOpennessGate`가 실패하면 위반 내역을 담아 예외를 던진다.
 */
export function assertLightMouthOpennessGate(
	manifest: NvaLightSpeechManifest,
	minOpennessDelta = DEFAULT_MIN_OPENNESS_DELTA,
): void {
	const result = validateLightMouthOpennessGate(manifest, minOpennessDelta);
	if (!result.ok) {
		const summary = result.violations
			.map((v) => `${v.code}(${v.field})`)
			.join(", ");
		throw new Error(`Light mouth openness gate failed: ${summary}`);
	}
}

/**
 * UI 명시 배지 라벨을 반환한다.
 * - `"light"`일 때만 한국어 `"축약 발화 (Light)"` / 기타 로케일 `"Light Speech"` 반환.
 * - `"full"`은 배지 미표시(`null`).
 */
export function getSpeechTierBadgeLabel(
	tier: NvaSpeechTier,
	locale = "ko",
): string | null {
	if (!isNvaSpeechTier(tier)) {
		throw new Error(
			`Invalid NVA speech_tier: ${String(tier)}. Expected "full", "light" or "expressive_sprites".`,
		);
	}
	if (tier === "full") {
		return null;
	}
	const normalizedLocale = locale.trim().toLowerCase();
	if (tier === "expressive_sprites") return normalizedLocale.startsWith("ko") ? "입 모양 11종" : "11 mouth shapes";
	return normalizedLocale.startsWith("ko")
		? "축약 발화 (Light)"
		: "Light Speech";
}

export const validateLightTierManifest = validateLightMouthOpennessGate;
export const assertLightTierManifestValid = assertLightMouthOpennessGate;
