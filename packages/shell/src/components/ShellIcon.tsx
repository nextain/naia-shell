/**
 * ShellIcon — the single shared vector icon system for shell/app chrome.
 *
 * Replaces small text/emoji/symbol-only controls (☰ ✕ ⋯ + ↑ ■ 💬 ⚙ …)
 * with weighted, balanced, rounded clean line icons drawn on a 24 grid.
 * Glyphs inherit the surrounding text color via `currentColor`, are always
 * hidden from assistive tech (`aria-hidden`), and never carry labels —
 * the wrapping button keeps its readable label, title/aria-label and
 * 44px hit target.
 *
 * Do NOT use this for official app artwork (registry `iconSvg`/art URLs),
 * user data, or message content — only for shell chrome controls.
 */

export type ShellIconName =
	| "chat"
	| "history"
	| "send"
	| "stop"
	| "plus"
	| "minus"
	| "close"
	| "menuGrid"
	| "apps"
	| "overflow"
	| "chevronDown"
	| "chevronUp"
	| "chevronLeft"
	| "chevronRight"
	| "arrowUp"
	| "arrowRight"
	| "check"
	| "edit"
	| "pin"
	| "desktop"
	| "globe"
	| "cut"
	| "paste"
	| "copy"
	| "document"
	| "print"
	| "externalLink"
	| "dot"
	| "folder"
	| "card"
	| "music"
	| "store"
	| "mic"
	| "dashboard"
	| "tasks"
	| "calendar"
	| "bolt"
	| "gear"
	| "move"
	| "rotate"
	| "reset"
	| "panelLeft"
	| "panelFill"
	| "spark"
	| "info"
	| "warning"
	| "wrench"
	| "compress"
	| "errorCircle"
	| "phone"
	| "preview"
	| "code"
	| "split"
	| "format"
	| "save"
	| "download"
	| "trash"
	| "expand"
	| "archive";

interface ShellIconProps {
	name: ShellIconName;
	/** Rendered width/height in px. Defaults to 20 to match surrounding text. */
	size?: number;
	/**
	 * Fill the shape with currentColor instead of stroking it.
	 * Used for selected/pressed states (e.g. a pinned pin).
	 */
	filled?: boolean;
	className?: string;
}

function StrokePaths({ d }: { d: string[] }) {
	return (
		<g
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{d.map((path, index) => (
				<path key={index} d={path} />
			))}
		</g>
	);
}

