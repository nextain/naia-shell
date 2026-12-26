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
						!image.includes("..")) ||
					(/^https:\/\/stnaiapub83b29893\.blob\.core\.windows\.net\/releases\/apps\/[a-z0-9_.-]+\/[0-9a-z.-]+\/thumbnail\.(png|webp)$/i.test(
						image,
					) &&
						!image.includes("..")) ||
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
			items.push({
				kind: "app",
				id,
				thumbnail,
				price: app.priceCredits ?? 0,
				...localizeStoreProduct(app, locale),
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
