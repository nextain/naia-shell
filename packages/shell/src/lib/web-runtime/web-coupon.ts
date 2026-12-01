import {
	clearCachedLabCredits,
	requestWebCreditRefresh,
} from "../lab-balance";

export type ParsedCouponInput =
	| { ok: true; slug: string; keyword: string }
	| { ok: false; error: "empty" | "invalid" };

/**
 * Parse a single-field coupon input:
 * - `"YP2026-AB12"` -> `{ slug: "yp2026-ab12", keyword: "YP2026-AB12" }`
 * - `"yangpyeong:양평AX"` -> `{ slug: "yangpyeong", keyword: "양평AX" }`
 * - `"yangpyeong 양평AX"` -> `{ slug: "yangpyeong", keyword: "양평AX" }`
 */
export function parseCouponInput(raw: string): ParsedCouponInput {
	const trimmed = raw.trim();
	if (!trimmed) {
		return { ok: false, error: "empty" };
	}

	const colonIdx = trimmed.indexOf(":");
	if (colonIdx !== -1) {
		const slug = trimmed.slice(0, colonIdx).trim().toLowerCase();
		const keyword = trimmed.slice(colonIdx + 1).trim();
		if (!slug || !keyword) {
			return { ok: false, error: "invalid" };
		}
		return { ok: true, slug, keyword };
	}

	const wsMatch = /^(\S+)\s+(.+)$/.exec(trimmed);
	if (wsMatch) {
		const slug = wsMatch[1].trim().toLowerCase();
		const keyword = wsMatch[2].trim();
		if (!slug || !keyword) {
			return { ok: false, error: "invalid" };
		}
		return { ok: true, slug, keyword };
	}

	return {
		ok: true,
		slug: trimmed.toLowerCase(),
		keyword: trimmed,
	};
}

export type WebCouponRedeemErrorCode =
	| "empty_input"
	| "invalid_input"
	| "already_redeemed"
	| "unauthorized"
	| "invalid_or_expired"
	| "server_error"
	| "network_error";

export type WebCouponRedeemResult =
	| {
			ok: true;
			slug: string;
			keyword: string;
			grantedCredits?: number;
			message?: string;
	  }
	| {
			ok: false;
			code: WebCouponRedeemErrorCode;
			status?: number;
			message?: string;
	  };

export interface RedeemWebCouponOptions {
	fetchImpl?: typeof fetch;
	language?: string;
	apiBase?: string;
}

function extractGrantedCredits(payload: unknown): number | undefined {
	if (!payload || typeof payload !== "object") return undefined;
	const readFrom = (rec: Record<string, unknown>): number | undefined => {
		for (const key of [
			"granted_credits",
			"grantedCredits",
			"credits",
			"amount",
		]) {
			const val = rec[key];
			if (typeof val === "number" && Number.isFinite(val)) {
				return val;
			}
			if (typeof val === "string" && val.trim() !== "") {
				const parsed = Number(val);
				if (Number.isFinite(parsed)) {
					return parsed;
				}
			}
		}
		return undefined;
	};
	const root = payload as Record<string, unknown>;
	const direct = readFrom(root);
	if (direct !== undefined) return direct;
	if (root.data && typeof root.data === "object") {
		return readFrom(root.data as Record<string, unknown>);
	}
	return undefined;
}

function extractMessage(payload: unknown): string | undefined {
	if (!payload || typeof payload !== "object") return undefined;
	const root = payload as Record<string, unknown>;
	for (const key of ["message", "detail", "error"]) {
		const val = root[key];
		if (typeof val === "string" && val.trim()) {
			return val.trim();
		}
	}
	return undefined;
}

export async function redeemWebCoupon(
	raw: string,
	opts?: RedeemWebCouponOptions,
): Promise<WebCouponRedeemResult> {
	const parsed = parseCouponInput(raw);
	if (!parsed.ok) {
		return {
			ok: false,
			code: parsed.error === "empty" ? "empty_input" : "invalid_input",
		};
	}

	const fetchFn = opts?.fetchImpl ?? ((input, init) => fetch(input, init));
	const base = (opts?.apiBase ?? "").replace(/\/+$/, "");
	const language = opts?.language ?? "ko";
	const url = `${base}/api/coupons/${encodeURIComponent(parsed.slug)}/redeem`;

	let res: Response;
	try {
		res = await fetchFn(url, {
			method: "POST",
			credentials: "same-origin",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ keyword: parsed.keyword, language }),
		});
	} catch {
		return { ok: false, code: "network_error" };
	}

	let payload: unknown = null;
	try {
		payload = await res.json();
	} catch {
		// non-JSON body is allowed
	}

	const message = extractMessage(payload);

	if (res.ok) {
		clearCachedLabCredits();
		requestWebCreditRefresh();
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent("naia-config-changed"));
		}
		return {
			ok: true,
			slug: parsed.slug,
			keyword: parsed.keyword,
			grantedCredits: extractGrantedCredits(payload),
			...(message ? { message } : {}),
		};
	}

	if (res.status === 409) {
		return {
			ok: false,
			status: 409,
			code: "already_redeemed",
			...(message ? { message } : {}),
		};
	}
	if (res.status === 401) {
		return {
			ok: false,
			status: 401,
			code: "unauthorized",
			...(message ? { message } : {}),
		};
	}
	if (
		res.status === 400 ||
		res.status === 404 ||
		res.status === 410 ||
		res.status === 422
	) {
		return {
			ok: false,
			status: res.status,
			code: "invalid_or_expired",
			...(message ? { message } : {}),
		};
	}

	return {
		ok: false,
		status: res.status,
		code: "server_error",
		...(message ? { message } : {}),
	};
}
