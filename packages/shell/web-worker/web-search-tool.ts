import type {
	ToolCall,
	ToolExecutionResult,
	ToolSpec,
} from "@naia-agent/domain/chat.js";
import type { ToolExecutorPort } from "@naia-agent/ports/uc1.js";

export const WEB_SEARCH_TOOL_NAME = "web_search";
export const WEB_SEARCH_DEFAULT_LIMIT = 5;
export const WEB_SEARCH_MIN_LIMIT = 1;
export const WEB_SEARCH_MAX_LIMIT = 10;
export const WEB_SEARCH_DEFAULT_TIMEOUT_MS = 15_000;

export const webSearchToolSpec: ToolSpec = {
	name: WEB_SEARCH_TOOL_NAME,
	description:
		"실시간 웹 검색 도구입니다. 오늘 날씨, 최신 뉴스, 실시간 정보, 사실 확인 등 최신 외부 정보가 필요할 때 호출하세요. (Real-time web search for current weather, latest news, live information, and fact checking.)",
	parameters: {
		type: "object",
		properties: {
			query: {
				type: "string",
				description:
					"검색할 질의어 (예: 서울 오늘 날씨, 최신 AI 뉴스). Search query string.",
			},
			limit: {
				type: "integer",
				description:
					"반환할 최대 검색 결과 수 (1~10, 기본값 5). Maximum number of results (1-10, default 5).",
				minimum: WEB_SEARCH_MIN_LIMIT,
				maximum: WEB_SEARCH_MAX_LIMIT,
				default: WEB_SEARCH_DEFAULT_LIMIT,
			},
		},
		required: ["query"],
	},
};

export interface WebSearchConfig {
	baseUrl?: string;
	apiKey?: string;
}

export interface MakeWebSearchExecutorDeps {
	getConfig: () => WebSearchConfig;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
}

interface NormalizedSearchItem {
	title: string;
	url: string;
	snippet?: string;
}

function stripWebSearchSuffix(pathname: string): string {
	let cleaned = pathname.replace(/\/+$/, "");
	if (cleaned.endsWith("/v1/web-search")) {
		cleaned = cleaned.slice(0, -"/v1/web-search".length);
	} else if (cleaned.endsWith("/v1")) {
		cleaned = cleaned.slice(0, -"/v1".length);
	}
	return cleaned.replace(/\/+$/, "");
}

/**
 * Normalize a gateway baseUrl (with or without trailing slash / `/v1`) into
 * `${originOrBase}/v1/web-search`. Returns `null` for empty, malformed, or
 * unsafe relative/non-HTTP(S) inputs.
 */
export function resolveWebSearchEndpoint(
	baseUrl: string | null | undefined,
): string | null {
	if (typeof baseUrl !== "string") return null;
	const trimmed = baseUrl.trim();
	if (!trimmed) return null;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters in URL input.
	if (/[\x00-\x1f\x7f\s]/.test(trimmed)) return null;

	if (/^https?:\/\//i.test(trimmed)) {
		let parsed: URL;
		try {
			parsed = new URL(trimmed);
		} catch {
			return null;
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}
		const basePath = stripWebSearchSuffix(parsed.pathname);
		return `${parsed.origin}${basePath}/v1/web-search`;
	}

	// Allow root-relative same-origin paths (e.g. "/", "/v1", "/proxy/v1/"),
	// but reject protocol-relative ("//...") and path traversal ("..").
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
		if (trimmed.includes("?") || trimmed.includes("#")) return null;
		const segments = trimmed.split("/");
		if (segments.some((seg) => seg === "..")) return null;
		const basePath = stripWebSearchSuffix(trimmed);
		return `${basePath}/v1/web-search`;
	}

	return null;
}

function clampLimit(raw: unknown): number {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return Math.max(
			WEB_SEARCH_MIN_LIMIT,
			Math.min(WEB_SEARCH_MAX_LIMIT, Math.floor(raw)),
		);
	}
	return WEB_SEARCH_DEFAULT_LIMIT;
}

function normalizeSearchResults(
	rawList: unknown,
	limit: number,
): NormalizedSearchItem[] {
	if (!Array.isArray(rawList)) return [];
	return rawList
		.slice(0, limit)
		.filter(
			(item): item is Record<string, unknown> =>
				Boolean(item) && typeof item === "object",
		)
		.map((item) => {
			const title = typeof item.title === "string" ? item.title.trim() : "";
			const url = typeof item.url === "string" ? item.url.trim() : "";
			const snippetSource =
				typeof item.snippet === "string"
					? item.snippet
					: typeof item.description === "string"
						? item.description
						: typeof item.content === "string"
							? item.content
							: "";
			const snippet = snippetSource.trim();
			return {
				title,
				url,
				...(snippet ? { snippet } : {}),
			};
		})
		.filter(
			(item) =>
				item.title.length > 0 || item.url.length > 0 || Boolean(item.snippet),
		);
}

