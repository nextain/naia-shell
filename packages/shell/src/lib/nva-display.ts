import { getLocale, t } from "./i18n";
import { resolveWebNvaSelection } from "./web-runtime/web-settings-assets";

export type LocalizedNameValue =
	| string
	| Readonly<Record<string, string | undefined>>;

export interface NvaManifestDisplayMeta {
	name?: LocalizedNameValue;
	title?: LocalizedNameValue;
	displayName?: LocalizedNameValue;
	tagline?: LocalizedNameValue;
	meta?: {
		name?: LocalizedNameValue;
		title?: LocalizedNameValue;
		displayName?: LocalizedNameValue;
		tagline?: LocalizedNameValue;
		[key: string]: unknown;
	};
}

export interface NvaDisplayThemeRef {
	id?: string;
	name?: string;
	nvaModel?: string;
}

export interface NvaDisplayCardRef {
	id?: string;
	name?: string;
	nvaModel?: string;
	showcaseId?: string;
}

export interface NvaDisplayCatalogItem {
	id: string;
	title?: string;
	name?: string;
	bundle?: string;
}

export interface NvaDisplayLabels {
	presets?: Partial<Record<string, string>>;
	officialTheme?: string;
	showcase?: string;
	custom?: string;
}

export interface NvaDisplayOptions {
	selectedNvaModel?: string;
	locale?: string;
	manifests?: Readonly<
		Record<string, NvaManifestDisplayMeta | null | undefined>
	>;
	characterThemes?: readonly NvaDisplayThemeRef[];
	characterCards?: readonly NvaDisplayCardRef[];
	showcaseCatalog?: readonly NvaDisplayCatalogItem[];
	labels?: NvaDisplayLabels;
}

export interface NvaDisplayEntry {
	/** Real stored identifier to persist on click (untouched). */
	value: string;
	/** Logical deduplication key (stripped of `.nva` and `___v<hex>`). */
	baseKey: string;
	/** Clean human-readable primary label for UI display. */
	label: string;
	/** Safe human-readable tooltip text (never exposes raw `___v<hex>`). */
	tooltip: string;
	/** True when this logical entry represents the currently selected `nvaModel`. */
	isSelected: boolean;
	/** All raw entries collapsed into this logical entry. */
	groupValues: readonly string[];
}

const BUILTIN_PRESET_KEYS = {
	naia: "nva.preset.naia",
	jina: "nva.preset.jina",
	"jina-anime": "nva.preset.jinaAnime",
	minho: "nva.preset.minho",
	"minho-anime": "nva.preset.minhoAnime",
} as const;

type BuiltinPresetId = keyof typeof BUILTIN_PRESET_KEYS;

const VERSION_SUFFIX_RE = /___v[0-9a-f]+$/i;
const DISAMBIG_HASH_SUFFIX_RE = /___[0-9a-f]{8,}$/i;
const OFFICIAL_THEME_PREFIX_RE = /^(?:shw-theme-official--|theme-official--)/i;
const SHOWCASE_PREFIX_RE = /^showcase-/i;
const OPAQUE_ID_PREFIX_RE = /^(?:shw|avt|thm|nva|studio|item|asset|theme)[_-]/i;
const HEX_HASH_RE = /^[0-9a-f]{12,}$/i;
const SHORT_OPAQUE_HEX_RE = /^(?=.*\d)(?=.*[a-f])[0-9a-f]{8,}$/i;
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_HEX_TOKEN_RE = /^[0-9a-f]{16,}$/i;

function isBuiltinPresetId(value: string): value is BuiltinPresetId {
	return Object.prototype.hasOwnProperty.call(BUILTIN_PRESET_KEYS, value);
}

/** Extract the final filename/folder segment from a raw NVA path or identifier. */
export function getNvaLeafName(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	return trimmed.split(/[/\\]/).filter(Boolean).pop() ?? trimmed;
}

/** True when a raw NVA entry carries a versioned `___v<hex>` suffix. */
export function isVersionedNvaEntry(raw: string): boolean {
	const stem = getNvaLeafName(raw).replace(/\.nva$/i, "");
	return VERSION_SUFFIX_RE.test(stem);
}

/** Strip `.nva` extension and trailing `___v<hex>` version suffix. */
export function stripNvaExtensionAndVersion(raw: string): string {
	return getNvaLeafName(raw)
		.replace(/\.nva$/i, "")
		.replace(VERSION_SUFFIX_RE, "");
}

