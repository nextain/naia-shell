/**
 * `.naia` 테마 파일 가져오기 (웹판).
 *
 * 두 형식을 받는다:
 * - 레거시 JSON: "현재 테마 저장"이 만드는 `CharacterTheme` JSON. 검증은
 *   저장 목록과 같은 `readCharacterThemes`이므로, 걸러진 항목은 무엇이
 *   빠졌는지 알린다. 이 파일은 순수 함수만 둔다.
 * - `.naia` ZIP (포털 `naia-package.ts` 규격): 선행 `PK\x03\x04` 매직으로
 *   판별하고 `@naia/character-player` 단일 원본 파서·매퍼로 풀어
 *   `CharacterTheme` + 카드 JSON을 돌려준다. OPFS 기록·적용은 호출자
 *   (`CharacterThemeSettings`, `studio-embedded-apply`)가 맡는다.
 *
 * 데스크톱 Tauri 가져오기도 같은 파서를 쓰고, 바이트 적재만
 * `import_naia_theme_asset` IPC로 바꾼다.
 */

import type { CharacterTheme } from "./character-theme";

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

/** `.naia`/`.nct` ZIP 선행 매직 (`PK\x03\x04`). */
export function hasNaiaZipMagic(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === 0x50 &&
		bytes[1] === 0x4b &&
		bytes[2] === 0x03 &&
		bytes[3] === 0x04
	);
}

export interface NaiaZipStoredAssets {
	themeId: string;
	nvaModel: string;
	backgroundFiles: string[];
	voiceRef?: string;
}

export interface NaiaZipImportResult {
	theme: {
		version: 1;
		id: string;
		name: string;
		nvaModel: string;
		ttsProvider: string;
		ttsVoice: string;
		mode?: "assistant" | "roleplay";
		backgroundVideo?: string;
		backgrounds?: Array<{
			id: string;
			label: string;
			file: string;
			cue?: string;
		}>;
		voiceRef?: string;
		voiceRefDurationSec?: number;
	};
	nvaFilename: string;
	nvaBytes: Uint8Array;
	backgrounds: Array<{
		id: string;
		label: string;
		file: string;
		cue?: string;
		bytes: Uint8Array;
		mediaType: "image" | "video";
	}>;
	voiceRef?: {
		filename: string;
		bytes: Uint8Array;
		durationSec?: number;
	};
	characterCardFilename?: string;
	characterCardData?: unknown;
}

export type TauriNaiaInvoke = <T>(
	cmd: string,
	args: Record<string, unknown>,
) => Promise<T>;

/**
 * 데스크톱 Tauri 적재: 파싱된 `.naia` 에셋을 `import_naia_theme_asset` IPC로
 * 차례로 적재하고 **반환된 실제 파일명**을 그대로 모은다. 동일 이름 배경이
 * 있으면 Rust `unique_dest`가 `bg_1.mp4`처럼 접미한 실제 이름을 돌려주며,
 * 그 이름이 테마 `backgrounds[].file`에 기록된다(기존 테마 무훼손).
 * 사용자 녹음(`voice/ref-audio.wav`)은 건드리지 않는다.
 */
export async function importNaiaZipAssetsViaTauri(
	parsed: NaiaZipImportResult,
	opts: { adkPath: string; invoke: TauriNaiaInvoke },
): Promise<Omit<NaiaZipStoredAssets, "themeId">> {
	const toIpcBytes = (value: Uint8Array): number[] => Array.from(value);
	const nvaModel = await opts.invoke<string>("import_naia_theme_asset", {
		adkPath: opts.adkPath,
		kind: "nva",
		filename: parsed.nvaFilename,
		bytes: toIpcBytes(parsed.nvaBytes),
	});
	const backgroundFiles: string[] = [];
	for (const bg of parsed.backgrounds) {
		backgroundFiles.push(
			await opts.invoke<string>("import_naia_theme_asset", {
				adkPath: opts.adkPath,
				kind: "background",
				filename: bg.file,
				bytes: toIpcBytes(bg.bytes),
			}),
		);
	}
	let voiceRef: string | undefined;
	if (parsed.voiceRef) {
		voiceRef = await opts.invoke<string>("import_naia_theme_asset", {
			adkPath: opts.adkPath,
			kind: "voice-ref",
			filename: parsed.voiceRef.filename,
			bytes: toIpcBytes(parsed.voiceRef.bytes),
		});
	}
	return {
		nvaModel,
		backgroundFiles,
		...(voiceRef ? { voiceRef } : {}),
	};
}

