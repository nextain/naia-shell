import { describe, expect, it } from "vitest";
import { trackPartialBargeInCandidate } from "../echo-gate";

// Wave2 Phase 2 partial 후보 추적기 RED 계약 (ChatArea 메모리 전용 ref가 사용).
// 동일 업데이트·성장 prefix는 한 후보로 묶고, 무관 텍스트는 리셋한다.
describe("trackPartialBargeInCandidate", () => {
	it("첫 partial에서 후보를 시작한다(repeat 1)", () => {
		const next = trackPartialBargeInCandidate(null, "잠", 1000);
		expect(next.text).toBe("잠");
		expect(next.firstSeenAtMs).toBe(1000);
		expect(next.repeatCount).toBe(1);
	});

	it("동일 업데이트는 firstSeen 유지 + repeat 증가", () => {
		const first = trackPartialBargeInCandidate(null, "잠깐", 1000);
		const second = trackPartialBargeInCandidate(first, "잠깐", 1200);
		expect(second.firstSeenAtMs).toBe(1000);
		expect(second.repeatCount).toBe(2);
	});

	it("성장 prefix(잠 -> 잠깐 -> 잠깐만)는 한 후보로 묶는다", () => {
		const first = trackPartialBargeInCandidate(null, "잠", 1000);
		const grown = trackPartialBargeInCandidate(first, "잠깐", 1100);
		expect(grown.firstSeenAtMs).toBe(1000);
		expect(grown.repeatCount).toBe(2);
		const grown2 = trackPartialBargeInCandidate(grown, "잠깐만", 1200);
		expect(grown2.firstSeenAtMs).toBe(1000);
		expect(grown2.repeatCount).toBe(3);
	});

	it("무관 텍스트는 후보를 리셋한다", () => {
		const first = trackPartialBargeInCandidate(null, "잠깐만", 1000);
		const reset = trackPartialBargeInCandidate(first, "오늘날씨", 1500);
		expect(reset.text).toBe("오늘날씨");
		expect(reset.firstSeenAtMs).toBe(1500);
		expect(reset.repeatCount).toBe(1);
	});
});
