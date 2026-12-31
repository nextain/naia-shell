// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindHostedDisplay } from "../hosted-display";

const root = document.documentElement;
afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
	delete root.dataset.theme;
	delete root.dataset.uiFontScale;
});

function frameFor(path: string) {
	const frame = document.createElement("iframe");
	frame.src = path;
	frame.setAttribute("sandbox", "allow-scripts");
	document.body.append(frame);
	const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
	return { frame, post };
}

describe("web mini-app display preferences", () => {
	it.each([["charcard", "naia-charcard"], ["slides", "naia-slides"]])(
		"shares only appearance and text size with %s on load and on changes",
		async (app, slug) => {
			const { frame, post } = frameFor("/app/hosted-apps/" + slug + "/index.html");
			root.dataset.theme = "espresso";
			root.dataset.uiFontScale = "xlarge";
			const dispose = bindHostedDisplay(frame, "land.naia." + app);
			try {
				frame.dispatchEvent(new Event("load"));
				expect(post).toHaveBeenCalledWith(
					{ type: "naia-app:display", theme: "espresso", scale: "xlarge" }, "*",
				);
				root.dataset.theme = "midnight";
				root.dataset.uiFontScale = "invalid";
				await Promise.resolve();
				expect(post).toHaveBeenLastCalledWith(
					{ type: "naia-app:display", theme: "midnight", scale: "normal" }, "*",
				);
			} finally {
				dispose?.();
			}
			post.mockClear();
			frame.dispatchEvent(new Event("load"));
			root.dataset.uiFontScale = "normal";
			await Promise.resolve();
			expect(post).not.toHaveBeenCalled();
		},
	);
	it.each([
		["land.naia.charcard", "https://example.invalid/hosted-apps/naia-charcard/index.html"],
		["land.naia.slides", "/app/hosted-apps/naia-charcard/index.html"],
		["land.naia.other", "/app/hosted-apps/naia-slides/index.html"],
	])("does not send preferences to a different origin or app", (id, path) => {
		const { frame, post } = frameFor(path);
		expect(bindHostedDisplay(frame, id)).toBeUndefined();
		frame.dispatchEvent(new Event("load"));
		expect(post).not.toHaveBeenCalled();
	});
});
