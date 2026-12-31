import { useEffect, useState } from "react";
import type { NaiaZipImportResult } from "../lib/naia-theme-import";
import { defaultClipOf } from "../lib/nva";
import {
	parseWebNvaZipBytes,
	validateWebNvaArchiveIntegrity,
} from "../lib/web-runtime/web-nva-archive";

type PreviewBundle = Pick<NaiaZipImportResult, "nvaBytes" | "backgrounds"> & {
	theme: Pick<NaiaZipImportResult["theme"], "backgroundVideo">;
};

const mediaTypes: Record<string, string> = {
	webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
	avif: "image/avif", gif: "image/gif", mp4: "video/mp4", webm: "video/webm",
};

function PreviewMedia({ blob, className }: { blob: Blob; className: string }) {
	const [source, setSource] = useState<{ blob: Blob; url: string }>();
	useEffect(() => {
		if (typeof URL.createObjectURL !== "function") return;
		const url = URL.createObjectURL(blob);
		setSource({ blob, url });
		return () => URL.revokeObjectURL(url);
	}, [blob]);
	if (!source || source.blob !== blob) return null;
	const props = {
		className, src: source.url, "aria-hidden": true,
		onError: () => setSource(undefined),
	};
	return blob.type.startsWith("video/") ? (
		<video {...props} muted playsInline preload="auto" />
	) : (
		<img {...props} alt="" />
	);
}

/** Only render media from the pending file. No library writes or network requests. */
export function ThemePreviewArtwork({ bundle }: { bundle: PreviewBundle }) {
	const [media, setMedia] = useState<{ bundle: PreviewBundle; scene?: Blob; avatar?: Blob }>();
	useEffect(() => {
		let cancelled = false;
		const bg = bundle.backgrounds.find((item) => item.file === bundle.theme.backgroundVideo)
			?? bundle.backgrounds[0];
		const type = bg && mediaTypes[bg.file.split(".").pop()?.toLowerCase() ?? ""];
		const scene = bg && type && type.startsWith(bg.mediaType + "/")
			? new Blob([bg.bytes as BlobPart], { type }) : undefined;
		setMedia({ bundle, scene });
		async function previewAvatar() {
			try {
				const archive = parseWebNvaZipBytes(bundle.nvaBytes, "preview");
				await validateWebNvaArchiveIntegrity(archive);
				if (cancelled) return;
				const clip = defaultClipOf(archive.manifest);
				const avatar = await archive.loadAssetBlob(clip.video, false);
				if (!cancelled) setMedia({ bundle, scene, avatar });
			} catch {
				// A missing or unsupported clip must not obscure the other file details.
			}
		}
		void previewAvatar();
		return () => { cancelled = true; };
	}, [bundle]);
	if (!media || media.bundle !== bundle) return null;
	return (
		<>
			{media.scene && <PreviewMedia blob={media.scene} className="character-theme-preview__stage-bg" />}
			{media.avatar && <PreviewMedia blob={media.avatar} className="character-theme-preview__stage-avatar" />}
		</>
	);
}
