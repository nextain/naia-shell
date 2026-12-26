import type { ReactNode } from "react";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { PackArt, type ActionName } from "./IconPack";

export type { ActionName } from "./IconPack";

// The button keeps its accessible label and size. Missing packs and desktop
// builds use the original glyph. No browser request can change the action.
export function ActionArt({
	name, children, size = 32, mirror = false,
}: {
	name: ActionName;
	children: ReactNode;
	size?: number;
	mirror?: boolean;
}) {
	if (!isWebMode()) return <>{children}</>;
	return (
		<PackArt group="actions" id={name} className="naia-action-art" size={size} mirror={mirror}>
			{children}
		</PackArt>
	);
}
