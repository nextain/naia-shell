/**
 * `.naia` 테마 파일 가져오기 (웹판).
 *
 * 데스크톱 판에 `.naia` 파일 불러오기는 없다(확인: 파일 선택·파싱·병합
 * 코드가 없고, `.naia`는 스튜디오 딥링크·StudioApp 메시지로만 오간다).
 * 그래서 형식 정의는 "현재 테마 저장"이 만드는 값(`CharacterTheme`)을
 * 기준으로 한다. 단일 객체·배열·`{ themes: [...] }` 포장을 모두 받는다.
 *
 * 검증은 호출자가 `readCharacterThemes`를 그대로 넣어 쓰므로, 저장된
 * 테마와 같은 계약으로 걸러진다. 이 파일은 순수 함수만 둔다.
 */

export interface NaiaThemeImportResult<T> {
	themes: T[];
	skipped: number;
	reasons: string[];
}

function candidateList(parsed: unknown): unknown[] {
	if (Array.isArray(parsed)) return parsed;
	if (parsed && typeof parsed === "object") {
		const record = parsed as Record<string, unknown>;
		if (Array.isArray(record.themes)) return record.themes;
		if (Array.isArray(record.nvaThemes)) return record.nvaThemes;
		return [parsed];
	}
	return [];
}

export function parseNaiaThemeImport<T>(
	text: string,
	validate: (value: unknown) => T[],
): NaiaThemeImportResult<T> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { themes: [], skipped: 0, reasons: ["invalid_json"] };
	}
	const candidates = candidateList(parsed);
	if (candidates.length === 0) {
		return { themes: [], skipped: 0, reasons: ["empty"] };
	}
	const themes = validate(candidates);
	const skipped = candidates.length - themes.length;
	return {
		themes,
		skipped,
		reasons: skipped > 0 ? [`invalid_entries:${skipped}`] : [],
	};
}
