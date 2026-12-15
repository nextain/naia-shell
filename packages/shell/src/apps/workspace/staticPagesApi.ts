import { LAB_GATEWAY_URL } from "../../lib/config";
import { getWebAuthKey } from "../../lib/web-runtime/web-auth";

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

export interface StaticPagesListResponse {
	pages: StaticPageItem[];
	used_bytes: number;
	quota_bytes: number;
	page_count: number;
	max_pages: number;
	user_slug: string | null;
	base_url: string;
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

export interface StaticPageUpdateInput {
	visibility?: StaticPageVisibility;
	title?: string;
	rotate_token?: boolean;
}

export interface StaticPagesApiOptions {
	gatewayUrl?: string;
	apiKey?: string;
	fetchImpl?: typeof fetch;
}

export class StaticPagesApiError extends Error {
	readonly status: number;
	readonly detail?: string;

	constructor(status: number, message: string, detail?: string) {
		super(message);
		this.name = "StaticPagesApiError";
		this.status = status;
		this.detail = detail;
	}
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
 */
export function encodeBytesToBase64(bytes: Uint8Array): string {
	if (bytes.length === 0) return "";
	if (typeof btoa === "function") {
		const chunkSize = 0x8000;
		let binary = "";
		for (let i = 0; i < bytes.length; i += chunkSize) {
			const slice = bytes.subarray(i, i + chunkSize);
			binary += String.fromCharCode(...slice);
		}
		return btoa(binary);
	}
	if (typeof Buffer !== "undefined") {
		return Buffer.from(bytes).toString("base64");
	}
	throw new Error("Base64 인코딩을 지원하지 않는 환경입니다.");
}

function resolveGatewayBaseUrl(options?: StaticPagesApiOptions): string {
	const raw = (options?.gatewayUrl ?? LAB_GATEWAY_URL).trim();
	return raw.replace(/\/+$/, "");
}

function resolveApiKey(options?: StaticPagesApiOptions): string {
	const key = (options?.apiKey ?? getWebAuthKey() ?? "").trim();
	if (!key) {
		throw new StaticPagesApiError(
			401,
			"로그인이 필요합니다. 다시 로그인한 뒤 시도해 주세요.",
		);
	}
	return key;
}

function resolveFetch(options?: StaticPagesApiOptions): typeof fetch {
	const fn = options?.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
	if (!fn) {
		throw new StaticPagesApiError(0, "네트워크 요청을 사용할 수 없는 환경입니다.");
	}
	return fn;
}

function mapStatusToKoreanMessage(status: number, detail?: string): string {
	switch (status) {
		case 401:
			return "로그인이 필요합니다. 다시 로그인한 뒤 시도해 주세요.";
		case 413:
			return "용량 한도를 초과했습니다. 단일 파일 최대 512KB, 전체 합계 최대 5MB까지 배포할 수 있습니다.";
		case 400: {
			const lower = (detail ?? "").toLowerCase();
			if (
				!lower ||
				lower.includes("20") ||
				lower.includes("max_pages") ||
				lower.includes("page_count") ||
				lower.includes("limit") ||
				lower.includes("quota")
			) {
				return "페이지 수 한도(최대 20개)를 초과했습니다. 기존 페이지를 삭제한 뒤 다시 시도해 주세요.";
			}
			return `요청을 처리할 수 없습니다: ${detail}`;
		}
		case 422:
			return "잘못된 파일 구성 또는 페이지 주소(슬러그)입니다. 영문 소문자·숫자·하이픈(-)만 사용하고 HTML 파일을 포함해 주세요.";
		default:
			return detail
				? `정적 페이지 요청에 실패했습니다 (${status}): ${detail}`
				: `정적 페이지 요청에 실패했습니다 (${status}).`;
	}
}

async function readErrorDetail(response: Response): Promise<string | undefined> {
	try {
		const text = await response.text();
		if (!text.trim()) return undefined;
		try {
			const parsed = JSON.parse(text) as {
				detail?: unknown;
				message?: unknown;
				error?: unknown;
			};
			if (typeof parsed.detail === "string") return parsed.detail;
			if (typeof parsed.message === "string") return parsed.message;
			if (typeof parsed.error === "string") return parsed.error;
		} catch {
			// plain text response
		}
		return text.trim();
	} catch {
		return undefined;
	}
}

async function requestJson<T>(
	path: string,
	init: { method: string; body?: unknown },
	options?: StaticPagesApiOptions,
): Promise<T> {
	const baseUrl = resolveGatewayBaseUrl(options);
	const apiKey = resolveApiKey(options);
	const fetchFn = resolveFetch(options);

	const headers: Record<string, string> = {
		Authorization: `Bearer ${apiKey}`,
	};
	let body: string | undefined;
	if (init.body !== undefined) {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify(init.body);
	}

	const response = await fetchFn(`${baseUrl}${path}`, {
		method: init.method,
		headers,
		...(body !== undefined ? { body } : {}),
	});

	if (!response.ok) {
		const detail = await readErrorDetail(response);
		throw new StaticPagesApiError(
			response.status,
			mapStatusToKoreanMessage(response.status, detail),
			detail,
		);
	}

	if (response.status === 204) {
		return undefined as T;
	}

	return (await response.json()) as T;
}

export async function listStaticPages(
	options?: StaticPagesApiOptions,
): Promise<StaticPagesListResponse> {
	return requestJson<StaticPagesListResponse>(
		"/v1/pages",
		{ method: "GET" },
		options,
	);
}

export async function deployStaticPage(
	input: StaticPageDeployInput,
	options?: StaticPagesApiOptions,
): Promise<StaticPageItem> {
	return requestJson<StaticPageItem>(
		"/v1/pages/deploy",
		{ method: "POST", body: input },
		options,
	);
}

export async function updateStaticPage(
	pageSlug: string,
	input: StaticPageUpdateInput,
	options?: StaticPagesApiOptions,
): Promise<StaticPageItem> {
	return requestJson<StaticPageItem>(
		`/v1/pages/${encodeURIComponent(pageSlug)}`,
		{ method: "PATCH", body: input },
		options,
	);
}

export async function deleteStaticPage(
	pageSlug: string,
	options?: StaticPagesApiOptions,
): Promise<void> {
	await requestJson<void>(
		`/v1/pages/${encodeURIComponent(pageSlug)}`,
		{ method: "DELETE" },
		options,
	);
}
