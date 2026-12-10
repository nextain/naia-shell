import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	ensureDefaultWorkspace,
	resolveDefaultWorkspaceRoot,
	resolveEffectiveWorkspaceAllow,
} from "../src/default-workspace.js";
import { validateWorkspaceCwd } from "../src/security.js";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("R14 default workspace", () => {
	it("posix: resolves ~/Documents/Naia and creates it with mode 0o700", () => {
		const home = makeTmp("naia-home-");
		const root = resolveDefaultWorkspaceRoot({ platform: "linux", homedir: home, env: {} });
		expect(root).toBe(path.join(home, "Documents", "Naia"));
		const res = ensureDefaultWorkspace({ platform: "linux", homedir: home, env: {} });
		expect(res.path).toBe(path.join(home, "Documents", "Naia"));
		expect(fs.statSync(res.path).isDirectory()).toBe(true);
		expect(fs.statSync(res.path).mode & 0o777).toBe(0o700);
	});

	it("mac uses the same ~/Documents/Naia", () => {
		expect(resolveDefaultWorkspaceRoot({ platform: "darwin", homedir: "/Users/u", env: {} })).toBe(
			path.join("/Users/u", "Documents", "Naia"),
		);
	});

	it("windows: uses the real documents folder from the OS (OneDrive-redirected)", () => {
		const root = resolveDefaultWorkspaceRoot({
			platform: "win32",
			homedir: "C:\\Users\\u",
			env: {},
			documentsDir: () => "D:\\OneDrive\\문서",
		});
		expect(root).toBe("D:\\OneDrive\\문서\\Naia");
	});

	it("windows: falls back to %USERPROFILE%\\Documents when the OS lookup fails", () => {
		const root = resolveDefaultWorkspaceRoot({
			platform: "win32",
			homedir: "C:\\Users\\u",
			env: { USERPROFILE: "C:\\Users\\u" },
			documentsDir: () => null,
		});
		expect(root).toBe("C:\\Users\\u\\Documents\\Naia");
	});

	it("explicit --workspace-allow values are used as-is and no default folder is created", () => {
		const home = makeTmp("naia-home-");
		const explicit = makeTmp("naia-explicit-");
		const r = resolveEffectiveWorkspaceAllow([explicit], { platform: "linux", homedir: home, env: {} });
		expect(r.workspaceAllow).toEqual([explicit]);
		expect(r.source).toBe("explicit");
		expect(fs.existsSync(path.join(home, "Documents"))).toBe(false);
	});

	it("without options the default folder is created and allowed", () => {
		const home = makeTmp("naia-home-");
		const r = resolveEffectiveWorkspaceAllow([], { platform: "linux", homedir: home, env: {} });
		expect(r.source).toBe("default");
		expect(r.workspaceAllow).toEqual([path.join(home, "Documents", "Naia")]);
		expect(fs.existsSync(r.workspaceAllow[0])).toBe(true);
	});

	it("symlink escape is still rejected inside the default folder", () => {
		const home = makeTmp("naia-home-");
		const outside = makeTmp("naia-outside-");
		const r = resolveEffectiveWorkspaceAllow([], { platform: "linux", homedir: home, env: {} });
		const root = r.workspaceAllow[0];
		fs.symlinkSync(outside, path.join(root, "escape"));
		fs.mkdirSync(path.join(root, "ok"));
		expect(validateWorkspaceCwd(path.join(root, "escape"), r.workspaceAllow)).toBeNull();
		expect(validateWorkspaceCwd(path.join(root, "ok"), r.workspaceAllow)).not.toBeNull();
	});

	it("bin without --workspace-allow reports the default workspace in the ready JSON", async () => {
		const home = makeTmp("naia-home-");
		const state = makeTmp("naia-state-");
		const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "naia-bridge.mjs");
		const child = spawn(process.execPath, [bin, "--port", "0", "--state-dir", state, "--print-ready-json"], {
			env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home },
			stdio: ["pipe", "pipe", "pipe"],
		});
		const line = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("ready timeout")), 15000);
			let buf = "";
			child.stdout.on("data", (c) => {
				buf += String(c);
				const i = buf.indexOf("\n");
				if (i >= 0) {
					clearTimeout(timer);
					resolve(buf.slice(0, i));
				}
			});
			child.on("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`exited ${String(code)}`));
			});
		});
		try {
			const ready = JSON.parse(line) as { workspace?: { count: number; first: string } };
			expect(ready.workspace?.count).toBe(1);
			expect(ready.workspace?.first).toBe(path.join(home, "Documents", "Naia"));
			expect(fs.existsSync(path.join(home, "Documents", "Naia"))).toBe(true);
		} finally {
			child.stdin.end();
		}
	});

	it("parent Documents keeps default mode while Naia is 0o700", () => {
		const home = makeTmp("naia-home-");
		const res = ensureDefaultWorkspace({ platform: "linux", homedir: home, env: {} });
		const parent = path.dirname(res.path);
		const expectedParentMode = 0o777 & ~process.umask();
		expect(fs.statSync(parent).mode & 0o777).toBe(expectedParentMode);
		expect(fs.statSync(res.path).mode & 0o777).toBe(0o700);
	});

	it("Naia path blocked by a file stops startup with a directory-cause error", () => {
		const home = makeTmp("naia-home-");
		const docs = path.join(home, "Documents");
		fs.mkdirSync(docs, { recursive: true });
		fs.writeFileSync(path.join(docs, "Naia"), "not a directory");
		expect(() => ensureDefaultWorkspace({ platform: "linux", homedir: home, env: {} })).toThrow(
			/not a directory/i,
		);
		expect(() =>
			resolveEffectiveWorkspaceAllow([], { platform: "linux", homedir: home, env: {} }),
		).toThrow(/not a directory/i);
	});
});
