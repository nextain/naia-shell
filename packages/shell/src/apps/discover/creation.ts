import { useAppStore } from "../../stores/app";

// Only a navigation intent. Never carry persona or card text in a URL.
const listeners = new Set<() => void>();
let requested = false;
export const creationRequested = () => requested;
export function onCreationRequest(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
export function setCreationRequested(next: boolean) {
	requested = next;
	for (const notify of listeners) notify();
}
export function studioCreatorWebUrl(locale: string, origin: string): string {
	const host =
		origin === "https://dev.naia.land" ? origin : "https://www.naia.land";
	const base = locale.split("-")[0]?.toLowerCase() ?? "";
	const lang = /^[a-z]{2}$/.test(base) ? base : "en";
	return `${host}/${lang}/studio`;
}

export function openStudioCreatorInNewWindow(
	locale: string,
	origin: string,
): boolean {
	if (typeof window === "undefined" || typeof window.open !== "function") {
		return false;
	}
	const url = studioCreatorWebUrl(locale, origin);
	window.open(url, "_blank", "noopener,noreferrer");
	return true;
}

export function openShellStudioCreator() {
	setCreationRequested(true);
	useAppStore.getState().setActiveApp("land.naia.studio");
}
