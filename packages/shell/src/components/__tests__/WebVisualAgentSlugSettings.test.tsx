// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebVisualAgentSlugSettings from "../WebVisualAgentSlugSettings";
import { buildVisualAgentPublicUrl } from "../../lib/web-runtime/visual-agent-slug";

describe("WebVisualAgentSlugSettings — layout & slug parity (Items 2 & 3)", () => {
	const originalTitle = document.title;

	beforeEach(() => {
		document.title = "Naia Shell";
		window.history.replaceState(null, "", "/app/?foo=bar#sec");
	});

	afterEach(() => {
		cleanup();
		document.title = originalTitle;
		vi.restoreAllMocks();
	});

	it("fetches with cache: no-store, spans full grid width, uses window.location.origin, and syncs URL + title on save", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const method = init?.method ?? "GET";
			if (method === "GET") {
				return new Response(JSON.stringify({ slug: "naia" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const body = JSON.parse(String(init?.body ?? "{}")) as { slug?: string };
			return new Response(JSON.stringify({ slug: body.slug }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { container } = render(<WebVisualAgentSlugSettings />);
		const form = container.querySelector("form.visual-agent-slug-settings") as HTMLFormElement;
		expect(form).toBeTruthy();
		expect(form.style.gridColumn).toBe("1 / -1");

		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/visual-agent/settings",
				expect.objectContaining({ cache: "no-store" }),
			);
		});

		const urlEl = await screen.findByTestId("visual-agent-public-url");
		expect(urlEl.textContent).toBe(
			buildVisualAgentPublicUrl("naia", window.location.origin),
		);

		const input = container.querySelector("input") as HTMLInputElement;
		fireEvent.change(input, { target: { value: "my-agent-7" } });
		fireEvent.submit(form);

		await waitFor(() => {
			expect(window.location.search).toContain("visualAgent=my-agent-7");
		});
		expect(window.location.search).toContain("foo=bar");
		expect(window.location.hash).toBe("#sec");
		expect(document.title).toBe("Naia Shell · my-agent-7");
	});

	it("replaces /visual-agent/<oldSlug> pathname with /visual-agent/<newSlug> and strips visualAgent query on save", async () => {
		window.history.replaceState(null, "", "/visual-agent/alpha?visualAgent=alpha&foo=bar#sec");
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const method = init?.method ?? "GET";
			if (method === "GET") {
				return new Response(JSON.stringify({ slug: "alpha" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const body = JSON.parse(String(init?.body ?? "{}")) as { slug?: string };
			return new Response(JSON.stringify({ slug: body.slug }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { container } = render(<WebVisualAgentSlugSettings />);
		const form = container.querySelector("form.visual-agent-slug-settings") as HTMLFormElement;
		const input = container.querySelector("input") as HTMLInputElement;

		await waitFor(() => {
			expect(input.value).toBe("alpha");
		});

		fireEvent.change(input, { target: { value: "beta" } });
		fireEvent.submit(form);

		await waitFor(() => {
			expect(window.location.pathname).toBe("/visual-agent/beta");
		});
		expect(window.location.search).not.toContain("visualAgent=");
		expect(window.location.search).toContain("foo=bar");
		expect(window.location.hash).toBe("#sec");
		expect(document.title).toBe("Naia Shell · beta");
	});

	it("keeps /app/<oldSlug> pathname replacement and strips visualAgent query on save", async () => {
		window.history.replaceState(null, "", "/app/alpha?visualAgent=alpha&foo=bar#sec");
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const method = init?.method ?? "GET";
			if (method === "GET") {
				return new Response(JSON.stringify({ slug: "alpha" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			const body = JSON.parse(String(init?.body ?? "{}")) as { slug?: string };
			return new Response(JSON.stringify({ slug: body.slug }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { container } = render(<WebVisualAgentSlugSettings />);
		const form = container.querySelector("form.visual-agent-slug-settings") as HTMLFormElement;
		const input = container.querySelector("input") as HTMLInputElement;

		await waitFor(() => {
			expect(input.value).toBe("alpha");
		});

		fireEvent.change(input, { target: { value: "beta" } });
		fireEvent.submit(form);

		await waitFor(() => {
			expect(window.location.pathname).toBe("/app/beta");
		});
		expect(window.location.search).not.toContain("visualAgent=");
		expect(window.location.search).toContain("foo=bar");
		expect(window.location.hash).toBe("#sec");
		expect(document.title).toBe("Naia Shell · beta");
	});
});
