export const VALID_ID_RE = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/i;

export const STAGE1_SHORT_SLUG_TO_ID: ReadonlyMap<string, string> = new Map([
	["naia-charcard", "land.naia.charcard"],
	["naia-slides", "land.naia.slides"],
	["ieumoffice", "land.naia.ieumoffice"],
	["cafelua-tarot", "land.naia.cafelua-tarot"],
	["cloud-drive-sync", "land.naia.cloud-drive-sync"],
	["naia-studio", "land.naia.studio"],
]);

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
