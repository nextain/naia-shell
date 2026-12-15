/**
 * Barge-in energy gate — shared SoT from omni development (#216).
 *
 * Extracted from naia-omni.ts so the gate survives that provider's passthrough
 * refactor (no client-side VAD/buffering remains there). ChatArea applies this
 * gate while the AI is speaking — on weak-AEC platforms (WebKitGTK) it stops
 * AEC-residual echo from self-triggering the server VAD into an interrupt loop.
 * Gemini Live and naia-omni share this one threshold.
 */

/**
 * RMS threshold for client-side speech detection (Int16 scale 0–32767,
 * ~3% of full scale). Validated during omni development (#216 minicpm-o).
 */
export const SPEECH_RMS_THRESHOLD = 200;

/** Root-mean-square amplitude of Int16 PCM samples. */
function rms(samples: Int16Array): number {
	if (samples.length === 0) return 0;
	let sum = 0;
	for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
	return Math.sqrt(sum / samples.length);
}

/**
 * RMS (Int16 scale 0–32767) of a base64-encoded Int16-LE PCM chunk. Shared
 * SoT helper for the barge-in energy gate (see {@link SPEECH_RMS_THRESHOLD}).
 */
export function rmsFromBase64Pcm(b64: string): number {
	const bytes = base64ToUint8Array(b64);
	if (bytes.byteLength < 2) return 0;
	const samples = new Int16Array(
		bytes.buffer,
		bytes.byteOffset,
		bytes.byteLength >> 1,
	);
	return rms(samples);
}

// ── 자기발화(에코) 텍스트 필터 (2026-07-15 루크: "이전 발화내용 있으니 일정 이상 유사도면 스킵") ──
// 파이프라인 음성에서 나이아 TTS 가 스피커→마이크로 되들어와 STT 가 나이아 말을 사용자
// 입력으로 올리는 루프의 2차 방어선. 1차 = 재생 중 마이크 정지(캡처 차단)지만, web-speech
// 연속 인식의 지연 배달(재생 중 캡처분이 게이트 해제 후 도착)은 텍스트로만 걸러진다.

