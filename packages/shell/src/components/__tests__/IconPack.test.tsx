// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { ActionArt } from "../ActionArt";
import { AppArt, IconPackContext, type IconPack } from "../IconPack";

beforeEach(() => setWebAssetsModeForTests(true));
afterEach(() => {
	cleanup();
	setWebAssetsModeForTests(null);
});

function fixture(pack: IconPack) {
	return (
		<IconPackContext.Provider value={pack}>
			<button type="button" aria-label="Send">
				<ActionArt name="send"><svg /></ActionArt>
			</button>
			<AppArt id="settings"><i /></AppArt>
			<AppArt id="external"><strong>Publisher icon</strong></AppArt>
		</IconPackContext.Provider>
	);
}

it("uses a partial pack, retries the default color once and recovers on pack changes", () => {
	const view = render(fixture({ actions: { send: "lake/send.webp" } }));
	const button = view.getByRole("button", { name: "Send" });
	const send = () => button.querySelector("img")!;
	expect(send().src).toMatch(/brand\/home\/lake\/send.webp$/);
	expect(view.container.querySelector("img[width='64']")?.getAttribute("src")).toMatch(/app-settings.webp$/);
	expect(view.getByText("Publisher icon")).toBeTruthy();
	fireEvent.error(send());
	expect(send().src).toMatch(/btn-send.webp$/);
	fireEvent.error(send());
	expect(button.querySelector("svg")).toBeTruthy();
	view.rerender(fixture({ actions: { send: "wave/send.webp" }, apps: { settings: "wave/settings.svg" } }));
	expect(send().src).toMatch(/wave\/send.webp$/);
	expect(view.getByRole("button", { name: "Send" })).toBe(button);
	const tile = () => view.container.querySelector<HTMLImageElement>("img[width='64']")!;
	expect(tile().src).toMatch(/wave\/settings.svg$/);
	fireEvent.error(tile());
	expect(tile().src).toMatch(/app-settings.webp$/);
	fireEvent.error(tile());
	expect(view.container.querySelector("i")).toBeTruthy();
});

it.each(["", "../x.webp", "//example.invalid/x.webp", "data:text/html,abc", "dark/x.svg?x", "x.js"])(
	"rejects paths outside the local art pack (%s)", (path) => {
		const view = render(fixture({ actions: { send: path }, apps: { settings: path } }));
		expect(view.container.querySelector("img")?.src).toMatch(/btn-send.webp$/);
		expect(view.container.querySelector("img[width='64']")?.getAttribute("src")).toMatch(/app-settings.webp$/);
	},
);
