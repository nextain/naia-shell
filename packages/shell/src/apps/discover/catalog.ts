import {
	getWebNvaThumbnailUrl,
	resolveWebPublicAssetUrl,
	WEB_BACKGROUND_ASSETS,
} from "../../lib/web-runtime/web-assets";
import {
	localizeStoreProduct,
	normalizePortalCatalogApp,
} from "../../lib/app-catalog";

export type Kind = "app" | "avatar" | "theme" | "backdrop";
export type AppStoreCategory = "edu" | "tool" | "ent";
export interface PublicItem {
	id: string;
	kind: Kind;
	title: string;
	description: string;
	thumbnail?: string;
	motion?: string;
	backdropMediaUrl?: string;
	localFile?: string;
	price?: number;
	download?: boolean;
	bundle?: "naia" | "jina" | "jina-anime" | "minho" | "minho-anime";
	version?: string;
	updatedAt?: string;
	category?: AppStoreCategory;
	trailerUrl?: string;
	naiaDoes?: string;
	tags?: string[];
	screenshots?: string[];
	manualUrl?: string;
}

const KNOWN_STORE_CATEGORIES: Readonly<Record<string, AppStoreCategory>> = {
	"land.naia.llm-atlas": "edu",
	"land.naia.blackjack": "edu",
	"land.naia.nts-edu-helper": "edu",
	"land.naia.slides": "tool",
	"land.naia.ieumoffice": "tool",
	"land.naia.cloud-drive-sync": "tool",
	"land.naia.office-rhwp": "tool",
	"land.naia.word": "tool",
	"land.naia.cafelua-tarot": "ent",
	"land.naia.charcard": "ent",
	"lab.ludex.yeoul-madi-studio": "ent",
};

const SAFE_TRAILER_VERSION_RE = /^[0-9a-zA-Z._-]{1,128}$/;
const SAFE_TRAILER_LANG_RE = /^[a-z]{2}$/;
const SAFE_RELATIVE_TRAILER_RE =
	/^\/(?:films|assets\/apps)\/[a-zA-Z0-9_./-]+\.(?:mp4|webm)$/i;
const SAFE_BLOB_TRAILER_RE =
	/^https:\/\/stnaiapub83b29893\.blob\.core\.windows\.net\/releases\/apps\/[a-zA-Z0-9_./-]+\.(?:mp4|webm)$/i;
const SAFE_RELATIVE_IMAGE_RE =
	/^\/(?:assets\/apps|branding)\/[a-zA-Z0-9_./-]+$/;
const SAFE_BLOB_IMAGE_RE =
	/^https:\/\/stnaiapub83b29893\.blob\.core\.windows\.net\/releases\/apps\/[a-zA-Z0-9_./-]+\.(?:png|webp|jpg|jpeg)$/i;
const SAFE_HOSTED_APP_IMAGE_RE =
	/^(?:https:\/\/(?:www|dev)\.naia\.land)?\/app\/hosted-apps\/([a-zA-Z0-9._-]+)\/[a-zA-Z0-9_./-]+\.(?:png|webp|jpg|jpeg)$/i;
const SAFE_RELATIVE_MANUAL_RE = /^\/[a-z]{2}\/manual\/[a-zA-Z0-9._/-]+$/;

export function sanitizeStoreTrailerUrl(
	raw: unknown,
	appId: string,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim();
	if (
		!s ||
		s.length > 512 ||
		s.includes("#") ||
		s.includes("..") ||
		/[\s\\]/.test(s)
	) {
		return undefined;
	}
	if (s.startsWith("/api/apps/")) {
		if (!publicId.test(appId)) return undefined;
		const qIdx = s.indexOf("?");
		const pathname = qIdx === -1 ? s : s.slice(0, qIdx);
		const expectedRaw = `/api/apps/${appId}/trailer`;
		const expectedEncoded = `/api/apps/${encodeURIComponent(appId)}/trailer`;
		if (pathname !== expectedRaw && pathname !== expectedEncoded) {
			return undefined;
		}
		if (qIdx === -1) return pathname;
		const query = s.slice(qIdx + 1);
		if (!query) return undefined;
		const seenKeys = new Set<string>();
		for (const part of query.split("&")) {
			const eq = part.indexOf("=");
			if (eq <= 0) return undefined;
			const key = part.slice(0, eq);
			const val = part.slice(eq + 1);
			if (seenKeys.has(key)) return undefined;
			seenKeys.add(key);
			if (key === "version") {
				if (!SAFE_TRAILER_VERSION_RE.test(val)) return undefined;
			} else if (key === "lang") {
				if (!SAFE_TRAILER_LANG_RE.test(val)) return undefined;
			} else {
				return undefined;
			}
		}
		return s;
	}
	if (SAFE_RELATIVE_TRAILER_RE.test(s) && !s.includes("//")) {
		return s;
	}
	if (
		SAFE_BLOB_TRAILER_RE.test(s) &&
		!s.slice("https://".length).includes("//")
	) {
		return s;
	}
	return undefined;
}

