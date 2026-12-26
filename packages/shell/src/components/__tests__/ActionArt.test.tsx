// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { ActionArt } from "../ActionArt";

afterEach(() => {
	cleanup();
	setWebAssetsModeForTests(null);
	window.history.replaceState(null, "", "/");
});

it("resolves artwork below /app and keeps the action available after an asset error", () => {
	setWebAssetsModeForTests(true);
	window.history.replaceState(null, "", "/visual-agent/test");
	const { container, getByRole } = render(
		<button type="button" aria-label="Send">
			<ActionArt name="send"><svg aria-hidden="true" /></ActionArt>
		</button>,
	);
	const img = container.querySelector("img")!;
	expect(img.getAttribute("src")).toBe("/app/brand/home/btn-send.webp");
	expect(img.getAttribute("alt")).toBe("");
	fireEvent.error(img);
	expect(getByRole("button", { name: "Send" }).querySelector("svg")).toBeTruthy();
});

it("keeps desktop controls independent of the web icon pack", () => {
	setWebAssetsModeForTests(false);
	const { container } = render(<ActionArt name="play"><svg /></ActionArt>);
	expect(container.querySelector("img")).toBeNull();
	expect(container.querySelector("svg")).toBeTruthy();
});
