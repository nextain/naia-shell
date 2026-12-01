// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearCachedLabCredits,
	onWebCreditRefresh,
	primeLabCredits,
	readCachedLabCredits,
} from "../../lab-balance";
import { parseCouponInput, redeemWebCoupon } from "../web-coupon";

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("web-coupon (Wave 4.16d)", () => {
	beforeEach(() => {
		clearCachedLabCredits();
	});

	afterEach(() => {
		clearCachedLabCredits();
	});

	describe("parseCouponInput", () => {
		it("parses single code as slug=lowercase and keyword=trimmed", () => {
			expect(parseCouponInput("YP2026-AB12")).toEqual({
				ok: true,
				slug: "yp2026-ab12",
				keyword: "YP2026-AB12",
			});
			expect(parseCouponInput("  YP2026-AB12  ")).toEqual({
				ok: true,
				slug: "yp2026-ab12",
				keyword: "YP2026-AB12",
			});
		});

		it("parses colon-delimited slug:keyword", () => {
			expect(parseCouponInput("yangpyeong:양평AX")).toEqual({
				ok: true,
				slug: "yangpyeong",
				keyword: "양평AX",
			});
			expect(parseCouponInput("YangPyeong : 양평 AX")).toEqual({
				ok: true,
				slug: "yangpyeong",
				keyword: "양평 AX",
			});
		});

		it("parses whitespace-delimited slug keyword", () => {
			expect(parseCouponInput("yangpyeong 양평AX")).toEqual({
				ok: true,
				slug: "yangpyeong",
				keyword: "양평AX",
			});
			expect(parseCouponInput("YangPyeong   양평 AX")).toEqual({
				ok: true,
				slug: "yangpyeong",
				keyword: "양평 AX",
			});
		});

		it("rejects empty or malformed input", () => {
			expect(parseCouponInput("")).toMatchObject({ ok: false });
			expect(parseCouponInput("   ")).toMatchObject({ ok: false });
			expect(parseCouponInput("yangpyeong:")).toMatchObject({ ok: false });
			expect(parseCouponInput(":keyword")).toMatchObject({ ok: false });
		});
	});

	describe("redeemWebCoupon", () => {
		it("calls POST /api/coupons/<slug>/redeem, clears credit cache, and triggers refresh on 200 OK", async () => {
			primeLabCredits(200);
			expect(readCachedLabCredits(60_000)?.value).toBe(200);

			const configChanged = vi.fn();
			const creditRefresh = vi.fn();
			window.addEventListener("naia-config-changed", configChanged);
			const offCreditRefresh = onWebCreditRefresh(creditRefresh);

			const fetchImpl = vi.fn(async () =>
				jsonResponse(200, { granted_credits: 30000 }),
			) as unknown as typeof fetch;

			try {
				const result = await redeemWebCoupon("YP2026-AB12", {
					fetchImpl,
					language: "ko",
				});

				expect(fetchImpl).toHaveBeenCalledWith(
					"/api/coupons/yp2026-ab12/redeem",
					expect.objectContaining({
						method: "POST",
						credentials: "same-origin",
						body: JSON.stringify({ keyword: "YP2026-AB12", language: "ko" }),
					}),
				);
				expect(result).toMatchObject({
					ok: true,
					slug: "yp2026-ab12",
					keyword: "YP2026-AB12",
					grantedCredits: 30000,
				});
				expect(readCachedLabCredits(60_000)).toBeNull();
				expect(configChanged).toHaveBeenCalledTimes(1);
				expect(creditRefresh).toHaveBeenCalledTimes(1);
			} finally {
				window.removeEventListener("naia-config-changed", configChanged);
				offCreditRefresh();
			}
		});

		it("maps 409, 401, 404, and 400 responses to structured error codes", async () => {
			const makeFetch = (status: number, body: unknown = {}) =>
				vi.fn(async () => jsonResponse(status, body)) as unknown as typeof fetch;

			expect(
				await redeemWebCoupon("YP2026-AB12", { fetchImpl: makeFetch(409) }),
			).toMatchObject({
				ok: false,
				status: 409,
				code: "already_redeemed",
			});

			expect(
				await redeemWebCoupon("YP2026-AB12", { fetchImpl: makeFetch(401) }),
			).toMatchObject({
				ok: false,
				status: 401,
				code: "unauthorized",
			});

			expect(
				await redeemWebCoupon("YP2026-AB12", { fetchImpl: makeFetch(404) }),
			).toMatchObject({
				ok: false,
				status: 404,
				code: "invalid_or_expired",
			});

			expect(
				await redeemWebCoupon("YP2026-AB12", { fetchImpl: makeFetch(400) }),
			).toMatchObject({
				ok: false,
				status: 400,
				code: "invalid_or_expired",
			});
		});
	});
});
