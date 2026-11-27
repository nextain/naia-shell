import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HANGUL = /[\u{AC00}-\u{D7A3}]/u;
const COMMENT_ONLY = /^\s*(\/\/|\*|\/\*)/;

const files = [
	"../tts/registry.ts",
	"../capabilities/vram-tiers.ts",
] as const;

function countedHangulLines(relative: string): string[] {
	const source = readFileSync(new URL(relative, import.meta.url), "utf8");
	return source
		.split("\n")
		.map((line, index) => ({ line, number: index + 1 }))
		.filter(({ line }) => HANGUL.test(line) && !COMMENT_ONLY.test(line))
		.map(({ line, number }) => `${number}: ${line.trim()}`);
}

describe("g1d: 미번역 게이트 대상 2파일에 화면용 한국어가 남지 않는다", () => {
	it.each(files)("%s 에 한글이 든 코드 줄이 없다", (relative) => {
		expect(countedHangulLines(relative)).toEqual([]);
	});
});
