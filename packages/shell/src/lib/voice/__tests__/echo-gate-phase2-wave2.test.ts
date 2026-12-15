import { describe, expect, it } from "vitest";
import { decideSttBargeIn, isLikelySelfEcho } from "../echo-gate";

// Wave2 Phase 2 차량 블루투스 에코 자가 바지인 방어 RED 계약.
// 설계 정본 naia-shell-speaker-id-design-20261215.md 1절:
// - TTS 재생/쿨다운 중 3~7자 partial 자가 에코 판별 보강
// - 4자 이상 query bigram containment >= 0.80 (최소 3 bigram)
// - 확인어/중단어 보호, 첫 불안정 partial 대기 vs 450ms/2회 안정화 중단.
const LONG_TTS = [
	"안녕하세요 저는 나이아입니다 오늘 행사 안내를 도와드릴게요",
];

describe("Phase2 short-partial self-echo (3~7 chars)", () => {
	it("3-char TTS substring partial is echo", () => {
		expect(isLikelySelfEcho("행사안내", LONG_TTS)).toBe(true);
	});

	it("5-char middle substring partial is echo", () => {
		expect(isLikelySelfEcho("안내를도", LONG_TTS)).toBe(true);
	});

	it("7-char contiguous TTS fragment partial is echo", () => {
		expect(isLikelySelfEcho("행사안내를도와", LONG_TTS)).toBe(true);
	});

	it("STT 왜곡(1자 치환) short query는 bigram containment >= 0.80 으로 echo", () => {
		// "게요" -> "께요" 치환: substring 불일치 + Dice < 0.6 이지만
		// query bigram 10개 중 8개 공유 = 0.80 이므로 echo.
		expect(isLikelySelfEcho("행사안내를도와드릴께요", LONG_TTS)).toBe(true);
	});

	it("containment 0.80 미만인 일반 후속 질문은 echo가 아니다", () => {
		expect(isLikelySelfEcho("행사안내말고부스위치", LONG_TTS)).toBe(false);
	});
});

describe("Phase2 acknowledgment / stop-phrase protection", () => {
	it("짧은 확인어는 TTS 문장 안에 겹쳐도 echo가 아니다", () => {
		const q = ["피자 좋아하세요?", "그래서 어떻게 생각하세요?"];
		expect(isLikelySelfEcho("좋아", q)).toBe(false);
		expect(isLikelySelfEcho("좋아요", q)).toBe(false);
		expect(isLikelySelfEcho("그래", q)).toBe(false);
		expect(isLikelySelfEcho("네", q)).toBe(false);
		expect(isLikelySelfEcho("알겠어", q)).toBe(false);
	});

	it("명시 중단어는 TTS 문장과 겹쳐도 echo가 아니다(인터럽트 경로가 처리)", () => {
		expect(isLikelySelfEcho("멈춰", ["멈춰주세요 잠시만요"])).toBe(false);
		expect(isLikelySelfEcho("그만", ["그만하세요 이제 멈춰요"])).toBe(false);
		expect(isLikelySelfEcho("잠깐", ["잠깐만요 들어보세요"])).toBe(false);
	});
});

describe("Phase2 decideSttBargeIn stability contract", () => {
	const USER_PARTIAL = "오늘날씨알려줘";

	it("첫 불안정 partial 1회는 suppress(대기)한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: USER_PARTIAL,
			}),
		).toBe("suppress");
	});

	it("repeat 1회 partial도 suppress 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: USER_PARTIAL,
				partialRepeatCount: 1,
			}),
		).toBe("suppress");
	});

	it("450ms 안정 partial은 interrupt 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: USER_PARTIAL,
				partialStableMs: 450,
			}),
		).toBe("interrupt");
	});

	it("2회 반복 partial은 interrupt 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: USER_PARTIAL,
				partialRepeatCount: 2,
			}),
		).toBe("interrupt");
	});

	it("비에코 final은 즉시 interrupt 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: true,
				selfEcho: false,
				transcript: USER_PARTIAL,
			}),
		).toBe("interrupt");
	});

	it("명시 중단어(2자 이상)는 partial이어도 즉시 interrupt 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "멈춰",
				stopPhrase: true,
			}),
		).toBe("interrupt");
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "잠깐",
			}),
		).toBe("interrupt");
	});

	it("중단어가 아닌 1~2자 partial은 suppress 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "저기",
			}),
		).toBe("suppress");
	});

	it("bargeInEnabled=false 이면 안정 partial도 suppress 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: USER_PARTIAL,
				partialStableMs: 600,
				partialRepeatCount: 3,
				bargeInEnabled: false,
			}),
		).toBe("suppress");
	});

	it("알려진 에코는 final이어도 suppress 한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: true,
				selfEcho: true,
				transcript: "행사안내를도와",
			}),
		).toBe("suppress");
	});
});
