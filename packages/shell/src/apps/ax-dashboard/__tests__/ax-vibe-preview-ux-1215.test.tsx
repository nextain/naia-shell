// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";

const CSS_PATH = resolve(import.meta.dirname, "../ax-dashboard.css");

function renderPanel(
	props?: Partial<React.ComponentProps<typeof AxVibePreviewPanel>>,
) {
	const content = "<!doctype html><html><body><h1>ux</h1></body></html>";
	return render(
		<AxVibePreviewPanel
			files={[
				{ path: "work/vibe/lesson.html", name: "lesson.html", scope: "vibe", size: content.length, preview: "" },
			]}
			selectedPath="work/vibe/lesson.html"
			content={content}
			dirty={false}
			onSelectFile={() => {}}
			onContentChange={() => {}}
			onSave={async () => {}}
			onCreateHtml={async () => {}}
			onUploadFile={async () => {}}
			onDownloadFile={async () => {}}
			onDeleteFile={async () => {}}
			onRequestEditWithNaia={() => {}}
			{...props}
		/>,
	);
}

describe("vibe viewer UX 1215", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("hideSidebar removes the duplicate sidebar and its toggle", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		const { container } = renderPanel({ hideSidebar: true });
		expect(container.querySelector("aside.ax-sidebar")).toBeNull();
		expect(screen.queryByTestId("ax-vibe-sidebar-toggle")).toBeNull();
		expect(screen.getByTestId("ax-vibe-panel")).toBeInTheDocument();
	});

	it("keeps the sidebar by default", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		const { container } = renderPanel({});
		expect(container.querySelector("aside.ax-sidebar")).not.toBeNull();
		expect(screen.getByTestId("ax-vibe-sidebar-toggle")).toBeInTheDocument();
	});

	it("places the fullscreen toggle last with ESC label and emphasis", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel({ onReload: async () => {} });
		const actions = document.querySelector(".ax-dashboard__actions");
		expect(actions).not.toBeNull();
		const buttons = Array.from(
			actions!.querySelectorAll("button"),
		) as HTMLButtonElement[];
		const fullscreen = screen.getByTestId("ax-vibe-fullscreen-toggle");
		expect(buttons[buttons.length - 1]).toBe(fullscreen);
		fireEvent.click(fullscreen);
		expect(fullscreen).toHaveTextContent("원래 화면 (ESC)");
		expect(fullscreen.className).toContain("ax-vibe-fullscreen-toggle--active");
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.getByTestId("ax-vibe-fullscreen-toggle")).toHaveTextContent(
			"전체 화면",
		);
	});

	it("toggles PC and mobile 390px view next to fullscreen", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel({});
		const viewportToggle = screen.getByTestId("ax-vibe-viewport-toggle");
		expect(viewportToggle).toHaveAttribute("aria-pressed", "false");
		const actions = document.querySelector(".ax-dashboard__actions");
		const buttons = Array.from(actions!.querySelectorAll("button"));
		const fullscreenIdx = buttons.indexOf(
			screen.getByTestId("ax-vibe-fullscreen-toggle") as HTMLButtonElement,
		);
		const viewportIdx = buttons.indexOf(viewportToggle as HTMLButtonElement);
		expect(Math.abs(fullscreenIdx - viewportIdx)).toBe(1);
		fireEvent.click(viewportToggle);
		expect(viewportToggle).toHaveAttribute("aria-pressed", "true");
		const viewport = screen.getByTestId("ax-vibe-preview-viewport");
		expect(viewport).toHaveAttribute("data-viewport", "mobile");
		const css = readFileSync(CSS_PATH, "utf8");
		expect(css).toContain('data-viewport="mobile"');
		expect(css).toContain("390px");
	});

	it("calls onReload from the reload button", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		const onReload = vi.fn(async () => {});
		renderPanel({ onReload });
		fireEvent.click(screen.getByTestId("ax-vibe-reload-btn"));
		expect(onReload).toHaveBeenCalledTimes(1);
	});

	it("hides the reload button when onReload is absent", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel({});
		expect(screen.queryByTestId("ax-vibe-reload-btn")).toBeNull();
	});
});
