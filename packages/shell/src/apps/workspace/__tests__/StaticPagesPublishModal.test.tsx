// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { setLocale } from "../../../lib/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaticPagesPublishModal } from "../StaticPagesPublishModal";
import type {
	StaticPageItem,
	StaticPagesListResponse,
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

function makeListResponse(
	pages: StaticPageItem[],
	quotaBytes = 20 * 1024 * 1024,
): StaticPagesListResponse {
	return {
		pages,
		used_bytes: pages.reduce((acc, p) => acc + p.total_bytes, 0),
		quota_bytes: quotaBytes,
		page_count: pages.length,
		max_pages: 20,
		user_slug: "alice",
		base_url: "https://p.naia.land",
	};
}

describe("StaticPagesPublishModal", () => {
	let clipboardWriteText: ReturnType<typeof vi.fn>;

	beforeEach(async () => {
		await setLocale("ko");
		clipboardWriteText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: clipboardWriteText },
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("deploys a single HTML file, shows share link, and copies link", async () => {
		const pages: StaticPageItem[] = [];
		const deployed: StaticPageItem = {
			page_slug: "demo",
			title: "데모 페이지",
			visibility: "private",
			entry_file: "demo.html",
			total_bytes: 20,
			file_count: 1,
			public_url: "https://p.naia.land/alice/demo",
			private_url: "https://p.naia.land/alice/demo?token=abc",
			updated_at: "2026-12-01T02:10:00Z",
		};

		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse(pages));
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				const body = JSON.parse(String(init.body));
				expect(body.page_slug).toBe("demo");
				expect(body.visibility).toBe("private");
				expect(body.files).toHaveLength(1);
				expect(body.files[0].path).toBe("demo.html");
				pages.push(deployed);
				return makeJsonResponse(200, deployed);
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		const readDeployFiles = vi.fn().mockResolvedValue([
			{ path: "demo.html", bytes: new TextEncoder().encode("<h1>Demo</h1>") },
		]);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/demo.html"
				readDeployFiles={readDeployFiles}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		const slugInput = await screen.findByTestId("static-pages-slug-input");
		expect((slugInput as HTMLInputElement).value).toBe("demo");
		expect(screen.getByText(/p\.naia\.land\/alice\/demo/)).toBeTruthy();

		fireEvent.change(screen.getByTestId("static-pages-title-input"), {
			target: { value: "데모 페이지" },
		});
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		await waitFor(() => {
			expect(screen.getByRole("link").getAttribute("href")).toBe("https://p.naia.land/alice/demo?token=abc");
			expect(screen.queryByText(/token=abc/)).toBeNull();
		});
		expect(readDeployFiles).toHaveBeenCalledWith("pages/demo.html");

		fireEvent.click(screen.getByTestId("static-pages-copy-deployed-link"));
		await waitFor(() => {
			expect(clipboardWriteText).toHaveBeenCalledWith(
				"https://p.naia.land/alice/demo?token=abc",
			);
		});
	});

	it("deploys multiple files from a folder with public visibility", async () => {
		const pages: StaticPageItem[] = [];
		const deployed: StaticPageItem = {
			page_slug: "my-app",
			title: "내 앱",
			visibility: "public",
			entry_file: "index.html",
			total_bytes: 512,
			file_count: 2,
			public_url: "https://p.naia.land/alice/my-app",
			private_url: "https://p.naia.land/alice/my-app?token=xyz",
			updated_at: "2026-12-01T02:11:00Z",
		};

		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse(pages));
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				const body = JSON.parse(String(init.body));
				expect(body.page_slug).toBe("my-app");
				expect(body.visibility).toBe("public");
				expect(body.files).toHaveLength(2);
				pages.push(deployed);
				return makeJsonResponse(200, deployed);
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		const readDeployFiles = vi.fn().mockResolvedValue([
			{ path: "index.html", bytes: new TextEncoder().encode("<h1>App</h1>") },
			{ path: "style.css", bytes: new TextEncoder().encode("body{color:#000}") },
		]);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/my-app"
				readDeployFiles={readDeployFiles}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		await screen.findByTestId("static-pages-slug-input");
		await waitFor(() => {
			expect(
				(screen.getByTestId("static-pages-deploy-button") as HTMLButtonElement)
					.disabled,
			).toBe(false);
		});
		fireEvent.click(screen.getByTestId("static-pages-visibility-public"));
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		await waitFor(() => {
			expect(screen.getByRole("link").getAttribute("href")).toBe("https://p.naia.land/alice/my-app");
		});
	});

	it("toggles visibility, copies link, and deletes an existing page", async () => {
		let pages: StaticPageItem[] = [
			{
				page_slug: "class-board",
				title: "수업 게시판",
				visibility: "private",
				entry_file: "index.html",
				total_bytes: 2048,
				file_count: 3,
				public_url: "https://p.naia.land/alice/class-board",
				private_url: "https://p.naia.land/alice/class-board?token=tok1",
				updated_at: "2026-12-01T02:12:00Z",
			},
		];

		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse(pages));
			}
			if (url.endsWith("/v1/pages/class-board") && init?.method === "PATCH") {
				const body = JSON.parse(String(init.body));
				pages = pages.map((p) =>
					p.page_slug === "class-board"
						? { ...p, visibility: body.visibility }
						: p,
				);
				return makeJsonResponse(200, pages[0]);
			}
			if (url.endsWith("/v1/pages/class-board") && init?.method === "DELETE") {
				pages = pages.filter((p) => p.page_slug !== "class-board");
				return makeJsonResponse(204, null);
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		expect(screen.queryByTestId("static-pages-slug-input")).toBeNull();
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
		const toggleBtn = await screen.findByTestId(
			"static-pages-toggle-class-board",
		);
		confirm.mockReturnValueOnce(false);
		expect(screen.getByTestId("static-pages-quota-text").textContent).not.toContain("20개");
		fireEvent.click(toggleBtn);
		expect(confirm).toHaveBeenCalledTimes(1);
		fireEvent.click(toggleBtn);

		await waitFor(() => {
			expect(
				screen.getByTestId("static-pages-visibility-badge-class-board")
					.textContent,
			).toContain("전체 공개");
		});

		fireEvent.click(screen.getByTestId("static-pages-copy-class-board"));
		await waitFor(() => {
			expect(clipboardWriteText).toHaveBeenCalledWith(
				"https://p.naia.land/alice/class-board",
			);
		});

		fireEvent.click(screen.getByTestId("static-pages-delete-class-board"));
		await waitFor(() => {
			expect(
				screen.queryByTestId("static-pages-item-class-board"),
			).toBeNull();
		});
	});

	it("shows Korean quota exceeded error when deploy returns 413", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse([]));
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/big.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "big.html", bytes: new Uint8Array([1, 2, 3]) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		const deployBtn = await screen.findByTestId("static-pages-deploy-button");
		await waitFor(() => {
			expect((deployBtn as HTMLButtonElement).disabled).toBe(false);
		});
		fireEvent.click(deployBtn);

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("20MB");
		expect(alert.textContent).not.toContain("5MB");
		expect(alert.textContent).not.toContain("512KB");
	});

	it("displays 20.00 MB default quota and falls back to 20.00 MB when omitted", async () => {
		const fetchWithDefault = vi.fn<typeof fetch>().mockImplementation(async (input) => {
			if (String(input).endsWith("/v1/pages")) {
				return makeJsonResponse(200, makeListResponse([]));
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchWithDefault}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
				"0 B / 20.00 MB",
			);
		});

		cleanup();

		const fetchWithoutQuota = vi.fn<typeof fetch>().mockImplementation(async (input) => {
			if (String(input).endsWith("/v1/pages")) {
				return makeJsonResponse(200, {
					pages: [],
					used_bytes: 1024,
					page_count: 0,
					max_pages: 20,
					user_slug: "alice",
					base_url: "https://p.naia.land",
				});
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchWithoutQuota}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
				"1.0 KB / 20.00 MB",
			);
		});
	});

	it("follows explicit custom server quota_bytes in My Pages, client validation, and 413 messages", async () => {
		const customQuota = 10 * 1024 * 1024;
		const usedPage: StaticPageItem = {
			page_slug: "custom-app",
			title: "커스텀",
			visibility: "private",
			entry_file: "index.html",
			total_bytes: 9 * 1024 * 1024,
			file_count: 1,
			public_url: "https://p.naia.land/alice/custom-app",
			private_url: "https://p.naia.land/alice/custom-app?token=t",
			updated_at: "2026-12-21T00:00:00Z",
		};
		const fetchManage = vi.fn<typeof fetch>().mockResolvedValue(
			makeJsonResponse(200, makeListResponse([usedPage], customQuota)),
		);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchManage}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
				"9.00 MB / 10.00 MB",
			);
			expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
				"90",
			);
		});

		cleanup();

		// Client-side preflight enforces custom server quota without posting
		let deployCalled = false;
		const fetchPreflight = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse([], customQuota));
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				deployCalled = true;
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/over-custom.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "over-custom.html", bytes: new Uint8Array(customQuota + 1) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchPreflight}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-url-preview")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		const preflightAlert = await screen.findByRole("alert");
		expect(preflightAlert.textContent).toContain("10MB");
		expect(preflightAlert.textContent).not.toContain("20MB");
		expect(deployCalled).toBe(false);

		cleanup();

		// Server 413 in English locale uses loaded custom quota_bytes
		await setLocale("en");
		const fetch413 = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse([usedPage], customQuota));
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/hit-413.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "hit-413.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetch413}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-url-preview")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		const enAlert = await screen.findByRole("alert");
		expect(enAlert.textContent).toBe(
			"Your published pages exceed the 10MB storage limit.",
		);

		cleanup();

		// Live quota_bytes in 413 body overrides cached list quota_bytes
		await setLocale("ko");
		const fetchLive413 = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(200, makeListResponse([], 20 * 1024 * 1024));
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				return makeJsonResponse(413, {
					detail: "quota exceeded",
					quota_bytes: 12 * 1024 * 1024,
				});
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/live-413.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "live-413.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchLive413}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-url-preview")).toBeTruthy();
		});
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		const liveAlert = await screen.findByRole("alert");
		expect(liveAlert.textContent).toContain("12MB");
		expect(liveAlert.textContent).not.toContain("20MB");
	});

	it("gates publish button and keyboard action while list quota is loading and then reports server 10MB on 413", async () => {
		let resolveList!: (response: Response) => void;
		let deployCalls = 0;
		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return new Promise<Response>((resolve) => {
					resolveList = resolve;
				});
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				deployCalls += 1;
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		const readDeployFiles = vi.fn().mockResolvedValue([
			{ path: "slow.html", bytes: new Uint8Array(1024) },
		]);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/slow.html"
				readDeployFiles={readDeployFiles}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		const deployBtn = screen.getByTestId(
			"static-pages-deploy-button",
		) as HTMLButtonElement;
		expect(deployBtn.disabled).toBe(true);
		expect(deployBtn.getAttribute("aria-busy")).toBe("true");
		expect(screen.getByTestId("static-pages-loading-status")).toBeTruthy();

		// Early click and keyboard activation must not trigger deploy while loadingList
		fireEvent.click(deployBtn);
		fireEvent.keyDown(deployBtn, { key: "Enter" });
		fireEvent.keyDown(deployBtn, { key: " " });
		expect(readDeployFiles).not.toHaveBeenCalled();
		expect(deployCalls).toBe(0);

		resolveList(makeJsonResponse(200, makeListResponse([], 10 * 1024 * 1024)));

		await waitFor(() => {
			expect(deployBtn.disabled).toBe(false);
		});
		expect(screen.queryByTestId("static-pages-loading-status")).toBeNull();

		fireEvent.click(deployBtn);
		const alert = await screen.findByRole("alert");
		expect(deployCalls).toBe(1);
		expect(alert.textContent).toContain("10MB");
		expect(alert.textContent).not.toContain("20MB");
	});

	it("avoids false 20MB numeric fallback while loading and on transient GET /v1/pages errors", async () => {
		let resolveManageList!: (response: Response) => void;
		const fetchManageSlow = vi.fn<typeof fetch>().mockImplementation(() => {
			return new Promise<Response>((resolve) => {
				resolveManageList = resolve;
			});
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchManageSlow}
			/>,
		);

		expect(screen.getByTestId("static-pages-quota-text").textContent).not.toContain(
			"20.00 MB",
		);
		expect(screen.queryByRole("progressbar")).toBeNull();

		resolveManageList(makeJsonResponse(500, { detail: "temporary outage" }));

		await screen.findByRole("alert");
		expect(screen.getByTestId("static-pages-quota-text").textContent).toBe("—");
		expect(screen.queryByRole("progressbar")).toBeNull();
		expect(screen.queryByText("아직 배포된 페이지가 없습니다.")).toBeNull();

		cleanup();

		// Publish mode after transient GET 500: no client 20MB preflight and no fake 20MB on 413 without quota_bytes
		let deployCalls = 0;
		const fetchUnknown413 = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(500, { detail: "temporary outage" });
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				deployCalls += 1;
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/transient.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "transient.html", bytes: new Uint8Array(21 * 1024 * 1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchUnknown413}
			/>,
		);

		const deployBtn = screen.getByTestId(
			"static-pages-deploy-button",
		) as HTMLButtonElement;
		await screen.findByRole("alert");
		await waitFor(() => {
			expect(deployBtn.disabled).toBe(false);
		});
		fireEvent.click(deployBtn);

		await waitFor(() => {
			expect(deployCalls).toBe(1);
			expect(screen.getByRole("alert").textContent).toBe(
				"페이지 전체 용량 한도를 초과했습니다.",
			);
		});
		expect(screen.getByRole("alert").textContent).not.toContain("20MB");

		cleanup();

		// English locale non-numeric message when actual quota is unknown, vs explicit server quota_bytes on 413
		await setLocale("en");
		const fetchServerAmountOn413 = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(503, { detail: "busy" });
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				return makeJsonResponse(413, {
					detail: "quota exceeded",
					quota_bytes: 10 * 1024 * 1024,
				});
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/transient-en.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "transient-en.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchServerAmountOn413}
			/>,
		);

		await screen.findByRole("alert");
		const enBtn = screen.getByTestId("static-pages-deploy-button") as HTMLButtonElement;
		await waitFor(() => {
			expect(enBtn.disabled).toBe(false);
		});
		fireEvent.click(enBtn);
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 10MB storage limit.",
			);
		});
	});

	it("preserves previously known server limit when a subsequent refresh fails transiently", async () => {
		let listCall = 0;
		const existing: StaticPageItem = {
			page_slug: "keep",
			title: "Keep",
			visibility: "private",
			entry_file: "keep.html",
			total_bytes: 1024,
			file_count: 1,
			public_url: "https://p.naia.land/alice/keep",
			private_url: "https://p.naia.land/alice/keep?token=k",
			updated_at: "2026-12-21T00:00:00Z",
		};
		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				listCall += 1;
				if (listCall === 1) {
					return makeJsonResponse(200, makeListResponse([existing], 10 * 1024 * 1024));
				}
				return makeJsonResponse(500, { detail: "refresh failed" });
			}
			if (url.endsWith("/v1/pages/keep") && init?.method === "DELETE") {
				return makeJsonResponse(204, null);
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		vi.spyOn(window, "confirm").mockReturnValue(true);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
				"1.0 KB / 10.00 MB",
			);
		});

		fireEvent.click(screen.getByTestId("static-pages-delete-keep"));

		await waitFor(() => {
			expect(listCall).toBe(2);
			expect(screen.getByRole("alert")).toBeTruthy();
		});
		expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
			"1.0 KB / 10.00 MB",
		);
	});

	it("discards stale list responses when workspace or modal session changes", async () => {
		const resolvers: Array<(res: Response) => void> = [];
		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => {
			return new Promise<Response>((resolve) => {
				resolvers.push(resolve);
			});
		});

		const { rerender } = render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw-a.example.test"
				apiKey="token-a"
				fetchImpl={fetchImpl}
			/>,
		);

		expect(resolvers).toHaveLength(1);

		// Switch workspace while request A is still in flight
		rerender(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw-b.example.test"
				apiKey="token-b"
				fetchImpl={fetchImpl}
			/>,
		);

		expect(resolvers).toHaveLength(2);

		// Workspace B resolves first with 15 MiB
		resolvers[1](makeJsonResponse(200, makeListResponse([], 15 * 1024 * 1024)));
		await waitFor(() => {
			expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
				"0 B / 15.00 MB",
			);
		});

		// Stale workspace A resolves later with 10 MiB — must be ignored
		resolvers[0](makeJsonResponse(200, makeListResponse([], 10 * 1024 * 1024)));
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
			"0 B / 15.00 MB",
		);

		// Close and reopen modal — stale previous session response must not clear loadingList or leak data
		rerender(
			<StaticPagesPublishModal
				open={false}
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw-b.example.test"
				apiKey="token-b"
				fetchImpl={fetchImpl}
			/>,
		);
		rerender(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				manageOnly
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw-b.example.test"
				apiKey="token-b"
				fetchImpl={fetchImpl}
			/>,
		);

		expect(resolvers).toHaveLength(3);
		expect(screen.getByTestId("static-pages-quota-text").textContent).not.toContain(
			"15.00 MB",
		);
		resolvers[2](makeJsonResponse(200, makeListResponse([], 20 * 1024 * 1024)));
		await waitFor(() => {
			expect(screen.getByTestId("static-pages-quota-text").textContent).toBe(
				"0 B / 20.00 MB",
			);
		});
	});

	it("remembers positive 413 quota across retries and preflight after GET 500, and accepts newer authoritative limits", async () => {
		await setLocale("en");
		const tenMiB = 10 * 1024 * 1024;
		const twelveMiB = 12 * 1024 * 1024;
		let deployCall = 0;
		let fileBytes = new Uint8Array(1024);

		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(500, { detail: "temporary outage" });
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				deployCall += 1;
				if (deployCall === 1) {
					return makeJsonResponse(413, {
						detail: "quota exceeded",
						quota_bytes: tenMiB,
					});
				}
				if (deployCall === 2) {
					return makeJsonResponse(413, { detail: "quota exceeded" });
				}
				if (deployCall === 3) {
					return makeJsonResponse(413, {
						detail: "quota exceeded",
						quota_bytes: twelveMiB,
					});
				}
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		const readDeployFiles = vi.fn().mockImplementation(async () => [
			{ path: "retry.html", bytes: fileBytes },
		]);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/retry.html"
				readDeployFiles={readDeployFiles}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-retry"
				fetchImpl={fetchImpl}
			/>,
		);

		await screen.findByRole("alert");
		const deployBtn = screen.getByTestId(
			"static-pages-deploy-button",
		) as HTMLButtonElement;
		await waitFor(() => expect(deployBtn.disabled).toBe(false));

		// Attempt 1: 413 with 10 MiB quota_bytes
		fireEvent.click(deployBtn);
		await waitFor(() => {
			expect(deployCall).toBe(1);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 10MB storage limit.",
			);
		});

		// Attempt 2: retry small file, 413 omits quota_bytes -> remembers 10MB
		fireEvent.click(deployBtn);
		await waitFor(() => {
			expect(deployCall).toBe(2);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 10MB storage limit.",
			);
		});

		// Attempt 3: oversized payload (> 10 MiB) is rejected in preflight without POST
		fileBytes = new Uint8Array(tenMiB + 1);
		await waitFor(() => expect(deployBtn.disabled).toBe(false));
		fireEvent.click(deployBtn);
		await waitFor(() => {
			expect(readDeployFiles).toHaveBeenCalledTimes(3);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 10MB storage limit.",
			);
		});
		expect(deployCall).toBe(2);

		// Attempt 4: payload <= 10 MiB returns new authoritative 12 MiB limit
		fileBytes = new Uint8Array(1024);
		await waitFor(() => expect(deployBtn.disabled).toBe(false));
		fireEvent.click(deployBtn);
		await waitFor(() => {
			expect(deployCall).toBe(3);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 12MB storage limit.",
			);
		});

		// Attempt 5: retry 413 omitting quota_bytes keeps updated 12MB
		await waitFor(() => expect(deployBtn.disabled).toBe(false));
		fireEvent.click(deployBtn);
		await waitFor(() => {
			expect(deployCall).toBe(4);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 12MB storage limit.",
			);
		});

		// Attempt 6: 11 MiB passes updated 12 MiB preflight; 12 MiB + 1 is blocked
		fileBytes = new Uint8Array(twelveMiB + 1);
		await waitFor(() => expect(deployBtn.disabled).toBe(false));
		fireEvent.click(deployBtn);
		await waitFor(() => {
			expect(readDeployFiles).toHaveBeenCalledTimes(6);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 12MB storage limit.",
			);
		});
		expect(deployCall).toBe(4);
	});

	it("does not remember non-positive 413 quota or leak remembered 413 quota across users or modal sessions", async () => {
		await setLocale("en");
		const tenMiB = 10 * 1024 * 1024;

		// Part 1: 413 with quota_bytes: 0 is not remembered as a positive limit
		let zeroDeployCall = 0;
		const fetchZero = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(500, { detail: "outage" });
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				zeroDeployCall += 1;
				if (zeroDeployCall === 1) {
					return makeJsonResponse(413, { detail: "quota exceeded", quota_bytes: 0 });
				}
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/zero.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "zero.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-user-zero"
				fetchImpl={fetchZero}
			/>,
		);

		await screen.findByRole("alert");
		const zeroBtn = screen.getByTestId("static-pages-deploy-button") as HTMLButtonElement;
		await waitFor(() => expect(zeroBtn.disabled).toBe(false));
		fireEvent.click(zeroBtn);
		await waitFor(() => {
			expect(zeroDeployCall).toBe(1);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 0 B storage limit.",
			);
		});
		await waitFor(() => expect(zeroBtn.disabled).toBe(false));
		fireEvent.click(zeroBtn);
		await waitFor(() => {
			expect(zeroDeployCall).toBe(2);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the storage limit.",
			);
		});

		cleanup();

		// Part 2: 413 10MB does not leak across user switch or close/reopen
		const deployCountByUser = new Map<string, number>();
		const fetchMultiUser = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
			const url = String(input);
			const auth = (init?.headers as Record<string, string>)?.Authorization ?? "";
			if (url.endsWith("/v1/pages") && init?.method === "GET") {
				return makeJsonResponse(500, { detail: "outage" });
			}
			if (url.endsWith("/v1/pages/deploy") && init?.method === "POST") {
				const count = (deployCountByUser.get(auth) ?? 0) + 1;
				deployCountByUser.set(auth, count);
				if (auth === "Bearer user-a" && count === 1) {
					return makeJsonResponse(413, {
						detail: "quota exceeded",
						quota_bytes: tenMiB,
					});
				}
				return makeJsonResponse(413, { detail: "quota exceeded" });
			}
			return makeJsonResponse(404, { detail: "not found" });
		});

		const { rerender } = render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/shared.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "shared.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="user-a"
				fetchImpl={fetchMultiUser}
			/>,
		);

		await screen.findByRole("alert");
		let btn = screen.getByTestId("static-pages-deploy-button") as HTMLButtonElement;
		await waitFor(() => expect(btn.disabled).toBe(false));
		fireEvent.click(btn);
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the 10MB storage limit.",
			);
		});

		// Switch to user-b: must not inherit user-a's 10MB
		rerender(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/shared.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "shared.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="user-b"
				fetchImpl={fetchMultiUser}
			/>,
		);

		await screen.findByRole("alert");
		btn = screen.getByTestId("static-pages-deploy-button") as HTMLButtonElement;
		await waitFor(() => expect(btn.disabled).toBe(false));
		fireEvent.click(btn);
		await waitFor(() => {
			expect(deployCountByUser.get("Bearer user-b")).toBe(1);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the storage limit.",
			);
		});

		// Close and reopen for user-a: must not retain previous modal session's 10MB
		rerender(
			<StaticPagesPublishModal
				open={false}
				onClose={vi.fn()}
				initialSourcePath="pages/shared.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "shared.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="user-a"
				fetchImpl={fetchMultiUser}
			/>,
		);
		rerender(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/shared.html"
				readDeployFiles={vi.fn().mockResolvedValue([
					{ path: "shared.html", bytes: new Uint8Array(1024) },
				])}
				gatewayUrl="https://gw.example.test"
				apiKey="user-a"
				fetchImpl={fetchMultiUser}
			/>,
		);

		await screen.findByRole("alert");
		btn = screen.getByTestId("static-pages-deploy-button") as HTMLButtonElement;
		await waitFor(() => expect(btn.disabled).toBe(false));
		fireEvent.click(btn);
		await waitFor(() => {
			expect(deployCountByUser.get("Bearer user-a")).toBe(2);
			expect(screen.getByRole("alert").textContent).toBe(
				"Your published pages exceed the storage limit.",
			);
		});
	});
});
