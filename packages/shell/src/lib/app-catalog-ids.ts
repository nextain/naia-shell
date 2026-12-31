export const VALID_ID_RE = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/i;

export const ATLAS_APP_ID = "land.naia.llm-atlas";

/**
 * Apps that MUST be delivered exclusively through the paid app store gateway
 * (never staged in static `hosted-apps/`, never granted via free admin registry
 * fallback, and never run without verified active entitlement + signed bytes).
 */
export const PAID_STORE_ONLY_APP_IDS: ReadonlySet<string> = new Set([
	ATLAS_APP_ID,
]);

export function isPaidStoreOnlyApp(appId: string): boolean {
	return PAID_STORE_ONLY_APP_IDS.has(appId);
}

export const DEV_BREAKWATER_APP_ID = "land.naia.breakwater";
export const DEV_BREAKWATER_SLUG = "naia-breakwater";

export function isDevBreakwaterEnabled(
	flag: string | undefined = import.meta.env?.VITE_ENABLE_DEV_BREAKWATER,
): boolean {
	const normalized = typeof flag === "string" ? flag.trim().toLowerCase() : "";
	return normalized === "1" || normalized === "true";
}

const BASE_STAGE1_SHORT_SLUG_ENTRIES: readonly (readonly [string, string])[] = [
	["naia-charcard", "land.naia.charcard"],
	["naia-slides", "land.naia.slides"],
	["ieumoffice", "land.naia.ieumoffice"],
	["cafelua-tarot", "land.naia.cafelua-tarot"],
	["cloud-drive-sync", "land.naia.cloud-drive-sync"],
	["naia-studio", "land.naia.studio"],
];

export function buildStage1ShortSlugToId(
	enableDevBreakwater = isDevBreakwaterEnabled(),
): ReadonlyMap<string, string> {
	return new Map(
		enableDevBreakwater
			? [
					...BASE_STAGE1_SHORT_SLUG_ENTRIES,
					[DEV_BREAKWATER_SLUG, DEV_BREAKWATER_APP_ID],
				]
			: BASE_STAGE1_SHORT_SLUG_ENTRIES,
	);
}

export const STAGE1_SHORT_SLUG_TO_ID: ReadonlyMap<string, string> =
	buildStage1ShortSlugToId();

export function isValidStoreAppId(appId: string): boolean {
	return (
		typeof appId === "string" &&
		appId.length >= 3 &&
		appId.length <= 128 &&
		VALID_ID_RE.test(appId)
	);
}

export function normalizeCanonicalWebAppId(rawAppId: string): string {
	const trimmed = rawAppId.trim();
	return STAGE1_SHORT_SLUG_TO_ID.get(trimmed) ?? trimmed;
}
