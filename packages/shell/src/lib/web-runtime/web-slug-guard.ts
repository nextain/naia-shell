import { LAB_GATEWAY_URL, NAIA_WEB_BASE_URL, loadConfig } from "../config";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	getWebAuthenticatedUserId,
	isValidWebAuthKey,
} from "./web-auth";

const RESERVED_SUBDOMAINS = new Set([
	"www",
	"dev",
	"api",
	"api-dev",
	"apps-sandbox",
	"studio",
	"ax",
	"s",
	"demo",
	"admin",
	"mail",
	"auth",
	"app",
	"web",
	"contribute",
	"naia",
	"nextain",
	"localhost",
]);

const RESERVED_APP_PATH_SEGMENTS = new Set([
	"auth",
	"assets",
	"avatars",
	"backgrounds",
	"brand",
	"codex-guest",
	"local-bridge",
	"models",
	"nva",
	"settings",
	"voices",
	"apps",
	"__ax_preview",
]);

const VALID_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;

function safeDecodeSegment(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export function isValidUserSlug(slug: string): boolean {
	const normalized = slug.trim().toLowerCase();
	return (
		VALID_SLUG_RE.test(normalized) &&
		!normalized.includes("--") &&
		!RESERVED_SUBDOMAINS.has(normalized)
	);
}

/**
 * Extract `<slug>` when the web shell is opened at `/visual-agent/<slug>`, `/app/<slug>`
 * (excluding `/auth/callback` and static/reserved `/app/*` asset paths), or
 * `<slug>.dev.naia.land` / `<slug>.naia.land`. Returns `null` on shared `/app`,
 * `/app/`, or `/` routes.
 */
export function extractWebSlugFromLocation(loc?: {
	hostname?: string;
	pathname?: string;
}): string | null {
	const current =
		loc ??
		(typeof window !== "undefined"
			? {
					hostname: window.location.hostname,
					pathname: window.location.pathname,
				}
			: null);
	if (!current) return null;

	const pathname = current.pathname ?? "/";
	const normalizedPath = pathname.replace(/\/+$/, "") || "/";
	if (normalizedPath.endsWith("/auth/callback")) {
		return null;
	}

	const pathMatch = /^\/visual-agent\/([^/?#]+)(?:\/|$)/i.exec(pathname);
	if (pathMatch) {
		const candidate = safeDecodeSegment(pathMatch[1]).trim().toLowerCase();
		return isValidUserSlug(candidate) ? candidate : `invalid:${candidate}`;
	}

	const appPathMatch = /^\/app\/([^/?#]+)(?:\/|$)/i.exec(pathname);
	if (appPathMatch) {
		const candidate = safeDecodeSegment(appPathMatch[1]).trim().toLowerCase();
		if (
			!candidate ||
			candidate.includes(".") ||
			RESERVED_APP_PATH_SEGMENTS.has(candidate)
		) {
			return null;
		}
		return isValidUserSlug(candidate) ? candidate : `invalid:${candidate}`;
	}

	const host = (current.hostname ?? "").trim().toLowerCase().replace(/\.$/, "");
	const devSubMatch = /^([a-z0-9-]+)\.dev\.naia\.land$/i.exec(host);
	if (devSubMatch) {
		const sub = devSubMatch[1].toLowerCase();
		if (RESERVED_SUBDOMAINS.has(sub)) return null;
		return isValidUserSlug(sub) ? sub : `invalid:${sub}`;
	}
	const prodSubMatch = /^([a-z0-9-]+)\.naia\.land$/i.exec(host);
	if (prodSubMatch) {
		const sub = prodSubMatch[1].toLowerCase();
		if (RESERVED_SUBDOMAINS.has(sub)) return null;
		return isValidUserSlug(sub) ? sub : `invalid:${sub}`;
	}

	return null;
}

export interface SlugOwnerLookupPayload {
	userId: string;
	slug: string;
	redirect: boolean;
	isOwner?: boolean;
}

export type SlugOwnershipDecision =
	| { status: "none" }
	| { status: "authorized"; slug: string; ownerUserId: string; redirectToSlug?: string }
	| { status: "login_required"; slug: string; ownerUserId?: string }
	| { status: "forbidden_not_owner"; slug: string; ownerUserId: string; currentUserId: string }
	| { status: "not_found"; slug: string }
	| { status: "invalid_slug"; slug: string };

function readStoredAuthKey(): string | undefined {
	if (typeof localStorage !== "undefined") {
		const stored = localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim();
		if (stored && isValidWebAuthKey(stored)) return stored;
	}
	const cfgKey = loadConfig()?.naiaKey?.trim();
	if (cfgKey && isValidWebAuthKey(cfgKey)) return cfgKey;
	return undefined;
}

function parseOwnerPayload(raw: unknown): SlugOwnerLookupPayload | null {
	if (!raw || typeof raw !== "object") return null;
	const rec = raw as Record<string, unknown>;
	const inner =
		typeof rec.data === "object" && rec.data !== null
			? (rec.data as Record<string, unknown>)
			: rec;
	const userId = String(inner.user_id ?? inner.userId ?? "").trim();
	const slug = String(inner.slug ?? "").trim().toLowerCase();
	const isOwner =
		typeof inner.isOwner === "boolean"
			? inner.isOwner
			: typeof inner.is_owner === "boolean"
				? inner.is_owner
				: undefined;
	if (!userId || !slug) return null;
	return {
		userId,
		slug,
		redirect: inner.redirect === true,
		...(isOwner !== undefined ? { isOwner } : {}),
	};
}

export interface SlugGuardLocationLike {
	hostname?: string;
	pathname?: string;
	origin?: string;
	protocol?: string;
	host?: string;
}

export interface VerifyWebSlugOwnershipOptions {
	fetchImpl?: typeof fetch;
	gatewayUrl?: string;
	webBaseUrl?: string;
	authenticatedUserId?: string | null;
	authKey?: string | null;
	location?: SlugGuardLocationLike;
}

/**
 * Resolve the portal BFF base URL used for `/api/slug/<slug>` lookups.
 *
 * Priority:
 * 1. Explicit `opts.webBaseUrl` override.
 * 2. `<slug>.dev.naia.land` -> `https://dev.naia.land`;
 *    `<slug>.naia.land` (excluding `dev`/`www`) -> `https://www.naia.land`.
 * 3. Current HTTP/HTTPS origin (`opts.location` or `window.location`), including
 *    hostname-only test locations such as `{ hostname: "dev.naia.land" }`.
 * 4. Build-time `NAIA_WEB_BASE_URL` fallback (non-HTTP / Tauri / file / SSR).
 */
export function resolveSlugBffBaseUrl(
	opts?: Pick<VerifyWebSlugOwnershipOptions, "webBaseUrl" | "location">,
): string {
	const explicit = opts?.webBaseUrl?.trim();
	if (explicit) {
		return explicit.replace(/\/+$/, "");
	}

	const loc: SlugGuardLocationLike | null =
		opts?.location ??
		(typeof window !== "undefined" && window.location
			? {
					origin: window.location.origin,
					protocol: window.location.protocol,
					host: window.location.host,
					hostname: window.location.hostname,
					pathname: window.location.pathname,
				}
			: null);

	if (loc) {
		const rawOrigin = loc.origin?.trim();
		const hasHttpOrigin =
			Boolean(rawOrigin) &&
			rawOrigin !== "null" &&
			/^https?:\/\//i.test(rawOrigin!);

		let parsedOrigin: URL | null = null;
		if (hasHttpOrigin && rawOrigin) {
			try {
				parsedOrigin = new URL(rawOrigin);
			} catch {
				parsedOrigin = null;
			}
		}

		const rawProtocol = (
			loc.protocol?.trim() ||
			parsedOrigin?.protocol ||
			""
		).toLowerCase();

		if (rawProtocol && rawProtocol !== "http:" && rawProtocol !== "https:") {
			return NAIA_WEB_BASE_URL.replace(/\/+$/, "");
		}

		const hostname = (loc.hostname?.trim() || parsedOrigin?.hostname || "")
			.toLowerCase()
			.replace(/\.$/, "");

		if (hostname) {
			if (/^[a-z0-9-]+\.dev\.naia\.land$/i.test(hostname)) {
				return "https://dev.naia.land";
			}
			const prodSubMatch = /^([a-z0-9-]+)\.naia\.land$/i.exec(hostname);
			if (prodSubMatch) {
				const sub = prodSubMatch[1].toLowerCase();
				if (sub !== "dev" && sub !== "www") {
					return "https://www.naia.land";
				}
			}
		}

		if (parsedOrigin) {
			return parsedOrigin.origin.replace(/\/+$/, "");
		}

		if (hostname && hostname !== "null") {
			const protocol =
				rawProtocol === "http:" || rawProtocol === "https:"
					? rawProtocol
					: hostname === "localhost" || hostname === "127.0.0.1"
						? "http:"
						: "https:";
			const hostPart = loc.host?.trim() || hostname;
			return `${protocol}//${hostPart}`.replace(/\/+$/, "");
		}
	}

	return NAIA_WEB_BASE_URL.replace(/\/+$/, "");
}

/**
 * Verify ownership of `/visual-agent/<slug>` or `<slug>.dev.naia.land` via gateway
 * `GET /v1/slug/<slug>` (with automatic BFF fallback `${webBaseUrl}/api/slug/<slug>`
 * when the gateway route requires server-to-server master key).
 */
export async function verifyWebSlugOwnership(
	opts?: VerifyWebSlugOwnershipOptions,
): Promise<SlugOwnershipDecision> {
	const extracted = extractWebSlugFromLocation(opts?.location);
	if (!extracted) return { status: "none" };
	if (extracted.startsWith("invalid:")) {
		return { status: "invalid_slug", slug: extracted.slice("invalid:".length) };
	}

	const slug = extracted;
	const fetchFn = opts?.fetchImpl ?? ((input, init) => fetch(input, init));
	const gatewayUrl = (opts?.gatewayUrl ?? LAB_GATEWAY_URL).replace(/\/+$/, "");
	const webBaseUrl = resolveSlugBffBaseUrl(opts);
	const currentUserId =
		opts?.authenticatedUserId !== undefined
			? (opts.authenticatedUserId?.trim() || undefined)
			: getWebAuthenticatedUserId();
	const authKey =
		opts?.authKey !== undefined
			? (opts.authKey?.trim() || undefined)
			: readStoredAuthKey();

	const headers: Record<string, string> = {};
	if (authKey) {
		headers["X-AnyLLM-Key"] = `Bearer ${authKey}`;
	}

	let owner: SlugOwnerLookupPayload | null = null;
	let sawNotFound = false;

	// 1. Primary lookup: gateway `/v1/slug/<slug>`
	try {
		const gwRes = await fetchFn(
			`${gatewayUrl}/v1/slug/${encodeURIComponent(slug)}`,
			{ headers },
		);
		if (gwRes.ok) {
			owner = parseOwnerPayload(await gwRes.json());
		} else if (gwRes.status === 404) {
			sawNotFound = true;
		}
	} catch {
		// fall through to portal BFF lookup
	}

	// 2. Fallback lookup: portal BFF `/api/slug/<slug>` (when gateway requires server master key)
	if (!owner && !sawNotFound && webBaseUrl) {
		try {
			const bffRes = await fetchFn(
				`${webBaseUrl}/api/slug/${encodeURIComponent(slug)}`,
				{ credentials: "include" },
			);
			if (bffRes.ok) {
				owner = parseOwnerPayload(await bffRes.json());
			} else if (bffRes.status === 404) {
				sawNotFound = true;
			}
		} catch {
			// ignore network failure
		}
	}

	if (sawNotFound) {
		return { status: "not_found", slug };
	}

	if (!owner) {
		// Fail closed on private personal slug URLs: never authorize when ownership cannot be verified.
		if (!currentUserId) {
			return { status: "login_required", slug };
		}
		return {
			status: "forbidden_not_owner",
			slug,
			ownerUserId: "",
			currentUserId,
		};
	}

	if (!currentUserId) {
		if (owner.isOwner === true) {
			return {
				status: "authorized",
				slug,
				ownerUserId: owner.userId,
				...(owner.redirect && owner.slug !== slug
					? { redirectToSlug: owner.slug }
					: {}),
			};
		}
		return {
			status: "login_required",
			slug,
			ownerUserId: owner.userId,
		};
	}

	if (owner.isOwner === false || currentUserId !== owner.userId) {
		return {
			status: "forbidden_not_owner",
			slug,
			ownerUserId: owner.userId,
			currentUserId,
		};
	}

	return {
		status: "authorized",
		slug,
		ownerUserId: owner.userId,
		...(owner.redirect && owner.slug !== slug
			? { redirectToSlug: owner.slug }
			: {}),
	};
}