/**
 * Compute the logical deduplication key for an NVA entry.
 *
 * Strips `.nva` and `___v[0-9a-f]+` so versioned/unversioned copies of the same
 * asset collapse into one logical entry, while keeping the 5 bare built-in
 * bundles distinct from user-uploaded `<preset>.nva` files.
 */
export function getNvaLogicalBaseKey(raw: string): string {
	const leaf = getNvaLeafName(raw);
	const hasNvaExt = /\.nva$/i.test(leaf);
	const baseStem = stripNvaExtensionAndVersion(leaf).toLowerCase();
	if (!hasNvaExt && isBuiltinPresetId(baseStem)) {
		return `builtin:${baseStem}`;
	}
	return baseStem;
}

function isOpaqueInternalName(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return true;
	if (/\.nva$/i.test(trimmed)) return true;
	if (VERSION_SUFFIX_RE.test(trimmed) || /___v[0-9a-f]{6,}/i.test(trimmed)) {
		return true;
	}
	if (OFFICIAL_THEME_PREFIX_RE.test(trimmed)) return true;
	if (/^showcase-(?:shw|avt|thm|item|asset)[_-][0-9a-f]{8,}$/i.test(trimmed)) {
		return true;
	}
	if (HEX_HASH_RE.test(trimmed) || UUID_RE.test(trimmed)) return true;
	if (/^(?:shw|avt|thm|nva|studio|item|asset)[_-][0-9a-f]{8,}$/i.test(trimmed)) {
		return true;
	}
	return false;
}

const FALLBACK_MANIFEST_LANGS: readonly string[] = ["en", "ko"];

function matchesLocaleTag(key: string, tag: string): boolean {
	return key === tag || key.startsWith(`${tag}-`);
}

function resolveLocalizedValue(
	value: unknown,
	locale: string,
): string | null {
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed || null;
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return null;
	}
	const record = value as Record<string, unknown>;
	const entries = Object.entries(record).filter(
		(entry): entry is [string, string] =>
			typeof entry[1] === "string" && entry[1].trim().length > 0,
	);
	if (entries.length === 0) return null;

	const normalizedLocale = locale.trim().toLowerCase();
	const baseLocale = normalizedLocale.split("-")[0] ?? "";
	const tagsToTry = [
		...(normalizedLocale ? [normalizedLocale] : []),
		...(baseLocale && baseLocale !== normalizedLocale ? [baseLocale] : []),
		...FALLBACK_MANIFEST_LANGS,
	];

	for (const tag of tagsToTry) {
		const hit = entries.find(([key]) =>
			matchesLocaleTag(key.trim().toLowerCase(), tag),
		);
		if (hit) return hit[1].trim();
	}
	return entries[0][1].trim();
}

/** Extract a clean localized display name from an NVA manifest metadata object. */
export function extractManifestDisplayName(
	manifest: NvaManifestDisplayMeta | null | undefined,
	locale?: string,
): string | null {
	if (!manifest || typeof manifest !== "object") return null;
	const activeLocale = locale ?? getLocale();
	const meta = manifest.meta;
	const candidates: unknown[] = [
		meta?.displayName,
		meta?.title,
		meta?.name,
		manifest.displayName,
		manifest.title,
		manifest.name,
	];
	for (const candidate of candidates) {
		const text = resolveLocalizedValue(candidate, activeLocale);
		if (text && !isOpaqueInternalName(text)) {
			return text;
		}
	}
	return null;
}

function extractManifestTagline(
	manifest: NvaManifestDisplayMeta | null | undefined,
	locale?: string,
): string | null {
	if (!manifest || typeof manifest !== "object") return null;
	const activeLocale = locale ?? getLocale();
	const text =
		resolveLocalizedValue(manifest.meta?.tagline, activeLocale) ??
		resolveLocalizedValue(manifest.tagline, activeLocale);
	return text && !isOpaqueInternalName(text) ? text : null;
}

function shortFnv4(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i += 1) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0").slice(0, 4);
}

function extractShortDisambigToken(rawRemainder: string, baseKey: string): string {
	const cleaned = rawRemainder
		.replace(DISAMBIG_HASH_SUFFIX_RE, "")
		.replace(OPAQUE_ID_PREFIX_RE, "")
		.replace(/[^0-9a-zA-Z]/g, "")
		.toLowerCase();
	if (cleaned.length >= 4) {
		return cleaned.slice(0, 4);
	}
	return shortFnv4(baseKey);
}

