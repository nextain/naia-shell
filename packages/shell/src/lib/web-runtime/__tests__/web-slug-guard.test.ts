import { describe, expect, it, vi } from "vitest";
import {
	extractWebSlugFromLocation,
	verifyWebSlugOwnership,
} from "../web-slug-guard";

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("web-slug-guard (Wave 4.16d fail-closed & /app/<slug>)", () => {
	describe("extractWebSlugFromLocation", () => {
		it("extracts personal slug from /app/<slug> and /visual-agent/<slug>, and returns null for /u/<slug>", () => {
			expect(
				extractWebSlugFromLocation({
					hostname: "www.naia.land",
					pathname: "/app/other-user",
				}),
			).toBe("other-user");
			expect(
				extractWebSlugFromLocation({
					hostname: "www.naia.land",
					pathname: "/app/other-user/settings",
				}),
			).toBe("other-user");
			expect(
				extractWebSlugFromLocation({
					hostname: "www.naia.land",
					pathname: "/visual-agent/alpha-yang",
				}),
			).toBe("alpha-yang");
			expect(
				extractWebSlugFromLocation({
					hostname: "www.naia.land",
					pathname: "/visual-agent/demo-user/settings",
				}),
			).toBe("demo-user");
			expect(
				extractWebSlugFromLocation({
					hostname: "www.naia.land",
					pathname: "/u/alpha-yang",
				}),
			).toBeNull();
			expect(
				extractWebSlugFromLocation({
					hostname: "www.naia.land",
					pathname: "/u/demo-user",
				}),
			).toBeNull();
		});

		it("returns null for /app, /app/, /app/auth/callback, static/reserved /app segments, and filenames with dots", () => {
			const ignoredPaths = [
				"/app",
				"/app/",
				"/app/auth/callback",
				"/app/auth/login",
				"/app/assets/index-abc.js",
				"/app/avatars/naia.vrm",
				"/app/backgrounds/office.png",
				"/app/brand/logo.svg",
				"/app/codex-guest/main.js",
				"/app/models/whisper.onnx",
				"/app/nva/jina/thumb.png",
				"/app/voices/ko.json",
				"/app/apps/workspace",
				"/app/settings",
				"/app/settings/",
				"/app/local-bridge",
				"/app/local-bridge/",
				"/app/__ax_preview/index.html",
				"/app/favicon.ico",
				"/app/manifest.webmanifest",
			];
			for (const pathname of ignoredPaths) {
				expect(
					extractWebSlugFromLocation({ hostname: "www.naia.land", pathname }),
					`expected null for ${pathname}`,
				).toBeNull();
			}
		});
	});

	describe("verifyWebSlugOwnership fail-closed", () => {
		it("blocks /app/other-user when logged-in user does not own the slug", async () => {
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/slug/other-user")) {
					return jsonResponse(401, { detail: "master key required" });
				}
				if (url.endsWith("/api/slug/other-user")) {
					return jsonResponse(200, {
						user_id: "usr_owner_1",
						slug: "other-user",
						isOwner: false,
					});
				}
				return jsonResponse(404, {});
			}) as unknown as typeof fetch;

			const decision = await verifyWebSlugOwnership({
				fetchImpl,
				gatewayUrl: "https://api-dev.naia.land",
				webBaseUrl: "https://dev.naia.land",
				authenticatedUserId: "usr_visitor_2",
				location: { hostname: "dev.naia.land", pathname: "/app/other-user" },
			});
			expect(decision).toEqual({
				status: "forbidden_not_owner",
				slug: "other-user",
				ownerUserId: "usr_owner_1",
				currentUserId: "usr_visitor_2",
			});
		});

		it("fails closed (never authorized) when owner lookup fails even if user is logged in", async () => {
			const fetchFailing = vi.fn(async () =>
				jsonResponse(500, { error: "upstream unavailable" }),
			) as unknown as typeof fetch;

			const loggedInDecision = await verifyWebSlugOwnership({
				fetchImpl: fetchFailing,
				gatewayUrl: "https://api-dev.naia.land",
				webBaseUrl: "https://dev.naia.land",
				authenticatedUserId: "usr_logged_in",
				location: { hostname: "dev.naia.land", pathname: "/app/other-user" },
			});
			expect(loggedInDecision.status).not.toBe("authorized");
			expect(loggedInDecision.status).toBe("forbidden_not_owner");

			const loggedOutDecision = await verifyWebSlugOwnership({
				fetchImpl: fetchFailing,
				gatewayUrl: "https://api-dev.naia.land",
				webBaseUrl: "https://dev.naia.land",
				authenticatedUserId: null,
				location: { hostname: "dev.naia.land", pathname: "/app/other-user" },
			});
			expect(loggedOutDecision).toEqual({
				status: "login_required",
				slug: "other-user",
			});
		});

		it("returns forbidden_not_owner when BFF payload reports isOwner: false even if userId matches", async () => {
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("/v1/slug/other-user")) {
					return jsonResponse(401, {});
				}
				if (url.endsWith("/api/slug/other-user")) {
					return jsonResponse(200, {
						user_id: "usr_same_id",
						slug: "other-user",
						isOwner: false,
					});
				}
				return jsonResponse(404, {});
			}) as unknown as typeof fetch;

			const decision = await verifyWebSlugOwnership({
				fetchImpl,
				gatewayUrl: "https://api-dev.naia.land",
				webBaseUrl: "https://dev.naia.land",
				authenticatedUserId: "usr_same_id",
				location: { hostname: "dev.naia.land", pathname: "/visual-agent/other-user" },
			});
			expect(decision).toEqual({
				status: "forbidden_not_owner",
				slug: "other-user",
				ownerUserId: "usr_same_id",
				currentUserId: "usr_same_id",
			});
		});
		it("never enters slug-owner guard for /app/settings or /app/local-bridge", async () => {
			const fetchImpl = vi.fn() as unknown as typeof fetch;
			for (const pathname of [
				"/app/settings",
				"/app/settings/",
				"/app/local-bridge",
				"/app/local-bridge/",
			]) {
				const decision = await verifyWebSlugOwnership({
					fetchImpl,
					gatewayUrl: "https://api-dev.naia.land",
					webBaseUrl: "https://dev.naia.land",
					authenticatedUserId: null,
					location: { hostname: "dev.naia.land", pathname },
				});
				expect(decision, `expected status=none for ${pathname}`).toEqual({
					status: "none",
				});
			}
			expect(fetchImpl).not.toHaveBeenCalled();
		});
	});
});