/** 비교 정규화 — 공백/문장부호 제거 + 소문자화 (한국어는 자모 그대로 비교). */
function normalizeForEcho(s: string): string {
	return s.toLowerCase().replace(/[\s.,!?~…'"“”‘’()\[\]{}<>:;·\-—]/g, "");
}

/**
 * 짧은 확인어 — 그 자체로는 절대 에코가 아니다. TTS 문장 안에 겹쳐도
 * 사용자 집중 확인으로 보존하고, 바지인 판정은 안정화 경로에 맡긴다.
 */
const ACK_PHRASES: ReadonlySet<string> = new Set([
	"네",
	"예",
	"응",
	"좋아",
	"좋아요",
	"그래",
	"알겠어",
]);

/**
 * 명시 중단어 — 에코 판정보다 우선한다. TTS 문장과 겹쳐도 에코로
 * 삼키지 않고, 바지인 판정이 즉시 끼어들게 한다.
 */
const STOP_PHRASES: ReadonlySet<string> = new Set([
	"멈춰",
	"그만",
	"잠깐",
	"중지",
	"취소",
]);

/** 정규화된 정확한 일치로 짧은 확인어인지 판정한다. */
export function isAcknowledgmentText(raw: string): boolean {
	return ACK_PHRASES.has(normalizeForEcho(raw));
}

/** 정규화된 정확한 일치로 명시 중단어인지 판정한다. */
export function isStopPhraseText(raw: string): boolean {
	return STOP_PHRASES.has(normalizeForEcho(raw));
}

/**
 * 쿼리 bigram containment (공유 쿼리 bigram 수 / 전체 쿼리 bigram 수).
 * STT 오인식이 섞여 substring이 끊긴 짧은 partial이 긴 TTS 발화와 겹칠 때,
 * 대칭 Dice가 과소평가하는 겹침을 잡는다. 0~1, 쿼리가 2자 미만이면 0.
 */
export function queryBigramContainment(
	query: string,
	reference: string,
): number {
	const q = normalizeForEcho(query);
	const r = normalizeForEcho(reference);
	if (q.length < 2 || r.length < 2) return 0;
	const count = (s: string): Map<string, number> => {
		const m = new Map<string, number>();
		for (let i = 0; i < s.length - 1; i++) {
			const g = s.slice(i, i + 2);
			m.set(g, (m.get(g) ?? 0) + 1);
		}
		return m;
	};
	const queryGrams = count(q);
	const refGrams = count(r);
	let shared = 0;
	let total = 0;
	for (const [g, c] of queryGrams) {
		total += c;
		shared += Math.min(c, refGrams.get(g) ?? 0);
	}
	return total === 0 ? 0 : shared / total;
}

/** 문자 bigram Dice 계수 (0~1). 짧은 문자열(<4자)은 **정확 일치**로만 폴백 —
 *  substring 폴백은 짧은 정상 답변("좋아")을 긴 문장("피자좋아하세요") 안에 포함된다는
 *  이유로 에코 오판하게 만든다(2026-07-15 리뷰). 부분일치 판정은 상위 isLikelySelfEcho 의
 *  길이-게이트(MIN_SUBSTRING_ECHO)가 전담. */
function bigramDice(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a.length < 4 || b.length < 4) {
		return a === b ? 1 : 0;
	}
	const grams = (s: string) => {
		const m = new Map<string, number>();
		for (let i = 0; i < s.length - 1; i++) {
			const g = s.slice(i, i + 2);
			m.set(g, (m.get(g) ?? 0) + 1);
		}
		return m;
	};
	const ga = grams(a);
	const gb = grams(b);
	let inter = 0;
	for (const [g, ca] of ga) inter += Math.min(ca, gb.get(g) ?? 0);
	return (2 * inter) / (a.length - 1 + (b.length - 1));
}

/** isLikelySelfEcho 호출 옵션 — partial/final 정책 분리용. */
export interface SelfEchoOptions {
	/** Dice 임계값 (기본 0.6). 숫자 3인자 호출과 동일. */
	threshold?: number;
	/** true면 final 전체문장 정책, false/미지정이면 partial 정책. */
	isFinal?: boolean;
	/** false면 TTS 비활성으로 보고 짧은 partial 규칙을 적용하지 않는다. */
	ttsActive?: boolean;
}

/**
 * STT transcript 가 최근 TTS 발화의 에코인지 판정.
 * - 전체 문장 유사도(Dice ≥ threshold) 또는 **부분 에코**(transcript 가 발화문 안에
 *   그대로 포함 — 문장 꼬리만 잡히는 전형) 를 에코로 본다.
 * - threshold 0.6: 실사용에서 사용자 자연발화가 직전 나이아 문장과 60% 이상 겹칠
 *   가능성은 낮고, AEC 잔향 에코는 대부분 0.8+ 로 잡힌다(보수적 기본).
 * - partial/final 분리: 3~7자 부분일치 + query bigram containment(≥0.80)는
 *   TTS 재생/쿨다운 중 partial 입력에만 적용하고, final 입력은 기존 8자 이상
 *   substring + Dice 전체문장 정책을 유지한다. TTS 종료 후 사용자의 짧은 정상
 *   발화("오늘 날씨"·"행사 안내"·"알려줘")가 에코로 오판·폐기되지 않게 한다.
 * - 3인자 하위 호환: 숫자면 threshold 로 해석하고 partial 정책(TTS 활성 가정).
 */
export function isLikelySelfEcho(
	transcript: string,
	recentTtsTexts: readonly string[],
	thresholdOrOpts: number | SelfEchoOptions = 0.6,
): boolean {
	const opts: SelfEchoOptions =
		typeof thresholdOrOpts === "number"
			? { threshold: thresholdOrOpts }
			: thresholdOrOpts;
	const threshold = opts.threshold ?? 0.6;
	const isFinal = opts.isFinal ?? false;
	const ttsActive = opts.ttsActive ?? true;
	const t = normalizeForEcho(transcript);
	// ★짧은 입력은 에코 판정에서 제외(2026-07-15 리뷰): "좋아/네/그래/알겠어" 같은 정상
	//   확인 답변은 나이아 질문 문장("...좋아하세요?") 안에 부분일치로 들어가 삼켜졌다.
	// Phase2(차량 블루투스 자가 에코 방어): 3~7자 partial도 TTS 재생/쿨다운 중에는
	//   자가 에코 후보로 본다 — A2DP 지연·잔향으로 꼬리만 늦게 잡히는 전형.
	//   다만 짧은 확인어/명시 중단어는 그 자체로 에코가 아니게 먼저 보호한다.
	const MIN_SUBSTRING_ECHO = 3;
	// final 전체문장 정책의 부분일치 하한 — 짧은 정상 발화 오판 방지.
	const MIN_FINAL_SUBSTRING_ECHO = 8;
	// 쿼리 bigram containment 임계값: 4자 이상 쿼리에서만, 최소 3 bigram.
	const CONTAINMENT_ECHO_THRESHOLD = 0.8;
	// 짧은 부분일치·containment는 TTS 재생/쿨다운 중 partial 입력에만 적용.
	const useShortPartialPolicy = !isFinal && ttsActive;
	const minSubstring = useShortPartialPolicy
		? MIN_SUBSTRING_ECHO
		: MIN_FINAL_SUBSTRING_ECHO;
	if (t.length < 2) return false;
	if (ACK_PHRASES.has(t) || STOP_PHRASES.has(t)) return false;
	// 최근 TTS 발화 최대 4문장 기준. 20초 윈도우는 호출자가 recentTtsTexts를
	// 자르는 쪽에서 보장한다(sentence-pipeline 최근 발화 링이 그 역할을 한다).
	const recent = recentTtsTexts.slice(-4);
	for (const spoken of recent) {
		const s = normalizeForEcho(spoken);
		if (!s) continue;
		// 부분 에코(문장 꼬리·토막): 확인어/중단어가 아닐 때만.
		if (t.length >= minSubstring && s.includes(t)) return true;
		if (bigramDice(t, s) >= threshold) return true;
		// STT 오인식으로 substring이 끊긴 짧은 partial 보강 (partial 정책에서만).
		if (
			useShortPartialPolicy &&
			t.length >= 4 &&
			queryBigramContainment(t, s) >= CONTAINMENT_ECHO_THRESHOLD
		)
			return true;
	}
	return false;
}

export type SttBargeInDecision = "continue" | "suppress" | "interrupt";

const MIN_PARTIAL_BARGE_IN_CHARS = 3;
/** 일반 비에코 partial이 끼어들기 위해 필요한 최소 안정 노출 시간(ms). */
const PARTIAL_STABLE_MS = 450;
/** 일반 비에코 partial이 끼어들기 위해 필요한 최소 반복 관측 횟수. */
const PARTIAL_REPEAT_COUNT = 2;

export interface BargeInContext {
	readonly isFinal: boolean;
	readonly ttsActive: boolean;
	readonly selfEcho: boolean;
	readonly transcript?: string;
	/** 기본 true(핸즈프리). false면 TTS 중 끼어들기를 모두 보류한다(하프듀플렉스). */
	readonly bargeInEnabled?: boolean;
	/** 같은 partial 후보가 관측된 누적 시간(ms). ChatArea 후보 추적기가 넣는다. */
	readonly partialStableMs?: number;
	/** 같은 partial 후보의 반복 관측 횟수. 동일·성장 prefix는 한 후보로 센다. */
	readonly partialRepeatCount?: number;
	/** 호출자가 명시 중단어를 직접 감지했으면 true. transcript 자동 판정도 병행한다. */
	readonly stopPhrase?: boolean;
}

export function decideSttBargeIn(
	input: BargeInContext,
): SttBargeInDecision {
	if (!input.ttsActive) return input.selfEcho ? "suppress" : "continue";
	// 하프듀플렉스(운전자 선택): TTS 중에는 명시 중단어·final까지 보류하고
	// TTS가 끝난 뒤 정상 STT로 받는다. STT 자체 정지는 shouldPauseSttForTts 쪽.
	if (input.bargeInEnabled === false) return "suppress";
	const normalized = input.transcript ? normalizeForEcho(input.transcript) : "";
	// 명시 중단어(2자 이상)는 에코 여부와 무관하게 즉시 끼어든다.
	const explicitStop =
		input.stopPhrase === true ||
		(normalized.length >= 2 && STOP_PHRASES.has(normalized));
	if (explicitStop) return "interrupt";
	if (input.selfEcho) return "suppress";
	if (input.isFinal) return "interrupt";
	if (normalized.length < MIN_PARTIAL_BARGE_IN_CHARS) return "suppress";
	// 일반 비에코 partial(3자 이상): 안정화 증거가 있어야 끼어든다.
	// 첫 불안정 partial 1회는 대기한다(차량 A2DP 에코 오발화 방지).
	const stableMs = input.partialStableMs ?? 0;
	const repeatCount = input.partialRepeatCount ?? 0;
	if (stableMs >= PARTIAL_STABLE_MS || repeatCount >= PARTIAL_REPEAT_COUNT)
		return "interrupt";
	return "suppress";
}

/** TTS 턴 범위의 메모리 전용 partial 후보. PCM이 아니라 텍스트만 둔다. */
export interface PartialBargeInCandidate {
	readonly text: string;
	readonly firstSeenAtMs: number;
	readonly repeatCount: number;
}

/**
 * 순수 후보 추적기(타이머 없음 — 시각은 호출자가 넣는다).
 * 동일 업데이트·성장 prefix(잠 → 잠깐 → 잠깐만)는 한 후보로 묶고,
 * 무관 텍스트는 새 후보로 리셋한다. ChatArea ref가 TTS 턴 종료·새 발화·
 * 수락된 final·언마운트 때 리셋한다.
 */
export function trackPartialBargeInCandidate(
	prev: PartialBargeInCandidate | null,
	transcript: string,
	nowMs: number,
): PartialBargeInCandidate {
	// STT 공백·문장부호 변동("오늘 날씨" → "오늘날씨 알려줘")에도 후보가
	// 초기화되지 않도록 정규화 기준으로 동일·성장 prefix를 판정한다.
	const normalized = normalizeForEcho(transcript);
	if (prev !== null && normalized.length > 0) {
		const prevNormalized = normalizeForEcho(prev.text);
		if (
			normalized === prevNormalized ||
			normalized.startsWith(prevNormalized)
		) {
			return {
				text: transcript,
				firstSeenAtMs: prev.firstSeenAtMs,
				repeatCount: prev.repeatCount + 1,
			};
		}
	}
	return { text: transcript, firstSeenAtMs: nowMs, repeatCount: 1 };
}

export function shouldPauseSttForTts(
	proactiveActivityActive: boolean,
	bargeInEnabled = true,
): boolean {
	if (proactiveActivityActive || bargeInEnabled) return false;
	return true;
}

function base64ToUint8Array(b64: string): Uint8Array {
	let bin: string;
	try {
		bin = atob(b64);
	} catch {
		// Malformed base64 from the mic encoder is treated as a silent chunk
		// rather than a thrown exception that would kill the caller.
		return new Uint8Array(0);
	}
	const arr = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
	return arr;
}
