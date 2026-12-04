import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../config")>();
	return {
		...actual,
		NAIA_WEB_BASE_URL: "https://naia.land",
	};
});

import { NAIA_WEB_BASE_URL } from "../../config";
import {
	resolveSlugBffBaseUrl,
	verifyWebSlugOwnership,
} from "../web-slug-guard";

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("web-slug-guard BFF origin resolution (dev.naia.land vs prod)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("calls https://dev.naia.land/api/slug/alpha (not prod naia.land) when opened at https://dev.naia.land/visual-agent/alpha", async () => {
		const calledUrls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, { detail: "master key required" });
			}
			if (url === "https://dev.naia.land/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, { error: "not_found" });
		}) as unknown as typeof fetch;

		vi.stubGlobal("window", {
			location: {
				origin: "https://dev.naia.land",
				protocol: "https:",
				host: "dev.naia.land",
				hostname: "dev.naia.land",
				pathname: "/visual-agent/alpha",
			},
		});

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: "usr_alpha_1",
		});

		expect(calledUrls).toContain("https://dev.naia.land/api/slug/alpha");
		expect(
			calledUrls.some((u) => /^https:\/\/(?:www\.)?naia\.land\//i.test(u)),
		).toBe(false);
		expect(decision).toEqual({
			status: "authorized",
			slug: "alpha",
			ownerUserId: "usr_alpha_1",
		});
	});

	it("resolves dev.naia.land host even when only opts.location.hostname is provided", async () => {
		const calledUrls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, { detail: "master key required" });
			}
			if (url === "https://dev.naia.land/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: "usr_alpha_1",
			location: { hostname: "dev.naia.land", pathname: "/visual-agent/alpha" },
		});

		expect(calledUrls).toContain("https://dev.naia.land/api/slug/alpha");
		expect(decision.status).toBe("authorized");
	});

	it("maps <slug>.dev.naia.land subdomain to https://dev.naia.land/api/slug/<slug>", async () => {
		const calledUrls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, { detail: "master key required" });
			}
			if (url === "https://dev.naia.land/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: "usr_alpha_1",
			location: {
				origin: "https://alpha.dev.naia.land",
				protocol: "https:",
				hostname: "alpha.dev.naia.land",
				pathname: "/",
			},
		});

		expect(calledUrls).toContain("https://dev.naia.land/api/slug/alpha");
		expect(
			calledUrls.some((u) => u.startsWith("https://alpha.dev.naia.land/")),
		).toBe(false);
		expect(decision).toEqual({
			status: "authorized",
			slug: "alpha",
			ownerUserId: "usr_alpha_1",
		});
	});

	it("maps <slug>.naia.land prod subdomain to https://www.naia.land/api/slug/<slug>", async () => {
		const calledUrls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, {});
			}
			if (url === "https://www.naia.land/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api.naia.land",
			authenticatedUserId: "usr_alpha_1",
			location: {
				origin: "https://alpha.naia.land",
				protocol: "https:",
				hostname: "alpha.naia.land",
				pathname: "/",
			},
		});

		expect(calledUrls).toContain("https://www.naia.land/api/slug/alpha");
		expect(decision.status).toBe("authorized");
	});

	it("honors explicit opts.webBaseUrl override over current location", async () => {
		const calledUrls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, {});
			}
			if (url === "https://override.naia.test/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			webBaseUrl: "https://override.naia.test/",
			authenticatedUserId: "usr_alpha_1",
			location: {
				origin: "https://dev.naia.land",
				protocol: "https:",
				hostname: "dev.naia.land",
				pathname: "/visual-agent/alpha",
			},
		});

		expect(calledUrls).toContain("https://override.naia.test/api/slug/alpha");
		expect(decision.status).toBe("authorized");
	});

	it("authorizes when BFF confirms isOwner: true even if currentUserId is not yet hydrated", async () => {
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, {});
			}
			if (url === "https://dev.naia.land/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: null,
			location: {
				origin: "https://dev.naia.land",
				protocol: "https:",
				hostname: "dev.naia.land",
				pathname: "/visual-agent/alpha",
			},
		});

		expect(decision).toEqual({
			status: "authorized",
			slug: "alpha",
			ownerUserId: "usr_alpha_1",
		});
	});

	it("fails closed (forbidden_not_owner / login_required) when BFF returns isOwner: false", async () => {
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, {});
			}
			if (url === "https://dev.naia.land/api/slug/alpha") {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: false,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const nonOwner = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: "usr_visitor_2",
			location: {
				origin: "https://dev.naia.land",
				protocol: "https:",
				hostname: "dev.naia.land",
				pathname: "/visual-agent/alpha",
			},
		});
		expect(nonOwner).toEqual({
			status: "forbidden_not_owner",
			slug: "alpha",
			ownerUserId: "usr_alpha_1",
			currentUserId: "usr_visitor_2",
		});

		const loggedOut = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: null,
			location: {
				origin: "https://dev.naia.land",
				protocol: "https:",
				hostname: "dev.naia.land",
				pathname: "/visual-agent/alpha",
			},
		});
		expect(loggedOut).toEqual({
			status: "login_required",
			slug: "alpha",
			ownerUserId: "usr_alpha_1",
		});
	});

	it("falls back to NAIA_WEB_BASE_URL in non-HTTP environments (e.g. tauri:)", async () => {
		const expectedBase = NAIA_WEB_BASE_URL.replace(/\/+$/, "");
		const calledUrls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.endsWith("/v1/slug/alpha")) {
				return jsonResponse(401, {});
			}
			if (url === `${expectedBase}/api/slug/alpha`) {
				return jsonResponse(200, {
					user_id: "usr_alpha_1",
					slug: "alpha",
					isOwner: true,
				});
			}
			return jsonResponse(404, {});
		}) as unknown as typeof fetch;

		const decision = await verifyWebSlugOwnership({
			fetchImpl,
			gatewayUrl: "https://api-dev.naia.land",
			authenticatedUserId: "usr_alpha_1",
			location: {
				origin: "tauri://localhost",
				protocol: "tauri:",
				hostname: "localhost",
				pathname: "/visual-agent/alpha",
			},
		});

		expect(calledUrls).toContain(`${expectedBase}/api/slug/alpha`);
		expect(decision.status).toBe("authorized");
	});

	it("resolveSlugBffBaseUrl handles localhost HTTP origin and file:/null non-HTTP fallbacks", () => {
		expect(
			resolveSlugBffBaseUrl({
				location: {
					origin: "http://localhost:5173",
					protocol: "http:",
					hostname: "localhost",
				},
			}),
		).toBe("http://localhost:5173");

		expect(
			resolveSlugBffBaseUrl({
				location: {
					origin: "null",
					protocol: "file:",
					hostname: "",
				},
			}),
		).toBe(NAIA_WEB_BASE_URL.replace(/\/+$/, ""));
	});
});