export function resolveStoreTrailerUrl(
	raw: Record<string, unknown>,
	appId: string,
	locale: string,
): string | undefined {
	const baseLang = (locale.split("-")[0] ?? "en").toLowerCase();
	const candidates: unknown[] = [];
	const trailerUrls = raw.trailerUrls;
	if (
		trailerUrls &&
		typeof trailerUrls === "object" &&
		!Array.isArray(trailerUrls)
	) {
		const map = trailerUrls as Record<string, unknown>;
		if (locale in map) candidates.push(map[locale]);
		if (baseLang !== locale && baseLang in map) candidates.push(map[baseLang]);
	}
	if (baseLang === "ko") {
		candidates.push(raw.trailerUrlKo, raw.trailerUrl, raw.trailerUrlEn);
	} else {
		candidates.push(raw.trailerUrlEn, raw.trailerUrl, raw.trailerUrlKo);
	}
	for (const candidate of candidates) {
		const sanitized = sanitizeStoreTrailerUrl(candidate, appId);
		if (sanitized) return sanitized;
	}
	return undefined;
}

export function sanitizeStoreAssetImageUrl(
	raw: unknown,
	appId?: string,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim();
	if (
		!s ||
		s.length > 512 ||
		s.includes("#") ||
		s.includes("?") ||
		s.includes("..") ||
		/%2e%2e/i.test(s) ||
		/[\s\\]/.test(s)
	) {
		return undefined;
	}
	if (SAFE_RELATIVE_IMAGE_RE.test(s) && !s.includes("//")) {
		return s;
	}
	if (
		SAFE_BLOB_IMAGE_RE.test(s) &&
		!s.slice("https://".length).includes("//")
	) {
		return s;
	}
	const hostedMatch = SAFE_HOSTED_APP_IMAGE_RE.exec(s);
	if (hostedMatch) {
		const pathPart = s.startsWith("https://")
			? s.slice("https://".length)
			: s;
		if (pathPart.includes("//")) return undefined;
		if (appId !== undefined && hostedMatch[1] !== appId) return undefined;
		return s;
	}
	return undefined;
}

export function sanitizeStoreManualUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim();
	if (
		!s ||
		s.length > 512 ||
		s.includes("..") ||
		/%2e%2e/i.test(s) ||
		/[\s\\]/.test(s)
	) {
		return undefined;
	}
	if (SAFE_RELATIVE_MANUAL_RE.test(s) && !s.includes("//")) {
		return s;
	}
	if (
		s.startsWith("https://www.naia.land/") ||
		s.startsWith("https://dev.naia.land/")
	) {
		try {
			const parsed = new URL(s);
			if (
				parsed.protocol === "https:" &&
				(parsed.host === "www.naia.land" || parsed.host === "dev.naia.land") &&
				!parsed.username &&
				!parsed.password &&
				!parsed.pathname.includes("..") &&
				!/%2e%2e/i.test(parsed.pathname)
			) {
				return parsed.toString();
			}
		} catch {
			return undefined;
		}
	}
	return undefined;
}

export function resolveStoreCategory(
	rawCategory: unknown,
	appId: string,
): AppStoreCategory | undefined {
	if (rawCategory === "edu" || rawCategory === "tool" || rawCategory === "ent") {
		return rawCategory;
	}
	return KNOWN_STORE_CATEGORIES[appId];
}

