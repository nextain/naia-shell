import { describe, expect, it } from "vitest";
import { decideSttBargeIn, shouldPauseSttForTts } from "../echo-gate";

describe("shouldPauseSttForTts — barge-in enabled by default", () => {
	it("keeps STT open during normal TTS when bargeInEnabled defaults to true", () => {
		expect(shouldPauseSttForTts(false)).toBe(false);
		expect(shouldPauseSttForTts(false, true)).toBe(false);
	});

	it("pauses STT only when bargeInEnabled is explicitly false and no proactive activity is active", () => {
		expect(shouldPauseSttForTts(false, false)).toBe(true);
	});

	it("never pauses STT during an active proactive speech activity", () => {
		expect(shouldPauseSttForTts(true)).toBe(false);
		expect(shouldPauseSttForTts(true, false)).toBe(false);
	});
});

describe("decideSttBargeIn — partial & final barge-in with echo guard", () => {
	it("always suppresses self-echo transcripts regardless of finality or length", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: true,
				selfEcho: true,
				transcript: "안녕하세요 저는 나이아입니다",
			}),
		).toBe("suppress");
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: true,
				transcript: "안녕하세요 저는 나이아입니다",
			}),
		).toBe("suppress");
	});

	it("continues normally when TTS is not active", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: false,
				selfEcho: false,
				transcript: "네",
			}),
		).toBe("continue");
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: false,
				selfEcho: false,
				transcript: "잠깐",
			}),
		).toBe("continue");
	});

	it("interrupts TTS immediately on non-echo final transcripts", () => {
		expect(
			decideSttBargeIn({
				isFinal: true,
				ttsActive: true,
				selfEcho: false,
				transcript: "네",
			}),
		).toBe("interrupt");
	});

	it("interrupts TTS on stable non-echo partial transcripts (>=3 chars + 450ms or 2 repeats)", () => {
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "잠깐만",
				partialStableMs: 450,
			}),
		).toBe("interrupt");
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "잠깐만요! 멈춰줘",
				partialRepeatCount: 2,
			}),
		).toBe("interrupt");
		// Phase2: 첫 불안정 partial 1회는 대기한다(차량 A2DP 에코 오발화 방지).
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "잠깐만",
			}),
		).toBe("suppress");
	});

	it("suppresses short (<3 normalized chars, stop phrases excepted) or empty partial transcripts during TTS", () => {
		// 명시 중단어 "잠깐"(2자)은 partial이어도 즉시 끼어든다.
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "잠깐",
			}),
		).toBe("interrupt");
		// 중단어가 아닌 1~2자 partial은 대기한다.
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "저기",
			}),
		).toBe("suppress");
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
				transcript: "아... !?",
			}),
		).toBe("suppress");
		expect(
			decideSttBargeIn({
				isFinal: false,
				ttsActive: true,
				selfEcho: false,
			}),
		).toBe("suppress");
	});
});
