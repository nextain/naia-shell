import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HANGUL = /[\u{AC00}-\u{D7A3}]/u;
const COMMENT_ONLY = /^\s*(\/\/|\*|\/\*)/;

function countedHangulLines(relative: string): string[] {
	const source = readFileSync(new URL(relative, import.meta.url), "utf8");
	return source
		.split("\n")
		.map((line, index) => ({ line, number: index + 1 }))
		.filter(({ line }) => HANGUL.test(line) && !COMMENT_ONLY.test(line))
		.map(({ line, number }) => `${number}: ${line.trim()}`);
}

describe("g1d: TTS 레지스트리 미번역 검사", () => {
	it("registry.ts 에 한글이 든 코드 줄이 없다", () => {
		expect(countedHangulLines("../tts/registry.ts")).toEqual([]);
	});
});