function isOpaqueRemainder(remainder: string): boolean {
	const clean = remainder
		.replace(DISAMBIG_HASH_SUFFIX_RE, "")
		.trim();
	if (!clean) return true;
	if (HEX_HASH_RE.test(clean) || SHORT_OPAQUE_HEX_RE.test(clean) || UUID_RE.test(clean)) {
		return true;
	}
	const afterIdPrefix = clean.replace(OPAQUE_ID_PREFIX_RE, "");
	if (
		afterIdPrefix !== clean &&
		(HEX_HASH_RE.test(afterIdPrefix) ||
			SHORT_OPAQUE_HEX_RE.test(afterIdPrefix) ||
			UUID_RE.test(afterIdPrefix))
	) {
		return true;
	}
	return false;
}

function humanizeToken(token: string): string {
	if (/^[a-z][a-z0-9]*$/.test(token)) {
		return token[0].toUpperCase() + token.slice(1);
	}
	return token;
}

function humanizeStem(stem: string): string | null {
	const cleaned = stem
		.replace(DISAMBIG_HASH_SUFFIX_RE, "")
		.replace(/__v\d+$/i, "")
		.trim();
	if (!cleaned || isOpaqueRemainder(cleaned)) return null;
	const tokens = cleaned
		.split(/[-_\s]+/)
		.filter((token) => token.length > 0 && !LONG_HEX_TOKEN_RE.test(token));
	if (tokens.length === 0) return null;
	const joined = tokens.map(humanizeToken).join(" ").trim();
	if (!joined || isOpaqueInternalName(joined)) return null;
	return joined;
}

function resolveBuiltinPresetLabel(
	presetId: BuiltinPresetId,
	labels?: NvaDisplayLabels,
): string {
	const override = labels?.presets?.[presetId]?.trim();
	if (override) return override;
	return t(BUILTIN_PRESET_KEYS[presetId]);
}

function resolveFallbackCategoryLabel(
	category: "officialTheme" | "showcase" | "custom",
	labels?: NvaDisplayLabels,
): string {
	if (category === "officialTheme") {
		return labels?.officialTheme?.trim() || t("nva.fallback.officialTheme");
	}
	if (category === "showcase") {
		return labels?.showcase?.trim() || t("nva.fallback.showcase");
	}
	return labels?.custom?.trim() || t("nva.fallback.custom");
}

function lookupManifestForGroup(
	groupValues: readonly string[],
	preferredValue: string,
	baseStem: string,
	manifests: NvaDisplayOptions["manifests"],
): NvaManifestDisplayMeta | null {
	if (!manifests) return null;
	const ordered = [
		preferredValue,
		...groupValues.filter((v) => v !== preferredValue),
	];
	for (const item of ordered) {
		const leaf = getNvaLeafName(item);
		const hit = manifests[item] ?? manifests[leaf];
		if (hit) return hit;
	}
	return manifests[baseStem] ?? manifests[baseStem.toLowerCase()] ?? null;
}

function matchesRawOrLogical(
	candidate: string | undefined,
	groupValues: readonly string[],
	baseKey: string,
): boolean {
	if (!candidate) return false;
	const trimmed = candidate.trim();
	if (!trimmed) return false;
	if (resolveWebNvaSelection(trimmed, groupValues) !== null) return true;
	return getNvaLogicalBaseKey(trimmed) === baseKey;
}

function lookupExternalMetadataName(
	groupValues: readonly string[],
	baseKey: string,
	baseStem: string,
	options?: NvaDisplayOptions,
): string | null {
	const baseStemLower = baseStem.toLowerCase();
	const strippedShowcaseId = baseStemLower.replace(SHOWCASE_PREFIX_RE, "");
	const strippedOfficialId = baseStemLower.replace(OFFICIAL_THEME_PREFIX_RE, "");

	if (options?.characterThemes?.length) {
		const exactTheme = options.characterThemes.find((theme) =>
			theme.nvaModel
				? resolveWebNvaSelection(theme.nvaModel, groupValues) !== null
				: false,
		);
		const matchedTheme =
			exactTheme ??
			options.characterThemes.find(
				(theme) =>
					matchesRawOrLogical(theme.nvaModel, groupValues, baseKey) ||
					(theme.id
						? theme.id.toLowerCase() === baseStemLower ||
							theme.id.toLowerCase() === strippedOfficialId
						: false),
			);
		const themeName = matchedTheme?.name?.trim();
		if (themeName && !isOpaqueInternalName(themeName)) {
			return themeName;
		}
	}

	if (options?.characterCards?.length) {
		const exactCard = options.characterCards.find((card) =>
			card.nvaModel
				? resolveWebNvaSelection(card.nvaModel, groupValues) !== null
				: false,
		);
		const matchedCard =
			exactCard ??
			options.characterCards.find(
				(card) =>
					matchesRawOrLogical(card.nvaModel, groupValues, baseKey) ||
					(card.showcaseId
						? card.showcaseId.toLowerCase() === baseStemLower ||
							card.showcaseId.toLowerCase() === strippedShowcaseId
						: false),
			);
		const cardName = matchedCard?.name?.trim();
		if (cardName && !isOpaqueInternalName(cardName)) {
			return cardName;
		}
	}

	if (options?.showcaseCatalog?.length) {
		const matchedCatalog = options.showcaseCatalog.find((item) => {
			const idLower = item.id.trim().toLowerCase();
			return (
				idLower === baseStemLower ||
				idLower === strippedShowcaseId ||
				idLower === strippedOfficialId ||
				(item.bundle ? item.bundle.toLowerCase() === baseStemLower : false)
			);
		});
		const catalogName = (matchedCatalog?.title ?? matchedCatalog?.name)?.trim();
		if (catalogName && !isOpaqueInternalName(catalogName)) {
			return catalogName;
		}
	}

	return null;
}

