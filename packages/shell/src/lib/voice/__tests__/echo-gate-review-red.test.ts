import { describe, expect, it } from "vitest";
import {
	decideSttBargeIn,
	isLikelySelfEcho,
	trackPartialBargeInCandidate,
} from "../echo-gate";

// Review RED: short-final utterances must not be swallowed as echo,
// explicit stop wins over selfEcho, whitespace jitter keeps the candidate.
const TTS_WITH_SHORT_PHRASES = [
	"오늘 날씨 알려줘 하면 바로 도와드릴게요",
];

describe("review RED — final short utterances are not echo", () => {
	it("3~4자 final이 직전 TTS에 포함돼도 echo가 아니다", () => {
		expect(
			isLikelySelfEcho("오늘 날씨", TTS_WITH_SHORT_PHRASES, {
				isFinal: true,
			}),
		).toBe(false);
	});

	it("3자 final 동사가 직전 TTS에 포함돼도 echo가 아니다", () => {
		expect(
			isLikelySelfEcho("알려줘", TTS_WITH_SHORT_PHRASES, {
				isFinal: true,
			}),
		).toBe(false);
	});
});

describe("review RED — explicit stop wins over selfEcho", () => {
	it("selfEcho여도 명시 중단어 멈춰는 interrupt한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: true,
				transcript: "멈춰",
			}),
		).toBe("interrupt");
	});
});

describe("fx2 RED — delayed selfEcho is suppressed when ttsActive is false", () => {
	it("지연 도착 final selfEcho(ttsActive false)는 suppress한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: false,
				selfEcho: true,
			}),
		).toBe("suppress");
	});

	it("ttsActive false + 비에코 final은 continue한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: false,
				selfEcho: false,
			}),
		).toBe("continue");
	});

	it("ttsActive true면 명시 중단어가 selfEcho보다 우선한다", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: true,
				stopPhrase: true,
			}),
		).toBe("interrupt");
	});
});

describe("review RED — partial candidate survives whitespace jitter", () => {
	it("오늘 날씨 → 오늘날씨 알려줘 공백 변화에도 안정화 카운트를 유지한다", () => {
		const first = trackPartialBargeInCandidate(null, "오늘 날씨", 1000);
		const second = trackPartialBargeInCandidate(
			first,
			"오늘날씨 알려줘",
			1200,
		);
		expect(second.firstSeenAtMs).toBe(1000);
		expect(second.repeatCount).toBe(2);
	});
});
