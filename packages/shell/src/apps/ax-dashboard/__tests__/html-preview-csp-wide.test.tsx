// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AxVibePreviewPanel } from "../AxVibePreviewPanel";
import { PREVIEW_CSP } from "../preview-csp";

const SW_PATH = resolve(import.meta.dirname, "../../../../public/sw.js");
const CSS_PATH = resolve(import.meta.dirname, "../ax-dashboard.css");

const EXPECTED_CSP =
	"default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; " +
	"img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; " +
	"connect-src https:; frame-src 'none'; child-src 'none'; " +
	"object-src 'none'; base-uri 'none'; form-action 'none'";

function renderPanel(content = "<!doctype html><html><body><h1>hi</h1></body></html>") {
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
		/>,
	);
}

describe("RED: html preview wide CSP + fullscreen + html status", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("RED-1: PREVIEW_CSP allows read-only https: CDN/tiles and keeps dangerous policy blocked", () => {
		expect(PREVIEW_CSP).toBe(EXPECTED_CSP);
		expect(PREVIEW_CSP).toContain("script-src 'unsafe-inline' https:");
		expect(PREVIEW_CSP).toContain("style-src 'unsafe-inline' https:");
		expect(PREVIEW_CSP).toContain("img-src https: data: blob:");
		expect(PREVIEW_CSP).toContain("media-src https: data: blob:");
		expect(PREVIEW_CSP).toContain("font-src https: data:");
		expect(PREVIEW_CSP).toContain("connect-src https:");
		for (const d of ["frame-src 'none'", "child-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
			expect(PREVIEW_CSP).toContain(d);
		}
		expect(PREVIEW_CSP).not.toContain("http:");
		expect(PREVIEW_CSP).not.toContain("allow-same-origin");
	});

	it("RED-2: sw.js AX_PREVIEW_CSP matches PREVIEW_CSP, wrapper sandbox + referrerpolicy origin, header origin", () => {
		const sw = readFileSync(SW_PATH, "utf8");
		const m = sw.match(/const AX_PREVIEW_CSP\s*=\s*((?:"(?:[^"\\]|\\.)*"\s*\+\s*)*(?:"(?:[^"\\]|\\.)*"))/);
		expect(m?.[1]).toBeTruthy();
		const parts = Array.from(m![1].matchAll(/"(?:[^"\\]|\\.)*"/g), (x) => JSON.parse(x[0]) as string);
		expect(parts.length).toBeGreaterThan(1);
		const axCsp = parts.join("");
		expect(axCsp).toBe(PREVIEW_CSP);
		expect(axCsp).toBe(EXPECTED_CSP);
		for (const frag of [
			"script-src 'unsafe-inline' https:;",
			"style-src 'unsafe-inline' https:;",
			"img-src https: data: blob:;",
			"media-src https: data: blob:;",
			"font-src https: data:;",
			"connect-src https:;",
		]) {
			expect(sw).toContain(frag);
		}
		expect(sw).toContain('sandbox="allow-scripts allow-forms allow-popups"');
		expect(sw).toContain('referrerpolicy="origin"');
		expect(sw).toContain('"referrer-policy": "origin"');
		expect(sw).not.toContain('"referrer-policy": "no-referrer"');
		const lessonMatch = sw.match(/id="lesson"[^>]*>/);
		expect(lessonMatch?.[0] ?? "").not.toContain("allow-same-origin");
	});

	it("RED-3: panel iframe carries referrerPolicy origin and unified sandbox without same-origin leak", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel();
		const iframe = screen.getByTestId("ax-vibe-iframe");
		expect(iframe.getAttribute("referrerpolicy")).toBe("origin");
		const sandbox = iframe.getAttribute("sandbox") ?? "";
		expect(sandbox).toContain("allow-scripts");
		expect(sandbox).toContain("allow-forms");
		expect(sandbox).toContain("allow-popups");
		expect(sandbox).not.toContain("allow-same-origin");
	});

	it("RED-4: viewer widens preview (split ratio + tall iframe) with sidebar and fullscreen toggles", () => {
		const css = readFileSync(CSS_PATH, "utf8");
		expect(css).toContain("minmax(260px, 0.8fr) minmax(0, 1.7fr)");
		expect(css).toContain("min-height: 480px");
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel();
		expect(screen.getByTestId("ax-vibe-fullscreen-toggle")).toBeInTheDocument();
	});

	it("RED-5: clicking the fullscreen toggle enters fullscreen and Escape exits it", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		renderPanel();
		const panel = screen.getByTestId("ax-vibe-panel");
		expect(panel).toHaveAttribute("data-fullscreen", "false");
		const toggle = screen.getByTestId("ax-vibe-fullscreen-toggle");
		expect(toggle).toHaveTextContent("전체 화면");
		fireEvent.click(toggle);
		expect(panel).toHaveAttribute("data-fullscreen", "true");
		expect(panel.className).toContain("ax-vibe-fullscreen");
		expect(screen.getByTestId("ax-vibe-fullscreen-toggle")).toHaveTextContent("원래 화면 (ESC)");
		fireEvent.keyDown(window, { key: "Escape" });
		expect(panel).toHaveAttribute("data-fullscreen", "false");
		expect(panel.className).not.toContain("ax-vibe-fullscreen");
		expect(screen.getByTestId("ax-vibe-fullscreen-toggle")).toHaveTextContent("전체 화면");
	});

	it("RED-6: clicking the sidebar toggle collapses and re-expands the sidebar", () => {
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async () => {} });
		const { container } = renderPanel();
		const aside = container.querySelector("aside");
		expect(aside).not.toBeNull();
		expect(aside).toHaveAttribute("data-collapsed", "false");
		const toggle = screen.getByTestId("ax-vibe-sidebar-toggle");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		fireEvent.click(toggle);
		expect(aside).toHaveAttribute("data-collapsed", "true");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(toggle).toHaveTextContent("사이드바 펼치기");
		fireEvent.click(toggle);
		expect(aside).toHaveAttribute("data-collapsed", "false");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(toggle).toHaveTextContent("사이드바 접기");
	});
});
