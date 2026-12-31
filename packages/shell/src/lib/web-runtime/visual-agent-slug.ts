export const DEFAULT_VISUAL_AGENT_SLUG = "naia";

export function isVisualAgentSlug(value: unknown): value is string {
	return typeof value === "string" &&
		value.length >= 3 && value.length <= 32 && !/[^a-z0-9-]/.test(value);
}

export function buildVisualAgentPublicUrl(slug: string, origin?: string): string {
	const explicit = typeof origin === "string" ? origin.trim().replace(/\/+$/, "") : "";
	let base = explicit;
	if (!base) {
		const winOrigin =
			typeof window !== "undefined" ? window.location?.origin : undefined;
		if (winOrigin && winOrigin !== "null" && /^https?:\/\//.test(winOrigin)) {
			base = winOrigin.replace(/\/+$/, "");
		} else {
			base = "https://www.naia.land";
		}
	}
	return `${base}/visual-agent/${encodeURIComponent(slug)}`;
}

export function readVisualAgentSlugFromSearch(search: string): string | null {
	const slug = new URLSearchParams(search).get("visualAgent");
	return isVisualAgentSlug(slug) ? slug : null;
}

const RESERVED_APP_SUBPATHS = new Set(["settings", "local-bridge"]);

export function readVisualAgentSlugFromPath(pathname: string): string | null {
	if (typeof pathname !== "string") return null;
	const match = /^\/(?:app|visual-agent)\/([^/]+)\/?$/.exec(pathname.trim());
	if (!match) return null;
	let decoded = match[1];
	try {
		decoded = decodeURIComponent(match[1]);
	} catch {
		return null;
	}
	if (RESERVED_APP_SUBPATHS.has(decoded)) return null;
	return isVisualAgentSlug(decoded) ? decoded : null;
}

export function readVisualAgentSlugFromLocation(location?: {
	pathname?: string;
	search?: string;
}): string | null {
	const target =
		location ?? (typeof window !== "undefined" ? window.location : undefined);
	if (!target) return null;
	return (
		readVisualAgentSlugFromPath(target.pathname ?? "") ??
		readVisualAgentSlugFromSearch(target.search ?? "")
	);
}
