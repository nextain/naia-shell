/**
 * Shared music glyph set (SP-M).
 *
 * Every small control in the music surface renders one of these inline
 * `currentColor` SVGs instead of a text/emoji glyph, so the icons follow the
 * active theme, scale with the 44px touch target, and stay crisp for screen
 * readers (the accessible name lives on the `<button>`, the svg is hidden).
 */

import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Base({ children, ...rest }: IconProps) {
	return (
		<svg
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			{...rest}
		>
			{children}
		</svg>
	);
}

export function MusicPlayIcon(props: IconProps) {
	return (
		<Base {...props}>
			<polygon points="6 4 20 12 6 20" fill="currentColor" stroke="none" />
		</Base>
	);
}

export function MusicPauseIcon(props: IconProps) {
	return (
		<Base {...props}>
			<rect
				x="6"
				y="4"
				width="4"
				height="16"
				rx="1"
				fill="currentColor"
				stroke="none"
			/>
			<rect
				x="14"
				y="4"
				width="4"
				height="16"
				rx="1"
				fill="currentColor"
				stroke="none"
			/>
		</Base>
	);
}

export function MusicStopIcon(props: IconProps) {
	return (
		<Base {...props}>
			<rect
				x="6"
				y="6"
				width="12"
				height="12"
				rx="2"
				fill="currentColor"
				stroke="none"
			/>
		</Base>
	);
}

export function MusicNextIcon(props: IconProps) {
	return (
		<Base {...props}>
			<polygon points="5 5 15 12 5 19" fill="currentColor" stroke="none" />
			<rect
				x="16"
				y="5"
				width="3"
				height="14"
				rx="1"
				fill="currentColor"
				stroke="none"
			/>
		</Base>
	);
}

export function MusicPrevIcon(props: IconProps) {
	return (
		<Base {...props}>
			<polygon points="19 5 9 12 19 19" fill="currentColor" stroke="none" />
			<rect
				x="5"
				y="5"
				width="3"
				height="14"
				rx="1"
				fill="currentColor"
				stroke="none"
			/>
		</Base>
	);
}

export function MusicBackIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M15 5l-7 7 7 7" />
		</Base>
	);
}

export function MusicCloseIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M6 6l12 12M18 6L6 18" />
		</Base>
	);
}

export function MusicSearchIcon(props: IconProps) {
	return (
		<Base {...props}>
			<circle cx="11" cy="11" r="7" />
			<path d="M20 20l-3.5-3.5" />
		</Base>
	);
}

export function MusicHeartIcon({
	filled,
	...rest
}: IconProps & { filled?: boolean }) {
	return (
		<Base {...rest} fill={filled ? "currentColor" : "none"}>
			<path d="M12 20.5C9 18 3 14 3 9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 5-6 9-9 11.5z" />
		</Base>
	);
}

export function MusicPlusIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M12 5v14M5 12h14" />
		</Base>
	);
}

export function MusicTrashIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m3 0l-.8 12.2a1 1 0 01-1 .8H8.8a1 1 0 01-1-.8L7 7" />
		</Base>
	);
}

export function MusicNoteIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M9 18V6l10-2v11" />
			<circle cx="6.5" cy="18" r="2.5" />
			<circle cx="16.5" cy="15" r="2.5" />
		</Base>
	);
}

export function MusicListIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M9 6h11M9 12h11M9 18h11" />
			<circle cx="5" cy="6" r="1" fill="currentColor" stroke="none" />
			<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" />
			<circle cx="5" cy="18" r="1" fill="currentColor" stroke="none" />
		</Base>
	);
}

export function MusicFolderIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
		</Base>
	);
}

export function MusicShuffleIcon(props: IconProps) {
	return (
		<Base {...props}>
			<path d="M3 6h2c5.5 0 7.5 12 14 12h2m-3-3 3 3-3 3M3 18h2c2.2 0 3.8-1.8 5.2-4M14 9c1.5-2 3-3 5-3h2m-3-3 3 3-3 3" />
		</Base>
	);
}

export function MusicRepeatIcon({ one, ...props }: IconProps & { one: boolean }) {
	return (
		<Base {...props}>
			<path d="M3 11V9a4 4 0 0 1 4-4h13m-3-3 3 3-3 3M21 13v2a4 4 0 0 1-4 4H4m3-3-3 3 3 3" />
			{one && <path d="m10 11 2.5-2v6.5" />}
		</Base>
	);
}