function chooseGroupWinner(
	groupValues: readonly string[],
	options?: NvaDisplayOptions,
): { winner: string; isSelected: boolean } {
	if (options?.selectedNvaModel) {
		const selectedHit = resolveWebNvaSelection(
			options.selectedNvaModel,
			groupValues,
		);
		if (selectedHit !== null) {
			return { winner: selectedHit, isSelected: true };
		}
	}

	const versioned = groupValues.filter(isVersionedNvaEntry);
	if (versioned.length === 1) {
		return { winner: versioned[0], isSelected: false };
	}
	if (versioned.length > 1) {
		const referenced = versioned.find(
			(v) =>
				options?.characterThemes?.some(
					(theme) =>
						theme.nvaModel && resolveWebNvaSelection(theme.nvaModel, [v]) === v,
				) ||
				options?.characterCards?.some(
					(card) =>
						card.nvaModel && resolveWebNvaSelection(card.nvaModel, [v]) === v,
				),
		);
		return {
			winner: referenced ?? versioned[versioned.length - 1],
			isSelected: false,
		};
	}

	return { winner: groupValues[0], isSelected: false };
}

interface PendingDisplayItem {
	value: string;
	baseKey: string;
	baseLabel: string;
	disambigToken: string;
	tooltipExtra: string | null;
	isSelected: boolean;
	groupValues: readonly string[];
}

/**
 * Deduplicate and label raw NVA entries for selector UI display.
 *
 * Priority:
 * 1) Embedded/cached `manifest.json` display name (`name`/`title`/`displayName`,
 *    localized if object) or matching `characterThemes`/`characterCards`/showcase
 *    catalog metadata.
 * 2) Built-in preset labels (`naia`, `jina`, `jina-anime`, `minho`, `minho-anime`).
 * 3) Safe readable fallback stripping `.nva`, `showcase-`, `shw-theme-official--`,
 *    and `___v<hex>` without exposing raw 16+ char hex hashes as the main label.
 */
