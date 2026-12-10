import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Regression: on a phone-width screen the settings tab bar wrapped onto a second
// row, but the sticky bar kept its one-row height, so the wrapped tab ("General")
// painted over the first lines of the body. The mobile rules must keep the bar on
// a single row and let it scroll sideways instead.
const webModeCss = readFileSync(
	resolve(__dirname, "../../styles/web-mode.css"),
	"utf8",
);

const barRules = [
	...webModeCss.matchAll(/([^{}\n]*\.settings-tab-bar\s*)\{([^}]*)\}/g),
]
	.map(([, selector, body]) => ({ selector: selector.trim(), body }))
	.filter((r) => /naia-mobile|layout-orientation|^\.settings-tab-bar/.test(r.selector));

describe("settings tab bar on narrow screens (web-mode.css)", () => {
	it("has mobile tab-bar rules to check", () => {
		expect(barRules.length).toBeGreaterThanOrEqual(4);
	});

	it.each(barRules.map((r) => [r.selector, r.body]))(
		"%s keeps one row and scrolls horizontally",
		(_selector, body) => {
			expect(body).not.toMatch(/flex-wrap:\s*wrap/);
			expect(body).toMatch(/flex-wrap:\s*nowrap/);
			expect(body).toMatch(/overflow-x:\s*auto/);
			expect(body).toMatch(/overflow-y:\s*hidden/);
		},
	);
});