/**
 * 데스크톱 활성 테마 `voiceRef` 조회: Rust `read_naia_theme_voice_ref`로
 * `naia-settings/voice-ref/<filename>` 바이트를 읽는다. 경로 탈출·이상
 * 파일명 거부는 Rust 측(`SAFE_VOICE_REF_FILE_RE` 동등 검증)이 수행하며,
 * 거부는 그대로 호출자에게 전파된다.
 */
export async function readNaiaThemeVoiceRefViaTauri(
	filename: string,
	opts: { adkPath: string; invoke: TauriNaiaInvoke },
): Promise<Uint8Array> {
	const bytes = await opts.invoke<number[]>("read_naia_theme_voice_ref", {
		adkPath: opts.adkPath,
		filename,
	});
	return Uint8Array.from(bytes);
}

/**
 * `.naia` ZIP 바이트를 `CharacterTheme` 호환 값으로 푼다.
 * 매직 불일치·파서 거부는 `naia_*` 에러로 던진다.
 */
export async function parseNaiaZipImport(
	bytes: Uint8Array,
): Promise<NaiaZipImportResult> {
	if (!hasNaiaZipMagic(bytes)) {
		throw new Error("naia_invalid_zip_header");
	}
	const { parseNaiaZipBundle, mapNaiaManifestToShellTheme } = await import(
		"@naia/character-player"
	);
	const bundle = parseNaiaZipBundle(bytes);
	const mapped = mapNaiaManifestToShellTheme(bundle.manifest, {
		nvaFilename: bundle.nvaFilename,
	});
	return {
		theme: {
			...mapped.theme,
			ttsProvider: mapped.theme.ttsProvider,
		},
		nvaFilename: bundle.nvaFilename,
		nvaBytes: bundle.nvaBytes,
		backgrounds: bundle.backgrounds.map((bg) => ({
			id: bg.id,
			label: bg.label,
			file: bg.file,
			...(bg.cue ? { cue: bg.cue } : {}),
			bytes: bg.bytes,
			mediaType: bg.mediaType,
		})),
		...(bundle.voiceRef
			? {
					voiceRef: {
						filename: bundle.voiceRef.filename,
						bytes: bundle.voiceRef.bytes,
						...(bundle.voiceRef.durationSec !== undefined
							? { durationSec: bundle.voiceRef.durationSec }
							: {}),
					},
				}
			: {}),
		...(mapped.characterCardFilename ?? bundle.characterCard
			? {
					characterCardFilename:
						mapped.characterCardFilename ?? bundle.characterCard!.filename,
				}
			: {}),
		...(bundle.characterCard
			? { characterCardData: bundle.characterCard.data }
			: {}),
	};
}

/**
 * 파싱된 `.naia`와 적재 후 실제 파일명(`stored`: 웹 스코프명 또는 Tauri
 * `unique_dest` 반환명)으로 `CharacterTheme`을 조립한다. `backgroundVideo`는
 * 번들 기본 배경의 실제 저장명을 가리키고, `voiceMode: "none"` 매핑
 * (`browser`/`""`)은 파서 매퍼 값을 그대로 잇는다. 페르소나·시나리오는
 * 담지 않는다(카드 별도 경로).
 */
export function buildNaiaZipCharacterTheme(
	parsed: NaiaZipImportResult,
	stored: NaiaZipStoredAssets,
): CharacterTheme {
	const backgrounds = parsed.backgrounds.map((bg, index) => ({
		id: bg.id,
		label: bg.label,
		file: stored.backgroundFiles[index] ?? bg.file,
		...(bg.cue ? { cue: bg.cue } : {}),
	}));
	const defaultIndex = parsed.theme.backgroundVideo
		? parsed.backgrounds.findIndex(
				(bg) => bg.file === parsed.theme.backgroundVideo,
			)
		: 0;
	const backgroundVideo =
		stored.backgroundFiles[defaultIndex >= 0 ? defaultIndex : 0] ??
		stored.backgroundFiles[0];
	return {
		version: 1,
		id: stored.themeId,
		name: parsed.theme.name,
		nvaModel: stored.nvaModel,
		ttsProvider: parsed.theme.ttsProvider as CharacterTheme["ttsProvider"],
		ttsVoice: parsed.theme.ttsVoice,
		...(!parsed.voiceRef && !parsed.theme.ttsVoice.trim() ? { keepVoice: true as const } : {}),
		...(!backgroundVideo ? { keepWallpaper: true as const } : {}),
		...(parsed.theme.mode ? { mode: parsed.theme.mode } : {}),
		...(backgroundVideo ? { backgroundVideo } : {}),
		...(backgrounds.length > 0 ? { backgrounds } : {}),
		...(stored.voiceRef ? { voiceRef: stored.voiceRef } : {}),
		...(parsed.theme.voiceRefDurationSec !== undefined
			? { voiceRefDurationSec: parsed.theme.voiceRefDurationSec }
			: {}),
	};
}
