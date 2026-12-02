// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebVivariTerminalPanel } from "../../../apps/workspace/WebVivariTerminalPanel";
import { runVivariTerminalCommand } from "../vivari-codex-engine";
import { createMemoryWebFs } from "../web-fs";

describe("Vivari Web Terminal cd & relative paths (Fix 4)", () => {
	afterEach(cleanup);

	it("supports cd into mounts, subdirs, .., ~, and rejects escaping /workspace or missing dirs", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/docs/sub/hello.txt", "hello-sub");
		await fs.writeBytes("naia-adk/work/vibe/app.html", "<h1>app</h1>");

		const r1 = await runVivariTerminalCommand("cd docs", { fs });
		expect(r1.isError).toBeFalsy();
		expect(r1.cwd).toBe("/workspace/docs");

		const pwd1 = await runVivariTerminalCommand("pwd", {
			fs,
			cwd: r1.cwd,
		});
		expect(pwd1.output).toBe("/workspace/docs");

		const rSub = await runVivariTerminalCommand("cd sub", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(rSub.isError).toBeFalsy();
		expect(rSub.cwd).toBe("/workspace/docs/sub");

		const rUp = await runVivariTerminalCommand("cd ..", {
			fs,
			cwd: "/workspace/docs/sub",
		});
		expect(rUp.isError).toBeFalsy();
		expect(rUp.cwd).toBe("/workspace/docs");

		const rHome = await runVivariTerminalCommand("cd ~", {
			fs,
			cwd: "/workspace/docs/sub",
		});
		expect(rHome.isError).toBeFalsy();
		expect(rHome.cwd).toBe("/workspace");

		const rEmpty = await runVivariTerminalCommand("cd", {
			fs,
			cwd: "/workspace/vibe",
		});
		expect(rEmpty.isError).toBeFalsy();
		expect(rEmpty.cwd).toBe("/workspace");

		// Reject escaping above /workspace
		const rEscape = await runVivariTerminalCommand("cd ..", {
			fs,
			cwd: "/workspace",
		});
		expect(rEscape.isError).toBe(true);
		expect(rEscape.cwd).toBeUndefined();

		const rEtc = await runVivariTerminalCommand("cd /etc", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(rEtc.isError).toBe(true);

		// Reject missing dir and regular file
		const rMissing = await runVivariTerminalCommand("cd nope", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(rMissing.isError).toBe(true);

		const rFile = await runVivariTerminalCommand("cd sub/hello.txt", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(rFile.isError).toBe(true);
	});

	it("resolves relative ls, cat, write against cwd and lists cd in help", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/vibe/index.html", "<p>vibe</p>");

		const wr = await runVivariTerminalCommand("write note.md hi-there", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(wr.isError).toBeFalsy();
		expect(wr.output).toContain("/workspace/docs/note.md");

		const ls = await runVivariTerminalCommand("ls", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(ls.output).toContain("note.md");

		const cat = await runVivariTerminalCommand("cat note.md", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(cat.output).toBe("hi-there");

		const catCross = await runVivariTerminalCommand("cat ../vibe/index.html", {
			fs,
			cwd: "/workspace/docs",
		});
		expect(catCross.output).toBe("<p>vibe</p>");

		const help = await runVivariTerminalCommand("help", { fs });
		expect(help.output).toContain("cd [dir]");
	});

	it("WebVivariTerminalPanel tracks cwd and updates prompt prefix dynamically", async () => {
		const fs = createMemoryWebFs();
		render(<WebVivariTerminalPanel fs={fs} defaultExpanded />);
		fireEvent.click(screen.getByTestId("web-vivari-terminal-tab"));

		expect(screen.getByText("/workspace $")).toBeDefined();
		const input = screen.getByTestId("web-vivari-terminal-input");

		fireEvent.change(input, { target: { value: "cd docs" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() => {
			expect(screen.getByText("/workspace/docs $")).toBeDefined();
		});

		fireEvent.change(input, { target: { value: "pwd" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() => {
			const out = screen.getByTestId("web-vivari-terminal-output");
			expect(out.textContent).toContain("/workspace/docs");
		});
	});

	it("handles builtin write with HTML > and simple workspace cd without invoking guest.execShell", async () => {
		const fs = createMemoryWebFs();
		const execShell = vi.fn(async (cmd: string) => {
			if (cmd === "cd /tmp" || cmd === "cd docs && ls") {
				return { exitCode: 0, stdout: `guest:${cmd}`, stderr: "", cwd: "/tmp" };
			}
			throw new Error("guest.execShell should not be called for builtin write/cd");
		});
		const guest = {
			writeFile: vi.fn(async () => {}),
			spawnNode: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
			execShell,
		};

		const wr = await runVivariTerminalCommand(
			"write /workspace/vibe/vivari-live.html <h1>Hello</h1>",
			{ fs, guest },
		);
		expect(wr.isError).toBeFalsy();
		expect(wr.output).toContain("/workspace/vibe/vivari-live.html");
		expect(await fs.readText("naia-adk/work/vibe/vivari-live.html")).toBe(
			"<h1>Hello</h1>",
		);
		expect(execShell).not.toHaveBeenCalled();

		const cdVibe = await runVivariTerminalCommand("cd /workspace/vibe", {
			fs,
			guest,
		});
		expect(cdVibe.isError).toBeFalsy();
		expect(cdVibe.cwd).toBe("/workspace/vibe");
		expect(execShell).not.toHaveBeenCalled();

		// Non-workspace cd and compound cd fall through to guest.execShell
		const cdTmp = await runVivariTerminalCommand("cd /tmp", { fs, guest });
		expect(cdTmp.isError).toBeFalsy();
		expect(cdTmp.output).toContain("guest:cd /tmp");

		const cdCompound = await runVivariTerminalCommand("cd docs && ls", {
			fs,
			guest,
		});
		expect(cdCompound.isError).toBeFalsy();
		expect(cdCompound.output).toContain("guest:cd docs && ls");
		expect(execShell).toHaveBeenCalledTimes(2);
	});

	it("rejects compound cd with shell operators when no guest is attached without corrupting cwd", async () => {
		const fs = createMemoryWebFs();
		const res = await runVivariTerminalCommand("cd docs && ls", {
			fs,
			cwd: "/workspace",
		});
		expect(res.isError).toBe(true);
		expect(res.output).toContain("cd: shell operators require Vivari Linux runtime");
		expect(res.cwd).toBeUndefined();
	});
});
