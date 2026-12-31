import type { WebBackgroundAsset } from "./web-runtime/web-assets";

/** Match only the bundled catalog. A personal file can have the same name. */
export function findBackgroundVariants(
	active: string,
	paths: readonly string[],
	assets: readonly WebBackgroundAsset[],
): { image: string; video: string } | null {
	const matches = (path: string, item: WebBackgroundAsset) =>
		path === item.filename || path === item.url || path === "/app" + item.url;
	const selected = assets.find((item) => matches(active, item));
	if (!selected) return null;
	const stem = selected.filename.replace(/(?:-live\.mp4|\.webp)$/, "");
	const variant = (kind: "image" | "video", suffix: string) => {
		const item = assets.find((entry) => entry.kind === kind && entry.filename === stem + suffix);
		return item && paths.find((path) => matches(path, item));
	};
	const image = variant("image", ".webp");
	const video = variant("video", "-live.mp4");
	return image && video ? { image, video } : null;
}
