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

describe("StaticPagesPublishModal scope toggle 1215", () => {
	beforeEach(() => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: vi.fn().mockResolvedValue(undefined) },
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("defaults to current file and deploys the folder when toggled", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
			const url = String(input);
			if (url.endsWith("/v1/pages")) {
				return makeJsonResponse(200, makeListResponse([]));
			}
			if (url.endsWith("/v1/pages/deploy")) {
				return makeJsonResponse(
					200,
					{
						page_slug: "app",
						title: "",
						visibility: "private",
						entry_file: "index.html",
						total_bytes: 10,
						file_count: 2,
						public_url: "https://p.naia.land/alice/app",
						private_url: "https://p.naia.land/alice/app?token=t",
						updated_at: "2026-12-15T00:00:00Z",
					} satisfies StaticPageItem,
				);
			}
			return makeJsonResponse(404, { detail: "not found" });
		});
		const readDeployFiles = vi.fn().mockResolvedValue([
			{ path: "index.html", bytes: new TextEncoder().encode("<h1>A</h1>") },
		]);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="work/vibe/app/index.html"
				readDeployFiles={readDeployFiles}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		expect(await screen.findByTestId("static-pages-scope-file")).toBeInTheDocument();
		expect(screen.getByTestId("static-pages-scope-folder")).toBeInTheDocument();
		expect(
			(screen.getByTestId("static-pages-scope-file") as HTMLInputElement).checked,
		).toBe(true);

		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));
		await waitFor(() => {
			expect(readDeployFiles).toHaveBeenCalledWith("work/vibe/app/index.html");
		});
	});

	it("passes the parent folder path when folder scope is selected", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
			const url = String(input);
			if (url.endsWith("/v1/pages")) {
				return makeJsonResponse(200, makeListResponse([]));
			}
			if (url.endsWith("/v1/pages/deploy")) {
				return makeJsonResponse(
					200,
					{
						page_slug: "app",
						title: "",
						visibility: "private",
						entry_file: "index.html",
						total_bytes: 10,
						file_count: 2,
						public_url: "https://p.naia.land/alice/app",
						private_url: "https://p.naia.land/alice/app?token=t",
						updated_at: "2026-12-15T00:00:00Z",
					} satisfies StaticPageItem,
				);
			}
			return makeJsonResponse(404, { detail: "not found" });
		});
		const readDeployFiles = vi.fn().mockResolvedValue([
			{ path: "index.html", bytes: new TextEncoder().encode("<h1>A</h1>") },
		]);

		render(
			<StaticPagesPublishModal
				open
				onClose={vi.fn()}
				initialSourcePath="pages/my-app/index.html"
				readDeployFiles={readDeployFiles}
				gatewayUrl="https://gw.example.test"
				apiKey="gw-test-token-12345"
				fetchImpl={fetchImpl}
			/>,
		);

		await screen.findByTestId("static-pages-scope-folder");
		fireEvent.click(screen.getByTestId("static-pages-scope-folder"));
		fireEvent.click(screen.getByTestId("static-pages-deploy-button"));
		await waitFor(() => {
			expect(readDeployFiles).toHaveBeenCalledWith("pages/my-app");
		});
	});
});