function parseSemverParts(raw: string | undefined): [number, number, number] | null {
	if (typeof raw !== "string") return null;
	const cleaned = raw.trim().replace(/^[vV]/, "").split(/[-+]/)[0] ?? "";
	if (!cleaned) return null;
	const parts = cleaned.split(".");
	if (parts.length < 1 || parts.length > 3) return null;
	const nums: [number, number, number] = [0, 0, 0];
	for (let i = 0; i < parts.length; i++) {
		if (!/^\d+$/.test(parts[i])) return null;
		nums[i] = Number.parseInt(parts[i], 10);
	}
	return nums;
}

/**
 * Compare installed vs latest semver strings.
 * Returns > 0 when latest > installed, 0 when equal or unparseable, < 0 when installed > latest.
 */
export function compareSemver(
	installed: string | undefined,
	latest: string | undefined,
): number {
	const a = parseSemverParts(installed);
	const b = parseSemverParts(latest);
	if (!a || !b) return 0;
	for (let i = 0; i < 3; i++) {
		if (b[i] !== a[i]) return b[i] > a[i] ? 1 : -1;
	}
	return 0;
}
const OFFICIAL_AVATAR_BUNDLES: Readonly<
	Record<string, NonNullable<PublicItem["bundle"]>>
> = {
	"official-naia-default-avatar": "naia",
	"official-jina-original-avatar": "jina",
	"official-jina-anime-avatar": "jina-anime",
	"official-minho-original-avatar": "minho",
	"official-minho-anime-avatar": "minho-anime",
};
export const OFFICIAL_BACKDROP_FILES: Readonly<Record<string, string>> = {
	"official-night-lounge-backdrop": "naia-starlight-lake-live.mp4",
	"official-autumn-office-backdrop": "naia-autumn-office-live.mp4",
	"official-rainy-office-backdrop": "naia-rainy-studio-live.mp4",
	"official-sunset-terrace-backdrop": "naia-sky-garden-live.mp4",
};
const publicId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const text = (s: unknown) =>
	typeof s === "string" ? s.trim().slice(0, 2300) : "";
export function publicLink(
	item: Pick<PublicItem, "kind" | "id">,
	locale: string,
	origin: string,
) {
	if (
		!publicId.test(item.id) ||
		!["app", "avatar", "theme", "backdrop"].includes(item.kind)
	)
		return "";
	const host =
		origin === "https://dev.naia.land" ? origin : "https://www.naia.land";
	const lang = /^[a-z]{2}$/.test(locale) ? locale : "en";
	const path =
		item.kind === "app"
			? "/apps/" + item.id
			: "/naia-studio?item=" + item.kind + ":" + item.id + "&view=page";
	return host + "/" + lang + path;
}

