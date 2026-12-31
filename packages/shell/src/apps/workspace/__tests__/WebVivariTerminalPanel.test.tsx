// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	recordVivariSessionEvent,
	registerVivariCancelHandler,
	resetVivariSessionMonitorForTests,
	setVivariSessionState,
	upsertVivariSession,
} from "../../../lib/web-runtime/vivari-session-monitor";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import { WebVivariTerminalPanel } from "../WebVivariTerminalPanel";
import WebWorkspace from "../WebWorkspace";

describe("WebVivariTerminalPanel", () => {
	beforeEach(() => {
		resetVivariSessionMonitorForTests();
		localStorage.removeItem("naia-web-vivari-panel-height");
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
	});

	afterEach(() => {
		cleanup();
		resetVivariSessionMonitorForTests();
		localStorage.removeItem("naia-web-vivari-panel-height");
		setWebFsForTests(null);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("starts expanded on naia-agent tab by default on desktop web viewports, collapses on toggle, and expands on tab click", () => {
		render(<WebVivariTerminalPanel />);

		const panel = screen.getByTestId("web-vivari-panel");
		const toggle = screen.getByTestId("web-vivari-panel-toggle");
		const agentTab = screen.getByTestId("web-vivari-agent-tab");
		const terminalTab = screen.getByTestId("web-vivari-terminal-tab");

		expect(panel).toHaveAttribute("data-panel-collapsed", "false");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(agentTab).toHaveAttribute("aria-selected", "true");
		expect(terminalTab).toHaveAttribute("aria-selected", "false");
		expect(screen.getByTestId("web-vivari-session-list")).toBeTruthy();
		expect(screen.queryByTestId("web-vivari-terminal-input")).toBeNull();
		expect(screen.getByTestId("web-vivari-panel-resizer")).toBeTruthy();

		// Tab order: naia-agent first, terminal second
		const tabs = screen.getAllByRole("tab");
		expect(tabs.map((tab) => tab.getAttribute("data-testid"))).toEqual([
			"web-vivari-agent-tab",
			"web-vivari-terminal-tab",
		]);

		// Clicking toggle collapses cleanly
		fireEvent.click(toggle);
		expect(panel).toHaveAttribute("data-panel-collapsed", "true");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByTestId("web-vivari-session-list")).toBeNull();
		expect(screen.queryByTestId("web-vivari-terminal-input")).toBeNull();
		expect(screen.queryByTestId("web-vivari-panel-resizer")).toBeNull();

		// Clicking terminal tab auto-expands and shows terminal + xterm + resizer
		fireEvent.click(terminalTab);
		expect(panel).toHaveAttribute("data-panel-collapsed", "false");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(terminalTab).toHaveAttribute("aria-selected", "true");
		expect(agentTab).toHaveAttribute("aria-selected", "false");
		expect(screen.getByTestId("web-vivari-terminal-input")).toBeTruthy();
		expect(screen.getByTestId("web-vivari-xterm")).toBeTruthy();
		expect(screen.getByTestId("web-vivari-panel-resizer")).toBeTruthy();

		// Collapse again and click agent tab -> expands and shows SESSIONS rail
		fireEvent.click(toggle);
		fireEvent.click(agentTab);
		expect(panel).toHaveAttribute("data-panel-collapsed", "false");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(agentTab).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("web-vivari-session-list")).toBeTruthy();
	});

	it("resizes panel height via vertical drag handle, clamps within bounds, and persists to localStorage", () => {
		const origInnerHeight = window.innerHeight;
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});
		try {
			const { unmount } = render(<WebVivariTerminalPanel />);
			fireEvent.click(screen.getByTestId("web-vivari-terminal-tab"));

			const panel = screen.getByTestId("web-vivari-panel");
			const resizer = screen.getByTestId("web-vivari-panel-resizer");
			expect(resizer).toHaveAttribute("role", "separator");
			expect(resizer).toHaveAttribute("aria-orientation", "horizontal");
			expect(panel).toHaveAttribute("data-panel-height", "240");

			// Drag upward by 120px -> height increases from 240 to 360
			fireEvent.mouseDown(resizer, { clientY: 500 });
			fireEvent.mouseMove(window, { clientY: 380 });
			fireEvent.mouseUp(window);

			expect(panel).toHaveAttribute("data-panel-height", "360");
			expect(panel.style.height).toBe("360px");
			expect(localStorage.getItem("naia-web-vivari-panel-height")).toBe("360");

			// Drag far downward -> clamps at min 140px
			fireEvent.mouseDown(resizer, { clientY: 400 });
			fireEvent.mouseMove(window, { clientY: 900 });
			fireEvent.mouseUp(window);

			expect(panel).toHaveAttribute("data-panel-height", "140");
			expect(localStorage.getItem("naia-web-vivari-panel-height")).toBe("140");

			// Drag far upward -> clamps at max Math.max(260, Math.round(800 * 0.6)) = 480
			fireEvent.mouseDown(resizer, { clientY: 600 });
			fireEvent.mouseMove(window, { clientY: 0 });
			fireEvent.mouseUp(window);

			expect(panel).toHaveAttribute("data-panel-height", "480");
			expect(localStorage.getItem("naia-web-vivari-panel-height")).toBe("480");

			// Remount restores persisted height
			unmount();
			render(<WebVivariTerminalPanel />);
			fireEvent.click(screen.getByTestId("web-vivari-terminal-tab"));
			expect(screen.getByTestId("web-vivari-panel")).toHaveAttribute(
				"data-panel-height",
				"480",
			);
		} finally {
			Object.defineProperty(window, "innerHeight", {
				configurable: true,
				value: origInnerHeight,
			});
		}
	});

	it("runs commands via Enter and quick buttons, and supports command history", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/docs/readme.md", "hello docs");

		render(<WebVivariTerminalPanel fs={fs} />);

		expect(screen.getByTestId("web-vivari-panel")).toBeTruthy();
		fireEvent.click(screen.getByTestId("web-vivari-terminal-tab"));
		const input = screen.getByTestId(
			"web-vivari-terminal-input",
		) as HTMLInputElement;

		fireEvent.change(input, { target: { value: "ls /workspace/docs" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() => {
			expect(
				screen.getByTestId("web-vivari-terminal-output").textContent,
			).toContain("readme.md");
		});

		fireEvent.change(input, { target: { value: "pwd" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() => {
			expect(
				screen.getByTestId("web-vivari-terminal-output").textContent,
			).toContain("/workspace");
		});

		// ArrowUp navigates back through history
		fireEvent.keyDown(input, { key: "ArrowUp" });
		expect(input.value).toBe("pwd");
		fireEvent.keyDown(input, { key: "ArrowUp" });
		expect(input.value).toBe("ls /workspace/docs");
		fireEvent.keyDown(input, { key: "ArrowDown" });
		expect(input.value).toBe("pwd");
	});

	it("switches to naia-agent tab, displays live status/events, and handles stop button", () => {
		const cancelFn = vi.fn();
		setVivariSessionState({
			status: "running",
			activeRequestId: "req-99",
			turnCount: 3,
			startedAt: 1000,
		});
		registerVivariCancelHandler(cancelFn);
		recordVivariSessionEvent({
			kind: "turn_start",
			summary: "Turn started (req-99)",
			timestamp: 1000,
		});

		render(<WebVivariTerminalPanel />);

		const agentTab = screen.getByTestId("web-vivari-agent-tab");
		expect(agentTab.textContent).toContain("naia-agent");
		expect(agentTab.textContent).not.toContain("codex");
		fireEvent.click(agentTab);

		expect(screen.getByTestId("web-vivari-agent-status").textContent).toContain(
			"running",
		);
		expect(screen.getByTestId("web-vivari-agent-events").textContent).toContain(
			"Turn started (req-99)",
		);

		const stopBtn = screen.getByTestId(
			"web-vivari-agent-stop",
		) as HTMLButtonElement;
		expect(stopBtn.disabled).toBe(false);
		fireEvent.click(stopBtn);
		expect(cancelFn).toHaveBeenCalledTimes(1);
	});

	it("disables stop button when idle and renders centralized naia-agent empty state", () => {
		const legacyKind = ["codex", "agent"].join("-");
		const legacyLabel = ["naia-agent", "(codex)"].join("");
		render(<WebVivariTerminalPanel />);
		fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
		const stopBtn = screen.getByTestId(
			"web-vivari-agent-stop",
		) as HTMLButtonElement;
		expect(stopBtn.disabled).toBe(true);
		const eventsEl = screen.getByTestId("web-vivari-agent-events");
		expect(eventsEl.textContent).toContain("No naia-agent runtime events yet.");
		expect(eventsEl.textContent).not.toContain(legacyKind);
		expect(eventsEl.textContent).not.toContain(legacyLabel);
	});

	it("renders xterm container in terminal tab and herdr-style session rail in agent tab", () => {
		const legacyKind = ["codex", "agent"].join("-");
		const legacyLabel = ["naia-agent", "(codex)"].join("");
		recordVivariSessionEvent({
			sessionId: "naia-agent-main",
			kind: "turn_start",
			summary: "Main agent turn started",
			timestamp: 1000,
		});
		upsertVivariSession({
			id: "exec-1",
			name: "exec-1",
			kind: "vivari-shell",
			status: "running",
			startedAt: 2000,
		});
		recordVivariSessionEvent({
			sessionId: "exec-1",
			kind: "code_exec",
			summary: "Background exec-1 stdout line",
			timestamp: 2001,
		});

		render(<WebVivariTerminalPanel />);
		// Expanding terminal tab exposes real xterm mount container
		fireEvent.click(screen.getByTestId("web-vivari-terminal-tab"));
		expect(screen.getByTestId("web-vivari-xterm")).toBeTruthy();

		// Switch to naia-agent tab and verify herdr-style session rail
		fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
		const sessionList = screen.getByTestId("web-vivari-session-list");
		expect(sessionList.textContent).toContain("naia-agent");
		expect(sessionList.textContent).not.toContain(legacyKind);
		expect(sessionList.textContent).not.toContain(legacyLabel);
		expect(sessionList.textContent).toContain("exec-1");

		// Default focuses naia-agent-main
		expect(screen.getByTestId("web-vivari-agent-events").textContent).toContain(
			"Main agent turn started",
		);
		expect(
			screen.getByTestId("web-vivari-agent-events").textContent,
		).not.toContain("Background exec-1 stdout line");

		// Clicking exec-1 focuses its live stream
		fireEvent.click(screen.getByTestId("web-vivari-session-item-exec-1"));
		expect(screen.getByTestId("web-vivari-agent-events").textContent).toContain(
			"Background exec-1 stdout line",
		);
		expect(
			screen.getByTestId("web-vivari-agent-events").textContent,
		).not.toContain("Main agent turn started");
	});

	it("uses functional localized UI labels without exposing Vivari/HERDR/vivari-shell chrome and includes doctor quick chip", async () => {
		const { setLocale } = await import("../../../lib/i18n");
		await setLocale("ko");
		upsertVivariSession({
			id: "exec-2",
			name: "exec-2",
			kind: "vivari-shell",
			status: "running",
			startedAt: 3000,
		});

		render(<WebVivariTerminalPanel />);
		const termTab = screen.getByTestId("web-vivari-terminal-tab");
		expect(termTab.textContent?.trim()).toBe("터미널");
		expect(termTab.textContent).not.toMatch(/vivari/i);

		fireEvent.click(termTab);
		expect(screen.getByRole("button", { name: "doctor" })).toBeTruthy();
		expect(screen.getByTestId("web-vivari-terminal-output").textContent).not.toMatch(
			/vivari/i,
		);

		fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
		const sessionList = screen.getByTestId("web-vivari-session-list");
		expect(sessionList.textContent).toContain("세션");
		expect(sessionList.textContent).not.toMatch(/herdr/i);
		expect(sessionList.textContent).not.toMatch(/vivari-shell/i);
		expect(sessionList.textContent).toContain("shell");
	});
});

describe("WebWorkspace launches separate tools", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllEnvs();
	});

	it("links to the terminal and sessions apps only outside kiosk mode", () => {
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		const { unmount } = render(<WebWorkspace />);
		expect(screen.queryByTestId("web-vivari-panel")).toBeNull();
		expect(screen.getByTestId("workspace-sublaunch-terminal")).toBeTruthy();
		expect(screen.getByTestId("workspace-sublaunch-sessions")).toBeTruthy();
		unmount();

		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		render(<WebWorkspace />);
		expect(screen.queryByTestId("web-vivari-panel")).toBeNull();
		expect(screen.queryByTestId("workspace-sublaunch")).toBeNull();
	});
});
