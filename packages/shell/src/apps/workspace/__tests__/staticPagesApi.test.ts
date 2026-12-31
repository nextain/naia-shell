import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_STATIC_PAGE_QUOTA_BYTES,
	StaticPagesApiError,
	deleteStaticPage,
	deployStaticPage,
	encodeBytesToBase64,
	formatStaticPageBytes,
	formatStaticPageLimit,
	listStaticPages,
	resolveStaticPageQuotaBytes,
	suggestPageSlug,
	updateStaticPage,
	type StaticPageItem,
	type StaticPagesListResponse,
} from "../staticPagesApi";

function makeJsonResponse(status: number, body: unknown): Response {
	if (status === 204) {
		return new Response(null, { status: 204 });
	}
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const SAMPLE_PAGE: StaticPageItem = {
	page_slug: "class-board",
	title: "수업 게시판",
	visibility: "private",
	entry_file: "index.html",
	total_bytes: 1024,
	file_count: 2,
	public_url: "https://p.naia.land/tester/class-board",
	private_url: "https://p.naia.land/tester/class-board?token=secret-tok",
	updated_at: "2026-12-01T02:00:00Z",
};

const SAMPLE_LIST: StaticPagesListResponse = {
	pages: [SAMPLE_PAGE],
	used_bytes: 1024,
	quota_bytes: 20 * 1024 * 1024,
	page_count: 1,
	max_pages: 20,
	user_slug: "tester",
	base_url: "https://p.naia.land",
};

describe("staticPagesApi helpers", () => {
	it("suggestPageSlug extracts folder or file stem and normalizes safely", () => {
		expect(suggestPageSlug("pages/class-board/index.html")).toBe("class-board");
		expect(suggestPageSlug("pages/report.html")).toBe("report");
		expect(suggestPageSlug("pages/My App_2026/")).toBe("my-app-2026");
		expect(suggestPageSlug("1")).toBe("1");
		expect(suggestPageSlug("pages/수업 자료 (1).html")).toBe("sueop-jaryo-1");
		expect(suggestPageSlug("pages/한글만.html")).toBe("hangeulman");
		expect(suggestPageSlug("pages/목포_보물찾기.html")).toBe("mokpo-bomulchatgi");
		expect(suggestPageSlug("")).toBe("page");
		expect(suggestPageSlug("pages/index.html")).toBe("page");
	});

	it("encodeBytesToBase64 encodes ASCII and UTF-8 bytes accurately", () => {
		const ascii = new TextEncoder().encode("<h1>Hello</h1>");
		expect(encodeBytesToBase64(ascii)).toBe("PGgxPkhlbGxvPC9oMT4=");

		const utf8 = new TextEncoder().encode("안녕");
		expect(encodeBytesToBase64(utf8)).toBe("7JWI64WV");

		expect(encodeBytesToBase64(new Uint8Array())).toBe("");
	});

	it("uses 20 MiB (20971520 bytes) default quota and honors valid explicit overrides", () => {
		expect(DEFAULT_STATIC_PAGE_QUOTA_BYTES).toBe(20971520);
		expect(resolveStaticPageQuotaBytes(undefined)).toBe(20971520);
		expect(resolveStaticPageQuotaBytes(null)).toBe(20971520);
		expect(resolveStaticPageQuotaBytes(Number.NaN)).toBe(20971520);
		expect(resolveStaticPageQuotaBytes(-1)).toBe(20971520);
		expect(resolveStaticPageQuotaBytes(10 * 1024 * 1024)).toBe(10485760);
		expect(resolveStaticPageQuotaBytes(5 * 1024 * 1024)).toBe(5242880);
		expect(resolveStaticPageQuotaBytes(0)).toBe(0);
	});

	it("formats storage sizes and quota limits consistently", () => {
		expect(formatStaticPageBytes(512)).toBe("512 B");
		expect(formatStaticPageBytes(1536)).toBe("1.5 KB");
		expect(formatStaticPageBytes(20 * 1024 * 1024)).toBe("20.00 MB");
		expect(formatStaticPageBytes(10 * 1024 * 1024)).toBe("10.00 MB");

		expect(formatStaticPageLimit(20 * 1024 * 1024)).toBe("20MB");
		expect(formatStaticPageLimit(10 * 1024 * 1024)).toBe("10MB");
		expect(formatStaticPageLimit(5 * 1024 * 1024)).toBe("5MB");
		expect(formatStaticPageLimit(1.5 * 1024 * 1024)).toBe("1.50 MB");
		expect(formatStaticPageLimit(512 * 1024)).toBe("512.0 KB");
		expect(formatStaticPageLimit(0)).toBe("0 B");
	});
});

describe("staticPagesApi client", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("listStaticPages calls GET /v1/pages with Bearer token", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(200, SAMPLE_LIST),
		);

		const result = await listStaticPages({
			gatewayUrl: "https://gw.example.test/",
			apiKey: "gw-test-token-12345",
			fetchImpl,
		});

		expect(result).toEqual(SAMPLE_LIST);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://gw.example.test/v1/pages");
		expect(init?.method).toBe("GET");
		expect((init?.headers as Record<string, string>).Authorization).toBe(
			"Bearer gw-test-token-12345",
		);
	});

	it("deployStaticPage calls POST /v1/pages/deploy with JSON payload", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(200, SAMPLE_PAGE),
		);

		const payload = {
			page_slug: "class-board",
			title: "수업 게시판",
			visibility: "private" as const,
			files: [{ path: "index.html", content_base64: "PGgxPkhpPC9oMT4=" }],
		};

		const result = await deployStaticPage(payload, {
			gatewayUrl: "https://gw.example.test",
			apiKey: "gw-test-token-12345",
			fetchImpl,
		});

		expect(result).toEqual(SAMPLE_PAGE);
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://gw.example.test/v1/pages/deploy");
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toEqual(payload);
	});

	it("updateStaticPage calls PATCH /v1/pages/{page_slug}", async () => {
		const updated: StaticPageItem = { ...SAMPLE_PAGE, visibility: "public" };
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(200, updated),
		);

		const result = await updateStaticPage(
			"class-board",
			{ visibility: "public" },
			{
				gatewayUrl: "https://gw.example.test",
				apiKey: "gw-test-token-12345",
				fetchImpl,
			},
		);

		expect(result.visibility).toBe("public");
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://gw.example.test/v1/pages/class-board");
		expect(init?.method).toBe("PATCH");
		expect(JSON.parse(String(init?.body))).toEqual({ visibility: "public" });
	});

	it("deleteStaticPage calls DELETE /v1/pages/{page_slug} and handles 204", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(204, null),
		);

		await expect(
			deleteStaticPage("class-board", {
				gatewayUrl: "https://gw.example.test",
				apiKey: "gw-test-token-12345",
				fetchImpl,
			}),
		).resolves.toBeUndefined();

		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://gw.example.test/v1/pages/class-board");
		expect(init?.method).toBe("DELETE");
	});

	it("maps 413, 400, 401, and 422 errors to user-friendly Korean messages", async () => {
		const cases: Array<{
			status: number;
			detail: string;
			expectedSubstring: string;
		}> = [
			{
				status: 413,
				detail: "payload too large",
				expectedSubstring: "20MB",
			},
			{
				status: 400,
				detail: "max_pages limit 20 exceeded",
				expectedSubstring: "파일",
			},
			{
				status: 401,
				detail: "unauthorized",
				expectedSubstring: "로그인",
			},
			{
				status: 422,
				detail: "invalid slug",
				expectedSubstring: "페이지 주소",
			},
		];

		for (const c of cases) {
			const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
				makeJsonResponse(c.status, { detail: c.detail }),
			);

			let caught: unknown;
			try {
				await deployStaticPage(
					{
						page_slug: "demo",
						files: [{ path: "index.html", content_base64: "PGgxPjE8L2gxPg==" }],
					},
					{
						gatewayUrl: "https://gw.example.test",
						apiKey: "gw-test-token-12345",
						fetchImpl,
					},
				);
			} catch (err) {
				caught = err;
			}

			expect(caught).toBeInstanceOf(StaticPagesApiError);
			const apiErr = caught as StaticPagesApiError;
			expect(apiErr.status).toBe(c.status);
			expect(apiErr.message).toContain(c.expectedSubstring);
		}
	});

	it("uses explicit quotaBytes option and prefers server 413 quota_bytes", async () => {
		const fetchWithCallerOption = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(413, { detail: "quota exceeded" }),
		);
		await expect(
			deployStaticPage(
				{
					page_slug: "demo",
					files: [{ path: "index.html", content_base64: "PGgxPjE8L2gxPg==" }],
				},
				{
					gatewayUrl: "https://gw.example.test",
					apiKey: "gw-test-token-12345",
					fetchImpl: fetchWithCallerOption,
					quotaBytes: 10 * 1024 * 1024,
				},
			),
		).rejects.toMatchObject({
			status: 413,
			quotaBytes: 10 * 1024 * 1024,
			message: "페이지 전체 용량 한도 10MB를 초과했습니다.",
		});

		const fetchWithServerQuota = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(413, {
				detail: "quota exceeded",
				quota_bytes: 12 * 1024 * 1024,
			}),
		);
		await expect(
			deployStaticPage(
				{
					page_slug: "demo",
					files: [{ path: "index.html", content_base64: "PGgxPjE8L2gxPg==" }],
				},
				{
					gatewayUrl: "https://gw.example.test",
					apiKey: "gw-test-token-12345",
					fetchImpl: fetchWithServerQuota,
					quotaBytes: 10 * 1024 * 1024,
				},
			),
		).rejects.toMatchObject({
			status: 413,
			quotaBytes: 12 * 1024 * 1024,
			message: "페이지 전체 용량 한도 12MB를 초과했습니다.",
		});

		const fetchWithZeroQuota = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(413, {
				detail: "quota exceeded",
				quota_bytes: 0,
			}),
		);
		await expect(
			deployStaticPage(
				{
					page_slug: "demo",
					files: [{ path: "index.html", content_base64: "PGgxPjE8L2gxPg==" }],
				},
				{
					gatewayUrl: "https://gw.example.test",
					apiKey: "gw-test-token-12345",
					fetchImpl: fetchWithZeroQuota,
				},
			),
		).rejects.toMatchObject({
			status: 413,
			quotaBytes: 0,
			message: "페이지 전체 용량 한도 0 B를 초과했습니다.",
		});
	});
});