/** Per-icon artwork. `fill` icons paint with currentColor; the rest stroke. */
function IconArt({
	name,
	filled = false,
}: { name: ShellIconName; filled?: boolean }) {
	switch (name) {
		case "chat":
			return (
				<StrokePaths
					d={["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"]}
				/>
			);
		case "history":
			return (
				<StrokePaths
					d={["M3 12a9 9 0 1 0 2.6-6.4", "M3 4v5h5", "M12 7v5l3.5 2"]}
				/>
			);
		case "send":
		case "arrowUp":
			return <StrokePaths d={["M12 19V5", "M5 12l7-7 7 7"]} />;
		case "arrowRight":
			return <StrokePaths d={["M5 12h14", "M13 6l6 6-6 6"]} />;
		case "stop":
			return (
				<rect x={7} y={7} width={10} height={10} rx={2} fill="currentColor" />
			);
		case "plus":
			return <StrokePaths d={["M12 5v14", "M5 12h14"]} />;
		case "minus":
			return <StrokePaths d={["M5 12h14"]} />;
		case "close":
			return <StrokePaths d={["M6 6l12 12", "M18 6L6 18"]} />;
		case "menuGrid":
			return (
				<g fill="currentColor">
					{[4, 10, 16].map((x) =>
						[4, 10, 16].map((y) => (
							<rect
								key={`${x}-${y}`}
								x={x}
								y={y}
								width={4}
								height={4}
								rx={1.2}
							/>
						)),
					)}
				</g>
			);
		case "apps":
			return (
				<StrokePaths
					d={["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"]}
				/>
			);
		case "overflow":
			return (
				<g fill="currentColor">
					<circle cx={5} cy={12} r={1.7} />
					<circle cx={12} cy={12} r={1.7} />
					<circle cx={19} cy={12} r={1.7} />
				</g>
			);
		case "chevronDown":
			return <StrokePaths d={["M6 9l6 6 6-6"]} />;
		case "chevronUp":
			return <StrokePaths d={["M6 15l6-6 6 6"]} />;
		case "chevronLeft":
			return <StrokePaths d={["M15 6l-6 6 6 6"]} />;
		case "chevronRight":
			return <StrokePaths d={["M9 6l6 6-6 6"]} />;
		case "check":
			return <StrokePaths d={["M4 12.5l5 5L20 6.5"]} />;
		case "edit":
			return (
				<StrokePaths
					d={[
						"M12 20h9",
						"M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z",
					]}
				/>
			);
		case "pin":
			return filled ? (
				<g fill="currentColor" stroke="none">
					<path d="M9 3h6l-1 8 3 3v2H7v-2l3-3-1-8z" />
					<path d="M11 16h2v5h-2z" />
				</g>
			) : (
				<StrokePaths d={["M9 3h6l-1 8 3 3v2H7v-2l3-3-1-8z", "M12 16v5"]} />
			);
		case "desktop":
			return <StrokePaths d={["M3 4h18v12H3z", "M9 20h6", "M12 16v4"]} />;
		case "globe":
			return (
				<StrokePaths
					d={[
						"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
						"M3 12h18",
						"M12 3c2.5 2.6 3.9 5.7 3.9 9s-1.4 6.4-3.9 9c-2.5-2.6-3.9-5.7-3.9-9S9.5 5.6 12 3z",
					]}
				/>
			);
		case "cut":
			return <StrokePaths d={["M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z", "M8 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z", "M7.5 8L21 20M7.5 16L21 4"]} />;
		case "paste":
			return <StrokePaths d={["M8 4H5v17h14V4h-3", "M9 2h6v5H9z", "M9 12h6M9 16h4"]} />;
		case "copy":
			return <StrokePaths d={["M9 8h11v13H9z", "M15 5V3H4v13h2"]} />;
		case "document":
			return (
				<StrokePaths d={["M5 3h9l5 5v13H5z", "M14 3v5h5", "M9 12h6M9 16h5"]} />
			);
		case "print":
			return (
				<StrokePaths
					d={["M6 8V3h12v5", "M6 17H3V8h18v9h-3", "M6 14h12v7H6z", "M17 11h1"]}
				/>
			);
		case "externalLink":
			return <StrokePaths d={["M13 4h7v7", "M20 4 9 15", "M9 5H4v15h15v-5"]} />;
		case "dot":
			return <circle cx={12} cy={12} r={6} fill="currentColor" />;
		case "folder":
			return (
				<StrokePaths
					d={[
						"M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z",
					]}
				/>
			);
		case "card":
			return (
				<StrokePaths
					d={[
						"M3 5h18v14H3z",
						"M8.5 11a2 2 0 1 0 0 .01",
						"M5.5 16.5c.6-1.6 1.7-2.5 3-2.5s2.4.9 3 2.5",
						"M13.5 9.5H18",
						"M13.5 13H18",
					]}
				/>
			);
		case "music":
			return (
				<StrokePaths
					d={[
						"M9 18V6l10-2v11",
						"M6.5 18a2.5 2.5 0 1 0 0 .01",
						"M16.5 15a2.5 2.5 0 1 0 0 .01",
					]}
				/>
			);
		case "store":
			return (
				<StrokePaths d={["M6 8h12l-1 12H7L6 8z", "M9 8V6a3 3 0 0 1 6 0v2"]} />
			);
		case "mic":
			return (
				<StrokePaths d={["M9 3h6v11H9z", "M5 11a7 7 0 0 0 14 0", "M12 18v3"]} />
			);
		case "tasks":
			return <StrokePaths d={["M8 5H5v16h14V5h-3M9 3h6v4H9z", "m8 12 1.3 1.3 2.2-3M14 12h2M8 17h8"]} />;
		case "calendar":
			return <StrokePaths d={["M3 5h18v16H3zM7 3v4m10-4v4M3 10h18", "M8 14h1m3 0h1m3 0h1M8 17h1m3 0h1"]} />;
		case "dashboard":
			return (
				<StrokePaths
					d={["M3 3h18v18H3z", "M9.5 3v18", "M13 8.5h5", "M13 12.5h5"]}
				/>
			);
		case "bolt":
			return <StrokePaths d={["M13 2L4 14h6l-1 8 9-12h-6l1-8z"]} />;
		case "gear":
			return (
				<StrokePaths
					d={[
						"M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
						"M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09A1.7 1.7 0 0 0 10.11 3V3a2 2 0 1 1 4 0v.09c0 .68.4 1.3 1.01 1.56a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09c.26.6.88 1 1.55 1H21a2 2 0 1 1 0 4h-.09c-.68 0-1.3.4-1.51 1z",
					]}
				/>
			);
		case "move":
			return (
				<StrokePaths
					d={[
						"M5 9l-3 3 3 3",
						"M9 5l3-3 3 3",
						"M15 19l-3 3-3-3",
						"M19 9l3 3-3 3",
						"M2 12h20",
						"M12 2v20",
					]}
				/>
			);
		case "rotate":
			return <StrokePaths d={["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"]} />;
		case "reset":
			return <StrokePaths d={["M3 11l9-8 9 8", "M5 10v10h5v-6h4v6h5V10"]} />;
		case "panelLeft":
			return <StrokePaths d={["M3 4h18v16H3z", "M9.5 4v16"]} />;
		case "panelFill":
			return <StrokePaths d={["M3 4h18v16H3z", "M14.5 4v16"]} />;
		case "spark":
			return (
				<StrokePaths
					d={[
						"M12 3l1.9 5.6 5.6 1.9-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9L12 3z",
					]}
				/>
			);
		case "info":
			return (
				<g>
					<StrokePaths
						d={["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 11v5"]}
					/>
					<circle cx={12} cy={8} r={1.3} fill="currentColor" />
				</g>
			);
		case "warning":
			return (
				<g>
					<StrokePaths d={["M12 3L2 21h20L12 3z", "M12 10v5"]} />
					<circle cx={12} cy={17.5} r={1.3} fill="currentColor" />
				</g>
			);
		case "wrench":
			return (
				<StrokePaths
					d={[
						"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
					]}
				/>
			);
		case "compress":
			return (
				<StrokePaths
					d={["M4 14h6v6", "M20 10h-6V4", "M14 10l7-7", "M10 14l-7 7"]}
				/>
			);
		case "errorCircle":
			return (
				<StrokePaths
					d={["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M9 9l6 6", "M15 9l-6 6"]}
				/>
			);
		case "phone":
			return <StrokePaths d={["M7 2h10v20H7z", "M11 18.5h2"]} />;
		case "preview":
			return <StrokePaths d={["M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7S2 12 2 12Z", "M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"]} />;
		case "code":
			return <StrokePaths d={["M7 7l-5 5 5 5", "M17 7l5 5-5 5", "M14 4l-4 16"]} />;
		case "split":
			return <StrokePaths d={["M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Z", "M12 4v16"]} />;
		case "format":
			return <StrokePaths d={["M3 5h18", "M10 10h11", "M10 14h8", "M3 19h18", "M3 9l3 3-3 3"]} />;
		case "save":
			return <StrokePaths d={["M4 3h12l5 5v12H3V3Z", "M7 3v6h9V3", "M7 20v-7h10v7"]} />;
		case "download":
			return <StrokePaths d={["M12 3v12", "M7 10l5 5 5-5", "M4 15v5h16v-5"]} />;
		case "trash":
			return <StrokePaths d={["M3 6h18", "M9 6V3h6v3", "M6 6l1 15h10l1-15", "M10 10v7", "M14 10v7"]} />;
		case "expand":
			return <StrokePaths d={["M3 9V3h6", "M15 3h6v6", "M21 15v6h-6", "M9 21H3v-6"]} />;
		case "archive":
			return <StrokePaths d={["M3 4h18v4H3z", "M5 8v12h14V8", "M10 12h4"]} />;
	}
}

export function ShellIcon({
	name,
	size = 20,
	filled = false,
	className,
}: ShellIconProps) {
	return (
		<svg
			className={className ? `shell-icon ${className}` : "shell-icon"}
			width={size}
			height={size}
			viewBox="0 0 24 24"
			aria-hidden="true"
			focusable="false"
		>
			<IconArt name={name} filled={filled} />
		</svg>
	);
}