// Only explicitly public catalog rows can become share targets. No current
// URL, account, draft, handoff token, author ID or signed media URL is copied.
export function readCatalog(
	data: unknown,
	store: boolean,
	locale: string,
): PublicItem[] {
	if (!data || typeof data !== "object") throw new Error("catalog_format");
	const rows = (data as Record<string, unknown>)[store ? "apps" : "items"];
	if (!Array.isArray(rows)) throw new Error("catalog_format");
	const items: PublicItem[] = [];
	const seen = new Set<string>();
	for (const raw of rows) {
		if (!raw || typeof raw !== "object") continue;
		const id = text(store ? raw.slug || raw.id : raw.id);
		const kind = store ? "app" : raw.kind;
		if (!publicId.test(id) || seen.has(kind + ":" + id)) continue;
		if (raw.visibility != null && raw.visibility !== "public") continue;
		const image = text(raw.thumbnailUrl);
		const bundle =
			kind === "avatar" && raw.isOfficial === true
				? OFFICIAL_AVATAR_BUNDLES[id]
				: undefined;
		const localFile =
			kind === "backdrop" && raw.isOfficial === true
				? OFFICIAL_BACKDROP_FILES[id]
				: undefined;
		const bundledBackdrop = localFile
			? WEB_BACKGROUND_ASSETS.find((entry) => entry.filename === localFile)
			: undefined;
		const thumbnail = bundle
			? (getWebNvaThumbnailUrl(bundle) ?? undefined)
			: (/^\/(assets|branding|studio\/backdrops)\/[a-zA-Z0-9_./-]+$/.test(
						image,
					) &&
						!image.includes("..") &&
						!/%2e%2e/i.test(image)) ||
					(/^https:\/\/stnaiapub83b29893\.blob\.core\.windows\.net\/releases\/apps\/[a-z0-9_.-]+\/[0-9a-z.-]+\/thumbnail\.(png|webp)$/i.test(
						image,
					) &&
						!image.includes("..") &&
						!/%2e%2e/i.test(image)) ||
					(store && sanitizeStoreAssetImageUrl(image, id) === image) ||
					image === "/api/showcase/" + id + "/avatar/thumbnail" ||
					image === "/api/showcase/" + id + "/backdrop/thumbnail"
				? image
				: bundledBackdrop
					? resolveWebPublicAssetUrl(
							bundledBackdrop.url.replace("-live.mp4", ".webp"),
						)
					: undefined;
		if (store) {
			const app = normalizePortalCatalogApp(raw);
			if (
				!app ||
				raw.visibility !== "public" ||
				raw.comingSoon ||
				app.appId !== id ||
				(app.offeredLocales && !app.offeredLocales.includes(locale))
			)
				continue;
			const rawRec = raw as Record<string, unknown>;
			const version = text(rawRec.version).slice(0, 64) || undefined;
			const updatedAt = text(rawRec.updatedAt).slice(0, 64) || undefined;
			const category = resolveStoreCategory(rawRec.category, id);
			const trailerUrl = resolveStoreTrailerUrl(rawRec, id, locale);
			const naiaDoes = text(rawRec.naiaDoes).slice(0, 600) || undefined;
			const tags = Array.isArray(rawRec.tags)
				? (() => {
						const out: string[] = [];
						const seenTags = new Set<string>();
						for (const entry of rawRec.tags) {
							const tag = text(entry).slice(0, 64);
							if (!tag) continue;
							const lower = tag.toLowerCase();
							if (seenTags.has(lower)) continue;
							seenTags.add(lower);
							out.push(tag);
							if (out.length >= 12) break;
						}
						return out;
					})()
				: undefined;
			const screenshots = Array.isArray(rawRec.screenshots)
				? [
						...new Set(
							rawRec.screenshots
								.map((entry) => sanitizeStoreAssetImageUrl(entry, id))
								.filter((u): u is string => Boolean(u)),
						),
					].slice(0, 12)
				: undefined;
			const manualUrl = sanitizeStoreManualUrl(rawRec.manualUrl);
			items.push({
				kind: "app",
				id,
				thumbnail,
				price: app.priceCredits ?? 0,
				...localizeStoreProduct(app, locale),
				...(version ? { version } : {}),
				...(updatedAt ? { updatedAt } : {}),
				...(category ? { category } : {}),
				...(trailerUrl ? { trailerUrl } : {}),
				...(naiaDoes ? { naiaDoes } : {}),
				...(tags && tags.length > 0 ? { tags } : {}),
				...(screenshots && screenshots.length > 0 ? { screenshots } : {}),
				...(manualUrl ? { manualUrl } : {}),
			});
		} else if (
			["avatar", "theme", "backdrop"].includes(kind) &&
			text(raw.title)
		) {
			const motion =
				kind === "backdrop"
					? bundledBackdrop
						? resolveWebPublicAssetUrl(bundledBackdrop.url)
						: raw.previewVideoUrl === "/api/showcase/" + id + "/backdrop/media"
							? raw.previewVideoUrl
							: undefined
					: undefined;
			const backdropMediaUrl =
				kind === "backdrop" && !raw.isOfficial
					? "/api/showcase/" + id + "/backdrop/media"
					: undefined;
			items.push({
				kind,
				id,
				thumbnail,
				bundle,
				motion,
				...(backdropMediaUrl ? { backdropMediaUrl } : {}),
				...(localFile ? { localFile } : {}),
				title: text(raw.title),
				description: text(raw.summary) || text(raw.description),
				download: !raw.isOfficial && !!raw.avatarId && kind === "avatar",
			});
		}
		seen.add(kind + ":" + id);
	}
	return items;
}
