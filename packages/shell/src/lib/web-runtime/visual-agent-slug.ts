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
