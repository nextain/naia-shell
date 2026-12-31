import { useEffect, useMemo, useRef, useState } from "react";
import { ShellIcon } from "../../components/ShellIcon";
import { t } from "../../lib/i18n";

interface GallerySlide {
	kind: "video" | "image";
	src: string;
	poster?: string;
	label: string;
}

export interface AppStoreGalleryProps {
	appId: string;
	title: string;
	trailerUrl?: string;
	poster?: string;
	screenshots?: string[];
}

export function AppStoreGallery({
	appId,
	title,
	trailerUrl,
	poster,
	screenshots,
}: AppStoreGalleryProps) {
	const [selected, setSelected] = useState(0);
	const [videoFailed, setVideoFailed] = useState(false);
	const [retryTick, setRetryTick] = useState(0);
	const videoRef = useRef<HTMLVideoElement | null>(null);

	const slides = useMemo<GallerySlide[]>(() => {
		const list: GallerySlide[] = [];
		const cleanShots = screenshots ? [...new Set(screenshots.filter(Boolean))] : [];
		if (trailerUrl) {
			list.push({
				kind: "video",
				src: trailerUrl,
				poster: poster || cleanShots[0] || "",
				label: t("discover.storeTrailer"),
			});
		}
		const imageSources: string[] = [];
		const seenImages = new Set<string>();
		if ((!trailerUrl || cleanShots.length === 0) && poster) {
			seenImages.add(poster);
			imageSources.push(poster);
		}
		for (const shot of cleanShots) {
			if (seenImages.has(shot)) continue;
			seenImages.add(shot);
			imageSources.push(shot);
		}
		imageSources.forEach((src, index) => {
			list.push({
				kind: "image",
				src,
				label: `${t("discover.storeScreenshot")} ${index + 1}`,
			});
		});
		return list;
	}, [trailerUrl, poster, screenshots]);

	useEffect(() => {
		setSelected(0);
		setVideoFailed(false);
		setRetryTick(0);
	}, [appId, trailerUrl]);

	const activeIndex = selected < slides.length ? selected : 0;
	const activeSlide = slides[activeIndex];

	useEffect(() => {
		if (!activeSlide || activeSlide.kind !== "video" || videoFailed) return;
		const el = videoRef.current;
		if (!el) return;
		el.muted = true;
		const p = el.play?.();
		if (p && typeof p.catch === "function") {
			p.catch(() => {});
		}
	}, [activeSlide?.kind, activeSlide?.src, videoFailed, retryTick]);

	if (slides.length === 0) {
		return (
			<div className="discover-store-gallery">
				<div className="discover-store-stage discover-store-stage--empty">
					<ShellIcon name="apps" size={48} />
				</div>
			</div>
		);
	}

	return (
		<div className="discover-store-gallery">
			<div className="discover-store-stage">
				{activeSlide.kind === "video" ? (
					videoFailed ? (
						<div className="discover-store-video-fallback">
							{activeSlide.poster ? (
								<img
									src={activeSlide.poster}
									alt={`${title} · ${activeSlide.label}`}
									referrerPolicy="no-referrer"
								/>
							) : null}
							<div className="discover-store-video-fallback-overlay">
								<p role="status">{t("discover.storeVideoFailed")}</p>
								<button
									type="button"
									data-testid="app-store-video-retry"
									data-track-id="web.discover.trailer-retry"
									className="discover-secondary-btn"
									onClick={() => {
										setVideoFailed(false);
										setRetryTick((n) => n + 1);
									}}
								>
									{t("common.retry")}
								</button>
							</div>
						</div>
					) : (
						<video
							key={`${appId}:${activeSlide.src}:${retryTick}`}
							ref={videoRef}
							data-testid="app-store-trailer-video"
							src={activeSlide.src}
							poster={activeSlide.poster || undefined}
							autoPlay
							muted
							loop
							playsInline
							controls
							preload="auto"
							aria-label={`${title} · ${activeSlide.label}`}
							onError={() => setVideoFailed(true)}
						/>
					)
				) : (
					<img
						src={activeSlide.src}
						alt={`${title} · ${activeSlide.label}`}
						referrerPolicy="no-referrer"
					/>
				)}
			</div>

			{slides.length > 1 && (
				<div
					className="discover-store-strip"
					role="group"
					aria-label={title}
					data-testid="app-store-gallery-strip"
				>
					{slides.map((slide, index) => {
						const thumbSrc = slide.kind === "video" ? slide.poster : slide.src;
						return (
							<button
								key={`${slide.kind}:${slide.src}:${index}`}
								type="button"
								className="discover-store-thumb"
								data-track-id="web.discover.gallery-select"
								aria-pressed={index === activeIndex}
								aria-label={slide.label}
								onClick={() => {
									setSelected(index);
									if (slide.kind === "video") {
										setVideoFailed(false);
									}
								}}
							>
								{thumbSrc ? (
									<img
										src={thumbSrc}
										alt=""
										referrerPolicy="no-referrer"
										loading="lazy"
									/>
								) : (
									<ShellIcon name="apps" size={20} />
								)}
								{slide.kind === "video" && (
									<span className="discover-store-thumb-play" aria-hidden="true">
										<svg viewBox="0 0 24 24" width={16} height={16} fill="currentColor">
											<path d="M8 5v14l11-7z" />
										</svg>
									</span>
								)}
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}
