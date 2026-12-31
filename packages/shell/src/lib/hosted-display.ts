import { applyUiFontScale, normalizeUiFontScale } from "./ui-font-scale";

const DISPLAY_EVENT = "naia-app:display";
const supportedPaths: Record<string, string> = {
	"land.naia.charcard": "naia-charcard",
	"land.naia.slides": "naia-slides",
};

/** Web mini-apps have opaque sandbox origins. Share only two public display
 * choices with the bundled viewers, never the configuration or CSS strings. */
export function bindHostedDisplay(frame: HTMLIFrameElement, id: string) {
	const slug = Object.prototype.hasOwnProperty.call(supportedPaths, id) ? supportedPaths[id] : undefined;
	if (!slug || !frame.src) return;
	const url = new URL(frame.src);
	if (url.origin !== location.origin || !url.pathname.includes("/hosted-apps/" + slug + "/")) return;

	const root = document.documentElement;
	function sync() {
		if (frame.src !== url.href) return;
		frame.contentWindow?.postMessage({
			type: DISPLAY_EVENT,
			theme: root.dataset.theme === "espresso" ? "espresso" : "midnight",
			scale: normalizeUiFontScale(root.dataset.uiFontScale),
		}, "*");
	}
	const observer = new MutationObserver(sync);
	observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-ui-font-scale"] });
	frame.addEventListener("load", sync);
	return () => {
		observer.disconnect();
		frame.removeEventListener("load", sync);
	};
}

export function receiveHostedDisplay() {
	const root = document.documentElement;
	root.dataset.naiaStandalone = "true";
	if (window.parent === window || !location.pathname.includes("/hosted-apps/")) return;
	root.dataset.naiaControls = "touch";
	root.dataset.theme = "midnight";
	window.addEventListener("message", (event) => {
		if (event.source !== window.parent || event.data?.type !== DISPLAY_EVENT) return;
		const { theme, scale } = event.data;
		if (theme !== "espresso" && theme !== "midnight") return;
		if (normalizeUiFontScale(scale) !== scale) return;
		root.dataset.theme = theme;
		applyUiFontScale(scale);
	});
}
