// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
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

function makeListResponse(pages: StaticPageItem[]): StaticPagesListResponse {
	return {
		pages,
		used_bytes: pages.reduce((acc, p) => acc + p.total_bytes, 0),
		quota_bytes: 5 * 1024 * 1024,
		page_count: pages.length,
		max_pages: 20,
		user_slug: "alice",
		base_url: "https://p.naia.land",
	};
}

describe("StaticPagesPublishModal", () => {
	let clipboardWriteText: ReturnType<typeof vi.fn>;

	beforeEach(() => {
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
			expect(
				screen.getByText("https://p.naia.land/alice/demo?token=abc"),
			).toBeTruthy();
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
		fireEvent.click(screen.getByTestId("static-pages-visibility-public"));
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		await waitFor(() => {
			expect(screen.getByText("https://p.naia.land/alice/my-app")).toBeTruthy();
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
				initialSourcePath="pages/class-board"
				readDeployFiles={vi.fn().mockResolvedValue([])}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		const toggleBtn = await screen.findByTestId(
			"static-pages-toggle-class-board",
		);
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

		await screen.findByTestId("static-pages-deploy-button");
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("512KB");
	});
});
