import type { ThemeId } from "./config";

export function resolveDisplayTheme(theme?: ThemeId): "midnight" | "espresso" {
	if (
		theme === "system" &&
		typeof window !== "undefined" &&
		window.matchMedia
	) {
		return window.matchMedia("(prefers-color-scheme: dark)").matches
			? "midnight"
			: "espresso";
	}
	return theme && ["espresso", "latte", "sakura", "cloud"].includes(theme)
		? "espresso"
		: "midnight";
}