function formatSuccessBody(
	query: string,
	body: unknown,
	limit: number,
): string {
	if (body && typeof body === "object" && !Array.isArray(body)) {
		const rec = body as Record<string, unknown>;
		const answerRaw =
			typeof rec.answer === "string"
				? rec.answer
				: typeof rec.summary === "string"
					? rec.summary
					: "";
		const answer = answerRaw.trim();
		const rawList = Array.isArray(rec.results)
			? rec.results
			: Array.isArray(rec.items)
				? rec.items
				: [];
		const results = normalizeSearchResults(rawList, limit);
		const payload: {
			query: string;
			answer?: string;
			results: NormalizedSearchItem[];
		} = {
			query,
			...(answer ? { answer } : {}),
			results,
		};
		return JSON.stringify(payload, null, 2);
	}
	return JSON.stringify(
		{
			query,
			answer: typeof body === "string" ? body.trim() : String(body ?? ""),
			results: [],
		},
		null,
		2,
	);
}

export function makeWebSearchExecutor(
	deps: MakeWebSearchExecutorDeps,
): ToolExecutorPort {
	const effectiveTimeoutMs =
		typeof deps.timeoutMs === "number" &&
		Number.isFinite(deps.timeoutMs) &&
		deps.timeoutMs > 0
			? deps.timeoutMs
			: WEB_SEARCH_DEFAULT_TIMEOUT_MS;

	return {
		specs: () => [webSearchToolSpec],
		execute: async (
			call: ToolCall,
			opts?: { signal?: AbortSignal; requestId?: string },
		): Promise<ToolExecutionResult> => {
			if (call.name !== WEB_SEARCH_TOOL_NAME) {
				return {
					output: `web_search failed (unsupported tool: ${call.name})`,
					isError: true,
				};
			}

			const args =
				call.args && typeof call.args === "object"
					? (call.args as Record<string, unknown>)
					: {};
			const query = typeof args.query === "string" ? args.query.trim() : "";
			if (!query) {
				return { output: "query is required", isError: true };
			}
			const limit = clampLimit(args.limit);

			const config = deps.getConfig();
			const endpoint = resolveWebSearchEndpoint(config?.baseUrl);
			if (!endpoint) {
				return {
					output: "web_search failed (missing or invalid gateway baseUrl)",
					isError: true,
				};
			}

			const fetcher = deps.fetchImpl ?? globalThis.fetch;
			if (typeof fetcher !== "function") {
				return {
					output: "web_search failed (fetch unavailable)",
					isError: true,
				};
			}

			if (opts?.signal?.aborted) {
				return { output: "web_search failed (cancelled)", isError: true };
			}

			const controller = new AbortController();
			let timedOut = false;
			const onOuterAbort = () => controller.abort();
			opts?.signal?.addEventListener("abort", onOuterAbort, { once: true });
			const timer = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, effectiveTimeoutMs);

			try {
				const url = `${endpoint}?q=${encodeURIComponent(query)}&limit=${limit}`;
				const headers: Record<string, string> = {
					Accept: "application/json",
				};
				const apiKey =
					typeof config?.apiKey === "string" ? config.apiKey.trim() : "";
				if (apiKey) {
					headers.Authorization = `Bearer ${apiKey}`;
				}

				const res = await fetcher(url, {
					method: "GET",
					headers,
					signal: controller.signal,
				});

				if (!res.ok) {
					let detail = "";
					try {
						const text = (await res.text()).replace(/\s+/g, " ").trim();
						if (text) detail = text.slice(0, 200);
					} catch {
						// ignore body read error
					}
					return {
						output: `web_search failed (HTTP ${res.status}${detail ? `: ${detail}` : ""})`,
						isError: true,
					};
				}

				const contentType = res.headers.get("content-type") ?? "";
				let parsedBody: unknown;
				if (contentType.includes("application/json")) {
					parsedBody = await res.json();
				} else {
					const text = await res.text();
					try {
						parsedBody = JSON.parse(text);
					} catch {
						parsedBody = text;
					}
				}

				return {
					output: formatSuccessBody(query, parsedBody, limit),
					isError: false,
				};
			} catch (err: unknown) {
				if (timedOut) {
					return {
						output: `web_search failed (timeout after ${effectiveTimeoutMs}ms)`,
						isError: true,
					};
				}
				if (opts?.signal?.aborted) {
					return { output: "web_search failed (cancelled)", isError: true };
				}
				const message = err instanceof Error ? err.message : String(err);
				return {
					output: `web_search failed (${message || "network error"})`,
					isError: true,
				};
			} finally {
				clearTimeout(timer);
				opts?.signal?.removeEventListener("abort", onOuterAbort);
			}
		},
	};
}
