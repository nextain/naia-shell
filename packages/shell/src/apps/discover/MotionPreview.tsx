import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import {
	resolveWebPublicAssetUrl,
	WEB_BACKGROUND_ASSETS,
} from "../../lib/web-runtime/web-assets";
import { sniffBackgroundExtFromBytes } from "../../lib/web-runtime/web-studio-handoff";
import type { PublicItem } from "./catalog";
import type { GalleryIntent } from "./GalleryButton";

export type MotionPreviewState =
	| "loading"
	| "error"
	| "ready"
	| "saving"
	| "saveError";

const ALLOWED_BACKDROP_MIME_TO_EXT: Readonly<Record<string, string>> = {
	"video/mp4": "mp4",
	"video/webm": "webm",
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
	"image/avif": "avif",
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
	mp4: "video/mp4",
	webm: "video/webm",
	mov: "video/quicktime",
	png: "image/png",
	jpg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	avif: "image/avif",
	bmp: "image/bmp",
};

/**
 * Fetch a public showcase backdrop (video or still image) and sniff its magic
 * bytes so mislabeled Content-Type headers (e.g. image/webp for PNG bytes)
 * resolve to the true extension and MIME type before storage/playability checks.
 */
export async function fetchPublicBackdropFile(
	itemId: string,
	mediaUrl: string,
): Promise<File> {
	if (mediaUrl !== "/api/showcase/" + itemId + "/backdrop/media") {
		throw new Error("untrusted_backdrop_url");
	}
	const res = await fetch(mediaUrl, {
		credentials: "omit",
		redirect: "error",
		signal: AbortSignal.timeout(30000),
	});
	const declaredSize = res.headers.get("content-length");
	const size = Number(declaredSize);
	const rawType = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	const limit = 100 * 1024 * 1024;
	const headerAllowed =
		rawType !== undefined &&
		(rawType in ALLOWED_BACKDROP_MIME_TO_EXT ||
			rawType === "application/octet-stream");
	if (
		!res.ok ||
		!res.body ||
		!headerAllowed ||
		(declaredSize !== null &&
			(!Number.isSafeInteger(size) || size < 1 || size > limit))
	) {
		throw new Error("invalid_backdrop_response");
	}
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		received += chunk.value.byteLength;
		if (received > limit) {
			await reader.cancel();
			throw new Error("backdrop_too_large");
		}
		chunks.push(chunk.value.slice());
	}
	if (!received || (declaredSize !== null && received !== size)) {
		throw new Error("backdrop_size_mismatch");
	}
	const bytes = new Uint8Array(received);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	const sniffedExt = sniffBackgroundExtFromBytes(bytes);
	const fallbackExt =
		rawType && rawType in ALLOWED_BACKDROP_MIME_TO_EXT
			? ALLOWED_BACKDROP_MIME_TO_EXT[rawType]
			: null;
	const ext = sniffedExt ?? fallbackExt;
	if (!ext) {
		throw new Error("unsupported_backdrop_bytes");
	}
	const mime = EXT_TO_MIME[ext] ?? rawType ?? "application/octet-stream";
	return new File([bytes], `${itemId}.${ext}`, { type: mime });
}

const bundled: Record<string, string> = {
	"naia-starlight-lake-live.mp4": "official-night-lounge-backdrop",
	"naia-autumn-office-live.mp4": "official-autumn-office-backdrop",
	"naia-rainy-studio-live.mp4": "official-rainy-office-backdrop",
	"naia-sky-garden-live.mp4": "official-sunset-terrace-backdrop",
};
export function localMotions(): PublicItem[] {
	return WEB_BACKGROUND_ASSETS.filter(
		(entry) => entry.kind === "video" && bundled[entry.filename],
	).map((entry) => ({
		kind: "backdrop",
		id: bundled[entry.filename],
		title: entry.label,
		description: "",
		thumbnail: resolveWebPublicAssetUrl(
			entry.url.replace("-live.mp4", ".webp"),
		),
		motion: resolveWebPublicAssetUrl(entry.url),
		localFile: entry.filename,
	}));
}
export function MotionPreview({
	item,
	intent,
	onReturn,
	hideAction = false,
	onStateChange,
}: {
	item: PublicItem;
	intent: GalleryIntent;
	onReturn?: () => void;
	hideAction?: boolean;
	onStateChange?: (state: MotionPreviewState) => void;
}) {
	const [state, setState] = useState<MotionPreviewState>("loading");
	useEffect(() => {
		onStateChange?.(state);
	}, [state, onStateChange]);
	// Bundled previews can run in memory. Public imports require browser file storage.
	const needsSecureStorage = !item.localFile && window.isSecureContext === false;
	async function apply() {
		if (needsSecureStorage || (state !== "ready" && state !== "saveError") || !item.motion) return;
		setState("saving");
		try {
			if (item.localFile && intent.onBundled) {
				await intent.onBundled(item.localFile);
			} else if (intent.onImport && item.motion) {
				const file = await fetchPublicBackdropFile(item.id, item.motion);
				await intent.onImport(file);
			} else throw Error();
			setState("ready");
			onReturn?.();
		} catch {
			setState("saveError");
		}
	}
	return (
		<div className="motion-preview">
			<video
				data-testid="motion-preview"
				src={item.motion}
				controls
				playsInline
				autoPlay
				muted
				loop
				preload="metadata"
				onLoadedData={() =>
					setState((current) => (current === "loading" ? "ready" : current))
				}
				onError={() => setState("error")}
			/>
			{state === "saving" && (
				<p
					role="status"
					className="discover-status-applying"
					data-testid="motion-applying-status"
				>
					<span className="discover-spinner" aria-hidden="true" />
					{t("studioNvaApply.applying")}
				</p>
			)}
			{state === "saveError" && <p role="alert">{t("settings.saveFailed")}</p>}
			{state === "error" ? (
				<p role="alert">{t("design.motionUnavailable")}</p>
			) : needsSecureStorage ? (
				<p role="status">{t("design.motionSecureOrigin")}</p>
			) : !hideAction ? (
				<button
					data-track-id="web.motion-preview.motion-apply"
					className="discover-primary-btn"
					type="button"
					aria-busy={state === "saving" ? "true" : undefined}
					disabled={state !== "ready" && state !== "saveError"}
					onClick={apply}
					data-testid="motion-apply"
				>
					{state === "saving" ? (
						<>
							<span className="discover-spinner" aria-hidden="true" />
							{t("studioNvaApply.applying")}
						</>
					) : window.location.protocol === "http:" &&
					window.isSecureContext === false ? (
						t("design.tryWallpaper")
					) : (
						t("design.useWallpaper")
					)}
				</button>
			) : null}
		</div>
	);
}
