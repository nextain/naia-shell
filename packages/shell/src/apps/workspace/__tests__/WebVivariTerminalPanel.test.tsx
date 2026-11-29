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
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
	});

	afterEach(() => {
		cleanup();
		resetVivariSessionMonitorForTests();
		setWebFsForTests(null);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("runs commands via Enter and quick buttons, and supports command history", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/docs/readme.md", "hello docs");

		render(<WebVivariTerminalPanel fs={fs} />);

		expect(screen.getByTestId("web-vivari-panel")).toBeTruthy();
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

	it("switches to naia-agent(codex) tab, displays live status/events, and handles stop button", () => {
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

		fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));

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

	it("disables stop button when idle", () => {
		render(<WebVivariTerminalPanel />);
		fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
		const stopBtn = screen.getByTestId(
			"web-vivari-agent-stop",
		) as HTMLButtonElement;
		expect(stopBtn.disabled).toBe(true);
	});

	it("renders xterm container in terminal tab and herdr-style session rail in agent tab", () => {
		recordVivariSessionEvent({
			sessionId: "codex-main",
			kind: "turn_start",
			summary: "Main codex turn started",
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
		// Terminal tab exposes real xterm mount container
		expect(screen.getByTestId("web-vivari-xterm")).toBeTruthy();

		// Switch to naia-agent(codex) tab and verify herdr-style session rail
		fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
		const sessionList = screen.getByTestId("web-vivari-session-list");
		expect(sessionList.textContent).toContain("naia-agent(codex)");
		expect(sessionList.textContent).toContain("exec-1");

		// Default focuses codex-main
		expect(screen.getByTestId("web-vivari-agent-events").textContent).toContain(
			"Main codex turn started",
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
		).not.toContain("Main codex turn started");
	});
});

describe("WebWorkspace mounts WebVivariTerminalPanel", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllEnvs();
	});

	it("renders web-vivari-panel in normal web mode and hides it in kiosk demo mode", () => {
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		const { unmount } = render(<WebWorkspace />);
		expect(screen.getByTestId("web-vivari-panel")).toBeTruthy();
		unmount();

		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		render(<WebWorkspace />);
		expect(screen.queryByTestId("web-vivari-panel")).toBeNull();
	});
});
