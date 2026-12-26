// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ShellIcon, type ShellIconName } from "../ShellIcon";

const ALL_NAMES: ShellIconName[] = [
	"chat",
	"history",
	"send",
	"stop",
	"plus",
	"minus",
	"close",
	"menuGrid",
	"apps",
	"overflow",
	"chevronDown",
	"chevronUp",
	"chevronLeft",
	"chevronRight",
	"arrowUp",
	"arrowRight",
	"check",
	"edit",
	"pin",
	"desktop",
	"globe",
	"copy",
	"document",
	"print",
	"externalLink",
	"dot",
	"folder",
	"card",
	"music",
	"store",
	"dashboard",
	"tasks",
	"calendar",
	"bolt",
	"gear",
	"move",
	"rotate",
	"reset",
	"panelLeft",
	"panelFill",
	"spark",
	"info",
	"warning",
	"wrench",
	"compress",
	"errorCircle",
	"phone",
	"archive",
];

afterEach(cleanup);

describe("ShellIcon", () => {
	it("renders a 24-grid svg hidden from assistive tech", () => {
		const { container } = render(<ShellIcon name="chat" />);
		const svg = container.querySelector("svg.shell-icon");
		expect(svg).not.toBeNull();
		expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
		expect(svg?.getAttribute("aria-hidden")).toBe("true");
	});

	it("respects the numeric size prop", () => {
		const { container } = render(<ShellIcon name="close" size={28} />);
		const svg = container.querySelector("svg");
		expect(svg?.getAttribute("width")).toBe("28");
		expect(svg?.getAttribute("height")).toBe("28");
	});

	it("renders artwork for every named icon without labels or text", () => {
		for (const name of ALL_NAMES) {
			const { container, unmount } = render(<ShellIcon name={name} />);
			const svg = container.querySelector("svg");
			expect(svg, name).not.toBeNull();
			// No readable text may leak into the icon itself.
			expect(svg?.textContent?.trim() ?? "", name).toBe("");
			expect(svg?.innerHTML.length ?? 0, name).toBeGreaterThan(0);
			unmount();
		}
	});

	it("paints with currentColor so themes control the color", () => {
		const { container } = render(<ShellIcon name="send" />);
		expect(container.innerHTML).toContain("currentColor");
	});

	it("supports a filled state for toggle icons", () => {
		const { container } = render(<ShellIcon name="pin" filled />);
		expect(container.innerHTML).toContain('fill="currentColor"');
	});
});