export function resolveNvaDisplayEntries(
	entries: readonly string[],
	options?: NvaDisplayOptions,
): NvaDisplayEntry[] {
	const groups = new Map<string, string[]>();
	for (const raw of entries) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const baseKey = getNvaLogicalBaseKey(trimmed);
		const bucket = groups.get(baseKey);
		if (!bucket) {
			groups.set(baseKey, [trimmed]);
		} else if (!bucket.includes(trimmed)) {
			bucket.push(trimmed);
		}
	}

	const locale = options?.locale ?? getLocale();
	const pending: PendingDisplayItem[] = [];

	for (const [baseKey, groupValues] of groups.entries()) {
		const { winner, isSelected } = chooseGroupWinner(groupValues, options);
		const leaf = getNvaLeafName(winner);
		const hasNvaExt = /\.nva$/i.test(leaf);
		const baseStem = stripNvaExtensionAndVersion(leaf);
		const baseStemLower = baseStem.toLowerCase();
		const isBuiltinBare = !hasNvaExt && isBuiltinPresetId(baseStemLower);

		let baseLabel: string | null = null;
		let tooltipExtra: string | null = null;
		let disambigSource = baseStem;

		// Priority 1a: embedded/cached manifest.json display name
		const manifest = lookupManifestForGroup(
			groupValues,
			winner,
			baseStem,
			options?.manifests,
		);
		const manifestName = extractManifestDisplayName(manifest, locale);
		if (manifestName) {
			baseLabel = manifestName;
			tooltipExtra = extractManifestTagline(manifest, locale);
		}

		// Priority 1b: characterThemes / characterCards / showcaseCatalog
		// (Skip theme/card hijacking for the 5 bare built-in presets, since
		// multiple user themes may reuse a built-in bundle like "jina".)
		if (!baseLabel && !isBuiltinBare) {
			const externalName = lookupExternalMetadataName(
				groupValues,
				baseKey,
				baseStem,
				options,
			);
			if (externalName) {
				baseLabel = externalName;
			}
		}

		// Priority 2: known built-in preset labels
		if (!baseLabel && isBuiltinBare) {
			baseLabel = resolveBuiltinPresetLabel(baseStemLower, options?.labels);
		}

		// Priority 3: safe readable fallback
		if (!baseLabel) {
			if (OFFICIAL_THEME_PREFIX_RE.test(baseStem)) {
				const remainder = baseStem.replace(OFFICIAL_THEME_PREFIX_RE, "");
				disambigSource = remainder || baseStem;
				baseLabel =
					humanizeStem(remainder) ??
					resolveFallbackCategoryLabel("officialTheme", options?.labels);
			} else if (SHOWCASE_PREFIX_RE.test(baseStem)) {
				const remainder = baseStem.replace(SHOWCASE_PREFIX_RE, "");
				disambigSource = remainder || baseStem;
				baseLabel =
					humanizeStem(remainder) ??
					resolveFallbackCategoryLabel("showcase", options?.labels);
			} else {
				disambigSource = baseStem;
				baseLabel =
					humanizeStem(baseStem) ??
					resolveFallbackCategoryLabel("custom", options?.labels);
			}
		}

		const disambigToken = extractShortDisambigToken(disambigSource, baseKey);
		pending.push({
			value: winner,
			baseKey,
			baseLabel,
			disambigToken,
			tooltipExtra,
			isSelected,
			groupValues,
		});
	}

	// Count collisions on baseLabel (case-insensitive)
	const labelCounts = new Map<string, number>();
	for (const item of pending) {
		const norm = item.baseLabel.toLocaleLowerCase();
		labelCounts.set(norm, (labelCounts.get(norm) ?? 0) + 1);
	}

	// Disambiguate colliding labels with a short 4-char suffix, ensuring global uniqueness.
	const usedFinalLabels = new Set<string>();
	return pending.map((item) => {
		const norm = item.baseLabel.toLocaleLowerCase();
		const needsDisambig = (labelCounts.get(norm) ?? 0) > 1;
		let label = item.baseLabel;
		if (needsDisambig) {
			const withToken = `${item.baseLabel} (${item.disambigToken})`;
			if (!usedFinalLabels.has(withToken.toLocaleLowerCase())) {
				label = withToken;
			} else {
				const withHash = `${item.baseLabel} (${shortFnv4(item.baseKey)})`;
				if (!usedFinalLabels.has(withHash.toLocaleLowerCase())) {
					label = withHash;
				} else {
					let seq = 2;
					let candidate = `${item.baseLabel} (${item.disambigToken}-${seq})`;
					while (usedFinalLabels.has(candidate.toLocaleLowerCase())) {
						seq += 1;
						candidate = `${item.baseLabel} (${item.disambigToken}-${seq})`;
					}
					label = candidate;
				}
			}
		}
		usedFinalLabels.add(label.toLocaleLowerCase());

		const tooltip =
			item.tooltipExtra && item.tooltipExtra !== label
				? `${label} — ${item.tooltipExtra}`
				: label;

		return {
			value: item.value,
			baseKey: item.baseKey,
			label,
			tooltip,
			isSelected: item.isSelected,
			groupValues: item.groupValues,
		};
	});
}

/**
 * Format a single NVA identifier into a clean display label.
 * When `entries` is provided, reuses full list deduping & disambiguation so the
 * label matches the picker button exactly.
 */
export function resolveNvaDisplayLabel(
	rawName: string,
	options?: NvaDisplayOptions & { entries?: readonly string[] },
): string {
	const trimmed = rawName.trim();
	if (!trimmed) return "";
	if (options?.entries && options.entries.length > 0) {
		const resolved = resolveNvaDisplayEntries(options.entries, {
			...options,
			selectedNvaModel: trimmed,
		});
		const hit =
			resolved.find((entry) => entry.isSelected) ??
			resolved.find(
				(entry) => entry.baseKey === getNvaLogicalBaseKey(trimmed),
			);
		if (hit) return hit.label;
	}
	const [single] = resolveNvaDisplayEntries([trimmed], {
		...options,
		selectedNvaModel: trimmed,
	});
	return single?.label ?? "";
}
