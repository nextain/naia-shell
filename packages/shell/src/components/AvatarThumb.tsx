import { useEffect, useState } from "react";

export interface AvatarThumbProps {
	readonly candidates: readonly string[];
	readonly alt: string;
	readonly className?: string;
	readonly imgTestId?: string;
	readonly fallbackTestId?: string;
}

/**
 * Resilient portrait thumbnail with ordered URL fallback and inline silhouette placeholder.
 * Resets candidate index when the candidate list changes and advances cleanly on `onError`
 * without mutating DOM styles or causing layout shift.
 */
export function AvatarThumb({
	candidates,
	alt,
	className = "vrm-list-item__thumb",
	imgTestId,
	fallbackTestId,
}: AvatarThumbProps) {
	const key = candidates.join("\0");
	const [index, setIndex] = useState(0);

	useEffect(() => {
		setIndex(0);
	}, [key]);

	const src = index < candidates.length ? candidates[index] : null;

	if (!src) {
		return (
			<span
				className={`${className} vrm-list-item__thumb--fallback`}
				aria-hidden="true"
				data-testid={fallbackTestId}
			>
				<svg
					viewBox="0 0 24 24"
					width="20"
					height="20"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.75"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<circle cx="12" cy="8.5" r="3.5" />
					<path d="M5.5 19.5c.8-3.2 3.3-5 6.5-5s5.7 1.8 6.5 5" />
				</svg>
			</span>
		);
	}

	return (
		<img
			src={src}
			alt={alt}
			className={className}
			data-testid={imgTestId}
			onError={() => {
				setIndex((prev) => prev + 1);
			}}
		/>
	);
}
