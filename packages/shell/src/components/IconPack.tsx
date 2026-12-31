import { createContext, useContext, useState, type ReactNode } from "react";
import defaults from "../lib/default-icon-pack.json";
import { resolveWebPublicAssetUrl } from "../lib/web-runtime/web-assets";

/** Bundled art overrides only. No theme file, remote URL, or setting is loaded here. */
export type IconPack = {
	readonly [Group in keyof typeof defaults]?: Partial<Record<keyof typeof defaults[Group], string>>;
};
export type ActionName = keyof typeof defaults.actions;
export const IconPackContext = createContext<IconPack>({});

function lookup(entries: Readonly<Record<string, string | undefined>> | undefined, id: string) {
	return entries && Object.prototype.hasOwnProperty.call(entries, id) ? entries[id] : undefined;
}

function asset(file: string): string {
	const path = "brand/home/" + file;
	try {
		return resolveWebPublicAssetUrl(path);
	} catch {
		return "/" + path;
	}
}

export function getWebHomeTileArtUrl(id: string): string | null {
	const file = lookup(defaults.apps, id);
	return file ? asset(file) : null;
}

type ArtProps = {
	id: string;
	group: keyof typeof defaults;
	size: number;
	children: ReactNode;
	mirror?: boolean;
	className?: string;
};

export function PackArt({ id, group, ...rest }: ArtProps) {
	const pack = useContext(IconPackContext);
	const base = lookup(defaults[group], id);
	// Unregistered apps always retain the publisher's own icon.
	if (!base) return <>{rest.children}</>;
	const file = lookup(pack[group], id);
	const chosen = file && /^(?:[a-z0-9-]+\/)?[a-z0-9-]+\.(?:webp|svg)$/.test(file) ? file : base;
	return <ArtImage key={chosen + ":" + base} {...rest}
		id={id} group={group} src={asset(chosen)} fallback={asset(base)} />;
}

function ArtImage({ id, group, size, className, mirror, children, src, fallback }:
	ArtProps & { src: string; fallback: string }) {
	const [url, setUrl] = useState<string | null>(src);
	if (!url) return <>{children}</>;
	return (
		<img key={url} className={className} data-action-art={group === "actions" ? id : undefined}
			alt="" aria-hidden="true" draggable={false} width={size} height={size} src={url}
			style={mirror ? { transform: "scaleX(-1)" } : undefined}
			onError={() => setUrl(url === fallback ? null : fallback)}
		/>
	);
}

export function AppArt({ size = 64, ...props }: Omit<ArtProps, "group" | "size"> & { size?: number }) {
	return <PackArt {...props} group="apps" size={size} />;
}
