/**
 * 정적 페이지 배포의 순수 타입·함수 모음 (Web Worker-safe).
 *
 * `window`·`document`·`localStorage`·`Buffer`·React·`web-auth.ts`에 대한
 * 의존성이 전혀 없으므로 `tsconfig.web-worker.json` 컴파일 그래프에
 * 포함되어도 DOM 타입 오염을 일으키지 않는다.
 * 네트워크·인증이 필요한 배포 호출은 `staticPagesApi.ts`에 둔다.
 */

export type StaticPageVisibility = "public" | "private";

export interface StaticPageItem {
	page_slug: string;
	title: string;
	visibility: StaticPageVisibility;
	entry_file: string;
	total_bytes: number;
	file_count: number;
	public_url: string;
	private_url: string;
	updated_at: string;
}

export interface StaticPageDeployFile {
	path: string;
	content_base64: string;
}

export interface StaticPageDeployInput {
	page_slug: string;
	title?: string;
	visibility?: StaticPageVisibility;
	files: StaticPageDeployFile[];
}

export const DEFAULT_STATIC_PAGE_QUOTA_BYTES = 20 * 1024 * 1024;

export interface StaticPagesApiOptions {
	gatewayUrl?: string;
	apiKey?: string;
	fetchImpl?: typeof fetch;
	quotaBytes?: number;
}

export function resolveStaticPageQuotaBytes(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: DEFAULT_STATIC_PAGE_QUOTA_BYTES;
}

export function formatStaticPageBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatStaticPageLimit(bytes: number): string {
	const mib = 1024 * 1024;
	if (bytes >= mib && bytes % mib === 0) {
		return `${bytes / mib}MB`;
	}
	return formatStaticPageBytes(bytes);
}

const MAX_SLUG_LENGTH = 48;

// Revised Romanization tables for Hangul syllables (U+AC00-U+D7A3). No external package.
const CHOSEONG_ROMAN = [
	"g", "kk", "n", "d", "tt", "r", "m", "b", "pp",
	"s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h",
];
const JUNGSEONG_ROMAN = [
	"a", "ae", "ya", "yae", "eo", "e", "yeo", "ye",
	"o", "wa", "wae", "oe", "yo", "u", "wo", "we",
	"wi", "yu", "eu", "ui", "i",
];
const JONGSEONG_ROMAN = [
	"", "k", "k", "k", "n", "n", "n", "t",
	"l", "k", "m", "l", "l", "l", "l", "l",
	"m", "p", "p", "t", "t", "ng", "t", "t",
	"k", "t", "p", "t",
];

function romanizeHangulText(text: string): string {
	let out = "";
	for (const ch of text) {
		const code = ch.charCodeAt(0);
		if (code < 0xac00 || code > 0xd7a3) {
			out += ch;
			continue;
		}
		const sIndex = code - 0xac00;
		const cho = Math.floor(sIndex / (21 * 28));
		const jung = Math.floor((sIndex % (21 * 28)) / 28);
		const jong = sIndex % 28;
		out +=
			(CHOSEONG_ROMAN[cho] ?? "") +
			(JUNGSEONG_ROMAN[jung] ?? "") +
			(JONGSEONG_ROMAN[jong] ?? "");
	}
	return out;
}

/**
 * 경로에서 안전한 페이지 슬러그를 추천한다.
 * 예: `pages/class-board/index.html` -> `class-board`, `pages/report.html` -> `report`,
 * `pages/목포_보물찾기.html` -> `mokpo-bomulchatgi`.
 */
export function suggestPageSlug(sourcePath: string): string {
	const normalized = sourcePath
		.trim()
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "");
	if (!normalized) return "page";

	const segments = normalized.split("/").filter(Boolean);
	if (segments.length === 0) return "page";

	let candidate = segments[segments.length - 1];
	const stem = candidate.replace(/\.[^./]+$/, "");
	if (stem.toLowerCase() === "index") {
		const parent = segments.length >= 2 ? segments[segments.length - 2] : "";
		candidate =
			parent && parent.toLowerCase() !== "pages" ? parent : "page";
	} else {
		candidate = stem;
	}

	const slug = romanizeHangulText(candidate)
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MAX_SLUG_LENGTH)
		.replace(/-+$/g, "");

	return slug || "page";
}

/**
 * `Uint8Array`를 Base64 문자열로 인코딩한다.
 * 대용량 버퍼에서 call stack overflow를 피하기 위해 청크 단위로 변환한다.
 * Worker-safe를 위해 순수 `btoa`만 사용한다 (`Buffer` 의존 없음).
 */
export function encodeBytesToBase64(bytes: Uint8Array): string {
	if (bytes.length === 0) return "";
	if (typeof btoa !== "function") {
		throw new Error("Base64 인코딩을 지원하지 않는 환경입니다.");
	}
	const chunkSize = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const slice = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}
