/**
 * 웹판 `.nva` 가져오기 실패 원인 분류.
 *
 * `importWebSettingsAsset`은 `.nva` 문제를 모두 `invalid_nva` 하나로
 * 던지고, 화면은 "손상되었거나 재생할 수 없는 형식" 한 줄만 보여준다.
 * 운영에서 "넣어도 목록에 안 생기고 안내도 없다"는 보고가 있어, 파서·검증이
 * 남기는 메시지(`web-nva-archive.ts` file:line 기준)를 원인별로 나눠
 * 화면에 알린다. 이 파일은 순수 함수만 둔다.
 */

export type NvaFailureReason =
	| "not_zip"
	| "missing_manifest"
	| "missing_clip"
	| "timeout"
	| "undecodable"
	| "too_large"
	| "unknown";

export function nvaFailureReason(message: string): NvaFailureReason {
	const text = message ?? "";
	if (
		text.includes("nva_archive_size_invalid") ||
		text.includes("exceeds") ||
		text.includes("too_large")
	) {
		return "too_large";
	}
	if (text.includes("nva_clip_timeout")) return "timeout";
	if (text.includes("nva_invalid_zip")) return "not_zip";
	if (text.includes("nva_missing_manifest")) return "missing_manifest";
	if (text.includes("nva_missing_clip:")) return "missing_clip";
	if (
		text.includes("nva_clip_unplayable") ||
		text.includes("nva_clip_hash_mismatch") ||
		text.includes("nva_clip_digest_invalid") ||
		text.includes("nva_clip_truncated") ||
		text.includes("nva_clip_dimensions_mismatch") ||
		text.includes("nva_clip_frame_count_mismatch") ||
		text.includes("nva_clip_duration_mismatch") ||
		text.includes("nva_clip_metadata_invalid") ||
		text.includes("NVA requires vrm_slots") ||
		text.includes("nva_invalid_entry_path") ||
		text.includes("nva_archive_too_") ||
		text.includes("nva_too_many")
	) {
		return "undecodable";
	}
	return "unknown";
}

/** `nva_missing_clip:<경로>`에서 빠진 클립 경로를 꺼낸다. */
export function nvaMissingClipPath(message: string): string {
	const marker = "nva_missing_clip:";
	const index = message.indexOf(marker);
	if (index < 0) return "";
	return message.slice(index + marker.length).trim();
}
