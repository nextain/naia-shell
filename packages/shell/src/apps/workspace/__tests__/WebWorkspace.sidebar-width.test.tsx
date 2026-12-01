// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../lib/i18n";

vi.mock("../../../lib/kiosk-demo/flag", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../../lib/kiosk-demo/flag")>();
	return {
		...actual,
		isKioskDemo: () => false,
	};
});

const READY_ADK_STATUS = { phase: "ready" as const, message: "" };
vi.mock("../../../lib/web-runtime/web-adk-status", () => ({
	getWebAdkStatus: () => READY_ADK_STATUS,
	subscribeWebAdkStatus: () => () => {},
}));

vi.mock("../WebVivariTerminalPanel", () => ({
	WebVivariTerminalPanel: () => null,
}));

vi.mock("../Editor", () => ({
	Editor: () => <div data-testid="mock-editor" />,
}));

import WebWorkspace, {
	openWebWorkspaceFile,
} from "../WebWorkspace";

const SIDEBAR_WIDTH_KEY = "naia-web-workspace-sidebar-width";

describe("WebWorkspace sidebar width localStorage persistence", () => {
	const originalStorage = navigator.storage;

	beforeEach(() => {
		setLocale("ko");
		window.localStorage.removeItem(SIDEBAR_WIDTH_KEY);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: vi.fn().mockRejectedValue(new Error("no opfs in unit test")),
			},
		});
	});

	afterEach(() => {
		cleanup();
		window.localStorage.removeItem(SIDEBAR_WIDTH_KEY);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		vi.restoreAllMocks();
	});

	it("persists resized sidebar width to localStorage and restores it across unmount/remount", async () => {
		openWebWorkspaceFile("work/docs/sample.md");
		const first = render(<WebWorkspace />);
		const workspaceEl = first.container.querySelector(".web-workspace") as HTMLElement;
		expect(workspaceEl).not.toBeNull();
		expect(workspaceEl.style.getPropertyValue("--web-tree-width")).toBe("180px");

		vi.spyOn(workspaceEl, "getBoundingClientRect").mockReturnValue({
			left: 0,
			top: 0,
			right: 1000,
			bottom: 800,
			width: 1000,
			height: 800,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});

		const resizer = await screen.findByTestId("web-workspace-resizer");
		fireEvent.mouseDown(resizer, { clientX: 180 });
		fireEvent.mouseMove(window, { clientX: 320 });
		fireEvent.mouseUp(window);

		expect(workspaceEl.style.getPropertyValue("--web-tree-width")).toBe("320px");
		expect(window.localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("320");

		// Unmount (simulate switching to another app) and remount
		first.unmount();

		openWebWorkspaceFile("work/docs/sample.md");
		const second = render(<WebWorkspace />);
		const restoredEl = second.container.querySelector(".web-workspace") as HTMLElement;
		expect(restoredEl.style.getPropertyValue("--web-tree-width")).toBe("320px");
	});

	it("clamps out-of-range stored widths and ignores corrupt or throwing localStorage", () => {
		window.localStorage.setItem(SIDEBAR_WIDTH_KEY, "9999");
		const high = render(<WebWorkspace />);
		const highEl = high.container.querySelector(".web-workspace") as HTMLElement;
		expect(Number.parseInt(highEl.style.getPropertyValue("--web-tree-width"), 10)).toBeLessThanOrEqual(640);
		expect(Number.parseInt(highEl.style.getPropertyValue("--web-tree-width"), 10)).toBeGreaterThanOrEqual(140);
		high.unmount();

		window.localStorage.setItem(SIDEBAR_WIDTH_KEY, "20");
		const low = render(<WebWorkspace />);
		const lowEl = low.container.querySelector(".web-workspace") as HTMLElement;
		expect(lowEl.style.getPropertyValue("--web-tree-width")).toBe("140px");
		low.unmount();

		window.localStorage.setItem(SIDEBAR_WIDTH_KEY, "not-a-number");
		const bad = render(<WebWorkspace />);
		const badEl = bad.container.querySelector(".web-workspace") as HTMLElement;
		expect(badEl.style.getPropertyValue("--web-tree-width")).toBe("180px");
		bad.unmount();

		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new DOMException("blocked", "SecurityError");
		});
		const throwing = render(<WebWorkspace />);
		const throwingEl = throwing.container.querySelector(".web-workspace") as HTMLElement;
		expect(throwingEl.style.getPropertyValue("--web-tree-width")).toBe("180px");
	});

	it("supports pointer drag resize within 140px..420px and persists to localStorage", async () => {
		openWebWorkspaceFile("work/docs/sample.md");
		const view = render(<WebWorkspace />);
		const workspaceEl = view.container.querySelector(".web-workspace") as HTMLElement;
		vi.spyOn(workspaceEl, "getBoundingClientRect").mockReturnValue({
			left: 0,
			top: 0,
			right: 1000,
			bottom: 800,
			width: 1000,
			height: 800,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});

		const resizer = await screen.findByTestId("web-workspace-resizer");
		fireEvent.pointerDown(resizer, { clientX: 180, pointerId: 1 });
		fireEvent.pointerMove(window, { clientX: 360, pointerId: 1 });
		fireEvent.pointerUp(window, { pointerId: 1 });

		expect(workspaceEl.style.getPropertyValue("--web-tree-width")).toBe("360px");
		expect(window.localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("360");
	});
});
