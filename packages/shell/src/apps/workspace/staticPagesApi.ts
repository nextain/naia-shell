import { LAB_GATEWAY_URL } from "../../lib/config";
import { getWebAuthKey } from "../../lib/web-runtime/web-auth";
import {
	encodeBytesToBase64,
	suggestPageSlug,
	type StaticPageDeployInput,
	type StaticPageItem,
	type StaticPageVisibility,
	type StaticPagesApiOptions,
} from "./staticPagesUtils";

export type {
	StaticPageDeployFile,
	StaticPageDeployInput,
	StaticPageItem,
	StaticPageVisibility,
	StaticPagesApiOptions,
} from "./staticPagesUtils";
export { encodeBytesToBase64, suggestPageSlug };

export interface StaticPagesListResponse {
	pages: StaticPageItem[];
	used_bytes: number;
	quota_bytes: number;
	page_count: number;
	max_pages: number;
	user_slug: string | null;
	base_url: string;
}

export interface StaticPageUpdateInput {
	visibility?: StaticPageVisibility;
	title?: string;
	rotate_token?: boolean;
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
